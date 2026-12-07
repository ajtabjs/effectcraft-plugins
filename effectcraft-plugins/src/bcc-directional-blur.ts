import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, screen, overlay,
  dirBlur, sampleBilinear
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-directional-blur","name":"BCC Directional Blur","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Directional Blur: motion-style blur along an angle with thinness, spread, threshold and placement controls.","params":[
{"id":"amount","name":"Blur Amount","type":"slider","default":10,"min":0,"max":400,"sliderMax":100},
{"id":"angle","name":"Angle","type":"angle","default":90},
{"id":"thin","name":"Thin","type":"slider","default":0,"min":-100,"max":100},
{"id":"spread","name":"Spread","type":"slider","default":0,"min":-100,"max":100},
{"id":"threshold","name":"Blur Threshold","type":"slider","default":0,"min":0,"max":255},
{"id":"max_deviation","name":"Maximum Deviation","type":"slider","default":255,"min":0,"max":255},
{"id":"avoid_clipping","name":"Avoid Clipping","type":"checkbox","default":false},
{"id":"displace","name":"Displace Pixels","type":"checkbox","default":false},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Replace","Add","Screen","Multiply","Overlay"],"default":0},
{"id":"apply_mix","name":"Apply Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"channels","name":"Channels","type":"popup","options":["RGBA","RGB","Alpha"],"default":0},
{"id":"mirror_edge","name":"Mirror Edge","type":"checkbox","default":true}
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
  const blur = bufp(1, n);
  const mask = bufp(2, n);
  copyN(src, p, n);

  const amount = fp(params, 0) * <f32>scale;
  const angle = fp(params, 1) * <f32>(3.141592653589793 / 180.0);
  const thin = fp(params, 2) * 0.01;
  const spread = fp(params, 3) * 0.01;
  const threshold = clamp01(fp(params, 4) * (1.0 / 255.0));
  const maxDev = clamp01(fp(params, 5) * (1.0 / 255.0));
  const avoidClipping = fp(params, 6) >= 0.5;
  const displace = fp(params, 7) >= 0.5;
  const applyMode = <i32>fp(params, 8);
  const applyMix = clamp01(fp(params, 9) * 0.01);
  const channels = <i32>fp(params, 10);
  const mirror = fp(params, 11) >= 0.5;
  const edge = mirror ? 2 : 3;

  // Thin squeezes perpendicular to the blur axis; spread stretches it.
  const dx0 = Mathf.cos(angle), dy0 = Mathf.sin(angle);
  const nx = -dy0, ny = dx0;
  const length = amount * (1.0 + spread * 0.85);
  const width2 = Mathf.max(amount * thin * 0.5, <f32>0.0);

  if (displace) {
    // Displacement samples one point down the axis rather than integrating.
    const off = length * 0.5;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const jx = <f32>x + dx0 * off;
        const jy = <f32>y + dy0 * off;
        store<f32>(blur + o, sampleBilinear(src, w, h, jx, jy, 0, edge));
        store<f32>(blur + o + 4, sampleBilinear(src, w, h, jx, jy, 1, edge));
        store<f32>(blur + o + 8, sampleBilinear(src, w, h, jx, jy, 2, edge));
        store<f32>(blur + o + 12, sampleBilinear(src, w, h, jx, jy, 3, edge));
      }
    }
  } else {
    dirBlur(blur, src, w, h, dx0, dy0, length, 0.0, 0.5, edge, true);
    if (width2 >= 1.0) {
      // A short cross-axis blur softens the streak.
      dirBlur(mask, blur, w, h, nx, ny, width2, 0.0, 0.5, edge, true);
      copyN(blur, mask, n);
    }
  }

  // Threshold builds the mask that limits the blur where pixels differ.
  if (threshold > 0.0 || maxDev < 1.0) {
    for (let o = 0; o < n * 4; o += 16) {
      const sr = load<f32>(src + <usize>o);
      const sg = load<f32>(src + <usize>o + 4);
      const sb = load<f32>(src + <usize>o + 8);
      const sa = load<f32>(src + <usize>o + 12);
      const l0 = luma709(sr > 0.0 ? sr : 0.0, sg > 0.0 ? sg : 0.0, sb > 0.0 ? sb : 0.0);
      const l1 = luma709(load<f32>(blur + <usize>o), load<f32>(blur + <usize>o + 4), load<f32>(blur + <usize>o + 8));
      let k: f32 = Mathf.abs(l1 - l0);
      k = k > threshold ? 1.0 : k / Mathf.max(threshold, <f32>1e-5);
      if (k > 1.0) k = 1.0;
      const lim = maxDev < 1.0 ? maxDev : 1.0;
      const m = k * lim;
      store<f32>(mask + <usize>o, sr + (load<f32>(blur + <usize>o) - sr) * m);
      store<f32>(mask + <usize>o + 4, sg + (load<f32>(blur + <usize>o + 4) - sg) * m);
      store<f32>(mask + <usize>o + 8, sb + (load<f32>(blur + <usize>o + 8) - sb) * m);
      store<f32>(mask + <usize>o + 12, sa + (load<f32>(blur + <usize>o + 12) - sa) * m);
    }
    copyN(blur, mask, n);
  }

  for (let o = 0; o < n * 4; o += 16) {
    let rr = load<f32>(src + <usize>o);
    let rg = load<f32>(src + <usize>o + 4);
    let rb = load<f32>(src + <usize>o + 8);
    let ra = load<f32>(src + <usize>o + 12);
    const br = load<f32>(blur + <usize>o);
    const bg = load<f32>(blur + <usize>o + 4);
    const bb = load<f32>(blur + <usize>o + 8);
    const ba = load<f32>(blur + <usize>o + 12);
    if (channels != 2) {
      rr = rr + (comb(rr, br, applyMode) - rr) * applyMix;
      rg = rg + (comb(rg, bg, applyMode) - rg) * applyMix;
      rb = rb + (comb(rb, bb, applyMode) - rb) * applyMix;
    }
    ra = ra + (ba - ra) * applyMix;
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
