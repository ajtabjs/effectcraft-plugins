import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, fill, clamp01, luma709, blur4, sampleBilinear } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-drop-shadow","name":"BCC Drop Shadow","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Drop Shadow: offset, blurred and tinted shadow composited behind the source.","params":[
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":100,"min":0,"max":100},
{"id":"avoid_clipping","name":"Avoid Clipping","type":"checkbox","default":true},
{"id":"distance","name":"Shadow Distance","type":"slider","default":20,"min":0,"max":500,"sliderMax":100},
{"id":"intensity","name":"Shadow Intensity","type":"slider","default":45,"min":0,"max":200,"sliderMax":100},
{"id":"angle","name":"Shadow Angle","type":"angle","default":135},
{"id":"color","name":"Shadow Color","type":"color","default":[0,0,0,1]},
{"id":"softness","name":"Shadow Softness","type":"slider","default":10,"min":0,"max":200,"sliderMax":80},
{"id":"blur_quality","name":"Blur Quality","type":"popup","options":["Low","Medium","High","Ultra"],"default":1},
{"id":"gamma","name":"Gamma","type":"slider","default":1,"min":0.1,"max":4,"sliderMax":2}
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
  const shadow = bufp(1, n);
  const tmp = bufp(2, n);
  const moved = bufp(3, n);
  copyN(src, p, n);

  const sourceOpacity = clamp01(fp(params, 0) * 0.01);
  const avoidClipping = fp(params, 1) >= 0.5;
  const distance = fp(params, 2) * <f32>scale;
  const intensity = fp(params, 3) * 0.01;
  const angle = fp(params, 4) * <f32>(3.141592653589793 / 180.0);
  const cr = fp(params, 5), cg = fp(params, 6), cb = fp(params, 7);
  const softness = fp(params, 8) * <f32>scale;
  const blurQuality = <i32>fp(params, 9) + 1;
  const gamma = Mathf.max(fp(params, 10), <f32>0.01);

  // Shadow mask from the source alpha (falling back to luma when alpha is flat).
  for (let o = 0; o < n * 4; o += 16) {
    const a = clamp01(load<f32>(src + <usize>o + 12));
    const r = load<f32>(src + <usize>o);
    const g = load<f32>(src + <usize>o + 4);
    const b = load<f32>(src + <usize>o + 8);
    const l = clamp01(luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0));
    const k = a > 0.01 ? a : l;
    store<f32>(shadow + <usize>o, k);
    store<f32>(shadow + <usize>o + 4, k);
    store<f32>(shadow + <usize>o + 8, k);
    store<f32>(shadow + <usize>o + 12, k);
  }

  const dx = Mathf.cos(angle) * distance;
  const dy = Mathf.sin(angle) * distance;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const k = clamp01(sampleBilinear(shadow, w, h, <f32>x - dx, <f32>y - dy, 0, 3));
      const v = Mathf.pow(k, gamma);
      store<f32>(moved + o, v * cr * intensity);
      store<f32>(moved + o + 4, v * cg * intensity);
      store<f32>(moved + o + 8, v * cb * intensity);
      store<f32>(moved + o + 12, v * intensity);
    }
  }
  for (let q = 0; q < blurQuality; q++) blur4(moved, tmp, w, h, softness, softness, 1);

  // Shadow under the (optionally faded) source.
  for (let o = 0; o < n * 4; o += 16) {
    const sr = load<f32>(src + <usize>o) * sourceOpacity;
    const sg = load<f32>(src + <usize>o + 4) * sourceOpacity;
    const sb = load<f32>(src + <usize>o + 8) * sourceOpacity;
    const sa = load<f32>(src + <usize>o + 12) * sourceOpacity;
    const kr = load<f32>(moved + <usize>o);
    const kg = load<f32>(moved + <usize>o + 4);
    const kb = load<f32>(moved + <usize>o + 8);
    const ka = load<f32>(moved + <usize>o + 12);
    let rr = sr + kr * (1.0 - sa);
    let rg = sg + kg * (1.0 - sa);
    let rb = sb + kb * (1.0 - sa);
    let ra = sa + ka * (1.0 - sa);
    if (avoidClipping) {
      rr = clamp01(rr); rg = clamp01(rg); rb = clamp01(rb); ra = clamp01(ra);
    }
    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, rg);
    store<f32>(p + <usize>o + 8, rb);
    store<f32>(p + <usize>o + 12, ra);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
