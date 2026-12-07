import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, offsetDarks, blur4, blurChannels
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-soft-focus","name":"S_SoftFocus","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_SoftFocus: blends a soft, slightly bloomy blur back over the source, with separate horizontal and vertical widths.","params":[
{"id":"soft_width","name":"Soft Width","type":"slider","default":0.224,"min":0,"max":4,"sliderMax":1,"decimals":3},
{"id":"width_rel_x","name":"Width Rel X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"width_rel_y","name":"Width Rel Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"mix_with_blurred","name":"Mix With Blurred","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"mix_with_source","name":"Mix With Source","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"offset_darks","name":"Offset Darks","type":"slider","default":0,"min":-8,"max":2,"decimals":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const blur = bufp(1, n);
  const tmp = bufp(2, n);
  const more = bufp(3, n);
  copyN(src, p, n);

  const width_f = fp(params, 0);
  const wrx = fp(params, 1), wry = fp(params, 2);
  const mixBlurred = clamp01(fp(params, 3));
  const mixSource = clamp01(fp(params, 4));
  const brightness = fp(params, 5);
  const darks = fp(params, 6);

  const maxdim = <f32>Mathf.max(<f32>w, <f32>h);
  const base = width_f * maxdim;
  const sx = Mathf.max(base * wrx, <f32>0.0);
  const sy = Mathf.max(base * wry, <f32>0.0);

  copyN(blur, src, n);
  blurChannels(blur, tmp, w, h, sx, sy, sx, sy, 2);

  // "Mix With Blurred" adds another layer of softness on top of the blur.
  if (mixBlurred > 0.0) {
    copyN(more, blur, n);
    blurChannels(more, tmp, w, h, sx * 0.5, sy * 0.5, sx * 0.5, sy * 0.5, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const t = mixBlurred;
      store<f32>(blur + <usize>o, load<f32>(blur + <usize>o) + (load<f32>(more + <usize>o) - load<f32>(blur + <usize>o)) * t);
      store<f32>(blur + <usize>o + 4, load<f32>(blur + <usize>o + 4) + (load<f32>(more + <usize>o + 4) - load<f32>(blur + <usize>o + 4)) * t);
      store<f32>(blur + <usize>o + 8, load<f32>(blur + <usize>o + 8) + (load<f32>(more + <usize>o + 8) - load<f32>(blur + <usize>o + 8)) * t);
      store<f32>(blur + <usize>o + 12, load<f32>(blur + <usize>o + 12) + (load<f32>(more + <usize>o + 12) - load<f32>(blur + <usize>o + 12)) * t);
    }
  }

  for (let o = 0; o < n * 4; o += 16) {
    let r = load<f32>(blur + <usize>o);
    let g = load<f32>(blur + <usize>o + 4);
    let b = load<f32>(blur + <usize>o + 8);
    let a = load<f32>(blur + <usize>o + 12);
    if (mixSource > 0.0) {
      r += (load<f32>(src + <usize>o) - r) * mixSource;
      g += (load<f32>(src + <usize>o + 4) - g) * mixSource;
      b += (load<f32>(src + <usize>o + 8) - b) * mixSource;
      a += (load<f32>(src + <usize>o + 12) - a) * mixSource;
    }
    r = offsetDarks(r * brightness, darks);
    g = offsetDarks(g * brightness, darks);
    b = offsetDarks(b * brightness, darks);
    store<f32>(p + <usize>o, r);
    store<f32>(p + <usize>o + 4, g);
    store<f32>(p + <usize>o + 8, b);
    store<f32>(p + <usize>o + 12, clamp01(a) * brightness);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
