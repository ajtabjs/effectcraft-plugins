// Dense optical flow shared by the motion-blur and retiming ports.
//
// Block matching was the first attempt and it does not hold up: on smooth
// content every block matches everywhere, so the field is arbitrary noise, and
// on sharp content the winner jumps between neighbouring offsets. Lucas-Kanade
// is the right tool instead. It solves for the single displacement that best
// explains how the image's gradients changed, which is well-posed wherever
// there is texture and falls back to the coarse estimate where there is not.
//
// Coarse-to-fine is what makes it work on real motion: the flow is solved on a
// pyramid, so a 20-pixel move is a 2.5-pixel move at the level where it is
// first visible, and each finer level only has to correct the residual.
//
// All flow values are in pixels of the working level (flowGridW wide), so a
// caller converts to frame pixels with (frameW / flowGridW).

import { bufp } from "./core";

let gridW: i32 = 0;
let gridH: i32 = 0;

export function flowGridW(): i32 { return gridW; }
export function flowGridH(): i32 { return gridH; }

// Two f32 written by flowAt: the field vector at the sampled position.
export const flowVec: StaticArray<f32> = new StaticArray<f32>(2);

// Widest working level. Full-resolution flow would be exact but the buffers
// and the per-pixel solve both scale with area, and the field is smooth enough
// that a bilinear upsample is invisible.
const MAXW: i32 = 320;
const LEVELS: i32 = 3;
const WIN: i32 = 2;         // half-window of the structure tensor
const ITER: i32 = 6;

// Pool slots: luma pyramids then flow pairs.
const SL_A: i32 = 12;
const SL_B: i32 = 16;
const SL_FX: i32 = 20;
const SL_FY: i32 = 24;

function levelW(k: i32): i32 {
  let v = gridW >> k;
  return v < 8 ? 8 : v;
}
function levelH(k: i32): i32 {
  let v = gridH >> k;
  return v < 8 ? 8 : v;
}

// Box-averages the frame down to tw x th of luma.
function lumaOf(src: usize, dst: usize, w: i32, h: i32, tw: i32, th: i32): void {
  for (let y = 0; y < th; y++) {
    let y0 = y * h / th;
    let y1 = (y + 1) * h / th;
    if (y1 <= y0) y1 = y0 + 1;
    for (let x = 0; x < tw; x++) {
      let x0 = x * w / tw;
      let x1 = (x + 1) * w / tw;
      if (x1 <= x0) x1 = x0 + 1;
      let s: f32 = 0.0;
      let c: i32 = 0;
      for (let sy = y0; sy < y1 && sy < h; sy++) {
        const row = <usize>(sy * w * 16);
        for (let sx = x0; sx < x1 && sx < w; sx++) {
          const o = row + <usize>(sx * 16);
          s += load<f32>(src + o) * 0.299
             + load<f32>(src + o + 4) * 0.587
             + load<f32>(src + o + 8) * 0.114;
          c++;
        }
      }
      store<f32>(dst + <usize>((y * tw + x) * 4), c > 0 ? s / <f32>c : <f32>0.0);
    }
  }
}

