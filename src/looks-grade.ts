// Magic Bullet Looks: the per-pixel half of the tool set.
//
// Every tool here reads the frame and paints its result back over the same
// buffer, one pixel at a time, so a chain of them costs one pass each and no
// scratch memory. The spatial tools (blurs, distortions, grain) live in
// `looks-spatial.ts` and are dispatched from there when this module says it is
// not its own.
//
// Parameters arrive as a raw f32 block whose layout is the vendor's own, which
// is why the indices look arbitrary: each one was read off the payload and
// checked against the range the presets actually use.

import {
  T_expo, T_cont, T_logc, T_shad, T_shol, T_ashl, T_lift, T_blby, T_nbby,
  T_2stp, T_3stp, T_3wcc, T_husa, T_satu, T_rhsl, T_csta, T_lgg2, T_lggn,
  T_4way, T_mjo2, T_cmix, T_duto, T_fltr, T_grex, T_vign, T_spex, T_ssfl,
  T_filn, T_filp, T_huey, T_crv2, T_curv, T_cmap, T_wmcl, T_shfl, T_flex,
  T_Clar, T_lenv
} from "./looks-data";
import {
  clamp01, clampf, mixf, smoothstep, luma709, overlay, hash2
} from "./core";

const PI: f32 = 3.141592653589793;

// The parameter block handed to a tool is a fixed 256-slot window refilled for
// every tool in the chain. `argN` is how many slots the current tool actually
// wrote: past that the vendor's own default is used, which is what keeps a tool
// that stores eleven of its 228 parameters from reading its neighbour's.
export let argN: i32 = 0;
export function setArgN(k: i32): void { argN = k; }

@inline function g(a: usize, i: i32): f32 {
  return i < argN ? load<f32>(a + <usize>i * 4) : 0.0;
}

// A parameter the vendor leaves at zero means "no change"; these three read a
// slot that some versions of the tool do not write.
@inline function gd(a: usize, i: i32, d: f32): f32 {
  return i >= 0 && i < argN ? load<f32>(a + <usize>i * 4) : d;
}

// ---------------------------------------------------------------------------
// shared curve pieces

// Three soft lobes over the tone range. `ps` is (shadows, midtones, highlights)
// in units where +-1 is a strong push, so every tool that has a three-way
// control can share one implementation.
@inline function tone3(v: f32, sh: f32, mid: f32, hi: f32): f32 {
  const a: f32 = v < 0.0 ? 0.0 : (v > 1.0 ? 1.0 : v);
  const ws: f32 = (1.0 - a) * (1.0 - a);
  const wm: f32 = 1.0 - (a + a - 1.0) * (a + a - 1.0);
  const wh: f32 = a * a;
  return <f32>(v + (sh * ws + mid * wm + hi * wh) * 0.45);
}

@inline function contrastAt(v: f32, c: f32, pivot: f32): f32 {
  if (c == 0.0) return v;
  const p: f32 = pivot < 0.02 ? 0.02 : (pivot > 0.98 ? 0.98 : pivot);
  const x: f32 = v / p;
  if (x <= 0.0) return 0.0;
  const e: f32 = 1.0 + c * 1.6;
  return <f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(<f32>(p * Mathf.pow(x, e < 0.05 ? 0.05 : e)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));
}

// Weight of a hue band: bands sit 45 degrees apart on a 0..1 wheel.
@inline function bandW(h: f32, c: f32): f32 {
  let d: f32 = Mathf.abs(h - c);
  if (d > 0.5) d = 1.0 - d;
  const t: f32 = clamp01(1.0 - d * 7.0);
  return t * t * (3.0 - 2.0 * t);
}

const hsl = new StaticArray<f32>(3);

@inline function toHsl(r: f32, gg: f32, b: f32): void {
  const mx: f32 = Mathf.max(Mathf.max(r, gg), b);
  const mn: f32 = Mathf.min(Mathf.min(r, gg), b);
  const l: f32 = (mx + mn) * 0.5;
  hsl[2] = l;
  const d: f32 = mx - mn;
  if (d <= 1e-6) { hsl[0] = 0.0; hsl[1] = 0.0; return; }
  hsl[1] = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
  let h: f32;
  if (mx == r) h = (gg - b) / d + (gg < b ? 6.0 : 0.0);
  else if (mx == gg) h = (b - r) / d + 2.0;
  else h = (r - gg) / d + 4.0;
  hsl[0] = h / 6.0;
}

@inline function hue2rgb(p: f32, q: f32, t0: f32): f32 {
  let t: f32 = t0;
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

const rgbOut = new StaticArray<f32>(3);

@inline function fromHsl(h: f32, s: f32, l: f32): void {
  if (s <= 1e-6) { rgbOut[0] = l; rgbOut[1] = l; rgbOut[2] = l; return; }
  const q: f32 = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  const p: f32 = 2.0 * l - q;
  rgbOut[0] = hue2rgb(p, q, h + 1.0 / 3.0);
  rgbOut[1] = hue2rgb(p, q, h);
  rgbOut[2] = hue2rgb(p, q, h - 1.0 / 3.0);
}

// ---------------------------------------------------------------------------
// exposure and tone

function tExpo(cur: usize, n: i32, a: usize): void {
  const k: f32 = Mathf.pow(2.0, g(a, 0));
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) * k);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) * k);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) * k);
  }
}

function tCont(cur: usize, n: i32, a: usize): void {
  const c: f32 = g(a, 0);
  const piv: f32 = gd(a, 1, 0.18);
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 0.0));
  if (c == 0.0 && ex == 1.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, contrastAt(load<f32>(cur + u) * ex, c, piv));
    store<f32>(cur + u + 4, contrastAt(load<f32>(cur + u + 4) * ex, c, piv));
    store<f32>(cur + u + 8, contrastAt(load<f32>(cur + u + 8) * ex, c, piv));
  }
}

// S Curve. The vendor stores black/white points to compress the input into and
// a gamma-ish brightness that sits near 0.55 at unity.
function tLogc(cur: usize, n: i32, a: usize): void {
  const c: f32 = clampf(g(a, 0) * 0.5, -0.9, 1.1);
  const mid: f32 = clampf(gd(a, 1, 0.5), 0.05, 1.0);
  const bright: f32 = gd(a, 2, 0.55);
  const bp: f32 = clampf(gd(a, 3, 0.0), 0.0, 0.3);
  const wp: f32 = clampf(gd(a, 4, 1.0), 0.4, 4.0);
  const gam: f32 = clampf(1.0 / (bright * 2.0 > 0.05 ? bright * 2.0 : 0.05), 0.25, 4.0);
  const span: f32 = wp - bp > 1e-4 ? wp - bp : 1e-4;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    for (let c2 = 0; c2 < 3; c2++) {
      let v: f32 = load<f32>(cur + u + <usize>(c2 * 4));
      v = clamp01((v - bp) / span);
      v = Mathf.pow(v, gam);
      // Pivot the S curve at the midpoint without breaking black and white.
      const s: f32 = smoothstep(0.0, 1.0, v);
      v = mixf(v, s, c);
      const shaped: f32 = clamp01(v + (0.5 - mid) * 0.35);
      store<f32>(cur + u + <usize>(c2 * 4), shaped);
    }
  }
}

