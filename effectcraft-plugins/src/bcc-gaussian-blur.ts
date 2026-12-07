import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, luma709, screen, overlay, blur4
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-gaussian-blur","name":"BCC Gaussian Blur","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Gaussian Blur: separable horizontal and vertical blur with quality, iteration and threshold controls.","params":[
{"id":"lock_blur","name":"Lock Blur","type":"checkbox","default":true},
{"id":"horizontal","name":"Horizontal Blur","type":"slider","default":10,"min":0,"max":500,"sliderMax":120},
{"id":"vertical","name":"Vertical Blur","type":"slider","default":10,"min":0,"max":500,"sliderMax":120},
{"id":"spread","name":"Spread","type":"slider","default":0,"min":-100,"max":100},
{"id":"blur_threshold","name":"Blur Threshold","type":"slider","default":0,"min":0,"max":255},
{"id":"max_deviation","name":"Maximum Deviation","type":"slider","default":255,"min":0,"max":255},
{"id":"avoid_clipping","name":"Avoid Clipping","type":"checkbox","default":false},
{"id":"quality","name":"Blur Quality","type":"popup","options":["Low","Medium","High","Ultra"],"default":1},
{"id":"iterations","name":"Iterations","type":"slider","default":1,"min":1,"max":8},
{"id":"mirror_edge","name":"Mirror Edge","type":"checkbox","default":true},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Replace","Add","Screen","Multiply","Overlay"],"default":0},
{"id":"apply_mix","name":"Apply Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"mix_original","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100},
{"id":"blur_alpha","name":"Blur Alpha","type":"checkbox","default":true}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function comb(a: f32, b: f32, mode: i32): f32 {
  if (mode == 1) return a + b;
  if (mode == 2) return screen(clamp01(a), clamp01(b));
  if (mode == 3) return a * b;
  if (mode == 4) return overlay(clamp01(a), clamp01(b));
  return b;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const work = bufp(1, n);
  const tmp = bufp(2, n);
  const mask = bufp(3, n);
  copyN(src, p, n);
  copyN(work, src, n);

  const lock = fp(params, 0) >= 0.5;
  let hx = fp(params, 1) * <f32>scale;
  let vy = fp(params, 2) * <f32>scale;
  if (lock) vy = hx;
  const spread = fp(params, 3) * 0.01;
  hx = hx * (1.0 + spread * 0.85);
  vy = vy * (1.0 + spread * 0.85);
  const threshold = clamp01(fp(params, 4) * (1.0 / 255.0));
  const maxDev = clamp01(fp(params, 5) * (1.0 / 255.0));
  const avoidClipping = fp(params, 6) >= 0.5;
  const quality = <i32>fp(params, 7) + 1;
  const iterations = <i32>fp(params, 8);
  const applyMode = <i32>fp(params, 10);
  const applyMix = clamp01(fp(params, 11) * 0.01);
  const mixOriginal = clamp01(fp(params, 12) * 0.01);
  const blurAlpha = fp(params, 13) >= 0.5;

  const passes = quality;
  let iter = iterations;
  if (iter < 1) iter = 1;
  if (iter > 8) iter = 8;
  for (let i = 0; i < iter; i++) {
    blur4(work, tmp, w, h, hx, vy, passes);
  }
  if (!blurAlpha) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(work + <usize>o + 12, load<f32>(src + <usize>o + 12));
    }
  }

  if (threshold > 0.0 || maxDev < 1.0) {
    for (let o = 0; o < n * 4; o += 16) {
      const sr = load<f32>(src + <usize>o);
      const sg = load<f32>(src + <usize>o + 4);
      const sb = load<f32>(src + <usize>o + 8);
      const sa = load<f32>(src + <usize>o + 12);
      const l0 = luma709(sr > 0.0 ? sr : 0.0, sg > 0.0 ? sg : 0.0, sb > 0.0 ? sb : 0.0);
      const l1 = luma709(load<f32>(work + <usize>o), load<f32>(work + <usize>o + 4), load<f32>(work + <usize>o + 8));
      let k: f32 = Mathf.abs(l1 - l0);
      k = k > threshold ? 1.0 : k / Mathf.max(threshold, <f32>1e-5);
      if (k > 1.0) k = 1.0;
      if (maxDev < 1.0) k = k * maxDev;
      store<f32>(mask + <usize>o, sr + (load<f32>(work + <usize>o) - sr) * k);
      store<f32>(mask + <usize>o + 4, sg + (load<f32>(work + <usize>o + 4) - sg) * k);
      store<f32>(mask + <usize>o + 8, sb + (load<f32>(work + <usize>o + 8) - sb) * k);
      store<f32>(mask + <usize>o + 12, sa + (load<f32>(work + <usize>o + 12) - sa) * k);
    }
    copyN(work, mask, n);
  }

  for (let o = 0; o < n * 4; o += 16) {
    const sr = load<f32>(src + <usize>o);
    const sg = load<f32>(src + <usize>o + 4);
    const sb = load<f32>(src + <usize>o + 8);
    const sa = load<f32>(src + <usize>o + 12);
    let rr = sr + (comb(sr, load<f32>(work + <usize>o), applyMode) - sr) * applyMix;
    let rg = sg + (comb(sg, load<f32>(work + <usize>o + 4), applyMode) - sg) * applyMix;
    let rb = sb + (comb(sb, load<f32>(work + <usize>o + 8), applyMode) - sb) * applyMix;
    let ra = sa + (load<f32>(work + <usize>o + 12) - sa) * applyMix;
    if (mixOriginal > 0.0) {
      rr = rr + (sr - rr) * mixOriginal;
      rg = rg + (sg - rg) * mixOriginal;
      rb = rb + (sb - rb) * mixOriginal;
      ra = ra + (sa - ra) * mixOriginal;
    }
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
