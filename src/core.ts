// EffectCraft WebAssembly effect plug-ins: shared imaging core.
//
// Frames are premultiplied RGBA f32. Buffers are raw heap blocks addressed by
// usize byte offsets: AssemblyScript typed-array indexing costs several times
// more than load<f32>/store<f32>, and these modules run under wasmi.
//
// One pixel is four f32 = 16 bytes, so a pixel's byte offset is
// (y * w + x) * 16 and its channels sit at +0, +4, +8, +12.

export const PI: f32 = 3.141592653589793;

// Edge sampling: 0 repeat, 1 mirror repeat, 2 clamp to edge.
export let edgeMode: i32 = 0;

// ---------------------------------------------------------------------------
// pooled scratch buffers

const poolPtrs: StaticArray<usize> = new StaticArray<usize>(32);
const poolLens: StaticArray<i32> = new StaticArray<i32>(32);

// Returns a buffer of at least `elems` f32 values. Contents are unspecified.
export function bufp(slot: i32, elems: i32): usize {
  let p = poolPtrs[slot];
  if (poolLens[slot] < elems) {
    if (p != 0) heap.free(p);
    p = heap.alloc(<usize>elems * 4);
    poolPtrs[slot] = p;
    poolLens[slot] = elems;
  }
  return p;
}

export function fill(ptr: usize, elems: i32, v: f32): void {
  for (let o = 0; o < elems; o++) store<f32>(ptr + <usize>o * 4, v);
}

export function copyN(dst: usize, src: usize, elems: i32): void {
  memory.copy(dst, src, <usize>elems * 4);
}

// ---------------------------------------------------------------------------
// scalar helpers

export function clamp01(x: f32): f32 {
  return x < 0.0 ? 0.0 : (x > 1.0 ? 1.0 : x);
}

export function clampf(x: f32, lo: f32, hi: f32): f32 {
  return x < lo ? lo : (x > hi ? hi : x);
}

export function mixf(a: f32, b: f32, t: f32): f32 {
  return a + (b - a) * t;
}

export function smoothstep(lo: f32, hi: f32, x: f32): f32 {
  let t: f32 = (x - lo) / (hi - lo);
  t = clamp01(t);
  return t * t * (3.0 - 2.0 * t);
}

export function luma709(r: f32, g: f32, b: f32): f32 {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function max3(r: f32, g: f32, b: f32): f32 {
  const m = r > g ? r : g;
  return m > b ? m : b;
}

export function screen(a: f32, b: f32): f32 {
  return 1.0 - (1.0 - a) * (1.0 - b);
}

export function overlay(a: f32, b: f32): f32 {
  return a < 0.5 ? (2.0 * a * b) : (1.0 - 2.0 * (1.0 - a) * (1.0 - b));
}

// Pegtop soft light, as used by Deep Glow.
export function softlight(a: f32, b: f32): f32 {
  return (1.0 - 2.0 * b) * a * a + 2.0 * b * a;
}

export function hash2(x: f32, y: f32): f32 {
  const s = Mathf.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Mathf.floor(s);
}

@inline function vhash(ix: f32, iy: f32, seed: f32): f32 {
  return hash2(ix + seed * 131.7, iy - seed * 57.3);
}

// Bicubic-ish value noise: hash the lattice, then interpolate with a smoothstep
// curve so the field is continuous. Sapphire's texture family is built on this
// shape, so every texture port starts here.
export function vnoise2(x: f32, y: f32, seed: f32): f32 {
  const xf = Mathf.floor(x), yf = Mathf.floor(y);
  const tx = x - xf, ty = y - yf;
  const sx = tx * tx * (3.0 - 2.0 * tx);
  const sy = ty * ty * (3.0 - 2.0 * ty);
  const a = vhash(xf, yf, seed);
  const b = vhash(xf + 1.0, yf, seed);
  const c = vhash(xf, yf + 1.0, seed);
  const d = vhash(xf + 1.0, yf + 1.0, seed);
  const ab = a + (b - a) * sx;
  const cd = c + (d - c) * sx;
  return ab + (cd - ab) * sy;
}

// Fractal sum of value noise, normalised so the result stays inside 0..1.
export function fbm2(x: f32, y: f32, octaves: i32, seed: f32): f32 {
  let sum: f32 = 0.0, amp: f32 = 0.5, norm: f32 = 0.0;
  let fx = x, fy = y;
  const n = octaves < 1 ? 1 : (octaves > 12 ? 12 : octaves);
  for (let i = 0; i < n; i++) {
    sum += vnoise2(fx, fy, seed + <f32>i * 3.1) * amp;
    norm += amp;
    amp *= 0.5;
    fx = fx * 2.03 + 11.7;
    fy = fy * 2.01 - 7.3;
  }
  return norm > 0.0 ? sum / norm : 0.0;
}

// ---------------------------------------------------------------------------
// The tail every Sapphire texture effect shares: a scalar field becomes a
// colour ramp between Color0 and Color1, then combines with the input.

export function texRamp(v: f32, offset0: f32, bright1: f32,
                        c0r: f32, c0g: f32, c0b: f32, c0a: f32,
                        c1r: f32, c1g: f32, c1b: f32, c1a: f32,
                        out: StaticArray<f32>): void {
  let t = v + offset0;
  t = t < 0.0 ? 0.0 : (t > 1.0 ? 1.0 : t);
  out[0] = (c0r + (c1r - c0r) * t) * bright1;
  out[1] = (c0g + (c1g - c0g) * t) * bright1;
  out[2] = (c0b + (c1b - c0b) * t) * bright1;
  out[3] = c0a + (c1a - c0a) * t;
}

// Applies a ramp colour to the frame. `combine` follows Sapphire's popup:
// 0 texture only, 1 mult, 2 add, 3 screen, 4 difference, 5 overlay.
export function texCombine(p: usize, src: usize, o: usize,
                           tr: f32, tg: f32, tb: f32, ta: f32,
                           sr: f32, sg: f32, sb: f32, sa: f32,
                           bgBright: f32, combine: i32): void {
  const br = sr * bgBright, bg = sg * bgBright, bb = sb * bgBright;
  let vr: f32, vg: f32, vb: f32, va: f32;
  if (combine == 0) {
    vr = tr; vg = tg; vb = tb; va = ta;
  } else if (combine == 1) {
    vr = br * tr; vg = bg * tg; vb = bb * tb; va = sa;
  } else if (combine == 2) {
    vr = br + tr; vg = bg + tg; vb = bb + tb; va = sa;
  } else if (combine == 3) {
    vr = screen(clamp01(br), clamp01(tr));
    vg = screen(clamp01(bg), clamp01(tg));
    vb = screen(clamp01(bb), clamp01(tb));
    va = sa;
  } else if (combine == 4) {
    vr = Mathf.abs(br - tr); vg = Mathf.abs(bg - tg); vb = Mathf.abs(bb - tb);
    va = sa;
  } else {
    vr = overlay(clamp01(br), clamp01(tr));
    vg = overlay(clamp01(bg), clamp01(tg));
    vb = overlay(clamp01(bb), clamp01(tb));
    va = sa;
  }
  store<f32>(p + o, vr);
  store<f32>(p + o + 4, vg);
  store<f32>(p + o + 8, vb);
  store<f32>(p + o + 12, va);
}

// Mask blurring is not needed: every one of these controls belongs to the mocha
// mask, which has no counterpart here and is left out of the manifests.

// Distance to the nearest feature point of a jittered grid: the F1 of a
// Worley / Voronoi cell field. The 3x3 neighbourhood is enough because the
// points never leave their own cell.
export function voronoiF1(x: f32, y: f32, seed: f32): f32 {
  const xf = Mathf.floor(x), yf = Mathf.floor(y);
  let best: f32 = 8.0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xf + <f32>i, cy = yf + <f32>j;
      const jx = vhash(cx, cy, seed);
      const jy = vhash(cy + <f32>17.0, cx - <f32>9.0, seed);
      const dx = cx + jx - x;
      const dy = cy + jy - y;
      const d = Mathf.sqrt(dx * dx + dy * dy);
      if (d < best) best = d;
    }
  }
  return best;
}

