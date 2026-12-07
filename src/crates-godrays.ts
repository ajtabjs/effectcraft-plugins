import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, screen, blur4
} from "./core";

// Crate's Godrays. A thresholded copy of the input is smeared either radially
// toward the centre (Zoom) or around it (Spin), and the smear is screened back
// over the original. The threshold pass is what keeps the shafts tied to the
// bright parts of the frame instead of fogging the whole thing.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.crates-godrays","name":"Crate's Godrays","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Thresholded light shafts smeared radially (Zoom) or rotationally (Spin) from a point, with decay, chromatic aberration, noise and screen/add compositing.","params":[
{"id":"mode","name":"Mode","type":"popup","options":["Spin","Zoom"],"default":1},
{"id":"position","name":"Position","type":"point","default":[0.5,0.5]},
{"id":"threshold_mode","name":"Threshold Mode","type":"popup","options":["Luma","Chroma"],"default":0},
{"id":"threshold","name":"Threshold","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"threshold_smooth","name":"Threshold Smooth","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"length","name":"Length","type":"slider","default":400,"min":0,"max":2000,"decimals":2},
{"id":"amount","name":"Amount","type":"slider","default":200,"min":0,"max":1000,"decimals":2},
{"id":"exposure","name":"Exposure","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"decay","name":"Decay","type":"slider","default":1,"min":0,"max":4,"decimals":3},
{"id":"direction","name":"Direction","type":"popup","options":["Out","In","In & Out"],"default":0},
{"id":"chromatic_aberration","name":"Chromatic Aberration","type":"slider","default":0,"min":0,"max":200,"decimals":2},
{"id":"channels","name":"Channels","type":"popup","options":["Red & Blue","Red & Green","Green & Blue"],"default":0},
{"id":"quality","name":"Quality","type":"popup","options":["Draft","Moderate","High","Extreme","(-","Custom"],"default":2},
{"id":"samples","name":"Samples","type":"slider","default":64,"min":2,"max":256,"decimals":0},
{"id":"noise","name":"Noise","type":"slider","default":100,"min":0,"max":400,"decimals":2},
{"id":"repeat_edges","name":"Repeat Edges","type":"checkbox","default":true},
{"id":"compositing","name":"Compositing","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"input_opacity","name":"Input Opacity","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"blend_mode","name":"Blend Mode","type":"popup","options":["Screen","Add"],"default":0},
{"id":"unmult","name":"Unmult","type":"checkbox","default":true},
{"id":"view","name":"View","type":"popup","options":["Input (Processed)","Rays Solo","Final Composite"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function blend(base: f32, add: f32, mode: i32): f32 {
  return mode == 0 ? screen(base, add) : base + add;
}

// Box-filtered fetch of one channel with an optional wrap, used by the smear so
// a single long march does not alias into dotted streaks.
@inline function tap(ptr: usize, w: i32, h: i32, x: f32, y: f32, c: i32, wrap: bool): f32 {
  let xi = <i32>Mathf.floor(x), yi = <i32>Mathf.floor(y);
  if (wrap) {
    xi = xi % w; if (xi < 0) xi += w;
    yi = yi % h; if (yi < 0) yi += h;
  } else {
    if (xi < 0) xi = 0; else if (xi >= w) xi = w - 1;
    if (yi < 0) yi = 0; else if (yi >= h) yi = h - 1;
  }
  const fx: f32 = x - Mathf.floor(x), fy: f32 = y - Mathf.floor(y);
  let x1 = xi + 1, y1 = yi + 1;
  if (wrap) {
    if (x1 >= w) x1 = 0;
    if (y1 >= h) y1 = 0;
  } else {
    if (x1 >= w) x1 = w - 1;
    if (y1 >= h) y1 = h - 1;
  }
  const b = <usize>(c * 4);
  const a0 = load<f32>(ptr + <usize>(yi * w + xi) * 16 + b);
  const a1 = load<f32>(ptr + <usize>(yi * w + x1) * 16 + b);
  const a2 = load<f32>(ptr + <usize>(y1 * w + xi) * 16 + b);
  const a3 = load<f32>(ptr + <usize>(y1 * w + x1) * 16 + b);
  const t0 = a0 + (a1 - a0) * fx;
  const t1 = a2 + (a3 - a2) * fx;
  return t0 + (t1 - t0) * fy;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const spin = <i32>fp(params, 0) == 0;
  const cvx = fp(params, 1), cvy = fp(params, 1 + 1);
  const chromaMode = <i32>fp(params, 3) == 1;
  const thresh = clamp01(fp(params, 4));
  const smooth = clamp01(fp(params, 5) * <f32>0.01);
  // Length is a percentage of the half-diagonal, which is the only measure that
  // keeps the shafts the same apparent size on a square and a wide frame.
  const halfDiag: f32 = <f32>Mathf.sqrt(<f32>(w * w + h * h)) * <f32>0.5;
  const length: f32 = fp(params, 6) * <f32>0.01 * halfDiag;
  const amount: f32 = fp(params, 7) * <f32>0.01;
  const exposure: f32 = Mathf.pow(<f32>2.0, fp(params, 8));
  const decay: f32 = Mathf.max(fp(params, 9), <f32>0.0);
  const dir = <i32>fp(params, 10);
  const ca: f32 = fp(params, 11) * <f32>0.01 * sc;
  const chanSel = <i32>fp(params, 12);
  const qual = <i32>fp(params, 13);
  // Quality is a preset over the sample count; Custom reads the slider.
  let samples: i32;
  if (qual == 0) samples = 12;
  else if (qual == 1) samples = 32;
  else if (qual == 2) samples = 64;
  else if (qual == 3) samples = 160;
  else samples = <i32>clampf(Mathf.round(fp(params, 14)), <f32>2.0, <f32>256.0);
  const noise: f32 = fp(params, 15) * <f32>0.01;
  const wrap = <i32>fp(params, 16) != 0;
  const compositing = clamp01(fp(params, 17) * <f32>0.01);
  const inOpacity = clamp01(fp(params, 18) * <f32>0.01);
  const addMode = <i32>fp(params, 19) == 1;
  const unmult = <i32>fp(params, 20) != 0;
  const view = <i32>fp(params, 21);

  const src = bufp(0, n);
  copyN(src, p, n);

  // Threshold pass. Luma mode uses weighted RGB; Chroma mode uses the distance
  // from the pixel's own luma, so saturated edges light up regardless of how
  // bright they are. Smooth is a soft knee over the top of the ramp.
  const emis = bufp(1, n);
  const knee: f32 = <f32>0.001 + smooth * <f32>0.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o), g = load<f32>(src + o + 4), b = load<f32>(src + o + 8);
      let v: f32;
      if (chromaMode) {
        const l = luma709(r, g, b);
        const dr = r - l, dg = g - l, db = b - l;
        v = Mathf.sqrt(dr * dr + dg * dg + db * db) * <f32>2.0;
      } else {
        v = luma709(r, g, b);
      }
      // Soft threshold: below `thresh` nothing, above `thresh + knee` full, with
      // a smoothstep between.
      let t: f32 = (v - thresh) / knee;
      if (t < <f32>0.0) t = <f32>0.0;
      else if (t > <f32>1.0) t = <f32>1.0;
      t = t * t * (<f32>3.0 - <f32>2.0 * t);
      store<f32>(emis + o, r * t);
      store<f32>(emis + o + 4, g * t);
      store<f32>(emis + o + 8, b * t);
      store<f32>(emis + o + 12, <f32>1.0);
    }
  }

  // Softening the emission before the march is what stops the taps from landing
  // on the same few bright pixels over and over, which is what turns a long
  // smear into concentric dotted rings rather than a continuous shaft.
  const scratch = bufp(3, n);
  blur4(emis, scratch, w, h, <f32>2.0 * sc, <f32>2.0 * sc, 1);

  // Channel pairing for the aberration split: the two named channels are pushed
  // in opposite directions along the smear, the third stays put.
  let cPos: i32 = 0, cNeg: i32 = 2;
  if (chanSel == 1) { cPos = 0; cNeg = 1; }
  else if (chanSel == 2) { cPos = 1; cNeg = 2; }

  const outBuf = bufp(2, n);
  const inv: f32 = <f32>1.0 / <f32>samples;
  const cx: f32 = cvx, cy: f32 = cvy;
  // Direction: In marches toward the centre, Out away from it, In & Out takes
  // the mean of both so the light spreads either way.
  const doOut = dir != 1;
  const doIn = dir != 0;
  const dirScale: f32 = (doOut && doIn) ? <f32>0.5 : <f32>1.0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const dx: f32 = <f32>x + <f32>0.5 - cx;
      const dy: f32 = <f32>y + <f32>0.5 - cy;
      let rr: f32 = <f32>0.0, gg: f32 = <f32>0.0, bb: f32 = <f32>0.0;

      // A per-pixel phase offset for the march. The taps sit at fixed scales
      // along each ray, so every pixel on a ray samples the light at the same
      // discrete distances and the result beads into concentric dots. Offsetting
      // the whole march by a hash of the pixel decorrelates neighbours and the
      // dots turn into grain, which is what a real shaft looks like.
      let ph = <f32>((x * 2654435761) ^ (y * 40503)) * <f32>0.0000001;
      ph = ph - Mathf.floor(ph);

      // Two directions, each accumulating the same number of taps.
      const passes: i32 = (doOut ? 1 : 0) + (doIn ? 1 : 0);
      for (let pass = 0; pass < passes; pass++) {
        const outward: bool = doOut && pass == 0;
        for (let i = 0; i < samples; i++) {
          const f: f32 = (<f32>i + ph) * inv;
          // Weight: Decay controls how fast the far taps fade. Decay 1 is a flat
          // average, above 1 drops off, below 1 brightens the tail.
          const wt: f32 = decay == <f32>0.0 ? <f32>1.0 : Mathf.pow(<f32>1.0 - f, decay);
          // Jitter along the tap so the streaks break up like real shafts. The
          // offset is hashed per pixel and per tap: a periodic jitter (sin of the
          // loop index) only shifts the sampling grid, which is what produced the
          // visible rings instead of breaking them up.
          let jit: f32 = <f32>0.0;
          if (noise != <f32>0.0) {
            let hsh = <f32>((x * 73856093) ^ (y * 19349663) ^ (i * 83492791)) * <f32>0.0000001;
            hsh = hsh - Mathf.floor(hsh);
            jit = (hsh - <f32>0.5) * noise * <f32>0.01 * f;
          }
          let sx: f32, sy: f32;
          const reach: f32 = length * (f + jit);
          if (spin) {
            // Spin: rotate the sample around the centre by the reach, so the
            // smear becomes an arc rather than a line.
            const rad: f32 = Mathf.sqrt(dx * dx + dy * dy);
            const ang: f32 = Mathf.atan2(dy, dx) +
                             (outward ? reach : -reach) / Mathf.max(rad, <f32>1.0) * <f32>0.35;
            sx = cx + Mathf.cos(ang) * rad;
            sy = cy + Mathf.sin(ang) * rad;
          } else {
            // Zoom: march along the ray, scaled so the reach is a fraction of
            // the distance to the centre rather than a fixed pixel count.
            const k: f32 = (outward ? <f32>1.0 : -<f32>1.0) * reach;
            const rad: f32 = Mathf.sqrt(dx * dx + dy * dy);
            const s: f32 = rad > <f32>0.001 ? (<f32>1.0 + k / rad) : <f32>1.0;
            sx = cx + dx * s;
            sy = cy + dy * s;
          }
          const cr = tap(emis, w, h, sx, sy, 0, wrap);
          const cg = tap(emis, w, h, sx, sy, 1, wrap);
          const cb = tap(emis, w, h, sx, sy, 2, wrap);
          // Aberration offsets the two named channels along the same path.
          if (ca != <f32>0.0) {
            const off: f32 = ca * f;
            const ax: f32 = cx + (sx - cx) * (<f32>1.0 + off * <f32>0.02);
            const ay: f32 = cy + (sy - cy) * (<f32>1.0 + off * <f32>0.02);
            // Cheap splat: only the paired channels get shifted taps.
            const bsx: f32 = cx + (sx - cx) * (<f32>1.0 - off * <f32>0.02);
            const bsy: f32 = cy + (sy - cy) * (<f32>1.0 - off * <f32>0.02);
            if (cPos == 0) rr += tap(emis, w, h, ax, ay, 0, wrap) * wt;
            else if (cPos == 1) gg += tap(emis, w, h, ax, ay, 1, wrap) * wt;
            else bb += tap(emis, w, h, ax, ay, 2, wrap) * wt;
            if (cNeg == 0) rr += tap(emis, w, h, bsx, bsy, 0, wrap) * wt;
            else if (cNeg == 1) gg += tap(emis, w, h, bsx, bsy, 1, wrap) * wt;
            else bb += tap(emis, w, h, bsx, bsy, 2, wrap) * wt;
          } else {
            rr += cr * wt; gg += cg * wt; bb += cb * wt;
          }
        }
      }
      // A long march over a small light averages almost nothing, so the mean is
      // lifted by a fixed gain. Without it the default Amount of 200% produces a
      // barely visible haze: the slider is calibrated for the gain present.
      const k2: f32 = inv * dirScale * amount * exposure * <f32>5.0;
      store<f32>(outBuf + o, rr * k2);
      store<f32>(outBuf + o + 4, gg * k2);
      store<f32>(outBuf + o + 8, bb * k2);
      store<f32>(outBuf + o + 12, <f32>1.0);
    }
  }

  if (view == 1) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        store<f32>(p + o, clamp01(load<f32>(outBuf + o)));
        store<f32>(p + o + 4, clamp01(load<f32>(outBuf + o + 4)));
        store<f32>(p + o + 8, clamp01(load<f32>(outBuf + o + 8)));
        store<f32>(p + o + 12, <f32>1.0);
      }
    }
    return 0;
  }

  // Composite: the rays are screened (or added) over the input at Input Opacity,
  // then blended into the frame by Compositing. Unmult divides the rays by the
  // input's alpha so tracing a premultiplied frame does not darken the shafts.
  const keepIn: f32 = (view == 0 ? <f32>0.0 : <f32>1.0) * inOpacity;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const ir = load<f32>(src + o), ig = load<f32>(src + o + 4), ib = load<f32>(src + o + 8);
      const ia = load<f32>(src + o + 12);
      let rr = load<f32>(outBuf + o);
      let rg = load<f32>(outBuf + o + 4);
      let rb = load<f32>(outBuf + o + 8);
      if (unmult && ia > <f32>0.001 && ia < <f32>0.999) {
        const k: f32 = <f32>1.0 / ia;
        rr *= k; rg *= k; rb *= k;
      }
      const br = ir * keepIn, bg = ig * keepIn, bb = ib * keepIn;
      const or0 = blend(br, rr, addMode ? 1 : 0);
      const og0 = blend(bg, rg, addMode ? 1 : 0);
      const ob0 = blend(bb, rb, addMode ? 1 : 0);
      store<f32>(p + o, ir + (clamp01(or0) - ir) * compositing);
      store<f32>(p + o + 4, ig + (clamp01(og0) - ig) * compositing);
      store<f32>(p + o + 8, ib + (clamp01(ob0) - ib) * compositing);
      store<f32>(p + o + 12, ia);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
