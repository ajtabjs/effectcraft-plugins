import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, fbm2, screen
} from "./core";

// BCC Rays Textured. Volumetric light shafts whose density is broken up by a
// moving noise field, so the rays read as smoke-lit rather than a clean radial
// blur. The shafts are built by accumulating a blur-and-shift chain toward the
// light (the classic radial accumulation), which is what keeps them smooth:
// a single long march of point samples aliases into dotted streaks, while each
// accumulate step is a filtered lookup and stays continuous.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-rays-textured","name":"BCC Rays Textured","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Volumetric light shafts with a flowing noise texture that breaks up the ray density, multi-stop colouring and hold-out around the light.","params":[
{"id":"texture_mode","name":"Texture Mode","type":"popup","options":["On","View Texture","Off"],"default":0},
{"id":"texture_amount","name":"Texture Amount","type":"slider","default":69,"min":0,"max":100,"decimals":2},
{"id":"texture_scale","name":"Texture Scale","type":"slider","default":13,"min":0.1,"max":100,"decimals":2},
{"id":"texture_bias","name":"Texture Bias","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"texture_flow_rate","name":"Texture Flow Rate","type":"slider","default":35,"min":-200,"max":200,"decimals":2},
{"id":"texture_flow_dir","name":"Texture Flow Direction","type":"angle","default":90},
{"id":"texture_morph_rate","name":"Texture Morph Rate","type":"slider","default":25,"min":-200,"max":200,"decimals":2},
{"id":"light_source","name":"Light Source","type":"point","default":[0.5,0.5]},
{"id":"intensity","name":"Intensity","type":"slider","default":76,"min":0,"max":400,"decimals":2},
{"id":"ray_length","name":"Ray Length","type":"slider","default":57,"min":0,"max":100,"decimals":2},
{"id":"ray_style","name":"Ray Style","type":"popup","options":["Detailed","Fat"],"default":0},
{"id":"extend_rays","name":"Extend Rays","type":"slider","default":15,"min":-100,"max":100,"decimals":2},
{"id":"holdout_radius","name":"Holdout Radius","type":"slider","default":1,"min":0,"max":100,"decimals":2},
{"id":"color","name":"Color","type":"color","default":[1,0.75,0.4,1]},
{"id":"colorize","name":"Colorize","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"color_stops","name":"Colour Stops","type":"slider","default":1,"min":1,"max":3},
{"id":"color_2","name":"Color 2","type":"color","default":[1,0.55,0.15,1]},
{"id":"color_3","name":"Color 3","type":"color","default":[1,0.95,0.75,1]},
{"id":"threshold","name":"Threshold","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"black_point","name":"Black Point","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"white_point","name":"White Point","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"samples","name":"Samples","type":"slider","default":48,"min":4,"max":128},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Screen","Add","Normal","Lighten"],"default":0},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function blendTo(base: f32, add: f32, mode: i32): f32 {
  if (mode == 0) return screen(base, add);
  if (mode == 1) return base + add;
  if (mode == 2) return add;
  return add > base ? add : base;
}

// Bilinear fetch from a single-channel plane, clamped to the edge.
@inline function samplePlane(pl: usize, w: i32, h: i32, x: f32, y: f32): f32 {
  let cx: f32 = x - 0.5, cy: f32 = y - 0.5;
  if (cx < 0.0) cx = 0.0; else if (cx > <f32>(w - 1)) cx = <f32>(w - 1);
  if (cy < 0.0) cy = 0.0; else if (cy > <f32>(h - 1)) cy = <f32>(h - 1);
  const x0 = <i32>cx, y0 = <i32>cy;
  let x1 = x0 + 1; if (x1 >= w) x1 = w - 1;
  let y1 = y0 + 1; if (y1 >= h) y1 = h - 1;
  const fx: f32 = cx - <f32>x0, fy: f32 = cy - <f32>y0;
  // Single-channel planes hold one f32 per element, so the index is scaled by
  // four to get a byte offset.
  const a = load<f32>(pl + <usize>((y0 * w + x0) * 4));
  const b = load<f32>(pl + <usize>((y0 * w + x1) * 4));
  const c = load<f32>(pl + <usize>((y1 * w + x0) * 4));
  const d = load<f32>(pl + <usize>((y1 * w + x1) * 4));
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

// Separable box blur of a single-channel plane, ping-ponging through `tmp`.
function boxPlane(pl: usize, tmp: usize, w: i32, h: i32, r: i32, passes: i32): void {
  if (r <= 0) return;
  const t: f32 = <f32>1.0 / <f32>(r * 2 + 1);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const row = <usize>(y * w * 4);
      let acc: f32 = <f32>0.0;
      for (let k = -r; k <= r; k++) {
        let xx = k; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
        acc += load<f32>(pl + row + <usize>(xx * 4));
      }
      for (let x = 0; x < w; x++) {
        store<f32>(tmp + row + <usize>(x * 4), acc * t);
        let xa = x - r; if (xa < 0) xa = 0;
        let xb = x + r + 1; if (xb >= w) xb = w - 1;
        acc += load<f32>(pl + row + <usize>(xb * 4)) - load<f32>(pl + row + <usize>(xa * 4));
      }
    }
    for (let x = 0; x < w; x++) {
      let acc: f32 = <f32>0.0;
      for (let k = -r; k <= r; k++) {
        let yy = k; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        acc += load<f32>(tmp + <usize>((yy * w + x) * 4));
      }
      for (let y = 0; y < h; y++) {
        store<f32>(pl + <usize>((y * w + x) * 4), acc * t);
        let ya = y - r; if (ya < 0) ya = 0;
        let yb = y + r + 1; if (yb >= h) yb = h - 1;
        acc += load<f32>(tmp + <usize>((yb * w + x) * 4)) - load<f32>(tmp + <usize>((ya * w + x) * 4));
      }
    }
  }
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;
  const tf: f32 = <f32>time;

  const texMode = <i32>fp(params, 0);
  const texAmt = clamp01(fp(params, 1) * <f32>0.01);
  const texScale = Mathf.max(fp(params, 2), <f32>0.1);
  const texBias = fp(params, 3) * <f32>0.01;
  const flowRate = fp(params, 4) * <f32>0.01;
  const flowDir = fp(params, 5) * <f32>(3.141592653589793 / 180.0);
  const morphRate = fp(params, 6) * <f32>0.01;
  const lx = fp(params, 7);
  const ly = fp(params, 7 + 1);
  const intensity = Mathf.max(fp(params, 9) * <f32>0.01, <f32>0.0);
  const rayLen = clamp01(fp(params, 10) * <f32>0.01);
  const fat = <i32>fp(params, 11) == 1;
  const extend = fp(params, 12) * <f32>0.01;
  const holdout = fp(params, 13) * <f32>0.01 * <f32>(w < h ? w : h) * <f32>0.5;
  const colorize = clamp01(fp(params, 18) * <f32>0.01);
  const stopCount = <i32>clampf(Mathf.round(fp(params, 19)), <f32>1.0, <f32>3.0);
  const thresh = clamp01(fp(params, 28) * <f32>0.01);
  const blackPt = clamp01(fp(params, 29) * <f32>0.01);
  const whitePt = Mathf.max(clamp01(fp(params, 30) * <f32>0.01), blackPt + <f32>0.01);
  const steps = <i32>clampf(Mathf.round(fp(params, 31)), <f32>4.0, <f32>128.0);
  const applyMode = <i32>fp(params, 32);
  const mixOrig = clamp01(fp(params, 33) * <f32>0.01);

  const c1r = fp(params, 14), c1g = fp(params, 14 + 1), c1b = fp(params, 14 + 2);
  const c2 = 20;
  const c3 = 24;

  const src = bufp(0, n);
  const rays = bufp(1, n);
  copyN(src, p, n);

  // Rays are accumulated at half resolution: the chain is a repeated filtered
  // lookup, so the shafts survive the downscale and the cost drops fourfold.
  let ww = w >> 1; if (ww < 8) ww = w;
  let hh = h >> 1; if (hh < 8) hh = h;
  const halfSc: f32 = <f32>1.0 / sc;
  const nw = <f32>w / <f32>ww, nh = <f32>h / <f32>hh;
  const wwn = ww * hh;

  const emis = bufp(2, wwn);
  const acq = bufp(3, wwn);
  const tmp = bufp(4, wwn);
  const cur = bufp(5, wwn);

  // Emission: luma above the black/white ramp, cut at threshold. Sampling the
  // source box-filtered keeps a thin highlight from flickering as the chain
  // shifts it.
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      let sr: f32 = <f32>0.0;
      const x0 = <i32>(<f32>x * nw), y0 = <i32>(<f32>y * nh);
      let x1 = <i32>(<f32>(x + 1) * nw); if (x1 <= x0) x1 = x0 + 1;
      let y1 = <i32>(<f32>(y + 1) * nh); if (y1 <= y0) y1 = y0 + 1;
      let cnt: i32 = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        for (let xx = x0; xx < x1 && xx < w; xx++) {
          const u = <usize>((yy * w + xx) * 16);
          sr += luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
          cnt++;
        }
      }
      const l: f32 = cnt > 0 ? sr / <f32>cnt : <f32>0.0;
      let v: f32 = (l - blackPt) / (whitePt - blackPt);
      if (v < <f32>0.0) v = <f32>0.0;
      if (v > <f32>1.0) v = <f32>1.0;
      if (v <= thresh) v = <f32>0.0;
      else v = (v - thresh) / Mathf.max(<f32>1.0 - thresh, <f32>0.02);
      store<f32>(emis + <usize>((y * ww + x) * 4), v);
    }
  }
  // "Fat" seeds a wider source, which is what the BCC look presets reach for.
  boxPlane(emis, tmp, ww, hh, <i32>Mathf.round((fat ? <f32>4.0 : <f32>1.5) * sc), 2);

  // Radial accumulation toward the light. Each step pulls the running copy
  // toward the light centre and adds it in with decay; the result is normalised
  // by the sum of the weights so Intensity means what it says.
  const cxh: f32 = lx * <f32>ww / <f32>w;
  const cyh: f32 = ly * <f32>hh / <f32>h;
  // Ray Length is how far along the path toward the light the chain reaches,
  // expressed as a fraction of the distance from the pixel to the light.
  let reach: f32 = rayLen * (<f32>1.0 - extend * <f32>0.5);
  reach = clamp01(reach);
  if (reach < <f32>0.02) reach = <f32>0.02;
  // Uniform weights. A decay per step would bury the samples nearest the light,
  // and those are the only ones that carry any emission — the shaft would be
  // invisible for every pixel not sitting on the source. With flat weights the
  // shaft brightness is just the fraction of the march that crossed something
  // bright, which is exactly the shape of a shaft and scales smoothly with Ray
  // Length and Intensity.
  // A pixel far from the light only crosses the source for a small fraction of
  // its march, so the mean emission along the ray is small by construction —
  // that falloff is the shaft. The gain restores the range the Intensity slider
  // is calibrated over.
  const invSum: f32 = <f32>2.5 / <f32>steps;

  copyN(acq, emis, wwn);
  for (let i = 1; i < steps; i++) {
    // Each step samples the emission at a fixed fraction of the way to the
    // light, rather than shifting the previous copy. A compounding shift only
    // ever reaches 1-(1-1/n)^n of the distance, about 0.63, which caps the
    // shaft length no matter what Ray Length says.
    const tFrac: f32 = (reach * <f32>i) / <f32>(steps - 1);
    for (let y = 0; y < hh; y++) {
      const ty: f32 = <f32>y + (cyh - <f32>y) * tFrac;
      for (let x = 0; x < ww; x++) {
        const tx: f32 = <f32>x + (cxh - <f32>x) * tFrac;
        store<f32>(tmp + <usize>((y * ww + x) * 4), samplePlane(emis, ww, hh, tx, ty));
      }
    }
    for (let k = 0; k < wwn; k++) {
      const kb = <usize>(k * 4);
      store<f32>(acq + kb, load<f32>(acq + kb) + load<f32>(tmp + kb));
    }
  }

  // Texture: flow along a direction plus a slow morph, so the mask crawls and
  // the shafts breathe. It is evaluated in frame space at full resolution later,
  // but the mask here is what modulates the shaft density.
  const flowC = Mathf.cos(flowDir), flowS = Mathf.sin(flowDir);
  // Texture Scale is cycles across the short side: cooking it in pixel units
  // turns the field into per-pixel speckle, which reads as noise, not texture.
  const texStep: f32 = texScale / <f32>(w < h ? w : h);
  const drift = flowRate * tf;
  const morphT = tf * morphRate * <f32>0.35;

  // Colour ramp along the accumulated distance. The chain's own weight profile
  // is the distance proxy: pixels near the light have more high-weight samples.
  const maxR: f32 = Mathf.max(<f32>w, <f32>h) * <f32>0.5;

  for (let y = 0; y < h; y++) {
    const sy: f32 = <f32>y / nh;
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const sx: f32 = <f32>x / nw;
      const dx: f32 = <f32>x + <f32>0.5 - lx;
      const dy: f32 = <f32>y + <f32>0.5 - ly;
      const pxr: f32 = Mathf.sqrt(dx * dx + dy * dy);
      if (holdout > <f32>0.0 && pxr < holdout) {
        store<f32>(rays + u, <f32>0.0);
        store<f32>(rays + u + 4, <f32>0.0);
        store<f32>(rays + u + 8, <f32>0.0);
        store<f32>(rays + u + 12, <f32>1.0);
        continue;
      }
      let base: f32 = samplePlane(acq, ww, hh, sx, sy);
      // The accumulation is normalised here rather than per-sample, since the
      // weights are the same for every pixel.
      base *= invSum;

      let m: f32 = <f32>1.0;
      if (texMode != 2 && texAmt > <f32>0.0) {
        // The texture lives in polar space around the light: a noise sample that
        // varies with the angle turns into wedges radiating outward, which is
        // what reads as shafts. Sampling in screen space just gives a mottled
        // halo. The angle is fed in as cos/sin so the field is continuous across
        // the wrap and there is no seam behind the light.
        const ang: f32 = Mathf.atan2(dy, dx);
        const rr: f32 = pxr * texStep;
        const ac: f32 = Mathf.cos(ang) * texScale * <f32>0.5;
        const as_: f32 = Mathf.sin(ang) * texScale * <f32>0.5;
        const tu: f32 = ac + rr * flowC + drift;
        const tv: f32 = as_ + rr * flowS + morphT;
        m = <f32>1.0 - texAmt + texAmt * clamp01(fbm2(tu, tv, 4, <f32>0.37) + texBias);
      }

      if (texMode == 1) {
        const ang2: f32 = Mathf.atan2(dy, dx);
        const rr2: f32 = pxr * texStep;
        const tu2: f32 = Mathf.cos(ang2) * texScale * <f32>0.5 + rr2 * flowC + drift;
        const tv2: f32 = Mathf.sin(ang2) * texScale * <f32>0.5 + rr2 * flowS + morphT;
        const nz = clamp01(fbm2(tu2, tv2, 4, <f32>0.37) + texBias);
        store<f32>(rays + u, nz);
        store<f32>(rays + u + 4, nz);
        store<f32>(rays + u + 8, nz);
        store<f32>(rays + u + 12, <f32>1.0);
        continue;
      }

      const gain: f32 = base * m * intensity;
      // Distance from the light drives the ramp: near the source the shaft is
      // at its hottest, and it cools as it runs outward.
      const rampT: f32 = clamp01(pxr / Mathf.max(maxR, <f32>1.0));
      let cr = c1r, cg = c1g, cb = c1b;
      if (stopCount >= 2) {
        const k: f32 = clamp01(rampT * <f32>2.0);
        cr += (fp(params, c2) - cr) * k;
        cg += (fp(params, c2 + 1) - cg) * k;
        cb += (fp(params, c2 + 2) - cb) * k;
      }
      if (stopCount >= 3) {
        const k: f32 = clamp01((rampT - <f32>0.5) * <f32>2.0);
        cr += (fp(params, c3) - cr) * k;
        cg += (fp(params, c3 + 1) - cg) * k;
        cb += (fp(params, c3 + 2) - cb) * k;
      }
      // Colorize pulls the ramp back toward the plain Color tint: at 100 the
      // shafts are monochrome, at 0 the multi-stop ramp shows in full.
      const ir: f32 = <f32>1.0 - colorize;
      store<f32>(rays + u, gain * (cr + (c1r - cr) * ir));
      store<f32>(rays + u + 4, gain * (cg + (c1g - cg) * ir));
      store<f32>(rays + u + 8, gain * (cb + (c1b - cb) * ir));
      store<f32>(rays + u + 12, <f32>1.0);
    }
  }

  if (texMode == 1) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = <usize>((y * w + x) * 16);
        store<f32>(p + u, load<f32>(rays + u));
        store<f32>(p + u + 4, load<f32>(rays + u + 4));
        store<f32>(p + u + 8, load<f32>(rays + u + 8));
        store<f32>(p + u + 12, <f32>1.0);
      }
    }
    return 0;
  }

  const keep: f32 = <f32>1.0 - mixOrig;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const br = load<f32>(src + u), bg = load<f32>(src + u + 4), bb = load<f32>(src + u + 8);
      const rr = load<f32>(rays + u), rg = load<f32>(rays + u + 4), rb = load<f32>(rays + u + 8);
      store<f32>(p + u, br + (blendTo(br, rr, applyMode) - br) * keep);
      store<f32>(p + u + 4, bg + (blendTo(bg, rg, applyMode) - bg) * keep);
      store<f32>(p + u + 8, bb + (blendTo(bb, rb, applyMode) - bb) * keep);
      store<f32>(p + u + 12, load<f32>(src + u + 12));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