// Distance to the *border* between cells (F2 - F1), which is what Sapphire's
// cell textures draw: a bright wall where two cells meet.
export function voronoiEdge(x: f32, y: f32, seed: f32): f32 {
  const xf = Mathf.floor(x), yf = Mathf.floor(y);
  let f1: f32 = 8.0, f2: f32 = 8.0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xf + <f32>i, cy = yf + <f32>j;
      const jx = vhash(cx, cy, seed);
      const jy = vhash(cy + <f32>17.0, cx - <f32>9.0, seed);
      const dx = cx + jx - x;
      const dy = cy + jy - y;
      const d = Mathf.sqrt(dx * dx + dy * dy);
      if (d < f1) { f2 = f1; f1 = d; }
      else if (d < f2) { f2 = d; }
    }
  }
  return f2 - f1;
}


// ---------------------------------------------------------------------------
// gamma LUTs: the pow calls dominate the per-pixel cost otherwise

const LUT_N: i32 = 1024;
let lutEnc: StaticArray<f32> = new StaticArray<f32>(LUT_N + 2);
let lutDec: StaticArray<f32> = new StaticArray<f32>(LUT_N + 2);
let lutReady: bool = false;

function buildLuts(): void {
  for (let i = 0; i <= LUT_N; i++) {
    const x: f32 = <f32>i / <f32>LUT_N;
    lutEnc[i] = Mathf.pow(x, 2.222222);
    lutDec[i] = Mathf.pow(x, 0.45454545);
  }
  lutReady = true;
}

function lutEval(lut: StaticArray<f32>, x: f32): f32 {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return x; // caller handles the HDR branch
  const f = x * <f32>LUT_N;
  const i = <i32>f;
  const t = f - <f32>i;
  const a = lut[i];
  return a + (lut[i + 1] - a) * t;
}

// sRGB-ish decode used by Deep Glow (pow 2.222222).
export function encGamma(x: f32): f32 {
  if (!lutReady) buildLuts();
  return x > 1.0 ? Mathf.pow(x, 2.222222) : lutEval(lutEnc, x);
}

export function decGamma(x: f32): f32 {
  if (!lutReady) buildLuts();
  return x > 1.0 ? Mathf.pow(x, 0.45454545) : lutEval(lutDec, x);
}

// ---------------------------------------------------------------------------
// separable box blur, four channels
//
// The window sum is kept incrementally: the pixel that enters on the right and
// the one that leaves on the left are both clamped to the edge, so the count of
// edge copies inside the window follows the radius rather than drifting.

function boxH(src: usize, dst: usize, w: i32, h: i32, r: i32): void {
  if (r < 1) { copyN(dst, src, w * h * 4); return; }
  const inv: f32 = 1.0 / <f32>(r + r + 1);
  const rowBytes = <usize>(w * 16);
  for (let y = 0; y < h; y++) {
    const row = <usize>y * rowBytes;
    let s0: f32 = 0.0, s1: f32 = 0.0, s2: f32 = 0.0, s3: f32 = 0.0;
    for (let k = -r; k <= r; k++) {
      let x = k;
      if (x < 0) x = 0; else if (x >= w) x = w - 1;
      const o = row + <usize>(x * 16);
      s0 += load<f32>(src + o);
      s1 += load<f32>(src + o + 4);
      s2 += load<f32>(src + o + 8);
      s3 += load<f32>(src + o + 12);
    }
    for (let x = 0; x < w; x++) {
      const o = row + <usize>(x * 16);
      store<f32>(dst + o, s0 * inv);
      store<f32>(dst + o + 4, s1 * inv);
      store<f32>(dst + o + 8, s2 * inv);
      store<f32>(dst + o + 12, s3 * inv);
      let xa = x + r + 1; if (xa >= w) xa = w - 1;
      let xs = x - r; if (xs < 0) xs = 0;
      const oa = row + <usize>(xa * 16), os = row + <usize>(xs * 16);
      s0 += load<f32>(src + oa) - load<f32>(src + os);
      s1 += load<f32>(src + oa + 4) - load<f32>(src + os + 4);
      s2 += load<f32>(src + oa + 8) - load<f32>(src + os + 8);
      s3 += load<f32>(src + oa + 12) - load<f32>(src + os + 12);
    }
  }
}

