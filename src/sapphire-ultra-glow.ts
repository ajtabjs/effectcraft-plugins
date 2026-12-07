import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, fill, clamp01, clampf, luma709, max3, screen, overlay,
  blurChannels, blur4, glowPyramid, sampleEdge
} from "./core";
import * as core from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-ultra-glow","name":"Sapphire UltraGlow","category":"Lighting","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_UltraGlow: primary and secondary glows, horizontal and vertical streaks, optional edge detect and atmosphere.","params":[
{"id":"brightness","name":"Brightness","type":"slider","default":1.8,"min":0,"max":20,"sliderMax":6},
{"id":"color","name":"Color","type":"color","default":[1,1,1,1]},
{"id":"threshold","name":"Threshold","type":"slider","default":0.4,"min":0,"max":4,"sliderMax":1.5},
{"id":"threshold_add_color","name":"Threshold Add Color","type":"color","default":[0,0,0,1]},
{"id":"glow_width","name":"Glow Width","type":"slider","default":0.371,"min":0,"max":2,"sliderMax":1},
{"id":"glow_falloff","name":"Glow Falloff","type":"slider","default":0.35,"min":-2,"max":2,"sliderMax":1},
{"id":"glow_bias","name":"Glow Bias","type":"slider","default":0,"min":-3,"max":3},
{"id":"width_x","name":"Width X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_y","name":"Width Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_r","name":"Width Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_g","name":"Width Green","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_b","name":"Width Blue","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"show","name":"Show","type":"popup","options":["Result","Threshold"],"default":0},
{"id":"after_width","name":"After Glow Width","type":"slider","default":0.808,"min":0,"max":3,"sliderMax":1.5},
{"id":"after_color","name":"After Glow Color","type":"color","default":[1,1,1,1]},
{"id":"after_stretch_x","name":"After Glow Stretch X","type":"slider","default":0.3,"min":0,"max":4,"sliderMax":2},
{"id":"after_stretch_y","name":"After Glow Stretch Y","type":"slider","default":0.1,"min":0,"max":4,"sliderMax":2},
{"id":"streak_h","name":"Horizontal Streaks","type":"slider","default":0.25,"min":0,"max":4,"sliderMax":2},
{"id":"streak_v","name":"Vertical Streaks","type":"slider","default":0.25,"min":0,"max":4,"sliderMax":2},
{"id":"edge_detect","name":"Edge Detect","type":"checkbox","default":false},
{"id":"edge_combine","name":"Edge Combine","type":"popup","options":["Screen","Add","Edges Only"],"default":0},
{"id":"edge_smooth","name":"Edge Smooth","type":"slider","default":0,"min":0,"max":1,"sliderMax":0.5},
{"id":"edge_thin","name":"Edge Thin","type":"slider","default":0,"min":0,"max":1,"sliderMax":0.5},
{"id":"edge_mode","name":"Edge Mode","type":"popup","options":["Transparent","Reflect","Repeat","Clamp to Edge"],"default":1},
{"id":"combine","name":"Combine","type":"popup","options":["Screen","Add","Mult","Difference","Overlay"],"default":0},
{"id":"affect_alpha","name":"Affect Alpha","type":"slider","default":1,"min":0,"max":2,"sliderMax":1},
{"id":"from_alpha","name":"Glow From Alpha","type":"slider","default":0,"min":0,"max":1},
{"id":"under_source","name":"Glow Under Source","type":"slider","default":0,"min":0,"max":1},
{"id":"light_bg","name":"Light Background","type":"slider","default":0,"min":0,"max":1},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"atmo_amp","name":"Atmosphere Amp","type":"slider","default":0,"min":0,"max":4,"sliderMax":2},
{"id":"atmo_freq","name":"Atmosphere Freq","type":"slider","default":11.6,"min":0.1,"max":20,"sliderMax":15},
{"id":"atmo_detail","name":"Atmosphere Detail","type":"slider","default":0.6,"min":0,"max":1}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function edgeModeFrom(v: i32): i32 {
  if (v == 0) return 0;
  if (v == 1) return 2;
  if (v == 2) return 1;
  return 3;
}