function tShad(cur: usize, n: i32, a: usize): void {
  const sh: f32 = g(a, 0), hi: f32 = gd(a, 1, 0.0);
  if (sh == 0.0 && hi == 0.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    const ws: f32 = (1.0 - l) * (1.0 - l);
    const wh: f32 = l * l;
    const k: f32 = 1.0 + sh * ws * 0.9 + hi * wh * 0.9;
    store<f32>(cur + u, r * k);
    store<f32>(cur + u + 4, gg * k);
    store<f32>(cur + u + 8, b * k);
  }
}

@inline function shoulder(v: f32, start: f32, top: f32): f32 {
  if (v <= start) return v;
  const range: f32 = top - start;
  if (range <= 1e-4) return start;
  return start + range * (1.0 - Mathf.exp(-(v - start) / range));
}

function tShol(cur: usize, n: i32, a: usize): void {
  const start: f32 = clampf(g(a, 0), 0.05, 0.99);
  const top: f32 = Mathf.max(gd(a, 1, 1.6), start + 0.05);
  const m: f32 = clamp01(gd(a, 2, 100.0) / 100.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, mixf(load<f32>(cur + u), shoulder(load<f32>(cur + u), start, top), m));
    store<f32>(cur + u + 4, mixf(load<f32>(cur + u + 4), shoulder(load<f32>(cur + u + 4), start, top), m));
    store<f32>(cur + u + 8, mixf(load<f32>(cur + u + 8), shoulder(load<f32>(cur + u + 8), start, top), m));
  }
}

function tAshl(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(g(a, 0) / 100.0);
  if (m <= 0.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, mixf(load<f32>(cur + u), shoulder(load<f32>(cur + u), 0.86, 1.35), m));
    store<f32>(cur + u + 4, mixf(load<f32>(cur + u + 4), shoulder(load<f32>(cur + u + 4), 0.86, 1.35), m));
    store<f32>(cur + u + 8, mixf(load<f32>(cur + u + 8), shoulder(load<f32>(cur + u + 8), 0.86, 1.35), m));
  }
}

// Crush: per-channel gamma with a small gain, so the shadows fold first.
function tLift(cur: usize, n: i32, a: usize): void {
  const gam: f32 = clampf(g(a, 0), 0.2, 5.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  const kr: f32 = gd(a, 2, 1.0), kg: f32 = gd(a, 3, 1.0), kb: f32 = gd(a, 4, 1.0);
  const inv: f32 = 1.0 / gam;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let v: f32 = load<f32>(cur + u) * ex * kr;
    store<f32>(cur + u, v > 0.0 ? Mathf.pow(v, inv) : v);
    v = load<f32>(cur + u + 4) * ex * kg;
    store<f32>(cur + u + 4, v > 0.0 ? Mathf.pow(v, inv) : v);
    v = load<f32>(cur + u + 8) * ex * kb;
    store<f32>(cur + u + 8, v > 0.0 ? Mathf.pow(v, inv) : v);
  }
}

// ---------------------------------------------------------------------------
// bleach bypass: the silver record is the luma, printed on top of the colour

function bleach(cur: usize, n: i32, a: usize, k: f32, invert: bool): void {
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u) * ex;
    let gg: f32 = load<f32>(cur + u + 4) * ex;
    let b: f32 = load<f32>(cur + u + 8) * ex;
    const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    if (invert) {
      // Negative bypass lifts the black while printing the silver record: a
      // contrastier, dustier image with the colour pulled back.
      r = mixf(clamp01(r), clamp01(overlay(clamp01(r), l)), k);
      gg = mixf(clamp01(gg), clamp01(overlay(clamp01(gg), l)), k);
      b = mixf(clamp01(b), clamp01(overlay(clamp01(b), l)), k);
      const lift: f32 = 0.12 * k;
      store<f32>(cur + u, r * (1.0 - lift) + lift * l);
      store<f32>(cur + u + 4, gg * (1.0 - lift) + lift * l);
      store<f32>(cur + u + 8, b * (1.0 - lift) + lift * l);
    } else {
      store<f32>(cur + u, mixf(r, overlay(clamp01(r), l) * 1.15, k));
      store<f32>(cur + u + 4, mixf(gg, overlay(clamp01(gg), l) * 1.15, k));
      store<f32>(cur + u + 8, mixf(b, overlay(clamp01(b), l) * 1.15, k));
    }
  }
}

function tBlby(cur: usize, n: i32, a: usize): void {
  bleach(cur, n, a, clamp01(g(a, 0) / 100.0), false);
}

function tNbby(cur: usize, n: i32, a: usize): void {
  bleach(cur, n, a, clamp01(g(a, 0) / 100.0), true);
}

// ---------------------------------------------------------------------------
// the strip processes

// Two strip: no blue record, so blue is rebuilt from red and green and the
// image goes warm. Sensitivity says how much of the blue is replaced.
function t2stp(cur: usize, n: i32, a: usize): void {
  const s: f32 = clamp01(g(a, 0) / 100.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u) * ex;
    const gg: f32 = load<f32>(cur + u + 4) * ex;
    let b: f32 = load<f32>(cur + u + 8) * ex;
    const made: f32 = (r * 0.35 + gg * 0.65) * 0.72;
    b = mixf(b, made, s);
    store<f32>(cur + u, r * (1.0 + s * 0.06));
    store<f32>(cur + u + 4, gg * (1.0 + s * 0.02));
    store<f32>(cur + u + 8, b);
  }
}

// Three strip: the full trichrome look is mostly a saturated, slightly
// cross-talked matrix.
function t3stp(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(g(a, 0));
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  if (m <= 0.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u) * ex;
    const gg: f32 = load<f32>(cur + u + 4) * ex;
    const b: f32 = load<f32>(cur + u + 8) * ex;
    const l: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    const s: f32 = 1.0 + 0.55 * m;
    const nr: f32 = l + (r - l) * s, ng: f32 = l + (gg - l) * s, nb: f32 = l + (b - l) * s;
    store<f32>(cur + u, mixf(r, nr * 1.02 + ng * 0.01, m));
    store<f32>(cur + u + 4, mixf(gg, ng * 1.01, m));
    store<f32>(cur + u + 8, mixf(b, nb * 0.98 + nr * 0.02, m));
  }
}

// Colour Ranges: one gain per zone per channel, weighted by the luminance.
function t3wcc(cur: usize, n: i32, a: usize): void {
  const wS: f32 = g(a, 0), wM: f32 = g(a, 1), wH: f32 = g(a, 2);
  const m: f32 = clamp01(gd(a, 3, 100.0) / 100.0);
  const kS = [g(a, 4), g(a, 5), g(a, 6)];
  const kM = [g(a, 7), g(a, 8), g(a, 9)];
  const kH = [g(a, 10), g(a, 11), g(a, 12)];
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const l: f32 = clamp01(luma709(load<f32>(cur + u), load<f32>(cur + u + 4), load<f32>(cur + u + 8)));
    const w = [wS * (1.0 - l), wM * (1.0 - Mathf.abs(l * 2.0 - 1.0)), wH * l];
    for (let c = 0; c < 3; c++) {
      let f: f32 = 0.0, sum: f32 = 0.0;
      f += w[0] * (kS[c] - 1.0); sum += w[0];
      f += w[1] * (kM[c] - 1.0); sum += w[1];
      f += w[2] * (kH[c] - 1.0); sum += w[2];
      const gain: f32 = 1.0 + (sum > 1e-4 ? f / sum : 0.0) * m;
      const v: f32 = load<f32>(cur + u + <usize>(c * 4));
      store<f32>(cur + u + <usize>(c * 4), v * gain);
    }
  }
}