function boxV(src: usize, dst: usize, w: i32, h: i32, r: i32): void {
  if (r < 1) { copyN(dst, src, w * h * 4); return; }
  const inv: f32 = 1.0 / <f32>(r + r + 1);
  const strideU = <usize>(w * 16);
  for (let x = 0; x < w; x++) {
    const col = <usize>(x * 16);
    let s0: f32 = 0.0, s1: f32 = 0.0, s2: f32 = 0.0, s3: f32 = 0.0;
    for (let k = -r; k <= r; k++) {
      let y = k;
      if (y < 0) y = 0; else if (y >= h) y = h - 1;
      const o = <usize>(y) * strideU + col;
      s0 += load<f32>(src + o);
      s1 += load<f32>(src + o + 4);
      s2 += load<f32>(src + o + 8);
      s3 += load<f32>(src + o + 12);
    }
    for (let y = 0; y < h; y++) {
      const o = <usize>(y) * strideU + col;
      store<f32>(dst + o, s0 * inv);
      store<f32>(dst + o + 4, s1 * inv);
      store<f32>(dst + o + 8, s2 * inv);
      store<f32>(dst + o + 12, s3 * inv);
      let ya = y + r + 1; if (ya >= h) ya = h - 1;
      let ys = y - r; if (ys < 0) ys = 0;
      const oa = <usize>(ya) * strideU + col, os = <usize>(ys) * strideU + col;
      s0 += load<f32>(src + oa) - load<f32>(src + os);
      s1 += load<f32>(src + oa + 4) - load<f32>(src + os + 4);
      s2 += load<f32>(src + oa + 8) - load<f32>(src + os + 8);
      s3 += load<f32>(src + oa + 12) - load<f32>(src + os + 12);
    }
  }
}

export function blur4(dst: usize, tmp: usize, w: i32, h: i32,
                      sx: f32, sy: f32, passes: i32): void {
  if (sx < 0.35 && sy < 0.35) return;
  if (passes < 1) passes = 1;
  const rx = <i32>Mathf.round(Mathf.max(sx, <f32>0.0));
  const ry = <i32>Mathf.round(Mathf.max(sy, <f32>0.0));
  for (let p = 0; p < passes; p++) {
    boxH(dst, tmp, w, h, rx);
    boxV(tmp, dst, w, h, ry);
  }
}

// Box-average downsample by an integer power-of-two factor, in one pass.
export function downsampleK(src: usize, dst: usize, w: i32, h: i32, k: i32): void {
  if (k <= 1) { copyN(dst, src, w * h * 4); return; }
  const ww = (w + k - 1) / k;
  const hh = (h + k - 1) / k;
  const inv: f32 = 1.0 / <f32>(k * k);
  const sstride = <usize>(w * 16);
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      let r: f32 = 0.0, g: f32 = 0.0, b: f32 = 0.0, a: f32 = 0.0;
      for (let dy = 0; dy < k; dy++) {
        let sy = y * k + dy;
        if (sy >= h) sy = h - 1;
        const row = <usize>sy * sstride;
        for (let dx = 0; dx < k; dx++) {
          let sx = x * k + dx;
          if (sx >= w) sx = w - 1;
          const o = row + <usize>(sx * 16);
          r += load<f32>(src + o);
          g += load<f32>(src + o + 4);
          b += load<f32>(src + o + 8);
          a += load<f32>(src + o + 12);
        }
      }
      const d = <usize>((y * ww + x) * 16);
      store<f32>(dst + d, r * inv);
      store<f32>(dst + d + 4, g * inv);
      store<f32>(dst + d + 8, b * inv);
      store<f32>(dst + d + 12, a * inv);
    }
  }
}

// ---------------------------------------------------------------------------
// per-channel blur widths (Sapphire-style RGB glow widths)

function boxH1(src: usize, dst: usize, w: i32, h: i32, r: i32, c: i32): void {
  if (r < 1) { copyN(dst, src, w * h * 4); return; }
  const inv: f32 = 1.0 / <f32>(r + r + 1);
  const co = <usize>(c * 4);
  const rowBytes = <usize>(w * 16);
  for (let y = 0; y < h; y++) {
    const row = <usize>y * rowBytes;
    let s: f32 = 0.0;
    for (let k = -r; k <= r; k++) {
      let x = k;
      if (x < 0) x = 0; else if (x >= w) x = w - 1;
      s += load<f32>(src + row + <usize>(x * 16) + co);
    }
    for (let x = 0; x < w; x++) {
      const o = row + <usize>(x * 16) + co;
      store<f32>(dst + o, s * inv);
      let xa = x + r + 1; if (xa >= w) xa = w - 1;
      let xs = x - r; if (xs < 0) xs = 0;
      s += load<f32>(src + row + <usize>(xa * 16) + co)
         - load<f32>(src + row + <usize>(xs * 16) + co);
    }
  }
}

function boxV1(src: usize, dst: usize, w: i32, h: i32, r: i32, c: i32): void {
  if (r < 1) { copyN(dst, src, w * h * 4); return; }
  const inv: f32 = 1.0 / <f32>(r + r + 1);
  const stride = <usize>(w * 16);
  const co = <usize>(c * 4);
  for (let x = 0; x < w; x++) {
    const col = <usize>(x * 16) + co;
    let s: f32 = 0.0;
    for (let k = -r; k <= r; k++) {
      let y = k;
      if (y < 0) y = 0; else if (y >= h) y = h - 1;
      s += load<f32>(src + <usize>(y) * stride + col);
    }
    for (let y = 0; y < h; y++) {
      const o = <usize>(y) * stride + col;
      store<f32>(dst + o, s * inv);
      let ya = y + r + 1; if (ya >= h) ya = h - 1;
      let ys = y - r; if (ys < 0) ys = 0;
      s += load<f32>(src + <usize>(ya) * stride + col)
         - load<f32>(src + <usize>(ys) * stride + col);
    }
  }
}

// Blurs R, G and B with independent radii. Alpha follows green.
export function blurRGBWidths(dst: usize, tmp: usize, w: i32, h: i32,
                              sr: f32, sg: f32, sb: f32): void {
  const tr = <i32>Mathf.round(Mathf.max(sr, <f32>0.0));
  const tg = <i32>Mathf.round(Mathf.max(sg, <f32>0.0));
  const tb = <i32>Mathf.round(Mathf.max(sb, <f32>0.0));
  if (tr < 1 && tg < 1 && tb < 1) return;
  if (tr > 0) { boxH1(dst, tmp, w, h, tr, 0); boxV1(tmp, dst, w, h, tr, 0); }
  if (tg > 0) { boxH1(dst, tmp, w, h, tg, 1); boxV1(tmp, dst, w, h, tg, 1); }
  if (tb > 0) { boxH1(dst, tmp, w, h, tb, 2); boxV1(tmp, dst, w, h, tb, 2); }
}

