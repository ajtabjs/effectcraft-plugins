import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, sampleBilinear, screen, overlay
} from "./core";

// Glitchify. Seven independent glitch engines layered in a fixed order: slices,
// blocks, transform bands, channel split, colour corruption, compression
// blocking and pixel sorting. Each has its own amount and its own noise field, so
// dialling one up does not disturb the look of the others — the reason a preset
// built here survives an amount change.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.glitchify","name":"Glitchify","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Multi-engine glitch bundle: slice and block displacement, transform bands, RGB channel split, colour corruption, compression blocking and pixel sorting, all independently dialled.","params":[
{"id":"amount","name":"Glitchify Amount","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"speed","name":"Glitchify Speed","type":"slider","default":75,"min":0,"max":200},
{"id":"seed","name":"Random Seed","type":"slider","default":0,"min":0,"max":1000},
{"id":"softness","name":"Softness","type":"slider","default":10,"min":0,"max":100,"decimals":2},
{"id":"slice_amt","name":"Glitch Slice","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"block_amt","name":"Glitch Block","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"h_size","name":"Horizontal Size","type":"slider","default":150,"min":1,"max":600},
{"id":"v_size","name":"Vertical Size","type":"slider","default":50,"min":1,"max":600},
{"id":"direction","name":"Direction","type":"popup","options":["Horizontal","Vertical","Both"],"default":0},
{"id":"transform_amt","name":"Transform Glitch","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"t_speed","name":"Transform Speed","type":"slider","default":1,"min":0,"max":20,"decimals":2},
{"id":"t_scale","name":"Transform Scale","type":"slider","default":30,"min":0,"max":200},
{"id":"channel_amt","name":"Channel Glitch","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"channel_split","name":"Channel Split","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"ch_h_amount","name":"Horizontal Amount","type":"slider","default":50,"min":0,"max":200},
{"id":"ch_v_amount","name":"Vertical Amount","type":"slider","default":0,"min":0,"max":200},
{"id":"ch_speed","name":"Speed Multiplier","type":"slider","default":50,"min":0,"max":200},
{"id":"color_amt","name":"Color Glitch","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"color_amount","name":"Amount","type":"slider","default":50,"min":0,"max":200},
{"id":"image_amt","name":"Image Glitch","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"pixel_streak","name":"Pixel Streak","type":"slider","default":15,"min":0,"max":200},
{"id":"vertical_sort","name":"Vertical Sort","type":"checkbox","default":false},
{"id":"comp_amt","name":"Compression Glitch","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"comp_mult","name":"Multiplier","type":"slider","default":50,"min":0,"max":200},
{"id":"dither_amt","name":"Dither Amount","type":"slider","default":50,"min":0,"max":200},
{"id":"jpeg_amt","name":"JPEG Amount","type":"slider","default":50,"min":0,"max":200},
{"id":"sort_amt","name":"Pixel Sort","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"sort_quality","name":"Quality","type":"slider","default":10,"min":1,"max":64},
{"id":"max_shift","name":"Max Random Shift","type":"slider","default":40,"min":0,"max":300},
{"id":"grouping","name":"Grouping Factor","type":"slider","default":5,"min":1,"max":60},
{"id":"repeat_edge","name":"Repeat Edge Pixels","type":"checkbox","default":true},
{"id":"quant_steps","name":"Quantization Steps","type":"slider","default":8,"min":2,"max":32},
{"id":"slice","name":"Slice","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"block","name":"Block","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Deterministic integer hash. Two coordinates in, a well-spread 32-bit value
// out; the seed folds into the multiply so every field shifts together when the
// Random Seed changes.
let seedI: i32 = 0;

@inline function hsh(x: i32, y: i32): i32 {
  let h: i32 = x * 374761393 + y * 668265263 + seedI * 1442695041;
  h = (h ^ (h >> 13)) * 1274126177;
  h = h ^ (h >> 16);
  return h & 0x7fffffff;
}

@inline function rnd01(x: i32, y: i32): f32 {
  return <f32>hsh(x, y) / <f32>2147483647.0;
}

// Signed value in -1..1.
@inline function rndS(x: i32, y: i32): f32 {
  return rnd01(x, y) * <f32>2.0 - <f32>1.0;
}

@inline function bmix(a: f32, b: f32, mode: i32): f32 {
  if (mode == 1) return a + b;
  if (mode == 2) return screen(clamp01(a), clamp01(b));
  if (mode == 3) return a * b;
  if (mode == 4) return overlay(clamp01(a), clamp01(b));
  if (mode == 5) return Mathf.abs(a - b);
  return b;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const amount = clamp01(fp(params, 0) * <f32>0.01);
  const speed = fp(params, 1) * <f32>0.01;
  seedI = <i32>Mathf.floor(fp(params, 2));
  const softness = clamp01(fp(params, 3) * <f32>0.01);
  const sliceAmt = clamp01(fp(params, 4) * <f32>0.01) * amount;
  const blockAmt = clamp01(fp(params, 5) * <f32>0.01) * amount;
  const hSize = Mathf.max(fp(params, 6) * sc, <f32>1.0);
  const vSize = Mathf.max(fp(params, 7) * sc, <f32>1.0);
  const dir = <i32>fp(params, 8);
  const transformAmt = clamp01(fp(params, 9) * <f32>0.01) * amount;
  const tSpeed = fp(params, 10);
  const tScale = Mathf.max(fp(params, 11) * sc, <f32>1.0);
  const channelAmt = clamp01(fp(params, 12) * <f32>0.01) * amount;
  const channelSplit = fp(params, 13) * <f32>0.01;
  const chH = fp(params, 14) * sc;
  const chV = fp(params, 15) * sc;
  const chSpeed = fp(params, 16) * <f32>0.01;
  const colorAmt = clamp01(fp(params, 17) * <f32>0.01) * amount;
  const colorAmount = fp(params, 18) * <f32>0.01;
  const imageAmt = clamp01(fp(params, 19) * <f32>0.01) * amount;
  const pixelStreak = Mathf.max(fp(params, 20) * sc, <f32>0.0);
  const verticalSort = fp(params, 21) >= <f32>0.5;
  const compAmt = clamp01(fp(params, 22) * <f32>0.01) * amount;
  const compMult = fp(params, 23) * <f32>0.01;
  const ditherAmt = fp(params, 24) * <f32>0.01;
  const jpegAmt = fp(params, 25) * <f32>0.01;
  const sortAmt = clamp01(fp(params, 26) * <f32>0.01) * amount;
  const sortQuality = Mathf.max(fp(params, 27), <f32>1.0);
  const maxShift = fp(params, 28) * sc;
  const grouping = Mathf.max(fp(params, 29), <f32>1.0);
  const repeatEdge = fp(params, 30) >= <f32>0.5;
  const quantSteps = Mathf.max(fp(params, 31), <f32>2.0);
  const mixOrig = clamp01(fp(params, 34) * <f32>0.01);

  const edge: i32 = repeatEdge ? 1 : 0;

  const src = bufp(0, n);
  const work = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);
  copyN(work, src, n);

  // The noise field advances in discrete steps rather than continuously: a glitch
  // that slid smoothly would read as a wobble, and the whole point is that it
  // jumps, holds, and jumps again.
  const tf: f32 = <f32>time;
  const tq = <i32>Mathf.floor(tf * speed * <f32>12.0);
  const tqT = <i32>Mathf.floor(tf * tSpeed * <f32>12.0);
  const tqC = <i32>Mathf.floor(tf * chSpeed * <f32>12.0);

  // ---------------------------------------------------------------------
  // Slice and block displacement, plus transform bands. All three are pure
  // source-coordinate offsets, so they are accumulated into one lookup.

  const sliceRows = Mathf.max(grouping, <f32>1.0);
  const bandH = Mathf.max(vSize, <f32>1.0);
  const bandW = Mathf.max(hSize, <f32>1.0);
  const shiftLimit = maxShift;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      let fx: f32 = <f32>x;
      let fy: f32 = <f32>y;

      // Slices: horizontal bands whose width is set by Grouping Factor, each one
      // displaced sideways with a hard edge. Only a fraction of the bands fire so
      // the frame stays readable.
      if (sliceAmt > <f32>0.0) {
        const bandI = <i32>Mathf.floor(<f32>y / sliceRows);
        const fire = rnd01(bandI, tq);
        if (fire < sliceAmt) {
          const dx = rndS(bandI, tq + 7) * shiftLimit;
          fx += dx;
          if (dir == 1) fy += rndS(bandI, tq + 11) * shiftLimit * <f32>0.35;
        }
      }

      // Blocks: a grid of rectangles offset as units. The grid is coarse by
      // design; a fine grid is the slice engine again.
      if (blockAmt > <f32>0.0) {
        const bx = <i32>Mathf.floor(<f32>x / bandW);
        const by = <i32>Mathf.floor(<f32>y / bandH);
        const fire = rnd01(bx * 7919 + by, tq + 3);
        if (fire < blockAmt) {
          fx += rndS(bx * 7919 + by, tq + 5) * shiftLimit * <f32>0.6;
          fy += rndS(bx * 7919 + by, tq + 9) * shiftLimit * <f32>0.4;
        }
      }

      // Transform bands: the whole image is cut into wide horizontal strips that
      // slide relative to each other, which reads as the frame shearing apart.
      if (transformAmt > <f32>0.0) {
        const bandI = <i32>Mathf.floor(<f32>y / tScale);
        const fire = rnd01(bandI + 313, tqT);
        if (fire < transformAmt) {
          fx += rndS(bandI + 313, tqT + 2) * tScale * <f32>0.55;
          fy += rndS(bandI + 313, tqT + 4) * tScale * <f32>0.08;
        }
      }

      const u = <usize>o;
      if (fx == <f32>x && fy == <f32>y) {
        store<f32>(work + u, load<f32>(src + u));
        store<f32>(work + u + 4, load<f32>(src + u + 4));
        store<f32>(work + u + 8, load<f32>(src + u + 8));
        store<f32>(work + u + 12, load<f32>(src + u + 12));
      } else if (softness > <f32>0.0 && blockAmt + transformAmt > <f32>0.0) {
        // Softness samples bilinearly instead of snapping, which turns the hard
        // block edge into a smeared one.
        store<f32>(work + u, sampleBilinear(src, w, h, fx, fy, 0, edge));
        store<f32>(work + u + 4, sampleBilinear(src, w, h, fx, fy, 1, edge));
        store<f32>(work + u + 8, sampleBilinear(src, w, h, fx, fy, 2, edge));
        store<f32>(work + u + 12, sampleBilinear(src, w, h, fx, fy, 3, edge));
      } else {
        const xi = <i32>Mathf.round(fx);
        const yi = <i32>Mathf.round(fy);
        const sx = sampleBilinear(src, w, h, <f32>xi, <f32>yi, 0, edge);
        const sg = sampleBilinear(src, w, h, <f32>xi, <f32>yi, 1, edge);
        const sb = sampleBilinear(src, w, h, <f32>xi, <f32>yi, 2, edge);
        const sa = sampleBilinear(src, w, h, <f32>xi, <f32>yi, 3, edge);
        store<f32>(work + u, sx);
        store<f32>(work + u + 4, sg);
        store<f32>(work + u + 8, sb);
        store<f32>(work + u + 12, sa);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Channel glitch: each colour channel is displaced on its own, by band, so the
  // frame separates into red, green and blue ghosts.

  if (channelAmt > <f32>0.0) {
    copyN(tmp, work, n);
    for (let y = 0; y < h; y++) {
      const bandI = <i32>Mathf.floor(<f32>y / Mathf.max(grouping, <f32>1.0));
      const fire = rnd01(bandI + 977, tqC);
      let ox: f32 = <f32>0.0, oy: f32 = <f32>0.0;
      if (fire < channelAmt) {
        ox = rndS(bandI + 977, tqC + 1) * chH;
        oy = rndS(bandI + 977, tqC + 3) * chV;
      }
      // Channel Split spreads the three channels symmetrically even where the
      // band did not fire, which gives the whole frame a subtle fringe.
      const spread = channelSplit * chH;
      const oR = ox + spread;
      const oG = ox;
      const oB = ox - spread;
      for (let x = 0; x < w; x++) {
        const u = <usize>((y * w + x) * 16);
        store<f32>(work + u,
          sampleBilinear(tmp, w, h, <f32>x + oR, <f32>y + oy, 0, edge));
        store<f32>(work + u + 4,
          sampleBilinear(tmp, w, h, <f32>x + oG, <f32>y + oy, 1, edge));
        store<f32>(work + u + 8,
          sampleBilinear(tmp, w, h, <f32>x + oB, <f32>y + oy, 2, edge));
      }
    }
  }

  // ---------------------------------------------------------------------
  // Colour glitch: blocks that have their hue pushed and their channels swapped.
  // The channels are rotated rather than tinted so the result stays in gamut.

  if (colorAmt > <f32>0.0) {
    const cs = Mathf.max(grouping * <f32>2.0, <f32>1.0);
    for (let y = 0; y < h; y++) {
      const by = <i32>Mathf.floor(<f32>y / cs);
      for (let x = 0; x < w; x++) {
        const bx = <i32>Mathf.floor(<f32>x / cs);
        const fire = rnd01(bx * 131 + by, tq + 21);
        if (fire >= colorAmt) continue;
        const u = <usize>((y * w + x) * 16);
        let r = load<f32>(work + u);
        let g = load<f32>(work + u + 4);
        let b = load<f32>(work + u + 8);
        const k = colorAmount;
        const mode = <i32>Mathf.floor(rnd01(bx * 131 + by, tq + 23) * <f32>3.0);
        let nr: f32 = r, ng: f32 = g, nb: f32 = b;
        if (mode == 0) { nr = g; ng = b; nb = r; }
        else if (mode == 1) { nr = b; ng = r; nb = g; }
        else {
          // Invert-and-hold: the block keeps its luma but loses its hue.
          const l = luma709(r, g, b);
          nr = l + (l - r) * <f32>0.5;
          ng = l + (l - g) * <f32>0.5;
          nb = l + (l - b) * <f32>0.5;
        }
        store<f32>(work + u, r + (nr - r) * k);
        store<f32>(work + u + 4, g + (ng - g) * k);
        store<f32>(work + u + 8, b + (nb - b) * k);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Image glitch: pixel streaks. Each fired row smears a run of pixels sideways,
  // which is the classic datamosh tail.

  if (imageAmt > <f32>0.0 && pixelStreak > <f32>0.5) {
    copyN(tmp, work, n);
    for (let y = 0; y < h; y++) {
      const fire = rnd01(y + 5051, tq + 31);
      if (fire >= imageAmt) continue;
      const runLen = <i32>(rnd01(y + 5051, tq + 33) * pixelStreak);
      if (runLen < 1) continue;
      const start = <i32>(rnd01(y + 5051, tq + 35) * <f32>w);
      // The streak repeats the pixel at the start of the run, so it reads as the
      // row dragging rather than as a blur.
      for (let i = 0; i < runLen; i++) {
        const x = start + i;
        if (x >= w) break;
        const u = <usize>((y * w + x) * 16);
        const s = <usize>((y * w + (start < 0 ? 0 : start)) * 16);
        store<f32>(work + u, load<f32>(tmp + s));
        store<f32>(work + u + 4, load<f32>(tmp + s + 4));
        store<f32>(work + u + 8, load<f32>(tmp + s + 8));
        store<f32>(work + u + 12, load<f32>(tmp + s + 12));
      }
    }
  }

  // ---------------------------------------------------------------------
  // Compression glitch: block quantisation with optional ordered dither, the way
  // a badly re-encoded frame loses its gradients.

  if (compAmt > <f32>0.0) {
    const bs = <i32>Mathf.max(<f32>4.0, <f32>2.0 * sc);
    const steps = Mathf.max(quantSteps * (<f32>1.0 - compAmt * <f32>0.75), <f32>2.0);
    const dithK = ditherAmt * compAmt;
    const jpegK = jpegAmt * compAmt;
    // 4x4 Bayer matrix, the cheapest dither that does not add a visible pattern.
    const bayer: StaticArray<f32> = new StaticArray<f32>(16);
    bayer[0] = 0.0; bayer[1] = 8.0; bayer[2] = 2.0; bayer[3] = 10.0;
    bayer[4] = 12.0; bayer[5] = 4.0; bayer[6] = 14.0; bayer[7] = 6.0;
    bayer[8] = 3.0; bayer[9] = 11.0; bayer[10] = 1.0; bayer[11] = 9.0;
    bayer[12] = 15.0; bayer[13] = 7.0; bayer[14] = 13.0; bayer[15] = 5.0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = <usize>((y * w + x) * 16);
        const bx = <i32>Mathf.floor(<f32>x / <f32>bs);
        const by = <i32>Mathf.floor(<f32>y / <f32>bs);
        // Per-block DC jitter stands in for the block-level error a real codec
        // produces: whole tiles drift a little brighter or darker.
        const dcj = rndS(bx * 613 + by, tq + 41) * jpegK * <f32>0.18;
        const bi = ((y & 3) << 2) | (x & 3);
        const dv = (bayer[bi] / <f32>16.0 - <f32>0.5) * dithK / steps;
        for (let c = 0; c < 3; c++) {
          const off = <usize>(c * 4);
          let v = load<f32>(work + u + off) + dcj + dv;
          v = Mathf.round(v * steps) / steps;
          // Chroma bleeds more than luma in a 4:2:0 encode; the block average
          // stands in for that smearing.
          if (c > 0 && compMult > <f32>0.0) {
            v = v + (load<f32>(work + u + off) - v) * compMult * compAmt * <f32>0.4;
            v = Mathf.round(v * (steps * <f32>0.5)) / (steps * <f32>0.5);
          }
          store<f32>(work + u + off, v);
        }
      }
    }
  }

  // ---------------------------------------------------------------------
  // Pixel sort: contiguous runs above a luma threshold are sorted, which turns a
  // bright edge into a long gradient streak.

  if (sortAmt > <f32>0.0) {
    const step = <i32>Mathf.max(sortQuality, <f32>1.0);
    if (!verticalSort) {
      sortRows(work, w, h, step, sortAmt, tq);
    } else {
      // Transpose, sort rows, transpose back. Writing a second column sort would
      // duplicate the whole merge; the frame is square enough that the two
      // passes cost the same.
      copyN(tmp, work, n);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const su = <usize>((y * w + x) * 16);
          const du = <usize>((x * h + y) * 16);
          store<f32>(work + du, load<f32>(tmp + su));
          store<f32>(work + du + 4, load<f32>(tmp + su + 4));
          store<f32>(work + du + 8, load<f32>(tmp + su + 8));
          store<f32>(work + du + 12, load<f32>(tmp + su + 12));
        }
      }
      sortRows(work, h, w, step, sortAmt, tq);
      copyN(tmp, work, n);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const su = <usize>((x * h + y) * 16);
          const du = <usize>((y * w + x) * 16);
          store<f32>(work + du, load<f32>(tmp + su));
          store<f32>(work + du + 4, load<f32>(tmp + su + 4));
          store<f32>(work + du + 8, load<f32>(tmp + su + 8));
          store<f32>(work + du + 12, load<f32>(tmp + su + 12));
        }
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

// Pixel sort: contiguous runs brighter than the threshold are reordered by luma.
// `rows` is the row width and `cols` the row count, so a transposed pass shares
// the same code. The sort itself is a plain insertion sort — glitch runs are
// short and mostly monotone, so it costs less than anything smarter.
function sortRows(buf: usize, rows: i32, cols: i32, step: i32, amount: f32, tq: i32): void {
  const thresh: f32 = <f32>(<f32>1.0 - amount) * <f32>0.75;
  for (let y = 0; y < cols; y++) {
    let runStart: i32 = -1;
    for (let x = 0; x < rows; x++) {
      const u = <usize>((y * rows + x) * 16);
      const l = luma709(load<f32>(buf + u), load<f32>(buf + u + 4), load<f32>(buf + u + 8));
      const active = l > thresh;
      if (active) {
        if (runStart < 0) runStart = x;
      } else {
        if (runStart >= 0 && x - runStart > 1) {
          sortRun(buf, y * rows, runStart, x);
        }
        runStart = -1;
      }
    }
    if (runStart >= 0 && rows - runStart > 1) sortRun(buf, y * rows, runStart, rows);
  }
}

// Insertion sort over a luma-ordered run, brightest first so the streak grows
// away from the bright edge that seeded it.
function sortRun(buf: usize, base: i32, from: i32, to: i32): void {
  const count: i32 = to - from;
  if (count < 2) return;
  const stride: i32 = count > 900 ? 4 : (count > 300 ? 2 : 1);
  if (stride > 1) {
    // Very long runs are sorted in blocks so a whole row never costs a full
    // insertion sort; the result still reads as a gradient.
    for (let b = from; b < to; b += 96) {
      const e: i32 = b + 96 < to ? b + 96 : to;
      sortBlock(buf, base, b, e);
    }
    return;
  }
  sortBlock(buf, base, from, to);
}

function sortBlock(buf: usize, base: i32, from: i32, to: i32): void {
  for (let i = from + 1; i < to; i++) {
    const ui = <usize>((base + i) * 16);
    const kr = load<f32>(buf + ui), kg = load<f32>(buf + ui + 4);
    const kb = load<f32>(buf + ui + 8), ka = load<f32>(buf + ui + 12);
    const key = luma709(kr, kg, kb);
    let j: i32 = i;
    while (j > from) {
      const up = <usize>((base + j - 1) * 16);
      const lp = luma709(load<f32>(buf + up), load<f32>(buf + up + 4), load<f32>(buf + up + 8));
      if (lp >= key) break;
      // Shift the brighter neighbour one slot right; the key travels in locals
      // so it is never overwritten by its own shift.
      store<f32>(buf + up + 16, load<f32>(buf + up));
      store<f32>(buf + up + 20, load<f32>(buf + up + 4));
      store<f32>(buf + up + 24, load<f32>(buf + up + 8));
      store<f32>(buf + up + 28, load<f32>(buf + up + 12));
      j--;
    }
    const uj = <usize>((base + j) * 16);
    store<f32>(buf + uj, kr);
    store<f32>(buf + uj + 4, kg);
    store<f32>(buf + uj + 8, kb);
    store<f32>(buf + uj + 12, ka);
  }
}

ec_set_manifest(MANIFEST);