// ---------------------------------------------------------------------------
// hue tools

function tHusa(cur: usize, n: i32, a: usize): void {
  const hue: f32 = g(a, 0) / 360.0;
  const sat: f32 = clampf(g(a, 1) / 100.0, 0.0, 4.0);
  if (hue == 0.0 && sat == 1.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    if (r <= 0.0 && gg <= 0.0 && b <= 0.0) continue;
    toHsl(r, gg, b);
    let h: f32 = hsl[0] + hue;
    h = h - Mathf.floor(h);
    fromHsl(h, clamp01(hsl[1] * sat), hsl[2]);
    store<f32>(cur + u, rgbOut[0]);
    store<f32>(cur + u + 4, rgbOut[1]);
    store<f32>(cur + u + 8, rgbOut[2]);
  }
}

function tSatu(cur: usize, n: i32, a: usize): void {
  const sat: f32 = clampf(g(a, 0) / 100.0, 0.0, 4.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  if (sat == 1.0 && ex == 1.0) return;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u) * ex, gg: f32 = load<f32>(cur + u + 4) * ex, b: f32 = load<f32>(cur + u + 8) * ex;
    const l: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    store<f32>(cur + u, l + (r - l) * sat);
    store<f32>(cur + u + 4, l + (gg - l) * sat);
    store<f32>(cur + u + 8, l + (b - l) * sat);
  }
}

// Hue band centres on a 0..1 wheel: red, orange, yellow, green, cyan, blue,
// purple, magenta. Each band is one eighth of the wheel; the gaps are where
// the vendor also has its own handles.
const BAND_C = new StaticArray<f32>(8);
BAND_C[0] = 0.0; BAND_C[1] = 1.0 / 12.0; BAND_C[2] = 2.0 / 12.0;
BAND_C[3] = 4.0 / 12.0; BAND_C[4] = 0.5; BAND_C[5] = 8.0 / 12.0;
BAND_C[6] = 9.5 / 12.0; BAND_C[7] = 11.0 / 12.0;

function tRhsl(cur: usize, n: i32, a: usize): void {
  const mh: f32 = g(a, 0) / 360.0, ms: f32 = g(a, 1) / 100.0, ml: f32 = g(a, 2) / 100.0;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    if (r <= 0.0 && gg <= 0.0 && b <= 0.0) continue;
    toHsl(r, gg, b);
    let h: f32 = hsl[0], s: f32 = hsl[1], l: f32 = hsl[2];
    let dh: f32 = mh, ds: f32 = ms, dl: f32 = ml;
    for (let k = 0; k < 8; k++) {
      const w: f32 = bandW(h, BAND_C[k]);
      if (w <= 0.0) continue;
      dh += (g(a, 3 + k) / 360.0) * w;
      ds += (g(a, 11 + k) / 100.0) * w;
      dl += (g(a, 19 + k) / 100.0) * w;
    }
    h = h + dh;
    h = h - Mathf.floor(h);
    fromHsl(h, clamp01(s * (1.0 + ds)), clamp01(l * (1.0 + dl)));
    store<f32>(cur + u, rgbOut[0]);
    store<f32>(cur + u + 4, rgbOut[1]);
    store<f32>(cur + u + 8, rgbOut[2]);
  }
}

// Huenity: the same bands, but the mask also gates on saturation and luma, and
// the goal is to pull a range towards one hue rather than to correct it.
function tHuey(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(g(a, 0) / 100.0);
  if (m <= 0.0) return;
  const unifyH: f32 = clamp01(g(a, 1) / 100.0);
  const unifyS: f32 = clamp01(g(a, 2) / 100.0);
  const hc: f32 = gd(a, 3, 0.0);
  const hrM: f32 = gd(a, 4, 0.12), hrP: f32 = gd(a, 5, 0.12);
  const hsM: f32 = gd(a, 6, 0.1), hsP: f32 = gd(a, 7, 0.1);
  const sc: f32 = gd(a, 8, 0.5), srM: f32 = gd(a, 9, 0.5), srP: f32 = gd(a, 10, 0.5);
  const ssM: f32 = gd(a, 11, 0.0), ssP: f32 = gd(a, 12, 0.0);
  const lc: f32 = gd(a, 13, 0.5), lrM: f32 = gd(a, 14, 0.5), lrP: f32 = gd(a, 15, 0.5);
  const lsM: f32 = gd(a, 16, 0.0), lsP: f32 = gd(a, 17, 0.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    if (r <= 0.0 && gg <= 0.0 && b <= 0.0) continue;
    toHsl(r, gg, b);
    const h: f32 = hsl[0], s: f32 = hsl[1], l: f32 = hsl[2];
    // Distance from the band centre, wrapped, soft on each side.
    let dh: f32 = h - hc;
    if (dh > 0.5) dh -= 1.0;
    if (dh < -0.5) dh += 1.0;
    const wH = dh < -hrM ? clamp01(1.0 - (-dh - hrM) / (hsM > 1e-4 ? hsM : 1e-4))
             : (dh > hrP ? clamp01(1.0 - (dh - hrP) / (hsP > 1e-4 ? hsP : 1e-4)) : 1.0);
    const dl: f32 = l - lc;
    const wL = dl < -lrM ? clamp01(1.0 - (-dl - lrM) / (lsM > 1e-4 ? lsM : 1e-4))
             : (dl > lrP ? clamp01(1.0 - (dl - lrP) / (lsP > 1e-4 ? lsP : 1e-4)) : 1.0);
    const ds: f32 = s - sc;
    const wS = ds < -srM ? clamp01(1.0 - (-ds - srM) / (ssM > 1e-4 ? ssM : 1e-4))
             : (ds > srP ? clamp01(1.0 - (ds - srP) / (ssP > 1e-4 ? ssP : 1e-4)) : 1.0);
    const w: f32 = m * wH * wL * wS;
    if (w <= 0.0) continue;
    const nh: f32 = mixf(h, hc, unifyH * w);
    const ns: f32 = mixf(s, sc, unifyS * w);
    fromHsl(nh, clamp01(ns), l);
    store<f32>(cur + u, mixf(r, rgbOut[0], 1.0));
    store<f32>(cur + u + 4, mixf(gg, rgbOut[1], 1.0));
    store<f32>(cur + u + 8, mixf(b, rgbOut[2], 1.0));
  }
}