// ---------------------------------------------------------------------------
// pyramid helpers

export let downW: i32 = 0;
export let downH: i32 = 0;

export function downsample2(src: usize, dst: usize, w: i32, h: i32): void {
  const w2 = (w + 1) >> 1, h2 = (h + 1) >> 1;
  downW = w2; downH = h2;
  const sstride = <usize>(w * 16);
  for (let y = 0; y < h2; y++) {
    const sy = y * 2;
    const sy2 = sy + 1 < h ? sy + 1 : h - 1;
    const r0 = <usize>(sy) * sstride;
    const r1 = <usize>(sy2) * sstride;
    for (let x = 0; x < w2; x++) {
      const sx = x * 2;
      const sx2 = sx + 1 < w ? sx + 1 : w - 1;
      const a = r0 + <usize>(sx * 16), b = r0 + <usize>(sx2 * 16);
      const c = r1 + <usize>(sx * 16), d = r1 + <usize>(sx2 * 16);
      const o = <usize>((y * w2 + x) * 16);
      store<f32>(dst + o, (load<f32>(src + a) + load<f32>(src + b) + load<f32>(src + c) + load<f32>(src + d)) * 0.25);
      store<f32>(dst + o + 4, (load<f32>(src + a + 4) + load<f32>(src + b + 4) + load<f32>(src + c + 4) + load<f32>(src + d + 4)) * 0.25);
      store<f32>(dst + o + 8, (load<f32>(src + a + 8) + load<f32>(src + b + 8) + load<f32>(src + c + 8) + load<f32>(src + d + 8)) * 0.25);
      store<f32>(dst + o + 12, (load<f32>(src + a + 12) + load<f32>(src + b + 12) + load<f32>(src + c + 12) + load<f32>(src + d + 12)) * 0.25);
    }
  }
}

export function upsample2(src: usize, sw: i32, sh: i32,
                          dst: usize, dw: i32, dh: i32, add: bool): void {
  const xr: f32 = <f32>sw / <f32>dw;
  const yr: f32 = <f32>sh / <f32>dh;
  const sstride = <usize>(sw * 16);
  for (let y = 0; y < dh; y++) {
    let fy: f32 = (<f32>y + 0.5) * yr - 0.5;
    if (fy < 0.0) fy = 0.0;
    let y0 = <i32>Mathf.floor(fy);
    if (y0 >= sh - 1) y0 = sh - 2 >= 0 ? sh - 2 : 0;
    const ty: f32 = fy - <f32>y0;
    const y1 = y0 + 1 < sh ? y0 + 1 : y0;
    for (let x = 0; x < dw; x++) {
      let fx: f32 = (<f32>x + 0.5) * xr - 0.5;
      if (fx < 0.0) fx = 0.0;
      let x0 = <i32>Mathf.floor(fx);
      if (x0 >= sw - 1) x0 = sw - 2 >= 0 ? sw - 2 : 0;
      const tx: f32 = fx - <f32>x0;
      const x1 = x0 + 1 < sw ? x0 + 1 : x0;
      const o00 = <usize>(y0) * sstride + <usize>(x0 * 16);
      const o10 = <usize>(y0) * sstride + <usize>(x1 * 16);
      const o01 = <usize>(y1) * sstride + <usize>(x0 * 16);
      const o11 = <usize>(y1) * sstride + <usize>(x1 * 16);
      const o = <usize>((y * dw + x) * 16);
      for (let c = 0; c < 4; c++) {
        const cu = <usize>c * 4;
        const a = load<f32>(src + o00 + cu) + (load<f32>(src + o10 + cu) - load<f32>(src + o00 + cu)) * tx;
        const b = load<f32>(src + o01 + cu) + (load<f32>(src + o11 + cu) - load<f32>(src + o01 + cu)) * tx;
        const v = a + (b - a) * ty;
        if (add) store<f32>(dst + o + cu, load<f32>(dst + o + cu) + v);
        else store<f32>(dst + o + cu, v);
      }
    }
  }
}

// Thresholded source -> multi-scale blur. The result is the sum of octaves
// whose sigmas run from `radius`/2^(levels-1) up to `radius`, all upsampled back
// to full resolution and averaged.
//
// Two properties matter and neither is optional:
//
//   * Each octave is blurred by only a few of *its own* pixels (sigma <= 3 in
//     level space). Blurring a level by more than that averages the whole level
//     to a single number, and upsampling that number paints a flat plate over
//     the frame. That plate is the grey wash: every pixel ends up with the same
//     small alpha, so a transparent layer becomes uniformly faint-white.
//
//   * Equal octave weights make the far field fall off as 1/d^2. At distance d
//     from a bright feature only the octave with sigma ~ d still contributes,
//     and it contributes ~ area/(2 pi d^2). That is the inverse-square halo
//     Deep Glow is named for; weighting the fine octaves more gives a tight
//     blur, and weighting the coarse ones more gives a plateau.
export function glowPyramid(src: usize, acc: usize, w: i32, h: i32,
                            radius: f32, iterations: i32,
                            spread: f32, falloff: f32,
                            sx: f32, sy: f32, quality: f32): void {
  const n = w * h * 4;
  fill(acc, n, 0.0);
  if (radius < 0.75) { copyN(acc, src, n); return; }

  // The glow is low frequency, so it is built at a bounded working resolution
  // and upsampled once at the end. Without this the number of pixels touched is
  // proportional to the frame area times the octave count: a scaled-up layer
  // reaches the host's 4096x4096 buffer cap, where the full-resolution pyramid
  // costs tens of seconds and the host cancels the render, leaving the frame
  // untouched. That is why a big glow on big text simply never appeared.
  const MAXP: i32 = 1100000;
  let k: i32 = 1;
  while (((w + k - 1) / k) * ((h + k - 1) / k) > MAXP && k < 8) k *= 2;

  if (k > 1) {
    const ww = (w + k - 1) / k, hh = (h + k - 1) / k;
    const nn = ww * hh * 4;
    const small = bufp(10, nn);
    downsampleK(src, small, w, h, k);
    const sacc = bufp(11, nn);
    pyramidCore(small, sacc, ww, hh, radius / <f32>k, iterations,
                spread, falloff, sx, sy, quality);
    upsample2(sacc, ww, hh, acc, w, h, false);
    return;
  }
  pyramidCore(src, acc, w, h, radius, iterations, spread, falloff, sx, sy, quality);
}