// Bilinear luma sample, clamped at the edge.
function lumaAt(p: usize, w: i32, h: i32, x: f32, y: f32): f32 {
  if (x < 0.0) x = 0.0;
  if (y < 0.0) y = 0.0;
  if (x > <f32>(w - 1)) x = <f32>(w - 1);
  if (y > <f32>(h - 1)) y = <f32>(h - 1);
  const x0 = <i32>x;
  const y0 = <i32>y;
  const x1 = x0 + 1 < w ? x0 + 1 : w - 1;
  const y1 = y0 + 1 < h ? y0 + 1 : h - 1;
  const tx = x - <f32>x0;
  const ty = y - <f32>y0;
  const a = load<f32>(p + <usize>((y0 * w + x0) * 4));
  const b = load<f32>(p + <usize>((y0 * w + x1) * 4));
  const c = load<f32>(p + <usize>((y1 * w + x0) * 4));
  const d = load<f32>(p + <usize>((y1 * w + x1) * 4));
  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

// Bilinear flow sample of a level's field.
function flowSample(fx: usize, fy: usize, w: i32, h: i32,
                    x: f32, y: f32, out: StaticArray<f32>): void {
  if (x < 0.0) x = 0.0;
  if (y < 0.0) y = 0.0;
  if (x > <f32>(w - 1)) x = <f32>(w - 1);
  if (y > <f32>(h - 1)) y = <f32>(h - 1);
  const x0 = <i32>x;
  const y0 = <i32>y;
  const x1 = x0 + 1 < w ? x0 + 1 : w - 1;
  const y1 = y0 + 1 < h ? y0 + 1 : h - 1;
  const tx = x - <f32>x0;
  const ty = y - <f32>y0;
  for (let c = 0; c < 2; c++) {
    const buf = c == 0 ? fx : fy;
    const a = load<f32>(buf + <usize>((y0 * w + x0) * 4));
    const b = load<f32>(buf + <usize>((y0 * w + x1) * 4));
    const cc = load<f32>(buf + <usize>((y1 * w + x0) * 4));
    const d = load<f32>(buf + <usize>((y1 * w + x1) * 4));
    const top = a + (b - a) * tx;
    const bot = cc + (d - cc) * tx;
    out[c] = top + (bot - top) * ty;
  }
}

const tmpVec: StaticArray<f32> = new StaticArray<f32>(2);

// One Lucas-Kanade refinement pass over a level: warp B by the current flow,
// accumulate the structure tensor over a window, and solve for the correction.
function lkPass(a: usize, b: usize, w: i32, h: i32,
                fx: usize, fy: usize, maxLen: f32): void {
  const dfx = bufp(28, w * h + 16);
  const dfy = bufp(29, w * h + 16);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const cx = load<f32>(fx + <usize>(i * 4));
      const cy = load<f32>(fy + <usize>(i * 4));

      let a11: f32 = 0.0, a12: f32 = 0.0, a22: f32 = 0.0;
      let b1: f32 = 0.0, b2: f32 = 0.0;

      const xlo = x - WIN < 0 ? 0 : x - WIN;
      const xhi = x + WIN >= w ? w - 1 : x + WIN;
      const ylo = y - WIN < 0 ? 0 : y - WIN;
      const yhi = y + WIN >= h ? h - 1 : y + WIN;

      for (let yy = ylo; yy <= yhi; yy++) {
        for (let xx = xlo; xx <= xhi; xx++) {
          // Gradients from the first frame, differences against the warped
          // second frame, all at the same lattice point.
          const xm = xx > 0 ? xx - 1 : 0;
          const xp = xx < w - 1 ? xx + 1 : w - 1;
          const ym = yy > 0 ? yy - 1 : 0;
          const yp = yy < h - 1 ? yy + 1 : h - 1;
          const ix = (load<f32>(a + <usize>((yy * w + xp) * 4))
                    - load<f32>(a + <usize>((yy * w + xm) * 4))) * 0.5;
          const iy = (load<f32>(a + <usize>((yp * w + xx) * 4))
                    - load<f32>(a + <usize>((ym * w + xx) * 4))) * 0.5;
          const ia = load<f32>(a + <usize>((yy * w + xx) * 4));
          const ib = lumaAt(b, w, h, <f32>xx + cx, <f32>yy + cy);
          const it = ib - ia;
          a11 += ix * ix;
          a12 += ix * iy;
          a22 += iy * iy;
          b1 -= ix * it;
          b2 -= iy * it;
        }
      }

      // Damping is the whole trick on flat content: the system becomes
      // singular and the correction falls back to zero, leaving the coarse
      // level's answer untouched instead of amplifying noise.
      const trace = a11 + a22;
      const lam = trace * 0.10 + 0.02;
      a11 += lam;
      a22 += lam;

      const det = a11 * a22 - a12 * a12;
      let ux: f32 = 0.0, uy: f32 = 0.0;
      if (det > 1e-12) {
        ux = (a22 * b1 - a12 * b2) / det;
        uy = (a11 * b2 - a12 * b1) / det;
      }
      // Gain below 1 keeps the solve from overshooting where the linear model
      // is only approximately true.
      let nx = cx + ux * 0.6;
      let ny = cy + uy * 0.6;
      const len = Mathf.sqrt(nx * nx + ny * ny);
      if (len > maxLen) {
        nx *= maxLen / len;
        ny *= maxLen / len;
      }
      store<f32>(dfx + <usize>(i * 4), nx);
      store<f32>(dfy + <usize>(i * 4), ny);
    }
  }
  memory.copy(fx, dfx, <usize>(w * h * 4));
  memory.copy(fy, dfy, <usize>(w * h * 4));
}

// Integer block search used only to bootstrap the coarsest level. Lucas-Kanade
// refines a guess; it cannot invent one from zero when the motion is bigger
// than its window, and at the top of the pyramid the motion always is.
function coarseInit(a: usize, b: usize, w: i32, h: i32, search: i32,
                    fx: usize, fy: usize): void {
  const bs: i32 = 2;
  for (let by = 0; by <= h; by += bs) {
    for (let bx = 0; bx <= w; bx += bs) {
      let best: f32 = 1e30;
      let bdx: i32 = 0, bdy: i32 = 0;
      for (let dy = -search; dy <= search; dy++) {
        for (let dx = -search; dx <= search; dx++) {
          let acc: f32 = 0.0;
          let n: i32 = 0;
          for (let y = 0; y < bs; y++) {
            const py = by + y;
            if (py >= h) break;
            const qy = py + dy;
            for (let x = 0; x < bs; x++) {
              const px = bx + x;
              if (px >= w) break;
              const qx = px + dx;
              let av: f32 = 0.0, bv: f32 = 0.0;
              av = load<f32>(a + <usize>((py * w + px) * 4));
              if (qx >= 0 && qx < w && qy >= 0 && qy < h) {
                bv = load<f32>(b + <usize>((qy * w + qx) * 4));
              } else {
                continue;
              }
              const d = av - bv;
              acc += d < 0.0 ? -d : d;
              n++;
            }
          }
          if (n == 0) continue;
          acc /= <f32>n;
          // Same tie-break as everywhere else: a displacement has to earn it.
          if (dx == 0 && dy == 0) {
            if (acc < best) { best = acc; bdx = 0; bdy = 0; }
          } else if (acc < best * 0.90) {
            best = acc; bdx = dx; bdy = dy;
          }
        }
      }
      for (let y = 0; y < bs; y++) {
        const py = by + y;
        if (py >= h) break;
        for (let x = 0; x < bs; x++) {
          const px = bx + x;
          if (px >= w) break;
          const i = py * w + px;
          store<f32>(fx + <usize>(i * 4), <f32>bdx);
          store<f32>(fy + <usize>(i * 4), <f32>bdy);
        }
      }
    }
  }
}