// ---------------------------------------------------------------------------
// three-way colour correctors
//
// All of them share the same shape: gains per zone per channel, because that is
// what the vendor stores. Gamma space factors that are exactly 1.0 mean "print",
// anything else means the wheel was touched in a different response curve, so
// the gain is applied as a power.

@inline function zoneGain(l: f32, sh: f32, md: f32, hi: f32): f32 {
  const a: f32 = clamp01(l);
  const ws: f32 = (1.0 - a) * (1.0 - a) * (1.0 - a);
  const wm: f32 = 1.0 - Mathf.abs(a * 2.0 - 1.0);
  const wh: f32 = a * a * a;
  const s: f32 = ws + wm + wh;
  return <f32>(s > 1e-5 ? (sh * ws + md * wm + hi * wh) / s : 1.0);
}

function threeway(cur: usize, n: i32, a: usize, base: i32, strength: f32, gamma: f32): void {
  const sr: f32 = g(a, base), sg: f32 = g(a, base + 1), sb: f32 = g(a, base + 2);
  const mr: f32 = g(a, base + 3), mg: f32 = g(a, base + 4), mb: f32 = g(a, base + 5);
  const hr: f32 = g(a, base + 6), hg: f32 = g(a, base + 7), hb: f32 = g(a, base + 8);
  if (sr == 1.0 && sg == 1.0 && sb == 1.0 && mr == 1.0 && mg == 1.0 && mb == 1.0 &&
      hr == 1.0 && hg == 1.0 && hb == 1.0) return;
  const powMode: f32 = gamma > 1.5;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    const kr: f32 = mixf(1.0, zoneGain(l, sr, mr, hr), strength);
    const kg: f32 = mixf(1.0, zoneGain(l, sg, mg, hg), strength);
    const kb: f32 = mixf(1.0, zoneGain(l, sb, mb, hb), strength);
    if (powMode) {
      store<f32>(cur + u, r > 0.0 ? Mathf.pow(r, kr) : r);
      store<f32>(cur + u + 4, gg > 0.0 ? Mathf.pow(gg, kg) : gg);
      store<f32>(cur + u + 8, b > 0.0 ? Mathf.pow(b, kb) : b);
    } else {
      store<f32>(cur + u, r * kr);
      store<f32>(cur + u + 4, gg * kg);
      store<f32>(cur + u + 8, b * kb);
    }
  }
}

function tLgg2(cur: usize, n: i32, a: usize): void {
  const strength: f32 = clamp01(gd(a, 1, 100.0) / 100.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 0.0));
  if (ex != 1.0) tExpoScale(cur, n, ex);
  threeway(cur, n, a, 3, strength, gd(a, 0, 1.0));
}

function tLggn(cur: usize, n: i32, a: usize): void {
  const strength: f32 = clamp01(gd(a, 1, 100.0) / 100.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 0.0));
  const lr: f32 = gd(a, 3, 1.0), lg: f32 = gd(a, 4, 1.0), lb: f32 = gd(a, 5, 1.0);
  const gr: f32 = gd(a, 6, 1.0), gg2: f32 = gd(a, 7, 1.0), gb: f32 = gd(a, 8, 1.0);
  const nr: f32 = gd(a, 9, 1.0), ng: f32 = gd(a, 10, 1.0), nb: f32 = gd(a, 11, 1.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const l: f32 = clamp01(luma709(load<f32>(cur + u), load<f32>(cur + u + 4), load<f32>(cur + u + 8)));
    const ws: f32 = (1.0 - l) * (1.0 - l), wg: f32 = 1.0 - Mathf.abs(l * 2.0 - 1.0), wh: f32 = l * l;
    const s: f32 = ws + wg + wh > 1e-5 ? ws + wg + wh : 1.0;
    for (let c = 0; c < 3; c++) {
      const lift: f32 = c == 0 ? lr : (c == 1 ? lg : lb);
      const gam: f32 = c == 0 ? gr : (c == 1 ? gg2 : gb);
      const gain: f32 = c == 0 ? nr : (c == 1 ? ng : nb);
      const f: f32 = (lift * ws + gam * wg + gain * wh) / s;
      const v: f32 = load<f32>(cur + u + <usize>(c * 4)) * ex;
      const out: f32 = v * mixf(1.0, f, strength);
      store<f32>(cur + u + <usize>(c * 4), out);
    }
  }
}

function tExpoScale(cur: usize, n: i32, k: f32): void {
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) * k);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) * k);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) * k);
  }
}

// 4-Way Colour: the same three zones plus a global gain and a per-zone
// saturation, all scaled by one strength.
function t4way(cur: usize, n: i32, a: usize): void {
  const ex: f32 = Mathf.pow(2.0, g(a, 0));
  const con: f32 = g(a, 1);
  const m: f32 = clamp01(g(a, 2) / 100.0);
  const kH = [g(a, 3), g(a, 4), g(a, 5)], sH: f32 = g(a, 6) / 100.0;
  const kM = [g(a, 7), g(a, 8), g(a, 9)], sM: f32 = g(a, 10) / 100.0;
  const kS = [g(a, 11), g(a, 12), g(a, 13)], sS: f32 = g(a, 14) / 100.0;
  const kG = [g(a, 15), g(a, 16), g(a, 17)];
  const mid: f32 = clampf(gd(a, 19, 0.435), 0.05, 0.95);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u) * ex, gg: f32 = load<f32>(cur + u + 4) * ex, b: f32 = load<f32>(cur + u + 8) * ex;
    const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    let ws: f32 = 1.0 - smoothstep(0.0, mid, l);
    let wh: f32 = smoothstep(mid, 1.0, l);
    let wm: f32 = clamp01(1.0 - ws - wh);
    const tot: f32 = ws + wm + wh;
    if (tot > 1e-5) { ws /= tot; wm /= tot; wh /= tot; }
    for (let c = 0; c < 3; c++) {
      const kr: f32 = 1.0 + ((kS[c] - 1.0) * ws + (kM[c] - 1.0) * wm + (kH[c] - 1.0) * wh) * m;
      const kg: f32 = 1.0 + (kG[c] - 1.0) * m;
      const v: f32 = c == 0 ? r : (c == 1 ? gg : b);
      store<f32>(cur + u + <usize>(c * 4), contrastAt(v * kr * kg, con * m, mid));
    }
    const sat: f32 = 1.0 + ((sS - 1.0) * ws + (sM - 1.0) * wm + (sH - 1.0) * wh) * m;
    if (sat != 1.0) {
      r = load<f32>(cur + u); gg = load<f32>(cur + u + 4); b = load<f32>(cur + u + 8);
      const l2: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
      store<f32>(cur + u, l2 + (r - l2) * sat);
      store<f32>(cur + u + 4, l2 + (gg - l2) * sat);
      store<f32>(cur + u + 8, l2 + (b - l2) * sat);
    }
  }
}