function pyramidCore(src: usize, acc: usize, w: i32, h: i32,
                     radius: f32, iterations: i32,
                     spread: f32, falloff: f32,
                     sx: f32, sy: f32, quality: f32): void {
  const n = w * h * 4;
  const nb = n * 4;
  fill(acc, n, 0.0);
  if (radius < 0.75) { copyN(acc, src, n); return; }

  // Sigma is held constant in *level* space, so level l carries a full-res
  // sigma of SIG_LVL * 2^l. That keeps every octave blurred by about two of its
  // own pixels whatever its resolution: the blur width is what has to stay
  // small, not the full-res sigma. Blurring a level by more than that averages
  // the whole level to one number, and upsampling that number paints a flat
  // plate over the frame, which is what made the glow a grey wash.
  //
  // Depth is set by the radius, not by a fixed octave count. A fixed count caps
  // how far the glow can reach, so every radius past the cap renders identically.
  //
  // `quality` (the Downsample slider) trades precision for speed by starting the
  // octaves wider, not by reaching less far.
  const SIG_LVL: f32 = 1.5 + (1.0 - quality) * 2.5;
  let levels: i32 = 1;
  let reach: f32 = SIG_LVL;
  while (reach < radius && levels < 12) { reach *= 2.0; levels++; }
  // The coarsest level still has to be wider than the blur it is given, so the
  // pyramid stops when the levels run out of pixels. Beyond that the glow is as
  // wide as the frame allows, which for a full-frame blur is the right answer:
  // a 600 px glow in a 720 px comp is a plate.
  let maxByRes: i32 = 1;
  let rw = w, rh = h;
  while (rw >= 3 && rh >= 3 && maxByRes < 12) { rw = (rw + 1) >> 1; rh = (rh + 1) >> 1; maxByRes++; }
  if (levels > maxByRes) levels = maxByRes;
  // Glow Iterations (when Auto Iterations is off) caps the octave count
  if (iterations > 0 && iterations < levels) levels = iterations;

  let cw = w, ch = h;
  const cur = bufp(6, n);
  copyN(cur, src, n);
  const tmp = bufp(7, n);
  const small = bufp(8, n);
  const up = bufp(9, n);

  let wsum: f32 = 0.0;
  let wgt: f32 = 1.0;
  for (let l = 0; l < levels; l++) {
    const cn = cw * ch * 4;
    copyN(small, cur, cn);
    blur4(small, tmp, cw, ch, SIG_LVL * sx, SIG_LVL * sy, 2);
    if (cw == w && ch == h) {
      for (let o = 0; o < nb; o += 16) {
        store<f32>(acc + <usize>o, load<f32>(acc + <usize>o) + load<f32>(small + <usize>o) * wgt);
        store<f32>(acc + <usize>o + 4, load<f32>(acc + <usize>o + 4) + load<f32>(small + <usize>o + 4) * wgt);
        store<f32>(acc + <usize>o + 8, load<f32>(acc + <usize>o + 8) + load<f32>(small + <usize>o + 8) * wgt);
        store<f32>(acc + <usize>o + 12, load<f32>(acc + <usize>o + 12) + load<f32>(small + <usize>o + 12) * wgt);
      }
    } else {
      fill(up, n, 0.0);
      upsample2(small, cw, ch, up, w, h, false);
      for (let o = 0; o < nb; o += 16) {
        store<f32>(acc + <usize>o, load<f32>(acc + <usize>o) + load<f32>(up + <usize>o) * wgt);
        store<f32>(acc + <usize>o + 4, load<f32>(acc + <usize>o + 4) + load<f32>(up + <usize>o + 4) * wgt);
        store<f32>(acc + <usize>o + 8, load<f32>(acc + <usize>o + 8) + load<f32>(up + <usize>o + 8) * wgt);
        store<f32>(acc + <usize>o + 12, load<f32>(acc + <usize>o + 12) + load<f32>(up + <usize>o + 12) * wgt);
      }
    }
    wsum += wgt;
    if (l + 1 < levels) {
      downsample2(small, cur, cw, ch);
      cw = downW; ch = downH;
      if (cw < 4 || ch < 4) break;
    }
    wgt *= falloff;
  }

  if (wsum > 0.0) {
    const iv: f32 = 1.0 / wsum;
    for (let o = 0; o < nb; o += 4) store<f32>(acc + <usize>o, load<f32>(acc + <usize>o) * iv);
  }
}

// ---------------------------------------------------------------------------
// compositing

// mode: 0 screen, 1 add, 2 multiply, 3 difference, 4 overlay
export function compositeGlow(dst: usize, src: usize, glow: usize,
                              n: i32, mode: i32, strength: f32, srcOpacity: f32): void {
  const nb = n * 4;
  for (let o = 0; o < nb; o += 16) {
    const ou = <usize>o;
    const s0 = load<f32>(src + ou) * srcOpacity;
    const s1 = load<f32>(src + ou + 4) * srcOpacity;
    const s2 = load<f32>(src + ou + 8) * srcOpacity;
    const g0 = load<f32>(glow + ou) * strength;
    const g1 = load<f32>(glow + ou + 4) * strength;
    const g2 = load<f32>(glow + ou + 8) * strength;
    if (mode == 0) {
      store<f32>(dst + ou, screen(clamp01(s0), g0));
      store<f32>(dst + ou + 4, screen(clamp01(s1), g1));
      store<f32>(dst + ou + 8, screen(clamp01(s2), g2));
    } else if (mode == 1) {
      store<f32>(dst + ou, s0 + g0);
      store<f32>(dst + ou + 4, s1 + g1);
      store<f32>(dst + ou + 8, s2 + g2);
    } else if (mode == 2) {
      store<f32>(dst + ou, s0 * g0);
      store<f32>(dst + ou + 4, s1 * g1);
      store<f32>(dst + ou + 8, s2 * g2);
    } else if (mode == 3) {
      store<f32>(dst + ou, Mathf.abs(s0 - g0));
      store<f32>(dst + ou + 4, Mathf.abs(s1 - g1));
      store<f32>(dst + ou + 8, Mathf.abs(s2 - g2));
    } else {
      store<f32>(dst + ou, overlay(clamp01(s0), clamp01(g0)));
      store<f32>(dst + ou + 4, overlay(clamp01(s1), clamp01(g1)));
      store<f32>(dst + ou + 8, overlay(clamp01(s2), clamp01(g2)));
    }
    store<f32>(dst + ou + 12, load<f32>(src + ou + 12) * srcOpacity);
  }
}