@inline function comb(a: f32, b: f32, mode: i32): f32 {
  if (mode == 0) return screen(clamp01(a), clamp01(b));
  if (mode == 1) return a + b;
  if (mode == 2) return a * b;
  if (mode == 3) return Mathf.abs(a - b);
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
  const sec = bufp(4, n);
  copyN(src, p, n);

  const brightness = fp(params, 0);
  const cr = fp(params, 1), cg = fp(params, 2), cb = fp(params, 3);
  const threshold = Mathf.max(fp(params, 5), <f32>0.0);
  const tar = fp(params, 6), tag = fp(params, 7), tab = fp(params, 8);
  const widthBase = fp(params, 10) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const falloff = fp(params, 11);
  const bias = fp(params, 12);
  const wx = fp(params, 13), wy = fp(params, 14);
  const wr = fp(params, 15), wg = fp(params, 16), wb = fp(params, 17);
  // Parameter indices count *flattened* values: a color is four of them, a
  // point two. Getting one wrong shifts every index after it, which is how
  // After Glow Width once read the after-glow colour (1.0) and blurred the
  // whole frame by a frame width.
  const show = <i32>fp(params, 19);
  const afterWidth = fp(params, 20) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const ar = fp(params, 21), ag = fp(params, 22), ab = fp(params, 23);
  const asx = fp(params, 25), asy = fp(params, 26);
  const streakH = fp(params, 27) * widthBase;
  const streakV = fp(params, 28) * widthBase;
  const edgeDetect = fp(params, 29) >= 0.5;
  const edgeCombine = <i32>fp(params, 30);
  const edgeSmooth = fp(params, 31) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const edgeThin = fp(params, 32);
  const edgeMode = edgeModeFrom(<i32>fp(params, 33));
  const combine = <i32>fp(params, 34);
  const affectAlpha = fp(params, 35);
  const fromAlpha = clamp01(fp(params, 36));
  const underSource = clamp01(fp(params, 37));
  const lightBg = clamp01(fp(params, 38));
  const sourceOpacity = clamp01(fp(params, 39));
  const bgBrightness = fp(params, 40);
  const atmoAmp = fp(params, 41);
  const atmoFreq = fp(params, 42);
  const atmoDetail = clamp01(fp(params, 43));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = clamp01(load<f32>(src + o + 12));
      const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      const t = threshold + (tar * r + tag * g + tab * b) * 0.5;
      const lum = l > t ? (l - t) / (l > 0.0 ? l : 1.0) : 0.0;
      const k = lum + (a - lum) * fromAlpha;
      store<f32>(bright + o, r * k * brightness * cr);
      store<f32>(bright + o + 4, g * k * brightness * cg);
      store<f32>(bright + o + 8, b * k * brightness * cb);
      store<f32>(bright + o + 12, k);
    }
  }

  if (show == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01(load<f32>(bright + <usize>o)));
      store<f32>(p + <usize>o + 4, clamp01(load<f32>(bright + <usize>o + 4)));
      store<f32>(p + <usize>o + 8, clamp01(load<f32>(bright + <usize>o + 8)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  // The primary glow is built as a pyramid, not one wide blur. A single gaussian
  // with a 400 px sigma on a 1080 px frame averages the frame to a flat lift;
  // stacked octaves keep a bright core near the source with a wide falloff, which
  // is the whole point of the effect.
  const chanAvg: f32 = (wr + wg + wb) / 3.0;
  copyN(tmp, bright, n);
  glowPyramid(tmp, glow, w, h,
              Mathf.max(widthBase * wx * chanAvg, <f32>0.0), 0,
              <f32>1.0, <f32>1.0,
              wx, wy, <f32>1.0);
  // Per-channel widths refine the pyramid: a channel wider than the average gets
  // the extra width, a narrower one keeps the average (it cannot be narrower than
  // what the coarse octaves already spread).
  if (wr != chanAvg || wg != chanAvg || wb != chanAvg) {
    blurChannels(glow, tmp, w, h,
                 Mathf.max(widthBase * wx * (wr - chanAvg), <f32>0.0),
                 Mathf.max(widthBase * wy * (wg - chanAvg), <f32>0.0),
                 Mathf.max(widthBase * wx * (wb - chanAvg), <f32>0.0), 0.0, 1);
  }

  // Falloff shapes the decay curve; bias grows the outskirts.
  if (falloff != 0.0 || bias != 0.0) {
    const ex = <f32>1.0 + falloff * 0.5;
    const bm = <f32>1.0 + bias * 0.15;
    for (let o = 0; o < n * 4; o += 16) {
      let rr = load<f32>(glow + <usize>o);
      let gg = load<f32>(glow + <usize>o + 4);
      let bb = load<f32>(glow + <usize>o + 8);
      if (ex != 1.0) {
        rr = Mathf.pow(Mathf.max(rr, <f32>0.0), ex);
        gg = Mathf.pow(Mathf.max(gg, <f32>0.0), ex);
        bb = Mathf.pow(Mathf.max(bb, <f32>0.0), ex);
      }
      store<f32>(glow + <usize>o, rr * bm);
      store<f32>(glow + <usize>o + 4, gg * bm);
      store<f32>(glow + <usize>o + 8, bb * bm);
    }
  }

  if (afterWidth > 0.5) {
    // Stretch X/Y are a shape, not a per-channel width: a glow stretched along
    // one axis is wider there for every channel. Applying them per channel
    // blurs red wider than green and tints the halo green.
    copyN(sec, glow, n);
    blur4(sec, tmp, w, h, afterWidth * asx * 0.5, afterWidth * asy * 0.5, 2);
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(glow + <usize>o, load<f32>(glow + <usize>o) + load<f32>(sec + <usize>o) * ar);
      store<f32>(glow + <usize>o + 4, load<f32>(glow + <usize>o + 4) + load<f32>(sec + <usize>o + 4) * ag);
      store<f32>(glow + <usize>o + 8, load<f32>(glow + <usize>o + 8) + load<f32>(sec + <usize>o + 8) * ab);
    }
  }

  // Streaks are a blur along one axis, done separably. A directional blur is
  // O(taps) per pixel and its tap count grows with the streak length, which for
  // a frame-wide streak is tens of millions of samples; a box blur along the
  // axis is O(1) per pixel whatever the length, and stacking passes gives the
  // same soft-ended look.
  if (streakH > 1.0) {
    copyN(tmp, glow, n);
    blur4(tmp, sec, w, h, streakH * 0.5, 0.2, 3);
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(glow + <usize>o, load<f32>(glow + <usize>o) + load<f32>(tmp + <usize>o) * 0.5);
      store<f32>(glow + <usize>o + 4, load<f32>(glow + <usize>o + 4) + load<f32>(tmp + <usize>o + 4) * 0.5);
      store<f32>(glow + <usize>o + 8, load<f32>(glow + <usize>o + 8) + load<f32>(tmp + <usize>o + 8) * 0.5);
    }
  }
  if (streakV > 1.0) {
    copyN(tmp, glow, n);
    blur4(tmp, sec, w, h, 0.2, streakV * 0.5, 3);
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(glow + <usize>o, load<f32>(glow + <usize>o) + load<f32>(tmp + <usize>o) * 0.5);
      store<f32>(glow + <usize>o + 4, load<f32>(glow + <usize>o + 4) + load<f32>(tmp + <usize>o + 4) * 0.5);
      store<f32>(glow + <usize>o + 8, load<f32>(glow + <usize>o + 8) + load<f32>(tmp + <usize>o + 8) * 0.5);
    }
  }

  if (atmoAmp > 0.0) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const fx = <f32>x * atmoFreq * 0.0125;
        const fy = <f32>y * atmoFreq * 0.0125;
        const n0 = core.hash2(fx, fy);
        const n1 = core.hash2(fx * 2.13 + 7.0, fy * 2.13 + 3.0);
        const dust = n0 + (n1 - n0) * atmoDetail;
        const m: f32 = 1.0 + (dust - 0.5) * atmoAmp * 1.6;
        const k: f32 = m < 0.0 ? 0.0 : m;
        store<f32>(glow + o, load<f32>(glow + o) * k);
        store<f32>(glow + o + 4, load<f32>(glow + o + 4) * k);
        store<f32>(glow + o + 8, load<f32>(glow + o + 8) * k);
      }
    }
  }

  // Edges can be screened, added or replace the image.
  if (edgeDetect) {
    const edgeBuf = bufp(5, n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let gx: f32 = 0.0, gy: f32 = 0.0;
        for (let c = 0; c < 3; c++) {
          const tl = sampleEdge(src, w, h, x - 1, y - 1, c, edgeMode);
          const tm = sampleEdge(src, w, h, x, y - 1, c, edgeMode);
          const tr = sampleEdge(src, w, h, x + 1, y - 1, c, edgeMode);
          const ml = sampleEdge(src, w, h, x - 1, y, c, edgeMode);
          const mr = sampleEdge(src, w, h, x + 1, y, c, edgeMode);
          const bl = sampleEdge(src, w, h, x - 1, y + 1, c, edgeMode);
          const bm = sampleEdge(src, w, h, x, y + 1, c, edgeMode);
          const br = sampleEdge(src, w, h, x + 1, y + 1, c, edgeMode);
          gx += (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
          gy += (bl + 2.0 * bm + br) - (tl + 2.0 * tm + tr);
        }
        let e = Mathf.sqrt(gx * gx + gy * gy) * 0.25;
        if (edgeThin > 0.0) e = Mathf.max(e - edgeThin, <f32>0.0);
        if (edgeSmooth > 0.5) e = e * e * (3.0 - 2.0 * (e > 1.0 ? 1.0 : e));
        const o = <usize>((y * w + x) * 16);
        const l = clamp01(e);
        store<f32>(edgeBuf + o, l);
        store<f32>(edgeBuf + o + 4, l);
        store<f32>(edgeBuf + o + 8, l);
        store<f32>(edgeBuf + o + 12, 1.0);
      }
    }
    if (edgeSmooth > 0.5) blurChannels(edgeBuf, tmp, w, h, edgeSmooth, edgeSmooth, edgeSmooth, 0.0, 1);
    if (edgeCombine == 2) {
      copyN(glow, edgeBuf, n);
    } else {
      for (let o = 0; o < n * 4; o += 16) {
        for (let c = 0; c < 3; c++) {
          const a = load<f32>(glow + <usize>o + <usize>c * 4);
          const b = load<f32>(edgeBuf + <usize>o + <usize>c * 4);
          store<f32>(glow + <usize>o + <usize>c * 4, edgeCombine == 0 ? screen(clamp01(a), b) : a + b);
        }
      }
    }
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o) * sourceOpacity;
      const sg = load<f32>(src + o + 4) * sourceOpacity;
      const sb = load<f32>(src + o + 8) * sourceOpacity;
      const sa = load<f32>(src + o + 12) * sourceOpacity;
      const gr = load<f32>(glow + o) * (1.0 + lightBg * 0.75);
      const gg = load<f32>(glow + o + 4) * (1.0 + lightBg * 0.75);
      const gb = load<f32>(glow + o + 8) * (1.0 + lightBg * 0.75);
      const rr = underSource > 0.0 ? sr + comb(sr * bgBrightness, gr, combine) * underSource : comb(sr * bgBrightness, gr, combine);
      const rg = underSource > 0.0 ? sg + comb(sg * bgBrightness, gg, combine) * underSource : comb(sg * bgBrightness, gg, combine);
      const rb = underSource > 0.0 ? sb + comb(sb * bgBrightness, gb, combine) * underSource : comb(sb * bgBrightness, gb, combine);
      store<f32>(p + o, rr);
      store<f32>(p + o + 4, rg);
      store<f32>(p + o + 8, rb);
      store<f32>(p + o + 12, clamp01(sa + max3(gr, gg, gb) * affectAlpha * (1.0 - sa)));
    }
  }

  return 0;
}

ec_set_manifest(MANIFEST);