// Colorista: exposure, three-way wheels, saturation, temperature and an HSL
// trim. The long tail (curve groups, SatxLum tables) is not read: across all
// 89 chains it is zero except for a handful of slots.
function tCsta(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(gd(a, 1, 100.0) / 100.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 0.0));
  const sat: f32 = clampf(gd(a, 12, 100.0) / 100.0, 0.0, 4.0);
  const temp: f32 = gd(a, 216, 0.0) / 100.0;
  const tint: f32 = gd(a, 217, 0.0) / 100.0;
  const hue: f32 = gd(a, 220, 0.0) / 360.0;
  const con: f32 = gd(a, 37, 0.0);
  const sh: f32 = gd(a, 38, 0.0), md: f32 = gd(a, 39, 0.0), hi: f32 = gd(a, 40, 0.0);
  const hasBands: f32 = gd(a, 13, 0.0) != 0.0 || gd(a, 21, 0.0) != 0.0 || gd(a, 29, 0.0) != 0.0;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u) * ex, gg: f32 = load<f32>(cur + u + 4) * ex, b: f32 = load<f32>(cur + u + 8) * ex;
    const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    // three-way wheels at 3..11
    const kr: f32 = zoneGain(l, gd(a, 3, 1.0), gd(a, 6, 1.0), gd(a, 9, 1.0));
    const kg: f32 = zoneGain(l, gd(a, 4, 1.0), gd(a, 7, 1.0), gd(a, 10, 1.0));
    const kb: f32 = zoneGain(l, gd(a, 5, 1.0), gd(a, 8, 1.0), gd(a, 11, 1.0));
    r *= mixf(1.0, kr, m); gg *= mixf(1.0, kg, m); b *= mixf(1.0, kb, m);
    // tone curve group 1
    if (con != 0.0 || sh != 0.0 || md != 0.0 || hi != 0.0) {
      r = contrastAt(tone3(r, sh, md, hi), con, 0.5);
      gg = contrastAt(tone3(gg, sh, md, hi), con, 0.5);
      b = contrastAt(tone3(b, sh, md, hi), con, 0.5);
    }
    // temperature and tint
    if (temp != 0.0 || tint != 0.0) {
      r *= 1.0 + temp * 0.35;
      b *= 1.0 - temp * 0.35;
      gg *= 1.0 - tint * 0.25;
    }
    const l2: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    r = l2 + (r - l2) * sat;
    gg = l2 + (gg - l2) * sat;
    b = l2 + (b - l2) * sat;
    if (hasBands) {
      toHsl(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
      let h: f32 = hsl[0] + hue, s: f32 = hsl[1], li: f32 = hsl[2];
      let ds: f32 = 0.0, dl: f32 = 0.0;
      for (let k = 0; k < 8; k++) {
        const w: f32 = bandW(h, BAND_C[k]);
        if (w <= 0.0) continue;
        h += (gd(a, 13 + k, 0.0) / 360.0) * w;
        ds += (gd(a, 21 + k, 0.0) / 100.0) * w;
        dl += (gd(a, 29 + k, 0.0) / 100.0) * w;
      }
      h -= Mathf.floor(h);
      fromHsl(h, clamp01(s * (1.0 + ds)), clamp01(li * (1.0 + dl)));
      r = mixf(r, rgbOut[0], m);
      gg = mixf(gg, rgbOut[1], m);
      b = mixf(b, rgbOut[2], m);
    }
    store<f32>(cur + u, r);
    store<f32>(cur + u + 4, gg);
    store<f32>(cur + u + 8, b);
  }
}

// Mojo II: the whole tool is one temper, so it is built as exposure, then a
// cool/warm and green/magenta axis, then punch (contrast plus saturation),
// bleach and fade.
function tMjo2(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(gd(a, 11, 100.0) / 100.0);
  const mojo: f32 = g(a, 0) / 100.0;
  const tint: f32 = g(a, 1) / 100.0;
  const punch: f32 = g(a, 2) / 100.0;
  const bleachAmt: f32 = g(a, 3) / 100.0;
  const fade: f32 = g(a, 4) / 100.0;
  const blueSq: f32 = g(a, 5) / 100.0;
  const ex: f32 = Mathf.pow(2.0, gd(a, 7, 0.0));
  const cw: f32 = gd(a, 8, 0.0) / 100.0;
  const gm: f32 = gd(a, 9, 0.0) / 100.0;
  const skin: f32 = gd(a, 10, 0.0) / 100.0;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u) * ex, gg: f32 = load<f32>(cur + u + 4) * ex, b: f32 = load<f32>(cur + u + 8) * ex;
    const l0: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    r *= 1.0 + (cw + mojo * 0.1) * 0.3;
    b *= 1.0 - (cw + mojo * 0.1) * 0.3;
    gg *= 1.0 + (gm - tint) * 0.25;
    if (blueSq > 0.0) b *= 1.0 - blueSq * (1.0 - l0) * 0.5;
    if (skin != 0.0) {
      toHsl(r, gg, b);
      const w: f32 = bandW(hsl[0], 0.07);
      hsl[1] *= 1.0 + skin * w * 0.5;
      hsl[0] += skin * w * 0.01;
      fromHsl(hsl[0] - Mathf.floor(hsl[0]), clamp01(hsl[1]), hsl[2]);
      r = rgbOut[0]; gg = rgbOut[1]; b = rgbOut[2];
    }
    const c: f32 = 1.0 + punch * 0.5;
    r = contrastAt(tone3(r, 0.0, 0.0, 0.0), c - 1.0, 0.5);
    gg = contrastAt(tone3(gg, 0.0, 0.0, 0.0), c - 1.0, 0.5);
    b = contrastAt(tone3(b, 0.0, 0.0, 0.0), c - 1.0, 0.5);
    const l: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    const s: f32 = 1.0 + punch * 0.4;
    r = l + (r - l) * s; gg = l + (gg - l) * s; b = l + (b - l) * s;
    if (bleachAmt != 0.0) {
      const lb: f32 = clamp01(l);
      r = mixf(r, overlay(clamp01(r), lb) * 1.1, clamp01(bleachAmt));
      gg = mixf(gg, overlay(clamp01(gg), lb) * 1.1, clamp01(bleachAmt));
      b = mixf(b, overlay(clamp01(b), lb) * 1.1, clamp01(bleachAmt));
    }
    if (fade != 0.0) {
      const f: f32 = clamp01(fade) * 0.35;
      r = r * (1.0 - f) + f * 0.08;
      gg = gg * (1.0 - f) + f * 0.085;
      b = b * (1.0 - f) + f * 0.1;
    }
    store<f32>(cur + u, mixf(load<f32>(cur + u) * ex, r, m));
    store<f32>(cur + u + 4, mixf(load<f32>(cur + u + 4) * ex, gg, m));
    store<f32>(cur + u + 8, mixf(load<f32>(cur + u + 8) * ex, b, m));
  }
}

// ---------------------------------------------------------------------------
// simple colour moves