export function screenAdd(dst: usize, add: usize, n: i32, m: f32): void {
  const nb = n * 4;
  for (let o = 0; o < nb; o += 16) {
    const ou = <usize>o;
    store<f32>(dst + ou, screen(clamp01(load<f32>(dst + ou)), load<f32>(add + ou) * m));
    store<f32>(dst + ou + 4, screen(clamp01(load<f32>(dst + ou + 4)), load<f32>(add + ou + 4) * m));
    store<f32>(dst + ou + 8, screen(clamp01(load<f32>(dst + ou + 8)), load<f32>(add + ou + 8) * m));
  }
}

// ---------------------------------------------------------------------------
// edge-aware sampling shared by the Sapphire ports
//
// mode: 0 transparent, 1 repeat, 2 mirror, 3 clamp to edge.

@inline function wrapRepeat(v: i32, n: i32): i32 {
  let r = v % n;
  return r < 0 ? r + n : r;
}

@inline function wrapMirror(v: i32, n: i32): i32 {
  let p = v % (n + n);
  if (p < 0) p += n + n;
  return p < n ? p : n + n - p - 1;
}

export function sampleEdge(ptr: usize, w: i32, h: i32,
                           x: i32, y: i32, c: i32, mode: i32): f32 {
  let xi = x, yi = y;
  if (mode == 0) {
    if (xi < 0 || xi >= w || yi < 0 || yi >= h) return 0.0;
  } else if (mode == 1) {
    xi = wrapRepeat(xi, w); yi = wrapRepeat(yi, h);
  } else if (mode == 2) {
    xi = wrapMirror(xi, w); yi = wrapMirror(yi, h);
  } else {
    if (xi < 0) xi = 0; else if (xi >= w) xi = w - 1;
    if (yi < 0) yi = 0; else if (yi >= h) yi = h - 1;
  }
  return load<f32>(ptr + <usize>((yi * w + xi) * 16 + c * 4));
}

export function sampleBilinear(ptr: usize, w: i32, h: i32,
                               fx: f32, fy: f32, c: i32, mode: i32): f32 {
  const x0 = <i32>Mathf.floor(fx);
  const y0 = <i32>Mathf.floor(fy);
  const tx = fx - <f32>x0;
  const ty = fy - <f32>y0;
  const a = sampleEdge(ptr, w, h, x0, y0, c, mode);
  const b = sampleEdge(ptr, w, h, x0 + 1, y0, c, mode);
  const d = sampleEdge(ptr, w, h, x0, y0 + 1, c, mode);
  const e = sampleEdge(ptr, w, h, x0 + 1, y0 + 1, c, mode);
  const ab = a + (b - a) * tx;
  const de = d + (e - d) * tx;
  return ab + (de - ab) * ty;
}

// Blurs RGBA with independent widths. Alpha gets its own width.
export function blurChannels(dst: usize, tmp: usize, w: i32, h: i32,
                             sr: f32, sg: f32, sb: f32, sa: f32,
                             passes: i32): void {
  const tr = <i32>Mathf.round(Mathf.max(sr, <f32>0.0));
  const tg = <i32>Mathf.round(Mathf.max(sg, <f32>0.0));
  const tb = <i32>Mathf.round(Mathf.max(sb, <f32>0.0));
  const ta = <i32>Mathf.round(Mathf.max(sa, <f32>0.0));
  if (tr < 1 && tg < 1 && tb < 1 && ta < 1) return;
  if (passes < 1) passes = 1;
  for (let p = 0; p < passes; p++) {
    if (tr > 0) { boxH1(dst, tmp, w, h, tr, 0); boxV1(tmp, dst, w, h, tr, 0); }
    if (tg > 0) { boxH1(dst, tmp, w, h, tg, 1); boxV1(tmp, dst, w, h, tg, 1); }
    if (tb > 0) { boxH1(dst, tmp, w, h, tb, 2); boxV1(tmp, dst, w, h, tb, 2); }
    if (ta > 0) { boxH1(dst, tmp, w, h, ta, 3); boxV1(tmp, dst, w, h, ta, 3); }
  }
}

// ---------------------------------------------------------------------------
// directional blur along a line
//
// The kernel is evaluated on all four channels at once: the bilinear weights
// depend only on the sample position, so computing them once per tap instead of
// once per channel quarters the sampling work.

@inline function wx(v: i32, n: i32, mode: i32): i32 {
  if (mode == 1) return wrapRepeat(v, n);
  if (mode == 2) return wrapMirror(v, n);
  return v < 0 ? 0 : (v >= n ? n - 1 : v);
}

@inline function inb(v: i32, n: i32): f32 {
  return (v < 0 || v >= n) ? 0.0 : 1.0;
}

