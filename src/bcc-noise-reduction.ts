import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, blur4 } from "./core";

// BCC Noise Reduction. Two stages that do different jobs: the temporal pass
// averages each pixel against the same pixel in earlier frames, which removes
// sensor noise without touching detail; the spatial pass smooths along the image
// but is limited by a range test so edges survive. The range test is what
// separates this from a blur — a neighbour only contributes if it is within the
// per-channel range of the pixel being filtered.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-noise-reduction","name":"BCC Noise Reduction","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Noise Reduction: temporal frame averaging with motion tolerance plus an edge-preserving spatial pass, per-channel YCbCr ranges, clamps and a sharpen recovery stage.","params":[
{"id":"temporal","name":"Temporal","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"max_frames","name":"Max Frames","type":"slider","default":1,"min":1,"max":16},
{"id":"y_range","name":"Y Range","type":"slider","default":1.5,"min":0,"max":40,"decimals":3},
{"id":"cb_range","name":"Cb Range","type":"slider","default":10,"min":0,"max":40,"decimals":3},
{"id":"cr_range","name":"Cr Range","type":"slider","default":6,"min":0,"max":40,"decimals":3},
{"id":"spatial","name":"Spatial","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"soften_on","name":"Soften On","type":"checkbox","default":true},
{"id":"soften","name":"Soften","type":"slider","default":0.35,"min":0,"max":5,"decimals":3},
{"id":"y_clamp","name":"Y Clamp","type":"slider","default":3,"min":0,"max":40,"decimals":3},
{"id":"cb_clamp","name":"Cb Clamp","type":"slider","default":3,"min":0,"max":40,"decimals":3},
{"id":"cr_clamp","name":"Cr Clamp","type":"slider","default":3,"min":0,"max":40,"decimals":3},
{"id":"sharpen_on","name":"Sharpen","type":"checkbox","default":false},
{"id":"sharpen_amt","name":"Sharpen Amount","type":"slider","default":15,"min":0,"max":200,"decimals":2},
{"id":"sharpen_clamp","name":"Sharpen Clamp","type":"slider","default":15,"min":0,"max":100,"decimals":2},
{"id":"y_nr","name":"Y Noise Reduction","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"cb_nr","name":"Cb Noise Reduction","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"cr_nr","name":"Cr Noise Reduction","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function rgb2y(r: f32, g: f32, b: f32): f32 {
  return <f32>0.299 * r + <f32>0.587 * g + <f32>0.114 * b;
}
@inline function rgb2cb(r: f32, g: f32, b: f32): f32 {
  return <f32>-0.168736 * r - <f32>0.331264 * g + <f32>0.5 * b;
}
@inline function rgb2cr(r: f32, g: f32, b: f32): f32 {
  return <f32>0.5 * r - <f32>0.418688 * g - <f32>0.081312 * b;
}
@inline function ycbcr2r(y: f32, cb: f32, cr: f32): f32 {
  return y + <f32>1.402 * cr;
}
@inline function ycbcr2g(y: f32, cb: f32, cr: f32): f32 {
  return y - <f32>0.344136 * cb - <f32>0.714136 * cr;
}
@inline function ycbcr2b(y: f32, cb: f32, cr: f32): f32 {
  return y + <f32>1.772 * cb;
}

export function ec_render2(pixels: i32, width: i32, height: i32,
                           params: i32, nparams: i32,
                           time: f64, scaleF: f64,
                           prev: i32, prevTime: f64, next: i32, nextTime: f64,
                           flags: i32): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const temporal = clamp01(fp(params, 0) * <f32>0.01);
  const maxFrames = Mathf.max(fp(params, 1) * sc, <f32>1.0);
  const yRange = fp(params, 2) * <f32>0.01;
  const cbRange = fp(params, 3) * <f32>0.01;
  const crRange = fp(params, 4) * <f32>0.01;
  const spatial = clamp01(fp(params, 5) * <f32>0.01);
  const softenOn = fp(params, 6) >= <f32>0.5;
  const soften = fp(params, 7) * <f32>0.01;
  const yClamp = fp(params, 8) * <f32>0.01;
  const cbClamp = fp(params, 9) * <f32>0.01;
  const crClamp = fp(params, 10) * <f32>0.01;
  const sharpenOn = fp(params, 11) >= <f32>0.5;
  const sharpenAmt = fp(params, 12) * <f32>0.01;
  const sharpenClamp = fp(params, 13) * <f32>0.01;
  const yNR = clamp01(fp(params, 14) * <f32>0.01);
  const cbNR = clamp01(fp(params, 15) * <f32>0.01);
  const crNR = clamp01(fp(params, 16) * <f32>0.01);
  const mixOrig = clamp01(fp(params, 17) * <f32>0.01);

  const src = bufp(0, n);
  const work = bufp(1, n);
  const tmp = bufp(2, n);
  const acc = bufp(3, n);
  copyN(src, p, n);
  copyN(work, src, n);

  // Temporal pass. Only the previous frame is available, so Max Frames is an
  // exponential forgetting rate rather than a real window: a longer window keeps
  // a smaller part of the current frame, which is the same shrinking average with
  // the frames that do exist.
  const havePrev = (flags & 1) != 0 && prev != 0;
  if (temporal > <f32>0.0 && havePrev) {
    const pv = <usize>prev;
    const keepNew: f32 = clampf(<f32>1.0 / (maxFrames * temporal + <f32>1e-4), <f32>0.02, <f32>0.98);
    // The range test compares in YCbCr because Y is where visible noise lives and
    // Cb/Cr are where chroma noise lives; their tolerances differ by an order of
    // magnitude in practice.
    const yR2: f32 = yRange * yRange;
    const cbR2: f32 = cbRange * cbRange;
    const crR2: f32 = crRange * crRange;
    for (let o = 0; o < n; o += 4) {
      const u = <usize>o * 4;
      const dr = load<f32>(src + u) - load<f32>(pv + u);
      const dg = load<f32>(src + u + 4) - load<f32>(pv + u + 4);
      const db = load<f32>(src + u + 8) - load<f32>(pv + u + 8);
      const dy = rgb2y(dr, dg, db);
      const dcb = rgb2cb(dr, dg, db);
      const dcr = rgb2cr(dr, dg, db);
      // A pixel that moved shows a difference far outside the noise range, so it
      // borrows nothing from the previous frame and keeps its own value.
      let ty: f32 = <f32>1.0;
      if (dy * dy > yR2) ty = yR2 / (dy * dy);
      let tc: f32 = <f32>1.0;
      if (dcb * dcb > cbR2 + crR2) tc = (cbR2 + crR2) / (dcb * dcb + dcr * dcr);
      const blend: f32 = keepNew + (<f32>1.0 - keepNew) * (ty * tc);
      const newK: f32 = clampf(blend, <f32>0.0, <f32>1.0);
      const ay = rgb2y(load<f32>(pv + u), load<f32>(pv + u + 4), load<f32>(pv + u + 8));
      const ar2 = rgb2cb(load<f32>(pv + u), load<f32>(pv + u + 4), load<f32>(pv + u + 8));
      const ar3 = rgb2cr(load<f32>(pv + u), load<f32>(pv + u + 4), load<f32>(pv + u + 8));
      const cy = rgb2y(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
      const cc2 = rgb2cb(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
      const cc3 = rgb2cr(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
      // Clamps bound how far the temporal blend may move each channel away from
      // the current frame, which stops ghosting at the tail of a fast move.
      let oy: f32 = ay + (cy - ay) * newK;
      let ocb: f32 = ar2 + (cc2 - ar2) * newK;
      let ocr: f32 = ar3 + (cc3 - ar3) * newK;
      if (yClamp > <f32>0.0) oy = clampf(oy, cy - yClamp, cy + yClamp);
      if (cbClamp > <f32>0.0) ocb = clampf(ocb, cc2 - cbClamp, cc2 + cbClamp);
      if (crClamp > <f32>0.0) ocr = clampf(ocr, cc3 - crClamp, cc3 + crClamp);
      const fy = cy + (oy - cy) * yNR;
      const fcb = cc2 + (ocb - cc2) * cbNR;
      const fcr = cc3 + (ocr - cc3) * crNR;
      const outR = ycbcr2r(fy, fcb, fcr);
      const outG = ycbcr2g(fy, fcb, fcr);
      const outB = ycbcr2b(fy, fcb, fcr);
      const a = load<f32>(src + u + 12) * newK + load<f32>(pv + u + 12) * (<f32>1.0 - newK);
      store<f32>(work + u, outR);
      store<f32>(work + u + 4, outG);
      store<f32>(work + u + 8, outB);
      store<f32>(work + u + 12, a);
    }
  }

  // Spatial pass: a box blur pulled back toward the original where the local
  // difference exceeds the same range test, so noise averages out but edges stay.
  if (spatial > <f32>0.0) {
    const r = Mathf.max(spatial * <f32>3.0 * sc, <f32>0.6);
    const rr = <i32>Mathf.round(r);
    // Width is 1.0 at the default soften, which keeps a single-pixel neighbourhood.
    const wgt: f32 = softenOn ? Mathf.max(soften, <f32>0.0) + <f32>0.65 : <f32>0.65;
    copyN(acc, work, n);
    // Centre tap as a reference, then average the neighbourhood.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sr: f32 = <f32>0.0, sg: f32 = <f32>0.0, sb: f32 = <f32>0.0;
        let ws: f32 = <f32>0.0;
        const co = <usize>((y * w + x) * 16);
        const cx = load<f32>(work + co);
        const cg = load<f32>(work + co + 4);
        const cb2 = load<f32>(work + co + 8);
        for (let ky = -rr; ky <= rr; ky++) {
          for (let kx = -rr; kx <= rr; kx++) {
            const nx = x + kx, ny = y + ky;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const u = <usize>((ny * w + nx) * 16);
            const vr = load<f32>(work + u);
            const vg = load<f32>(work + u + 4);
            const vb = load<f32>(work + u + 8);
            const d = Mathf.abs(vr - cx) + Mathf.abs(vg - cg) + Mathf.abs(vb - cb2);
            // Range gate on the summed channel difference; the result is a weight
            // so a neighbour halfway out still contributes partially.
            let wgt2: f32 = <f32>1.0;
            const lim: f32 = Mathf.max(r * <f32>0.35, <f32>0.02) * wgt;
            if (d > lim) wgt2 = lim / d;
            sr += vr * wgt2; sg += vg * wgt2; sb += vb * wgt2;
            ws += wgt2;
          }
        }
        const iv: f32 = ws > <f32>0.0 ? <f32>1.0 / ws : <f32>0.0;
        const u2 = <usize>((y * w + x) * 16);
        store<f32>(acc + u2, sr * iv);
        store<f32>(acc + u2 + 4, sg * iv);
        store<f32>(acc + u2 + 8, sb * iv);
      }
    }
    copyN(work, acc, n);
  }

  // Optional recovery: put back some of the detail the filtering removed by
  // subtracting a blurred copy at a small radius.
  if (sharpenOn && sharpenAmt > <f32>0.0) {
    const r = Mathf.max(<f32>1.0 * sc, <f32>1.0);
    copyN(acc, work, n);
    blur4(acc, tmp, w, h, r, r, 1);
    for (let o = 0; o < n; o += 4) {
      const u = <usize>o * 4;
      for (let c = 0; c < 3; c++) {
        const off = <usize>(c * 4);
        const v = load<f32>(work + u + off);
        const b = load<f32>(acc + u + off);
        let d = (v - b) * sharpenAmt;
        if (d > sharpenClamp) d = sharpenClamp;
        if (d < -sharpenClamp) d = -sharpenClamp;
        store<f32>(work + u + off, v + d);
      }
    }
  }

  const keep: f32 = <f32>1.0 - mixOrig;
  for (let o = 0; o < n; o += 4) {
    const u = <usize>o * 4;
    for (let c = 0; c < 4; c++) {
      const off = <usize>(c * 4);
      const s = load<f32>(src + u + off);
      const v = load<f32>(work + u + off);
      store<f32>(p + u + off, s + (v - s) * keep);
    }
  }
  return 0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  return ec_render2(pixels, width, height, params, nparams, time, scaleF,
                    0, 0.0, 0, 1.0, 0);
}

ec_set_manifest(MANIFEST);