function tCmix(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(gd(a, 1, 100.0) / 100.0);
  const mono: f32 = gd(a, 2, 0.0) > 0.5;
  const nr = [gd(a, 7, 1.0), gd(a, 8, 0.0), gd(a, 9, 0.0)];
  const ng = [gd(a, 10, 0.0), gd(a, 11, 1.0), gd(a, 12, 0.0)];
  const nb = [gd(a, 13, 0.0), gd(a, 14, 0.0), gd(a, 15, 1.0)];
  const mr = mono ? [gd(a, 4, 0.213), gd(a, 5, 0.715), gd(a, 6, 0.072)] : nr;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    let or_: f32 = r * mr[0] + gg * mr[1] + b * mr[2];
    let og: f32 = r * ng[0] + gg * ng[1] + b * ng[2];
    let ob: f32 = r * nb[0] + gg * nb[1] + b * nb[2];
    if (mono) { og = or_; ob = or_; }
    store<f32>(cur + u, mixf(r, or_, m));
    store<f32>(cur + u + 4, mixf(gg, og, m));
    store<f32>(cur + u + 8, mixf(b, ob, m));
  }
}

function tDuto(cur: usize, n: i32, a: usize): void {
  const hR: f32 = g(a, 0), hG: f32 = g(a, 1), hB: f32 = g(a, 2);
  const sR: f32 = g(a, 4), sG: f32 = g(a, 5), sB: f32 = g(a, 6);
  const bal: f32 = clampf(gd(a, 8, 65.0) / 100.0, 0.0, 1.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    let t: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0));
    t = smoothstep(0.0, 1.0, clamp01((t - (0.5 - bal)) / (bal > 0.05 ? bal : 0.05) * 0.5 + 0.5));
    const l: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    const w: f32 = clamp01(l) * 0.5 + 0.5;
    store<f32>(cur + u, mixf(sR, hR, t) * w);
    store<f32>(cur + u + 4, mixf(sG, hG, t) * w);
    store<f32>(cur + u + 8, mixf(sB, hB, t) * w);
  }
}

function tFltr(cur: usize, n: i32, a: usize): void {
  const r0: f32 = g(a, 0), g0: f32 = g(a, 1), b0: f32 = g(a, 2);
  const ex: f32 = Mathf.pow(2.0, gd(a, 3, 0.0));
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) * r0 * ex);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) * g0 * ex);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) * b0 * ex);
  }
}

function tWmcl(cur: usize, n: i32, a: usize): void {
  const w: f32 = g(a, 0), t: f32 = gd(a, 1, 0.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 0.0));
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) * (1.0 + w * 0.3) * ex);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) * (1.0 + t * 0.2) * ex);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) * (1.0 - w * 0.3) * ex);
  }
}

function tShfl(cur: usize, n: i32, a: usize): void {
  const f: f32 = g(a, 0) / 100.0;
  const kr: f32 = gd(a, 1, 1.0), kg: f32 = gd(a, 2, 1.0), kb: f32 = gd(a, 3, 1.0);
  const add: f32 = f * 0.5;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    store<f32>(cur + u, r + add * (1.0 - clamp01(r)) * kr);
    store<f32>(cur + u + 4, gg + add * (1.0 - clamp01(gg)) * kg);
    store<f32>(cur + u + 8, b + add * (1.0 - clamp01(b)) * kb);
  }
}

function tFlex(cur: usize, n: i32, a: usize): void {
  const boost: f32 = g(a, 0) / 100.0;
  const ex: f32 = Mathf.pow(2.0, gd(a, 1, 0.0));
  const kr: f32 = gd(a, 2, 1.0), kg: f32 = gd(a, 3, 1.0), kb: f32 = gd(a, 4, 1.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u) * ex, gg: f32 = load<f32>(cur + u + 4) * ex, b: f32 = load<f32>(cur + u + 8) * ex;
    // Negative boost is the filter's own veil being subtracted: the darks come
    // up and the image loses a little of its black. Positive adds the veil.
    if (boost < 0.0) {
      const k: f32 = -boost;
      r += k * 1.2 * (1.0 - clamp01(r)) * kr;
      gg += k * 1.2 * (1.0 - clamp01(gg)) * kg;
      b += k * 1.2 * (1.0 - clamp01(b)) * kb;
    } else {
      r += boost * kr; gg += boost * kg; b += boost * kb;
    }
    store<f32>(cur + u, r);
    store<f32>(cur + u + 4, gg);
    store<f32>(cur + u + 8, b);
  }
}

// ---------------------------------------------------------------------------
// curves

// The vendor's curve groups are (contrast, shadows, midtones, highlights) with
// four groups. Group 1 is the master, groups 2..4 are the red, green and blue
// trims; the five control points that follow each group are almost always zero
// and are skipped.
@inline function curveGroup(a: usize, base: i32, v: f32): f32 {
  const con: f32 = g(a, base);
  const sh: f32 = g(a, base + 1), md: f32 = g(a, base + 2), hi: f32 = g(a, base + 3);
  if (con == 0.0 && sh == 0.0 && md == 0.0 && hi == 0.0) return v;
  return contrastAt(tone3(v, sh, md, hi), con, 0.5);
}

function tCurves(cur: usize, n: i32, a: usize, groups: i32): void {
  const identity: f32 = groups == 4;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    if (identity) {
      r = curveGroup(a, 0, r); gg = curveGroup(a, 0, gg); b = curveGroup(a, 0, b);
      r = curveGroup(a, 9, r); gg = curveGroup(a, 18, gg); b = curveGroup(a, 27, b);
    } else {
      // Crv2 puts a gamma-space flag after the four groups; the rest is the same.
      r = curveGroup(a, 0, r); gg = curveGroup(a, 0, gg); b = curveGroup(a, 0, b);
      r = curveGroup(a, 9, r); gg = curveGroup(a, 18, gg); b = curveGroup(a, 27, b);
    }
    store<f32>(cur + u, r);
    store<f32>(cur + u + 4, gg);
    store<f32>(cur + u + 8, b);
  }
}

// ---------------------------------------------------------------------------
// spot and vignette shapes
//
// The centre parameters of the vendor's shape tools are offsets in percent of
// the frame, so they are normalised here and every shape below takes a
// centre in 0..1 plus a radius that runs past 1 at the corners.

@inline function spotMask(dx: f32, dy: f32, radius: f32, falloff: f32): f32 {
  const d: f32 = radius > 1e-4 ? Mathf.sqrt(dx * dx + dy * dy) / radius : 1e9;
  const f: f32 = falloff < 0.02 ? 0.02 : falloff;
  return clamp01(1.0 - smoothstep(1.0 - f, 1.0, d));
}

function tSpex(cur: usize, n: i32, a: usize, w: i32, h: i32): void {
  const stops: f32 = g(a, 0);
  if (stops == 0.0) return;
  const cx: f32 = 0.5 + gd(a, 1, 0.0) / 100.0;
  const cy: f32 = 0.5 + gd(a, 2, 0.0) / 100.0;
  const rad: f32 = Mathf.max(gd(a, 3, 1.0), 0.02);
  const fall: f32 = clampf(gd(a, 5, 0.5), 0.02, 1.0);
  const m: f32 = clamp01(gd(a, 6, 100.0) / 100.0);
  const kr: f32 = gd(a, 7, 1.0), kg: f32 = gd(a, 8, 1.0), kb: f32 = gd(a, 9, 1.0);
  const aspect: f32 = Mathf.max(gd(a, 10, 1.0), 0.05);
  const inv: f32 = gd(a, 11, 0.0) > 0.5;
  const gain: f32 = Mathf.pow(2.0, stops);
  const sx: f32 = 1.0 / aspect;
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + 0.5) / <f32>h - cy;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + 0.5) / <f32>w - cx) * sx;
      let k: f32 = spotMask(nx, ny, rad, fall);
      if (inv) k = 1.0 - k;
      k *= m;
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      const f: f32 = Mathf.pow(gain, k);
      store<f32>(cur + u, load<f32>(cur + u) * ((f - 1.0) * kr + 1.0));
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) * ((f - 1.0) * kg + 1.0));
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) * ((f - 1.0) * kb + 1.0));
    }
  }
}