export function dirBlur(dst: usize, src: usize, w: i32, h: i32,
                        dx: f32, dy: f32, length: f32,
                        shift: f32, bias: f32,
                        mode: i32, subpixel: bool): void {
  const span = Mathf.abs(length);
  let steps = <i32>Mathf.ceil(span) + 1;
  if (steps < 2) steps = 2;
  if (steps > 256) steps = 256;
  const inv: f32 = 1.0 / <f32>(steps - 1);
  const b = clampf(bias, 0.0, 1.0);
  const transp = mode == 0;
  const rowBytes = <usize>(w * 16);
  // Tap positions advance by a constant step, so track them additively.
  const stepX = dx * length * inv, stepY = dy * length * inv;
  const off0 = (shift - 0.5) * length;
  const startX = dx * off0, startY = dy * off0;

  for (let y = 0; y < h; y++) {
    const baseY = <f32>y + startY;
    for (let x = 0; x < w; x++) {
      let r: f32 = 0.0, g: f32 = 0.0, bl: f32 = 0.0, a: f32 = 0.0;
      let wsum: f32 = 0.0;
      let fx: f32 = <f32>x + startX;
      let fy: f32 = baseY;
      for (let s = 0; s < steps; s++, fx += stepX, fy += stepY) {
        const t = <f32>s * inv - 0.5;
        // bias 0.5 is even; 1 weights the positive (blur direction) end.
        let wgt: f32 = 1.0 + (b - 0.5) * 2.0 * t;
        if (wgt < 0.0) { wgt = 0.0; }
        else {
          let x0: i32, y0: i32, x1: i32, y1: i32;
          let tx: f32, ty: f32;
          if (subpixel) {
            const fxl = Mathf.floor(fx), fyl = Mathf.floor(fy);
            x0 = <i32>fxl; y0 = <i32>fyl;
            tx = fx - fxl; ty = fy - fyl;
            x1 = x0 + 1; y1 = y0 + 1;
          } else {
            x0 = <i32>Mathf.round(fx); y0 = <i32>Mathf.round(fy);
            x1 = x0; y1 = y0;
            tx = 0.0; ty = 0.0;
          }
          const ux: f32 = <f32>1.0 - tx, uy: f32 = <f32>1.0 - ty;
          let w00: f32 = ux * uy, w10: f32 = tx * uy;
          let w01: f32 = ux * ty, w11: f32 = tx * ty;
          if (transp) {
            w00 *= inb(x0, w) * inb(y0, h);
            w10 *= inb(x1, w) * inb(y0, h);
            w01 *= inb(x0, w) * inb(y1, h);
            w11 *= inb(x1, w) * inb(y1, h);
          }
          const cx0 = <usize>(wx(x0, w, mode) * 16);
          const cx1 = <usize>(wx(x1, w, mode) * 16);
          const ry0 = <usize>(wx(y0, h, mode)) * rowBytes;
          const ry1 = <usize>(wx(y1, h, mode)) * rowBytes;
          const o00 = ry0 + cx0, o10 = ry0 + cx1;
          const o01 = ry1 + cx0, o11 = ry1 + cx1;
          const acc = wgt;
          w00 *= acc; w10 *= acc; w01 *= acc; w11 *= acc;
          r  += load<f32>(src + o00) * w00 + load<f32>(src + o10) * w10
              + load<f32>(src + o01) * w01 + load<f32>(src + o11) * w11;
          g  += load<f32>(src + o00 + 4) * w00 + load<f32>(src + o10 + 4) * w10
              + load<f32>(src + o01 + 4) * w01 + load<f32>(src + o11 + 4) * w11;
          bl += load<f32>(src + o00 + 8) * w00 + load<f32>(src + o10 + 8) * w10
              + load<f32>(src + o01 + 8) * w01 + load<f32>(src + o11 + 8) * w11;
          a  += load<f32>(src + o00 + 12) * w00 + load<f32>(src + o10 + 12) * w10
              + load<f32>(src + o01 + 12) * w01 + load<f32>(src + o11 + 12) * w11;
        }
        wsum += wgt;
      }
      const iv: f32 = wsum > 0.0 ? 1.0 / wsum : 0.0;
      const o = <usize>((y * w + x) * 16);
      store<f32>(dst + o, r * iv);
      store<f32>(dst + o + 4, g * iv);
      store<f32>(dst + o + 8, bl * iv);
      store<f32>(dst + o + 12, a * iv);
    }
  }
}

// ---------------------------------------------------------------------------
// glow helpers

// mode: 0 luma threshold, 1 alpha only, 2 interpolate luma/alpha.
export function brightPass(src: usize, dst: usize, w: i32, h: i32,
                           threshold: f32, alphaMix: f32, gain: f32): void {
  const nb = w * h * 16;
  const am = clamp01(alphaMix);
  for (let o = 0; o < nb; o += 16) {
    const ou = <usize>o;
    const r = load<f32>(src + ou);
    const g = load<f32>(src + ou + 4);
    const b = load<f32>(src + ou + 8);
    const a = load<f32>(src + ou + 12);
    const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
    const lum = l > threshold ? (l - threshold) / (l > 0.0 ? l : 1.0) : 0.0;
    let k = lum + (a - lum) * am;
    if (k <= 0.0) { k = 0.0; }
    store<f32>(dst + ou, r * k * gain);
    store<f32>(dst + ou + 4, g * k * gain);
    store<f32>(dst + ou + 8, b * k * gain);
    store<f32>(dst + ou + 12, k * gain);
  }
}

export function saturate(r: f32, g: f32, b: f32, s: f32, c: i32): f32 {
  const l = luma709(r, g, b);
  if (c == 0) return l + (r - l) * s;
  if (c == 1) return l + (g - l) * s;
  return l + (b - l) * s;
}

export function offsetDarks(v: f32, amount: f32): f32 {
  if (amount == 0.0) return v;
  const dark = clamp01(1.0 - v);
  return v + amount * dark * dark * 0.25;
}

// ---------------------------------------------------------------------------
// motion blur along a zoom / rotate / shift path
//
// Samples the source along the path a pixel travels during the shutter: a
// change in log-scale (zoom), angle (rotate, radians) and translation, all
// about (cx, cy). `t` runs from -0.5 to +0.5 and the sample is the inverse
// transform, so positive values mean the image grew / rotated / moved.

