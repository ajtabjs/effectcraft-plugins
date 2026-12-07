import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blur4 } from "./core";

// BCC+Selective Saturation. Saturation is not a global dial here: the frame is
// split into shadows, midtones and highlights, each band can push its own
// saturation, and the bands are placed and widened independently. A shape/gradient/
// matte chooser then decides how much of that change lands on the picture.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-selective-saturation","name":"BCC+Selective Saturation","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Tone-banded saturation: shadows, midtones and highlights each get their own saturation, position and range, gated by a shape, gradient and matte chooser.","params":[
{"id":"view","name":"View","type":"popup","options":["Output","Shadows","Midtones","Highlights","Mask"],"default":0},
{"id":"sat_shadows","name":"Shadows Saturation","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"pos_shadows","name":"Shadows Position","type":"slider","default":12,"min":0,"max":100,"decimals":2},
{"id":"range_shadows","name":"Shadows Range","type":"slider","default":70,"min":0,"max":100,"decimals":2},
{"id":"sat_mid","name":"Midtones Saturation","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"pos_mid","name":"Midtones Position","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"range_mid","name":"Midtones Range","type":"slider","default":70,"min":0,"max":100,"decimals":2},
{"id":"sat_high","name":"Highlights Saturation","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"pos_high","name":"Highlights Position","type":"slider","default":88,"min":0,"max":100,"decimals":2},
{"id":"range_high","name":"Highlights Range","type":"slider","default":70,"min":0,"max":100,"decimals":2},
{"id":"shape","name":"Shape","type":"popup","options":["Off","Circle","Ellipse","Rectangle","Rounded Rectangle"],"default":0},
{"id":"shape_opacity","name":"Shape Opacity","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"shape_invert","name":"Invert Shape","type":"checkbox","default":false},
{"id":"shape_center","name":"Shape Center","type":"point","default":[0.5,0.5]},
{"id":"shape_size","name":"Shape Size","type":"slider","default":50,"min":0,"max":150,"decimals":2},
{"id":"shape_aspect","name":"Shape Aspect","type":"slider","default":100,"min":10,"max":400,"decimals":2},
{"id":"shape_roundness","name":"Shape Roundness","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"shape_feather","name":"Shape Feather","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"shape_rotation","name":"Shape Rotation","type":"angle","default":0},
{"id":"gradient_type","name":"Gradient Type","type":"popup","options":["Off","Circular","Linear","Strip"],"default":0},
{"id":"gradient_dir","name":"Gradient Direction","type":"popup","options":["Top to Bottom","Bottom to Top","Left to Right","Right to Left"],"default":0},
{"id":"gradient_center","name":"Gradient Center","type":"point","default":[0.5,0.5]},
{"id":"gradient_invert","name":"Invert Gradient","type":"checkbox","default":false},
{"id":"matte_channel","name":"Matte Channel","type":"popup","options":["None","Luma","Red","Green","Blue","Alpha"],"default":0},
{"id":"matte_invert","name":"Invert Matte","type":"checkbox","default":false},
{"id":"matte_black","name":"Black Level","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"matte_white","name":"White Level","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"matte_softness","name":"Softness","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"pre_smoothing","name":"Pre Smoothing","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Signed distance in normalised frame space for the chooser shapes. Negative is
// inside. Aspect stretches the shape horizontally; roundness rounds the corners.
@inline function shapeDist(px: f32, py: f32, cx: f32, cy: f32, size: f32,
                           aspect: f32, round: f32, rot: f32, kind: i32): f32 {
  const cr = Mathf.cos(rot), sr = Mathf.sin(rot);
  const dx = px - cx, dy = py - cy;
  let u = (dx * cr - dy * sr) / Mathf.max(aspect, <f32>0.01);
  let v = dx * sr + dy * cr;
  if (kind == 1) {
    // Circle ignores aspect.
    u = dx * cr - dy * sr;
    return Mathf.sqrt(u * u + v * v) - size;
  }
  if (kind == 2) {
    // Ellipse: normalised radial distance mapped back to a distance-like value.
    const r = Mathf.sqrt(u * u + v * v) / Mathf.max(size, <f32>0.0001);
    return (r - <f32>1.0) * Mathf.max(size, <f32>0.0001);
  }
  // Box, optionally rounded. The corner term keeps the roundness a true corner
  // radius rather than a second circle.
  const qx = Mathf.abs(u) - size;
  const qy = Mathf.abs(v) - size;
  const rr = round * size;
  if (rr <= <f32>0.0001) {
    return Mathf.max(qx, qy);
  }
  const ox = Mathf.max(qx + rr, <f32>0.0);
  const oy = Mathf.max(qy + rr, <f32>0.0);
  return Mathf.sqrt(ox * ox + oy * oy) - rr + Mathf.min(Mathf.max(qx, qy), <f32>0.0);
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const view = <i32>fp(params, 0);
  const satS = fp(params, 1) * <f32>0.01;
  const posS = clamp01(fp(params, 2) * <f32>0.01);
  const rngS = clamp01(fp(params, 3) * <f32>0.01);
  const satM = fp(params, 4) * <f32>0.01;
  const posM = clamp01(fp(params, 5) * <f32>0.01);
  const rngM = clamp01(fp(params, 6) * <f32>0.01);
  const satH = fp(params, 7) * <f32>0.01;
  const posH = clamp01(fp(params, 8) * <f32>0.01);
  const rngH = clamp01(fp(params, 9) * <f32>0.01);

  const shape = <i32>fp(params, 10);
  const shOpacity = clamp01(fp(params, 11) * <f32>0.01);
  const shInvert = fp(params, 12) >= <f32>0.5;
  // Points arrive in pixels; the chooser maths works in 0..1 frame space.
  const shCx = fp(params, 13) / <f32>w;
  const shCy = fp(params, 14) / <f32>h;
  const shSize = fp(params, 15) * <f32>0.01 * <f32>0.5;
  const shAspect = Mathf.max(fp(params, 16) * <f32>0.01, <f32>0.1);
  const shRound = clamp01(fp(params, 17) * <f32>0.01);
  const shFeather = fp(params, 18) * <f32>0.01 * <f32>0.5;
  const shRot = fp(params, 19) * <f32>(3.141592653589793 / 180.0);

  const gradType = <i32>fp(params, 20);
  const gradDir = <i32>fp(params, 21);
  const grCx = fp(params, 22) / <f32>w;
  const grCy = fp(params, 23) / <f32>h;
  const grInvert = fp(params, 24) >= <f32>0.5;

  const matteCh = <i32>fp(params, 25);
  const matteInv = fp(params, 26) >= <f32>0.5;
  const matteBlack = clamp01(fp(params, 27) * <f32>0.01);
  const matteWhite = clamp01(fp(params, 28) * <f32>0.01);
  const matteSoft = fp(params, 29) * <f32>0.01;
  const preSmooth = fp(params, 30) * <f32>0.01 * <f32>24.0 * sc;
  const mixOrig = clamp01(fp(params, 31) * <f32>0.01);

  const src = bufp(0, n);
  const lum = bufp(1, w * h);
  const lumT = bufp(4, w * h);
  copyN(src, p, n);

  // Band placement reads a smoothed luma plane so a noisy edge cannot flicker
  // between two bands. A single-channel separable box is far cheaper than
  // blurring the full frame.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      store<f32>(lum + <usize>((y * w + x) * 4),
                 luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8)));
    }
  }
  const r: i32 = preSmooth > <f32>0.5 ? <i32>Mathf.round(preSmooth) : 0;
  if (r > 0) {
    const t: f32 = <f32>1.0 / <f32>(r * 2 + 1);
    for (let y = 0; y < h; y++) {
      let acc: f32 = <f32>0.0;
      for (let k = -r; k <= r; k++) {
        let xx = k; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
        acc += load<f32>(lum + <usize>((y * w + xx) * 4));
      }
      for (let x = 0; x < w; x++) {
        store<f32>(lumT + <usize>((y * w + x) * 4), acc * t);
        let xa = x - r; if (xa < 0) xa = 0;
        let xb = x + r + 1; if (xb >= w) xb = w - 1;
        acc += load<f32>(lum + <usize>((y * w + xb) * 4))
             - load<f32>(lum + <usize>((y * w + xa) * 4));
      }
    }
    for (let x = 0; x < w; x++) {
      let acc: f32 = <f32>0.0;
      for (let k = -r; k <= r; k++) {
        let yy = k; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        acc += load<f32>(lumT + <usize>((yy * w + x) * 4));
      }
      for (let y = 0; y < h; y++) {
        store<f32>(lum + <usize>((y * w + x) * 4), acc * t);
        let ya = y - r; if (ya < 0) ya = 0;
        let yb = y + r + 1; if (yb >= h) yb = h - 1;
        acc += load<f32>(lumT + <usize>((yb * w + x) * 4))
             - load<f32>(lumT + <usize>((ya * w + x) * 4));
      }
    }
  }

  const keep: f32 = <f32>1.0 - mixOrig;
  const invRange = <f32>1.0 / Mathf.max(matteWhite - matteBlack, <f32>0.0001);

  for (let y = 0; y < h; y++) {
    const fy: f32 = (<f32>y + <f32>0.5) / <f32>h;
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const fx: f32 = (<f32>x + <f32>0.5) / <f32>w;
      const ar = load<f32>(src + u), ag = load<f32>(src + u + 4), ab = load<f32>(src + u + 8);
      // Band placement reads the smoothed frame so a noisy edge cannot flicker
      // between two bands.
      const l = load<f32>(lum + <usize>((y * w + x) * 4));

      // Band weights. Each band is a tent centred on its position; the tent is
      // then normalised so a pixel never counts in more than one band by more
      // than one unit total.
      const halfS: f32 = Mathf.max(rngS * <f32>0.5, <f32>0.02);
      const halfM: f32 = Mathf.max(rngM * <f32>0.5, <f32>0.02);
      const halfH: f32 = Mathf.max(rngH * <f32>0.5, <f32>0.02);
      let wS: f32 = <f32>1.0 - Mathf.abs(l - posS) / halfS;
      let wM: f32 = <f32>1.0 - Mathf.abs(l - posM) / halfM;
      let wH: f32 = <f32>1.0 - Mathf.abs(l - posH) / halfH;
      if (wS < <f32>0.0) wS = <f32>0.0;
      if (wM < <f32>0.0) wM = <f32>0.0;
      if (wH < <f32>0.0) wH = <f32>0.0;
      const wsum: f32 = wS + wM + wH;
      if (wsum > <f32>1.0) {
        const iv: f32 = <f32>1.0 / wsum;
        wS *= iv; wM *= iv; wH *= iv;
      }
      const satAmt: f32 = wS * satS + wM * satM + wH * satH;

      // Chooser mask.
      let m: f32 = <f32>1.0;
      if (shape != 0) {
        const d = shapeDist(fx, fy, shCx, shCy, shSize, shAspect, shRound, shRot, shape);
        let inner: f32 = <f32>1.0;
        if (shFeather > <f32>0.0001) {
          inner = clamp01(-d / shFeather);
        } else {
          inner = d <= <f32>0.0 ? <f32>1.0 : <f32>0.0;
        }
        if (shInvert) inner = <f32>1.0 - inner;
        m *= <f32>1.0 + (inner * shOpacity - <f32>1.0);
        if (m < <f32>0.0) m = <f32>0.0;
      }
      if (gradType != 0) {
        let g: f32 = <f32>0.0;
        if (gradType == 1) {
          const dx = fx - grCx, dy = fy - grCy;
          g = clamp01(<f32>1.0 - Mathf.sqrt(dx * dx + dy * dy) * <f32>2.0);
        } else if (gradType == 2) {
          if (gradDir == 0) g = <f32>1.0 - fy;
          else if (gradDir == 1) g = fy;
          else if (gradDir == 2) g = <f32>1.0 - fx;
          else g = fx;
        } else {
          // Strip: a banded radial falloff, useful behind text.
          const dx = fx - grCx, dy = fy - grCy;
          const r = Mathf.sqrt(dx * dx + dy * dy);
          g = clamp01(<f32>1.0 - Mathf.abs(Mathf.sin(r * <f32>6.283185307)) * <f32>0.8);
        }
        if (grInvert) g = <f32>1.0 - g;
        m *= g;
      }
      if (matteCh != 0) {
        let v: f32 = l;
        if (matteCh == 2) v = ar;
        else if (matteCh == 3) v = ag;
        else if (matteCh == 4) v = ab;
        else if (matteCh == 5) v = load<f32>(src + u + 12);
        let t: f32 = clamp01((v - matteBlack) * invRange);
        if (matteInv) t = <f32>1.0 - t;
        // Softness widens a linear ramp around the midpoint.
        if (matteSoft > <f32>0.0001) {
          t = clamp01((t - <f32>0.5) / Mathf.max(matteSoft, <f32>0.0001) + <f32>0.5);
        }
        m *= t;
      }

      // Diagnostic views show the band itself as a greyscale field.
      if (view != 0) {
        let v2: f32 = m;
        if (view == 1) v2 = wS;
        else if (view == 2) v2 = wM;
        else if (view == 3) v2 = wH;
        store<f32>(p + u, v2);
        store<f32>(p + u + 4, v2);
        store<f32>(p + u + 8, v2);
        store<f32>(p + u + 12, <f32>1.0);
        continue;
      }

      // Saturation move. Positive multiplies distance from luma, negative pulls
      // the pixel toward its own luma; both stay inside a factor of zero so a
      // full -100 is true monochrome.
      const s = <f32>1.0 + satAmt * m;
      let nr = l + (ar - l) * s;
      let ng = l + (ag - l) * s;
      let nb = l + (ab - l) * s;
      const a0 = load<f32>(src + u + 12);
      store<f32>(p + u, ar + (nr - ar) * keep);
      store<f32>(p + u + 4, ag + (ng - ag) * keep);
      store<f32>(p + u + 8, ab + (nb - ab) * keep);
      store<f32>(p + u + 12, a0);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
