import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, offsetDarks, blurChannels } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-blur-channels","name":"Sapphire BlurChannels","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_BlurChannels: independent blur widths and gains for red, green, blue and alpha.","params":[
{"id":"amount","name":"Blur Amount","type":"slider","default":0.4,"min":0,"max":2,"sliderMax":1},
{"id":"blur_r","name":"Blur Red","type":"slider","default":0,"min":0,"max":4,"sliderMax":2},
{"id":"blur_g","name":"Blur Green","type":"slider","default":0.5,"min":0,"max":4,"sliderMax":2},
{"id":"blur_b","name":"Blur Blue","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"blur_a","name":"Blur Alpha","type":"slider","default":0,"min":0,"max":4,"sliderMax":2},
{"id":"rel_x","name":"Blur Rel X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"rel_y","name":"Blur Rel Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"scale_r","name":"Scale Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"scale_g","name":"Scale Green","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"scale_b","name":"Scale Blue","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"scale_a","name":"Scale Alpha","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"offset_darks","name":"Offset Darks","type":"slider","default":0,"min":-8,"max":2},
{"id":"offset_r","name":"Offset Red","type":"slider","default":0,"min":-8,"max":2},
{"id":"offset_g","name":"Offset Green","type":"slider","default":0,"min":-8,"max":2},
{"id":"offset_b","name":"Offset Blue","type":"slider","default":0,"min":-8,"max":2},
{"id":"offset_a","name":"Offset Alpha","type":"slider","default":0,"min":-8,"max":2},
{"id":"mix_source","name":"Mix With Source","type":"slider","default":0,"min":0,"max":1},
{"id":"filter","name":"Filter","type":"popup","options":["Box","Triangle","Gauss"],"default":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const work = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);
  copyN(work, src, n);

  const amount = fp(params, 0) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const br = fp(params, 1), bg = fp(params, 2), bb = fp(params, 3), ba = fp(params, 4);
  const rx = fp(params, 5), ry = fp(params, 6);
  const brightness = fp(params, 7);
  const gainR = fp(params, 8), gainG = fp(params, 9), gainB = fp(params, 10), gainA = fp(params, 11);
  const darks = fp(params, 12);
  const or_ = fp(params, 13), og = fp(params, 14), ob = fp(params, 15), oa = fp(params, 16);
  const mixSource = clamp01(fp(params, 17));
  const filter = <i32>fp(params, 18);
  const passes = filter == 0 ? 1 : (filter == 1 ? 2 : 3);

  blurChannels(work, tmp, w, h, amount * br * rx, amount * bg * ry,
               amount * bb * rx, amount * ba * ry, passes);

  for (let o = 0; o < n * 4; o += 16) {
    let rr = offsetDarks(load<f32>(work + <usize>o) * brightness * gainR, darks + or_);
    let gg = offsetDarks(load<f32>(work + <usize>o + 4) * brightness * gainG, darks + og);
    let bl = offsetDarks(load<f32>(work + <usize>o + 8) * brightness * gainB, darks + ob);
    let aa = offsetDarks(load<f32>(work + <usize>o + 12) * brightness * gainA, darks + oa);
    if (mixSource > 0.0) {
      rr = rr + (load<f32>(src + <usize>o) - rr) * mixSource;
      gg = gg + (load<f32>(src + <usize>o + 4) - gg) * mixSource;
      bl = bl + (load<f32>(src + <usize>o + 8) - bl) * mixSource;
      aa = aa + (load<f32>(src + <usize>o + 12) - aa) * mixSource;
    }
    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, gg);
    store<f32>(p + <usize>o + 8, bl);
    store<f32>(p + <usize>o + 12, aa);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
