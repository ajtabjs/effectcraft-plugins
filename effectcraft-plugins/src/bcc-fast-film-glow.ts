import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, max3, screen, overlay,
  blurChannels
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-fast-film-glow","name":"BCC Fast Film Glow","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Fast Film Glow: thresholded RGB glow with independent channel radii, desaturation, clip levels and apply modes.","params":[
{"id":"view","name":"View","type":"popup","options":["Result","Glow Only"],"default":0},
{"id":"intensity","name":"Glow Intensity","type":"slider","default":100,"min":0,"max":400,"sliderMax":200},
{"id":"glow_color","name":"Glow Color","type":"color","default":[1,1,1,1]},
{"id":"radius","name":"Glow Radius","type":"slider","default":50,"min":0,"max":500,"sliderMax":150},
{"id":"x_radius","name":"X Radius","type":"slider","default":50,"min":0,"max":500,"sliderMax":150},
{"id":"y_radius","name":"Y Radius","type":"slider","default":50,"min":0,"max":500,"sliderMax":150},
{"id":"desaturation","name":"Glow Desaturation","type":"slider","default":0,"min":0,"max":100},
{"id":"threshold","name":"Glow Threshold","type":"slider","default":23,"min":0,"max":100},
{"id":"threshold_color","name":"Threshold Color","type":"color","default":[0,0,0,1]},
{"id":"from_alpha","name":"Glow from Alpha","type":"slider","default":0,"min":0,"max":100},
{"id":"rgb_independent","name":"RGB Independent Glows","type":"checkbox","default":true},
{"id":"red_scale","name":"Red Scale","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"red_x","name":"Red Scale X","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"red_y","name":"Red Scale Y","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"green_scale","name":"Green Scale","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"green_x","name":"Green Scale X","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"green_y","name":"Green Scale Y","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"blue_scale","name":"Blue Scale","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"blue_x","name":"Blue Scale X","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"blue_y","name":"Blue Scale Y","type":"slider","default":100,"min":0,"max":400,"sliderMax":250},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Add","Screen","Multiply","Overlay"],"default":1},
{"id":"apply_mix","name":"Apply Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"mix_original","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100},
{"id":"under_source","name":"Glow Under Source","type":"slider","default":0,"min":0,"max":100},
{"id":"clip_black","name":"Clip Black","type":"slider","default":0,"min":0,"max":100},
{"id":"clip_white","name":"Clip White","type":"slider","default":100,"min":0,"max":100}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function comb(a: f32, b: f32, mode: i32): f32 {
  if (mode == 0) return a + b;
  if (mode == 1) return screen(clamp01(a), clamp01(b));
  if (mode == 2) return a * b;
  return overlay(clamp01(a), clamp01(b));
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const bright = bufp(1, n);
  const glow = bufp(2, n);
  const tmp = bufp(3, n);
  copyN(src, p, n);

  const view = <i32>fp(params, 0);
  const intensity = fp(params, 1) * 0.01;
  const cr = fp(params, 2), cg = fp(params, 3), cb = fp(params, 4);
  const xRadius = fp(params, 7) * <f32>scale;
  const yRadius = fp(params, 8) * <f32>scale;
  const desat = clamp01(fp(params, 9) * 0.01);
  const threshold = clamp01(fp(params, 10) * 0.01);
  const tr = fp(params, 11), tg = fp(params, 12), tb = fp(params, 13);
  const fromAlpha = clamp01(fp(params, 15) * 0.01);
  const independent = fp(params, 16) >= 0.5;
  const rs = fp(params, 17), rx = fp(params, 18), ry = fp(params, 19);
  const gs = fp(params, 20), gx = fp(params, 21), gy = fp(params, 22);
  const bs = fp(params, 23), bx = fp(params, 24), by = fp(params, 25);
  const applyMode = <i32>fp(params, 26);
  const applyMix = clamp01(fp(params, 27) * 0.01);
  const mixOriginal = clamp01(fp(params, 28) * 0.01);
  const underSource = clamp01(fp(params, 29) * 0.01);
  const clipBlack = clamp01(fp(params, 30) * 0.01);
  const clipWhite = Mathf.max(fp(params, 31) * 0.01, <f32>0.001);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = clamp01(load<f32>(src + o + 12));
      const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      const t = threshold + (tr * r + tg * g + tb * b) * 0.5;
      const lum = l > t ? (l - t) / (l > 0.0 ? l : 1.0) : 0.0;
      const k = lum + (a - lum) * fromAlpha;
      store<f32>(bright + o, r * k * intensity * cr);
      store<f32>(bright + o + 4, g * k * intensity * cg);
      store<f32>(bright + o + 8, b * k * intensity * cb);
      store<f32>(bright + o + 12, k);
    }
  }

  copyN(glow, bright, n);
  if (independent) {
    blurChannels(glow, tmp, w, h,
                 xRadius * rs * 0.01 * rx * 0.01,
                 yRadius * gs * 0.01 * gy * 0.01,
                 xRadius * bs * 0.01 * bx * 0.01,
                 yRadius * gs * 0.01 * gy * 0.01, 3);
  } else {
    blurChannels(glow, tmp, w, h, xRadius, yRadius, xRadius, yRadius, 3);
  }

  for (let o = 0; o < n * 4; o += 16) {
    const rr = load<f32>(glow + <usize>o);
    const gg = load<f32>(glow + <usize>o + 4);
    const bb = load<f32>(glow + <usize>o + 8);
    if (desat > 0.0) {
      const l = luma709(rr, gg, bb);
      store<f32>(glow + <usize>o, rr + (l - rr) * desat);
      store<f32>(glow + <usize>o + 4, gg + (l - gg) * desat);
      store<f32>(glow + <usize>o + 8, bb + (l - bb) * desat);
    }
  }

  if (view == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01((load<f32>(glow + <usize>o) - clipBlack) / (clipWhite - clipBlack)));
      store<f32>(p + <usize>o + 4, clamp01((load<f32>(glow + <usize>o + 4) - clipBlack) / (clipWhite - clipBlack)));
      store<f32>(p + <usize>o + 8, clamp01((load<f32>(glow + <usize>o + 8) - clipBlack) / (clipWhite - clipBlack)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o);
      const sg = load<f32>(src + o + 4);
      const sb = load<f32>(src + o + 8);
      const sa = load<f32>(src + o + 12);
      let gr = (load<f32>(glow + o) - clipBlack) / (clipWhite - clipBlack);
      let gg = (load<f32>(glow + o + 4) - clipBlack) / (clipWhite - clipBlack);
      let gb = (load<f32>(glow + o + 8) - clipBlack) / (clipWhite - clipBlack);
      gr = gr < 0.0 ? 0.0 : gr; gg = gg < 0.0 ? 0.0 : gg; gb = gb < 0.0 ? 0.0 : gb;

      let rr: f32, rg: f32, rb: f32;
      if (underSource > 0.0) {
        rr = sr + comb(sr, gr, applyMode) * underSource;
        rg = sg + comb(sg, gg, applyMode) * underSource;
        rb = sb + comb(sb, gb, applyMode) * underSource;
      } else {
        rr = comb(sr, gr, applyMode);
        rg = comb(sg, gg, applyMode);
        rb = comb(sb, gb, applyMode);
      }
      rr = sr + (rr - sr) * applyMix;
      rg = sg + (rg - sg) * applyMix;
      rb = sb + (rb - sb) * applyMix;
      if (mixOriginal > 0.0) {
        rr = rr + (sr - rr) * mixOriginal;
        rg = rg + (sg - rg) * mixOriginal;
        rb = rb + (sb - rb) * mixOriginal;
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