// 3x3 average of a flow plane, in place over a scratch copy. The solver leaves
// faint square steps where neighbouring windows disagreed; one pass removes
// them without flattening a real change in motion.
function smoothPlane(p: usize, w: i32, h: i32, tmp: usize): void {
  memory.copy(tmp, p, <usize>(w * h * 4));
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let s: f32 = 0.0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          s += load<f32>(tmp + <usize>(((y + dy) * w + (x + dx)) * 4));
        }
      }
      store<f32>(p + <usize>((y * w + x) * 4), s * 0.1111111);
    }
  }
}

// Builds the field. Afterwards it is in flowFieldX()/flowFieldY() at
// flowGridW() wide.
export function flowEstimate(prevPtr: usize, nextPtr: usize,
                             w: i32, h: i32): void {
  let tw = w < MAXW ? w : MAXW;
  if (tw < 32) tw = 32;
  let th = <i32>(<f64>h * <f64>tw / <f64>w);
  if (th < 16) th = 16;
  gridW = tw & ~1;
  gridH = th;

  // Luma at every level.
  for (let k = 0; k < LEVELS; k++) {
    const lw = levelW(k), lh = levelH(k);
    const pa = bufp(SL_A + k, lw * lh + 16);
    const pb = bufp(SL_B + k, lw * lh + 16);
    lumaOf(prevPtr, pa, w, h, lw, lh);
    lumaOf(nextPtr, pb, w, h, lw, lh);
  }

  // Seed the coarsest level with an integer search, then refine.
  const ck0 = LEVELS - 1;
  const cw0 = levelW(ck0), ch0 = levelH(ck0);
  let fx = bufp(SL_FX + ck0, cw0 * ch0 + 16);
  let fy = bufp(SL_FY + ck0, cw0 * ch0 + 16);
  coarseInit(bufp(SL_A + ck0, cw0 * ch0 + 16), bufp(SL_B + ck0, cw0 * ch0 + 16),
             cw0, ch0, 6, fx, fy);

  for (let k = LEVELS - 1; k >= 0; k--) {
    const lw = levelW(k), lh = levelH(k);
    const pa = bufp(SL_A + k, lw * lh + 16);
    const pb = bufp(SL_B + k, lw * lh + 16);
    if (k != LEVELS - 1) {
      // Upsample the coarser field by two and scale its vectors by two.
      const pf = bufp(SL_FX + k + 1, 0);
      const pg = bufp(SL_FY + k + 1, 0);
      const pcw = levelW(k + 1), pch = levelH(k + 1);
      fx = bufp(SL_FX + k, lw * lh + 16);
      fy = bufp(SL_FY + k, lw * lh + 16);
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          flowSample(pf, pg, pcw, pch, <f32>x * 0.5, <f32>y * 0.5, tmpVec);
          const i = y * lw + x;
          store<f32>(fx + <usize>(i * 4), tmpVec[0] * 2.0);
          store<f32>(fy + <usize>(i * 4), tmpVec[1] * 2.0);
        }
      }
    }
    // Two passes per level is enough once the coarse estimate is carried in;
    // more only refines noise in the flat regions.
    const limit: f32 = <f32>(lw) * 0.10;
    for (let it = 0; it < ITER; it++) lkPass(pa, pb, lw, lh, fx, fy, limit);
    const stmp = bufp(30, lw * lh + 16);
    smoothPlane(fx, lw, lh, stmp);
    smoothPlane(fy, lw, lh, stmp);
  }

  fieldX = fx;
  fieldY = fy;
}

// Pointers to the two planes of the final field.
let fieldX: usize = 0;
let fieldY: usize = 0;
export function flowFieldX(): usize { return fieldX; }
export function flowFieldY(): usize { return fieldY; }

// Bilinear sample of both planes at working-level pixel coordinates.
export function flowAt(fx: f32, fy: f32): void {
  const w = gridW, h = gridH;
  if (w <= 0 || h <= 0) { flowVec[0] = 0.0; flowVec[1] = 0.0; return; }
  flowSample(fieldX, fieldY, w, h, fx, fy, flowVec);
}
