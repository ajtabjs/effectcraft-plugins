import {
  ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp
} from "./abi";
import {
  bufp, copyN, clamp01, clampf, max3, screen, overlay, softlight,
  hash2, glowPyramid, encGamma, decGamma, PI
} from "./core";
import * as core from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.deep-glow","name":"Deep Glow","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Inverse-square glow reconstructed from Deep Glow v1's GPU shaders: smooth threshold, gamma-correct multi-scale blur, screen/add blend, tint and dither.","params":[
{"id":"radius","name":"Radius","type":"slider","default":100,"min":0,"max":2000,"sliderMax":600},
{"id":"exposure","name":"Exposure","type":"slider","default":1,"min":0,"max":10,"sliderMax":5},
{"id":"threshold","name":"Threshold","type":"slider","default":0,"min":0,"max":4,"sliderMax":2},
{"id":"threshold_smooth","name":"Threshold Smooth","type":"slider","default":1,"min":0,"max":1},
{"id":"mode","name":"Mode","type":"popup","options":["Luminance","Alpha"],"default":0},
{"id":"invert","name":"Invert","type":"checkbox","default":false},
{"id":"blend","name":"Blend Mode","type":"popup","options":["Screen","Add"],"default":0},
{"id":"spread","name":"Spread","type":"slider","default":1,"min":0,"max":2},
{"id":"gamma","name":"Gamma Correction","type":"checkbox","default":true},
{"id":"aspect","name":"Aspect Ratio","type":"slider","default":1,"min":0,"max":2},
{"id":"enable_angle","name":"Enable Angle","type":"checkbox","default":false},
{"id":"angle","name":"Aspect Angle","type":"angle","default":0},
{"id":"ca_enable","name":"Chromatic Aberration","type":"checkbox","default":false},
{"id":"ca_channels","name":"Channels","type":"popup","options":["Red & Green","Red & Blue","Green & Blue"],"default":0},
{"id":"ca_amount","name":"Aberration Amount","type":"slider","default":2,"min":0,"max":50,"sliderMax":20},
{"id":"tint_enable","name":"Tint","type":"checkbox","default":false},
{"id":"tint_color","name":"Color","type":"color","default":[1,0.5,0.2,1]},
{"id":"tint_mode","name":"Tint Mode","type":"popup","options":["Multiply","Overlay","Soft Light"],"default":0},
{"id":"tint_mix","name":"Tint Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"downsample","name":"Downsample","type":"slider","default":80,"min":10,"max":100},
{"id":"steps","name":"Steps Multiplier","type":"slider","default":1,"min":0.1,"max":4},
{"id":"auto_iterations","name":"Auto Iterations","type":"checkbox","default":true},
{"id":"iterations","name":"Glow Iterations","type":"slider","default":6,"min":1,"max":12,"decimals":0},
{"id":"dither","name":"Dither","type":"checkbox","default":true},
{"id":"mono_dither","name":"Monochromatic Dither","type":"checkbox","default":false},
{"id":"dither_amount","name":"Dither Amount","type":"slider","default":100,"min":0,"max":200},
{"id":"view","name":"View","type":"popup","options":["Final Render","Glow Input","Glow"],"default":0},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":100,"min":0,"max":100},
{"id":"unmult","name":"Unmult","type":"checkbox","default":false},
{"id":"edge","name":"Edge Behaviour","type":"popup","options":["Repeat","Mirror Repeat","Clamp to Edge"],"default":0}
]}`;

export function ec_api_version(): i32 { return 1; }

let dbgParams: i32 = 0;
let dbgSigma: f32 = 0;
let dbgIters: i32 = 0;
export function ec_dbg(i: i32): f64 { return load<f64>(dbgParams + i * 8); }
let dbgGlow: usize = 0;
let dbgSrcB: usize = 0;
export function ec_dbg_src(x: i32, y: i32, c: i32): f32 { return load<f32>(dbgSrcB + <usize>((y * dbgW + x) * 4 + c * 4)); }
let dbgW: i32 = 0, dbgH: i32 = 0;
export function ec_dbg_glow(x: i32, y: i32, c: i32): f32 { return load<f32>(dbgGlow + <usize>((y * dbgW + x) * 4 + c * 4)); }
export function ec_dbgf(): f32 { return dbgSigma; }
export function ec_dbgi(): i32 { return dbgIters; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function thresh(c: f32, t: f32, s: f32): f32 {
  return c < t ? (c / t) * c * s : c;
}

@inline function sample(src: usize, w: i32, h: i32, x: i32, y: i32, c: i32): f32 {
  let xi = x, yi = y;
  if (core.edgeMode == 2) {
    if (xi < 0) xi = 0; else if (xi >= w) xi = w - 1;
    if (yi < 0) yi = 0; else if (yi >= h) yi = h - 1;
  } else if (core.edgeMode == 1) {
    if (xi < 0) xi = -xi - 1; else if (xi >= w) xi = w + w - xi - 1;
    if (yi < 0) yi = -yi - 1; else if (yi >= h) yi = h + h - yi - 1;
    if (xi < 0) xi = 0; else if (xi >= w) xi = w - 1;
    if (yi < 0) yi = 0; else if (yi >= h) yi = h - 1;
  } else {
    if (xi < 0) xi = (xi % w) + w; else if (xi >= w) xi = xi % w;
    if (yi < 0) yi = (yi % h) + h; else if (yi >= h) yi = yi % h;
    if (xi >= w) xi = 0;
    if (yi >= h) yi = 0;
  }
  return load<f32>(src + <usize>((yi * w + xi) * 4 + c * 4));
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height;
  const n = w * h * 4;
  const src = bufp(0, n);
  const glowSrc = bufp(1, n);
  const glow = bufp(2, n);
  const tmp = bufp(3, n);
  const p = <usize>pixels;
  dbgParams = params;
  memory.copy(src, p, <usize>n * 4);

  const radius = fp(params, 0);
  const exposure = fp(params, 1);
  const threshold = Mathf.max(fp(params, 2), <f32>0.0001);
  const tSmooth = clamp01(fp(params, 3));
  const modeAlpha = fp(params, 4) >= 0.5;
  const invert = fp(params, 5) >= 0.5;
  const addMode = fp(params, 6) >= 0.5;
  const spread = fp(params, 7);
  const gamma = fp(params, 8) >= 0.5;
  const aspect = fp(params, 9);
  const enableAngle = fp(params, 10) >= 0.5;
  const angle = fp(params, 11) * <f32>(PI / 180.0);
  const caEnable = fp(params, 12) >= 0.5;
  const caChannels = <i32>fp(params, 13);
  const caAmount = fp(params, 14) * <f32>scale;
  const tintEnable = fp(params, 15) >= 0.5;
  const tintR = fp(params, 16), tintG = fp(params, 17), tintB = fp(params, 18);
  // tint_color occupies four f64 slots (16..19); every later index shifts by three.
  const tintMode = <i32>fp(params, 20);
  const tintMix = clamp01(fp(params, 21) * 0.01);
  const quality = clamp01(fp(params, 22) * 0.01);
  const stepsMul = fp(params, 23);
  const autoIter = fp(params, 24) >= 0.5;
  const iterationParam = fp(params, 25);
  const dither = fp(params, 26) >= 0.5;
  const monoDither = fp(params, 27) >= 0.5;
  const ditherAmount = fp(params, 28) * 0.01;
  const view = <i32>fp(params, 29);
  const sourceOpacity = clamp01(fp(params, 30) * 0.01);
  const unmult = fp(params, 31) >= 0.5;
  core.edgeMode = <i32>fp(params, 32);

  const radiusPx = radius * <f32>scale;
  const caOff = caAmount;
  const caEnabled = caEnable && caOff >= 0.25;

  const aspectX: f32 = enableAngle ? Mathf.abs(Mathf.cos(angle)) : <f32>1.0;
  const aspectY: f32 = enableAngle ? Mathf.abs(Mathf.sin(angle)) : <f32>1.0;
  const ax: f32 = aspect >= 1.0 ? aspect : <f32>1.0;
  const ay: f32 = aspect >= 1.0 ? <f32>1.0 : (aspect > 0.001 ? <f32>1.0 / aspect : <f32>1000.0);
  const sx: f32 = ax * aspectX;
  const sy: f32 = ay * aspectY;

  // ---- pre-process: threshold, gamma and exposure, per Deep Glow's preProcess shader
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      let r = load<f32>(src + <usize>o);
      let g = load<f32>(src + <usize>o + 4);
      let b = load<f32>(src + <usize>o + 8);
      let a = load<f32>(src + <usize>o + 12);
      if (modeAlpha) {
        const k = clamp01(a);
        r *= k; g *= k; b *= k;
      }
      if (caEnabled) {
        const c0 = caChannels == 0 ? 1 : (caChannels == 1 ? 2 : 0);
        const c1 = caChannels == 0 ? 2 : (caChannels == 1 ? 0 : 2);
        const v0 = sample(src, w, h, x + <i32>caOff, y, c0);
        const v1 = sample(src, w, h, x - <i32>caOff, y, c1);
        if (caChannels == 0) { r = v0; b = v1; }
        else if (caChannels == 1) { r = v0; g = v1; }
        else { g = v0; b = v1; }
      }
      if (invert) { r = 1.0 - r; g = 1.0 - g; b = 1.0 - b; }
      r = thresh(r, threshold, tSmooth);
      g = thresh(g, threshold, tSmooth);
      b = thresh(b, threshold, tSmooth);
      if (r < 0.0) r = 0.0;
      if (g < 0.0) g = 0.0;
      if (b < 0.0) b = 0.0;
      if (gamma) { r = encGamma(r); g = encGamma(g); b = encGamma(b); }
      if (addMode) {
        r *= exposure; g *= exposure; b *= exposure;
      } else {
        if (r > 1.0) r = 1.0;
        if (g > 1.0) g = 1.0;
        if (b > 1.0) b = 1.0;
      }
      store<f32>(glowSrc + <usize>o, r);
      store<f32>(glowSrc + <usize>o + 4, g);
      store<f32>(glowSrc + <usize>o + 8, b);
      store<f32>(glowSrc + <usize>o + 12, 1.0);
    }
  }

  if (view == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01(load<f32>(glowSrc + <usize>o)));
      store<f32>(p + <usize>o + 4, clamp01(load<f32>(glowSrc + <usize>o + 4)));
      store<f32>(p + <usize>o + 8, clamp01(load<f32>(glowSrc + <usize>o + 8)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  // ---- glow pyramid
  // Reach is set by the radius: glowPyramid derives its octave count from it.
  // `iterations` is a user cap on the octave count (only when auto iterations is
  // off), and `downsample` is how far down the pyramid is allowed to go. Capping
  // the octaves below what the radius needs makes every radius past the cap
  // render identically, which is the bug this replaced.
  let iters: i32 = 0;
  if (!autoIter) iters = <i32>Mathf.round(iterationParam);
  iters = <i32>clampf(<f32>iters, 0.0, 12.0);
  // Equal octave weights give the inverse-square far field; `spread` tilts the
  // balance toward the tight octaves (< 1) or the wide ones (> 1).
  const falloff = clampf(1.0 + (spread - 1.0) * 0.3, 0.55, 1.35);
  dbgGlow = glow; dbgSrcB = glowSrc; dbgW = w; dbgH = h;
  dbgSigma = Mathf.max(radiusPx * stepsMul, <f32>0.0);
  dbgIters = iters;
  glowPyramid(glowSrc, glow, w, h, dbgSigma,
              iters, spread, falloff, sx, sy, quality);

  if (view == 2) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01(load<f32>(glow + <usize>o)));
      store<f32>(p + <usize>o + 4, clamp01(load<f32>(glow + <usize>o + 4)));
      store<f32>(p + <usize>o + 8, clamp01(load<f32>(glow + <usize>o + 8)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  // ---- composite and post-process
  //
  // The source is display-referred; only the glow lives in linear light. So the
  // glow is decoded to display space and the screen happens there. Decoding the
  // *sum* instead re-encodes the source: 0.03 becomes 0.03^(1/2.2) = 0.2, which
  // is the grey wash.
  const exposurePost: f32 = addMode ? <f32>1.0 : exposure;
  const tintCh: f32 = tintMode == 1 ? 0.4545 : 0.0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + <usize>o);
      const g = load<f32>(src + <usize>o + 4);
      const b = load<f32>(src + <usize>o + 8);
      const a = load<f32>(src + <usize>o + 12);
      const sr = r * sourceOpacity;
      const sg = g * sourceOpacity;
      const sb = b * sourceOpacity;
      let gr = load<f32>(glow + <usize>o) * exposurePost;
      let gg = load<f32>(glow + <usize>o + 4) * exposurePost;
      let gb = load<f32>(glow + <usize>o + 8) * exposurePost;

      if (gamma) {
        gr = decGamma(gr);
        gg = decGamma(gg);
        gb = decGamma(gb);
      }

      let rr: f32, rg: f32, rb: f32;
      if (addMode) {
        rr = sr + gr;
        rg = sg + gg;
        rb = sb + gb;
      } else {
        rr = screen(clamp01(sr), gr);
        rg = screen(clamp01(sg), gg);
        rb = screen(clamp01(sb), gb);
      }

      if (dither && ditherAmount > 0.0) {
        const amt: f32 = ditherAmount * 0.0035;
        const fx = <f32>x, fy = <f32>y;
        if (monoDither) {
          const d = (hash2(fx, fy) - 0.5) * amt;
          rr += d; rg += d; rb += d;
        } else {
          rr += (hash2(fx, fy) - 0.5) * amt;
          rg += (hash2(fx + 17.0, fy + 3.0) - 0.5) * amt;
          rb += (hash2(fx + 41.0, fy + 9.0) - 0.5) * amt;
        }
      }

      if (tintEnable) {
        if (tintMode == 0) {
          rr = rr + (rr * tintR - rr) * tintMix;
          rg = rg + (rg * tintG - rg) * tintMix;
          rb = rb + (rb * tintB - rb) * tintMix;
        } else if (tintMode == 1) {
          const e = Mathf.pow(tintR, tintCh);
          const f = Mathf.pow(tintG, tintCh);
          const hh = Mathf.pow(tintB, tintCh);
          const or_ = Mathf.pow(overlay(clamp01(rr), e), 2.2);
          const og = Mathf.pow(overlay(clamp01(rg), f), 2.2);
          const ob = Mathf.pow(overlay(clamp01(rb), hh), 2.2);
          rr = rr + (or_ - rr) * tintMix;
          rg = rg + (og - rg) * tintMix;
          rb = rb + (ob - rb) * tintMix;
        } else {
          rr = rr + (softlight(clamp01(rr), tintR) - rr) * tintMix;
          rg = rg + (softlight(clamp01(rg), tintG) - rg) * tintMix;
          rb = rb + (softlight(clamp01(rb), tintB) - rb) * tintMix;
        }
      }

      if (addMode) {
        if (rr > 1.0) rr = 1.0;
        if (rg > 1.0) rg = 1.0;
        if (rb > 1.0) rb = 1.0;
      }

      // The glow itself carries opacity: a layer with a transparent background
      // keeps its alpha, so a glow that only touched RGB would vanish in the
      // composite. Screen the glow's alpha over the source's.
      const ga = clamp01(max3(gr, gg, gb));
      const sa = clamp01(a * sourceOpacity);
      let aOut: f32 = sa + ga * (1.0 - sa);

      if (unmult) {
        const brightest = max3(rr, rg, rb);
        if (brightest > 0.0) {
          const iv: f32 = 1.0 / brightest;
          rr *= iv; rg *= iv; rb *= iv;
        }
        aOut = clamp01(brightest);
      }

      store<f32>(p + <usize>o, rr);
      store<f32>(p + <usize>o + 4, rg);
      store<f32>(p + <usize>o + 8, rb);
      store<f32>(p + <usize>o + 12, aOut);
    }
  }

  return 0;
}

ec_set_manifest(MANIFEST);