function tSsfl(cur: usize, n: i32, a: usize, w: i32, h: i32): void {
  const fill: f32 = g(a, 0) / 100.0;
  if (fill == 0.0) return;
  const cx: f32 = 0.5 + gd(a, 1, 0.0) / 100.0;
  const cy: f32 = 0.5 + gd(a, 2, 0.0) / 100.0;
  const rad: f32 = Mathf.max(gd(a, 3, 1.0), 0.02);
  const fall: f32 = clampf(gd(a, 5, 0.5), 0.02, 1.0);
  const m: f32 = clamp01(gd(a, 6, 100.0) / 100.0);
  const aspect: f32 = Mathf.max(gd(a, 10, 1.0), 0.05);
  const sx: f32 = 1.0 / aspect;
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + 0.5) / <f32>h - cy;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + 0.5) / <f32>w - cx) * sx;
      const k: f32 = spotMask(nx, ny, rad, fall) * m * fill;
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      const r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
      store<f32>(cur + u, r + k * (1.0 - clamp01(r)) * gd(a, 7, 1.0));
      store<f32>(cur + u + 4, gg + k * (1.0 - clamp01(gg)) * gd(a, 8, 1.0));
      store<f32>(cur + u + 8, b + k * (1.0 - clamp01(b)) * gd(a, 9, 1.0));
    }
  }
}

// Vignette darkens towards the edge of a radius; Lens Vignette (lenv) is its
// simpler cousin and shares this path with different parameters.
function tVign(cur: usize, n: i32, a: usize, w: i32, h: i32): void {
  const cx: f32 = 0.5 + gd(a, 0, 0.0) / 100.0;
  const cy: f32 = 0.5 + gd(a, 1, 0.0) / 100.0;
  const rad: f32 = Mathf.max(gd(a, 2, 1.0), 0.02);
  const spread: f32 = clamp01(gd(a, 3, 0.5));
  const fall: f32 = clampf(gd(a, 4, 0.5), 0.02, 1.0);
  const m: f32 = clamp01(gd(a, 5, 100.0) / 100.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 6, 0.0));
  const kr: f32 = gd(a, 7, 0.0), kg: f32 = gd(a, 8, 0.0), kb: f32 = gd(a, 9, 0.0);
  const aspect: f32 = Mathf.max(gd(a, 10, 1.0), 0.05);
  const sx: f32 = 1.0 / aspect;
  const inner: f32 = 1.0 - clamp01(spread);
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + 0.5) / <f32>h - cy;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + 0.5) / <f32>w - cx) * sx;
      const d: f32 = Mathf.sqrt(nx * nx + ny * ny) / rad;
      const k: f32 = smoothstep(inner * 0.6, inner * 0.6 + (fall > 0.02 ? fall : 0.02), d) * m;
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      const f: f32 = 1.0 - k;
      store<f32>(cur + u, load<f32>(cur + u) * ex * f * (1.0 - kr * k));
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) * ex * f * (1.0 - kg * k));
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) * ex * f * (1.0 - kb * k));
    }
  }
}

function tLenv(cur: usize, n: i32, a: usize, w: i32, h: i32): void {
  const vig: f32 = g(a, 0) / 100.0;
  const amt: f32 = g(a, 1) / 100.0;
  if (vig <= 0.0) return;
  const cx: f32 = 0.5 + gd(a, 3, 0.0) / 100.0;
  const cy: f32 = 0.5 + gd(a, 4, 0.0) / 100.0;
  const aspect: f32 = Mathf.max(gd(a, 5, 1.0), 0.05);
  const anam: f32 = gd(a, 6, 0.0) / 100.0;
  const sx: f32 = 1.0 / (aspect * (1.0 + anam * 2.0));
  const inner: f32 = 1.0 - amt;
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + 0.5) / <f32>h - cy;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + 0.5) / <f32>w - cx) * sx;
      const d: f32 = Mathf.sqrt(nx * nx + ny * ny) * 1.41421356;
      const k: f32 = smoothstep(inner, 1.0, d) * vig;
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      const f: f32 = 1.0 - k;
      store<f32>(cur + u, load<f32>(cur + u) * f);
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) * f);
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) * f);
    }
  }
}

// ---------------------------------------------------------------------------
// film stocks

// Film Negative and Film Print differ only in the direction of the stock's
// bias, so one implementation covers both: the stock index picks a warm/cool
// and a shadow tint, then exposure, contrast, saturation and a strength blend
// finish it.
@inline function stockBias(stock: i32, out: StaticArray<f32>): void {
  // A short table of the stocks the presets actually reference, as a
  // temperature on red against blue plus a green bias.
  const t = <f32>((stock * 37) % 11 - 5) / 5.0;
  out[0] = t * 0.12;
  out[1] = <f32>((stock * 53) % 7 - 3) / 3.0 * 0.06;
  out[2] = -t * 0.12;
}

const bias = new StaticArray<f32>(3);

function tFilm(cur: usize, n: i32, a: usize, print: bool): void {
  const stock = <i32>Mathf.round(g(a, 0));
  const temp: f32 = g(a, 1) / 100.0;
  const tint: f32 = gd(a, 2, 0.0) / 100.0;
  const ex: f32 = Mathf.pow(2.0, gd(a, 3, 0.0));
  const con: f32 = gd(a, 4, 0.0) / 100.0;
  const sat: f32 = gd(a, 5, 100.0) / 100.0;
  const strength: f32 = clamp01(gd(a, print ? 9 : 8, 50.0) / 100.0);
  stockBias(stock, bias);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    let nr: f32 = r * ex * (1.0 + (temp + bias[0]) * 0.4);
    let ng: f32 = gg * ex * (1.0 + (tint + bias[1]) * 0.3);
    let nb: f32 = b * ex * (1.0 - (temp - bias[2]) * 0.4);
    nr = contrastAt(nr, con, 0.42);
    ng = contrastAt(ng, con, 0.42);
    nb = contrastAt(nb, con, 0.42);
    const l: f32 = luma709(nr > 0.0 ? nr : 0.0, ng > 0.0 ? ng : 0.0, nb > 0.0 ? nb : 0.0);
    nr = l + (nr - l) * sat;
    ng = l + (ng - l) * sat;
    nb = l + (nb - l) * sat;
    if (print) {
      // A print adds density in the toe and a little glow in the highlight.
      nr = shoulder(nr, 0.88, 1.18);
      ng = shoulder(ng, 0.88, 1.18);
      nb = shoulder(nb, 0.88, 1.18);
    }
    store<f32>(cur + u, mixf(r, nr, strength));
    store<f32>(cur + u + 4, mixf(gg, ng, strength));
    store<f32>(cur + u + 8, mixf(b, nb, strength));
  }
}