export function pathBlur(dst: usize, src: usize, w: i32, h: i32,
                         cx: f32, cy: f32,
                         logScale: f32, angleRad: f32,
                         shx: f32, shy: f32,
                         samples: i32, bias: f32,
                         mode: i32, subpixel: bool): void {
  const n = w * h * 4;
  const nb = n * 4;
  if (samples < 2) samples = 2;
  if (samples > 96) samples = 96;
  if (Mathf.abs(logScale) < 1e-5 && Mathf.abs(angleRad) < 1e-5 &&
      Mathf.abs(shx) < 1e-4 && Mathf.abs(shy) < 1e-4) {
    copyN(dst, src, n);
    return;
  }
  fill(dst, n, 0.0);
  const inv: f32 = 1.0 / <f32>(samples - 1);
  const b = clampf(bias, 0.0, 1.0);
  // Per-sample transform is identical for every pixel; hoist it.
  const preC = new StaticArray<f32>(samples * 6);
  let wsum: f32 = 0.0;
  for (let s = 0; s < samples; s++) {
    const t = <f32>s * inv - 0.5;
    let wgt: f32 = 1.0 + (b - 0.5) * 2.0 * t;
    if (wgt < 0.0) wgt = 0.0;
    wsum += wgt;
    const sc = Mathf.exp(-logScale * t);
    const ang = -angleRad * t;
    const ca = Mathf.cos(ang), sa = Mathf.sin(ang);
    preC[s * 6 + 0] = ca * sc;
    preC[s * 6 + 1] = sa * sc;
    preC[s * 6 + 2] = -shx * t;
    preC[s * 6 + 3] = -shy * t;
    preC[s * 6 + 4] = wgt;
  }
  const iv: f32 = wsum > 0.0 ? 1.0 / wsum : 0.0;
  const transp = mode == 0;
  const rowBytes = <usize>(w * 16);
  for (let y = 0; y < h; y++) {
    const ry: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const rx: f32 = <f32>x - cx;
      let r: f32 = 0.0, g: f32 = 0.0, bl: f32 = 0.0, a: f32 = 0.0;
      for (let s = 0; s < samples; s++) {
        const wgt = preC[s * 6 + 4];
        if (wgt <= 0.0) continue;
        const qx = cx + (rx * preC[s * 6 + 0] - ry * preC[s * 6 + 1]) + preC[s * 6 + 2];
        const qy = cy + (rx * preC[s * 6 + 1] + ry * preC[s * 6 + 0]) + preC[s * 6 + 3];
        let x0: i32, y0: i32, x1: i32, y1: i32;
        let tx: f32, ty: f32;
        if (subpixel) {
          const fxl = Mathf.floor(qx), fyl = Mathf.floor(qy);
          x0 = <i32>fxl; y0 = <i32>fyl;
          tx = qx - fxl; ty = qy - fyl;
          x1 = x0 + 1; y1 = y0 + 1;
        } else {
          x0 = <i32>Mathf.round(qx); y0 = <i32>Mathf.round(qy);
          x1 = x0; y1 = y0; tx = 0.0; ty = 0.0;
        }
        const ux: f32 = <f32>1.0 - tx, uy: f32 = <f32>1.0 - ty;
        let w00: f32 = ux * uy * wgt, w10: f32 = tx * uy * wgt;
        let w01: f32 = ux * ty * wgt, w11: f32 = tx * ty * wgt;
        if (transp) {
          const vx0 = inb(x0, w), vx1 = inb(x1, w);
          const vy0 = inb(y0, h), vy1 = inb(y1, h);
          w00 *= vx0 * vy0; w10 *= vx1 * vy0;
          w01 *= vx0 * vy1; w11 *= vx1 * vy1;
        }
        const o00 = <usize>(wx(y0, h, mode)) * rowBytes + <usize>(wx(x0, w, mode) * 16);
        const o10 = <usize>(wx(y0, h, mode)) * rowBytes + <usize>(wx(x1, w, mode) * 16);
        const o01 = <usize>(wx(y1, h, mode)) * rowBytes + <usize>(wx(x0, w, mode) * 16);
        const o11 = <usize>(wx(y1, h, mode)) * rowBytes + <usize>(wx(x1, w, mode) * 16);
        r  += load<f32>(src + o00) * w00 + load<f32>(src + o10) * w10
            + load<f32>(src + o01) * w01 + load<f32>(src + o11) * w11;
        g  += load<f32>(src + o00 + 4) * w00 + load<f32>(src + o10 + 4) * w10
            + load<f32>(src + o01 + 4) * w01 + load<f32>(src + o11 + 4) * w11;
        bl += load<f32>(src + o00 + 8) * w00 + load<f32>(src + o10 + 8) * w10
            + load<f32>(src + o01 + 8) * w01 + load<f32>(src + o11 + 8) * w11;
        a  += load<f32>(src + o00 + 12) * w00 + load<f32>(src + o10 + 12) * w10
            + load<f32>(src + o01 + 12) * w01 + load<f32>(src + o11 + 12) * w11;
      }
      const o = <usize>((y * w + x) * 16);
      store<f32>(dst + o, r * iv);
      store<f32>(dst + o + 4, g * iv);
      store<f32>(dst + o + 8, bl * iv);
      store<f32>(dst + o + 12, a * iv);
    }
  }
}

// ---------------------------------------------------------------------------
// single-channel and luma helpers

export function lumaTo(src: usize, dst: usize, n: i32): void {
  const nb = n * 4;
  for (let o = 0; o < nb; o += 16) {
    const ou = <usize>o;
    const r = load<f32>(src + ou);
    const g = load<f32>(src + ou + 4);
    const b = load<f32>(src + ou + 8);
    const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
    store<f32>(dst + ou, l);
    store<f32>(dst + ou + 4, l);
    store<f32>(dst + ou + 8, l);
    store<f32>(dst + ou + 12, load<f32>(src + ou + 12));
  }
}

export function blurChan(dst: usize, tmp: usize, w: i32, h: i32,
                         r: f32, c: i32, passes: i32): void {
  const ri = <i32>Mathf.round(Mathf.max(r, <f32>0.0));
  if (ri < 1) return;
  if (passes < 1) passes = 1;
  for (let p = 0; p < passes; p++) {
    boxH1(dst, tmp, w, h, ri, c);
    boxV1(tmp, dst, w, h, ri, c);
  }
}

export function lumaAt(ptr: usize, w: i32, h: i32, x: i32, y: i32, mode: i32): f32 {
  return sampleEdge(ptr, w, h, x, y, 0, mode);
}

// ---------------------------------------------------------------------------
// Coarse zoom estimate between two frames, used by the motion-curve effects.
// Returns the log scale of `nb` relative to `cur` (positive: nb is larger),
// searching symmetric around 1 so static frames come back at ~0.

export function estimateLogScale(cur: usize, nb: usize, w: i32, h: i32,
                                 cx: f32, cy: f32, maxAbs: f32): f32 {
  const G: i32 = 40;
  const steps: i32 = 26;
  let best: f32 = 0.0;
  let bestErr: f32 = 1e30;
  let second: f32 = 0.0;
  for (let i = 0; i <= steps; i++) {
    const s = -maxAbs + (maxAbs + maxAbs) * (<f32>i / <f32>steps);
    const k = Mathf.exp(-s);
    let err: f32 = 0.0;
    for (let gy = 0; gy < G; gy++) {
      const py = (<f32>gy + 0.5) * <f32>h / <f32>G;
      const ddy = py - cy;
      for (let gx = 0; gx < G; gx++) {
        const px = (<f32>gx + 0.5) * <f32>w / <f32>G;
        const qx = cx + (px - cx) * k;
        const qy = cy + ddy * k;
        const a = sampleBilinear(cur, w, h, qx, qy, 0, 2);
        const b = sampleBilinear(nb, w, h, px, py, 0, 2);
        const d = a - b;
        err += d < 0.0 ? -d : d;
      }
    }
    if (err < bestErr) { second = bestErr; bestErr = err; best = s; }
  }
  // Confidence: a flat minimum means the frame did not move.
  if (second < 1e30 && bestErr > 0.0 && second / bestErr < 1.02) {
    if (Mathf.abs(best) < maxAbs * 0.35) best = 0.0;
  }
  return best;
}
