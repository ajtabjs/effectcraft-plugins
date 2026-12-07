import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, luma709, max3, saturate, blurChannels } from "./core";
import * as core from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-glow-darks","name":"Sapphire Glow Darks","category":"Lighting","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_GlowDarks: glowing halos drawn from the areas darker than a threshold.","params":[
{"id":"darkness","name":"Darkness","type":"slider","default":0.5,"min":0,"max":4,"sliderMax":2},
{"id":"threshold","name":"Threshold","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1},
{"id":"glow_saturation","name":"Glow Saturation","type":"slider","default":1,"min":-2,"max":8,"sliderMax":4},
{"id":"glow_width","name":"Glow Width","type":"slider","default":1,"min":0,"max":2,"sliderMax":1},
{"id":"width_x","name":"Width X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_y","name":"Width Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"from_alpha","name":"Glow From Alpha","type":"slider","default":0,"min":0,"max":1},
{"id":"under_source","name":"Glow Under Source","type":"slider","default":0,"min":0,"max":1},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"show","name":"Show","type":"popup","options":["Result","Threshold"],"default":0}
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
  const dark = bufp(1, n);
  const glow = bufp(2, n);
  const tmp = bufp(3, n);
  copyN(src, p, n);

  const darkness = fp(params, 0);
  const threshold = Mathf.max(fp(params, 1), <f32>0.0001);
  const saturation = fp(params, 2);
  const glowWidth = fp(params, 3) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const wx = fp(params, 4), wy = fp(params, 5);
  const fromAlpha = clamp01(fp(params, 7));
  const underSource = clamp01(fp(params, 8));
  const sourceOpacity = clamp01(fp(params, 9));
  const bgBrightness = fp(params, 10);
  const show = <i32>fp(params, 11);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = clamp01(load<f32>(src + o + 12));
      const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      let k = l < threshold ? (threshold - l) / threshold : 0.0;
      k = k + ((1.0 - a) - k) * fromAlpha;
      const sr = saturate(r, g, b, saturation, 0);
      const sg = saturate(r, g, b, saturation, 1);
      const sb = saturate(r, g, b, saturation, 2);
      store<f32>(dark + o, sr * k * darkness);
      store<f32>(dark + o + 4, sg * k * darkness);
      store<f32>(dark + o + 8, sb * k * darkness);
      store<f32>(dark + o + 12, k * darkness);
    }
  }

  if (show == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      const v = max3(load<f32>(dark + <usize>o), load<f32>(dark + <usize>o + 4), load<f32>(dark + <usize>o + 8));
      store<f32>(p + <usize>o, v);
      store<f32>(p + <usize>o + 4, v);
      store<f32>(p + <usize>o + 8, v);
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  copyN(glow, dark, n);
  blurChannels(glow, tmp, w, h,
               glowWidth * wx, glowWidth * wy, glowWidth * wx, glowWidth * wy, 3);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o) * sourceOpacity;
      const sg = load<f32>(src + o + 4) * sourceOpacity;
      const sb = load<f32>(src + o + 8) * sourceOpacity;
      const sa = load<f32>(src + o + 12) * sourceOpacity;
      const gr = load<f32>(glow + o);
      const gg = load<f32>(glow + o + 4);
      const gb = load<f32>(glow + o + 8);
      let rr: f32, rg: f32, rb: f32;
      if (underSource > 0.0) {
        rr = sr + (sr * bgBrightness + gr) * underSource;
        rg = sg + (sg * bgBrightness + gg) * underSource;
        rb = sb + (sb * bgBrightness + gb) * underSource;
      } else {
        rr = sr * bgBrightness + gr;
        rg = sg * bgBrightness + gg;
        rb = sb * bgBrightness + gb;
      }
      store<f32>(p + o, rr);
      store<f32>(p + o + 4, rg);
      store<f32>(p + o + 8, rb);
      store<f32>(p + o + 12, clamp01(sa + max3(gr, gg, gb) * 0.5));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