// Colour Remap: the payload holds three source/destination pairs of RGB. Each
// pair pulls the colours near its source towards its destination.
function tCmap(cur: usize, n: i32, a: usize): void {
  const m: f32 = clamp01(gd(a, 2, 100.0) / 100.0);
  const smooth: f32 = clamp01(gd(a, 10, 0.0));
  const preserve: f32 = gd(a, 9, 0.0) > 0.5;
  const pairs: i32 = 3;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let r: f32 = load<f32>(cur + u), gg: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    const l0: f32 = luma709(r > 0.0 ? r : 0.0, gg > 0.0 ? gg : 0.0, b > 0.0 ? b : 0.0);
    let nr: f32 = r, ng: f32 = gg, nb: f32 = b;
    for (let k = 0; k < pairs; k++) {
      const base: i32 = 17 + k * 6;
      const sr: f32 = gd(a, base, 0.0), sg: f32 = gd(a, base + 1, 0.0), sb: f32 = gd(a, base + 2, 0.0);
      const dr: f32 = gd(a, base + 3, 0.0), dg: f32 = gd(a, base + 4, 0.0), db: f32 = gd(a, base + 5, 0.0);
      if (sr == 0.0 && sg == 0.0 && sb == 0.0) continue;
      const dd: f32 = Mathf.sqrt((r - sr) * (r - sr) + (gg - sg) * (gg - sg) + (b - sb) * (b - sb));
      const w: f32 = clamp01(1.0 - dd / (0.25 + smooth * 0.75)) * m;
      if (w <= 0.0) continue;
      nr = mixf(nr, dr, w);
      ng = mixf(ng, dg, w);
      nb = mixf(nb, db, w);
    }
    if (preserve) {
      const l1: f32 = luma709(nr > 0.0 ? nr : 0.0, ng > 0.0 ? ng : 0.0, nb > 0.0 ? nb : 0.0);
      const k: f32 = l1 > 1e-5 ? l0 / l1 : 1.0;
      nr *= k; ng *= k; nb *= k;
    }
    store<f32>(cur + u, nr);
    store<f32>(cur + u + 4, ng);
    store<f32>(cur + u + 8, nb);
  }
}

// Film stocks carry their own grain, and it belongs with the colour because the
// stock index sets it.
@inline function grainAt(cx: f32, cy: f32, seed: f32): f32 {
  return hash2(cx * 1.37 + seed * 0.719, cy * 1.91 - seed * 0.417) * 2.0 - 1.0;
}

function filmGrain(cur: usize, w: i32, h: i32, a: usize,
                   amtIdx: i32, strIdx: i32, t: f32): void {
  const amt: f32 = clampf(gd(a, amtIdx, 0.0), 0.0, 20.0) / 100.0;
  const m: f32 = clamp01(gd(a, strIdx, 50.0) / 100.0);
  const k: f32 = amt * m * 0.16;
  if (k <= 0.0) return;
  const seed: f32 = Mathf.floor(t * 24.0);
  for (let y = 0; y < h; y++) {
    const fy = <f32>y * <f32>0.7;
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const fx = <f32>x * <f32>0.7;
      store<f32>(cur + u, load<f32>(cur + u) + grainAt(fx, fy, seed) * k);
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) + grainAt(fx + 31.7, fy, seed) * k);
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) + grainAt(fx - 17.3, fy, seed) * k);
    }
  }
}

// ---------------------------------------------------------------------------
// dispatch

// True when the tool was handled here; false sends the caller to the spatial
// module, which also owns the shape tools that need the frame size.
export function gradeTool(code: i32, cur: usize, n: i32, a: usize,
                          w: i32, h: i32, t: f32): bool {
  if (code == T_expo) { tExpo(cur, n, a); return true; }
  if (code == T_cont) { tCont(cur, n, a); return true; }
  if (code == T_logc) { tLogc(cur, n, a); return true; }
  if (code == T_shad) { tShad(cur, n, a); return true; }
  if (code == T_shol) { tShol(cur, n, a); return true; }
  if (code == T_ashl) { tAshl(cur, n, a); return true; }
  if (code == T_lift) { tLift(cur, n, a); return true; }
  if (code == T_blby) { tBlby(cur, n, a); return true; }
  if (code == T_nbby) { tNbby(cur, n, a); return true; }
  if (code == T_2stp) { t2stp(cur, n, a); return true; }
  if (code == T_3stp) { t3stp(cur, n, a); return true; }
  if (code == T_3wcc) { t3wcc(cur, n, a); return true; }
  if (code == T_husa) { tHusa(cur, n, a); return true; }
  if (code == T_satu) { tSatu(cur, n, a); return true; }
  if (code == T_rhsl) { tRhsl(cur, n, a); return true; }
  if (code == T_csta) { tCsta(cur, n, a); return true; }
  if (code == T_lgg2) { tLgg2(cur, n, a); return true; }
  if (code == T_lggn) { tLggn(cur, n, a); return true; }
  if (code == T_4way) { t4way(cur, n, a); return true; }
  if (code == T_mjo2) { tMjo2(cur, n, a); return true; }
  if (code == T_cmix) { tCmix(cur, n, a); return true; }
  if (code == T_duto) { tDuto(cur, n, a); return true; }
  if (code == T_fltr) { tFltr(cur, n, a); return true; }
  if (code == T_wmcl) { tWmcl(cur, n, a); return true; }
  if (code == T_shfl) { tShfl(cur, n, a); return true; }
  if (code == T_flex) { tFlex(cur, n, a); return true; }
  if (code == T_curv) { tCurves(cur, n, a, 4); return true; }
  if (code == T_crv2) { tCurves(cur, n, a, 4); return true; }
  if (code == T_cmap) { tCmap(cur, n, a); return true; }
  if (code == T_huey) { tHuey(cur, n, a); return true; }
  if (code == T_filn) { tFilm(cur, n, a, false); filmGrain(cur, w, h, a, 7, 8, t); return true; }
  if (code == T_filp) { tFilm(cur, n, a, true); filmGrain(cur, w, h, a, 8, 9, t); return true; }
  if (code == T_spex) { tSpex(cur, n, a, w, h); return true; }
  if (code == T_ssfl) { tSsfl(cur, n, a, w, h); return true; }
  if (code == T_vign) { tVign(cur, n, a, w, h); return true; }
  if (code == T_lenv) { tLenv(cur, n, a, w, h); return true; }
  return false;
}

// The tools below need a neighbour frame or a blur, so the spatial module calls
// back into these helpers when it wants the shared pieces.
export function applyExpo(cur: usize, n: i32, stops: f32): void {
  tExpoScale(cur, n, Mathf.pow(2.0, stops));
}

export function applyClar(cur: usize, n: i32, a: usize): void {
  // Clarity's own amount lives in slot 0; the spatial module does the blur and
  // the unsharp with it.
}
