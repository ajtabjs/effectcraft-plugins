// Magic Bullet Looks: the spatial half of the tool set.
//
// These tools need a blurred copy of the frame, a second sample of it at a
// different scale, or both. Each one grabs its scratch from the shared pool, so
// no more than two frame-sized buffers exist at any point in a chain.
//
// The math is deliberately written as "compute the layer this tool adds, then
// blend it by the tool's strength": that is how the vendor's controls are laid
// out (size, amount, strength) and it keeps every tool a two-step operation
// regardless of how many parameters it carries.

import {
  T_edgs, T_pop2, T_popt, T_diff, T_odif, T_haze, T_anam, T_strk, T_Clar,
  T_chab, T_lnsd, T_grad, T_grex, T_tele, T_fgrn, T_reno, T_film
} from "./looks-data";
import {
  bufp, fill, copyN, clamp01, clampf, mixf, smoothstep, luma709,
  blur4, blurChannels, sampleBilinear, hash2
} from "./core";

// The parameter block handed to a tool is a fixed 256-slot window refilled for
// every tool in the chain. `argN` is how many slots the current tool actually
// wrote: past that the vendor's own default is used, which is what keeps a tool
// that stores eleven of its 228 parameters from reading its neighbour's.
export let argN: i32 = 0;
export function setArgN(k: i32): void { argN = k; }

@inline function g(a: usize, i: i32): f32 {
  return i < argN ? load<f32>(a + <usize>i * 4) : 0.0;
}
@inline function gd(a: usize, i: i32, d: f32): f32 {
  return i >= 0 && i < argN ? load<f32>(a + <usize>i * 4) : d;
}

// A tool's size control is a percentage of the frame's short side, so it is
// resolved against the real buffer rather than a fixed pixel count. That keeps
// the effect identical at preview and full resolution.
@inline function radiusPx(sizePct: f32, w: i32, h: i32, refPct: f32): f32 {
  const short = <f32>(w < h ? w : h);
  return Mathf.max(sizePct / (refPct > 0.0 ? refPct : 100.0) * short * 0.12, 0.6);
}

// ---------------------------------------------------------------------------
// diffusion family: haze, diffusion, optical diffusion, pop
//
// All five are the same construction — take the bright parts, blur them, put
// them back on top — and differ in how the bright parts are isolated, how the
// glow is tinted and how much of the original survives.

function diffusion(cur: usize, n: i32, w: i32, h: i32, a: usize,
                   sizePct: f32, amount: f32, radiusMul: f32,
                   hiOnly: f32, bias: f32,
                   tr: f32, tg: f32, tb: f32, mode: i32): void {
  if (amount <= 0.0005) return;
  const blur = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(blur, cur, n);
  const r: f32 = radiusPx(sizePct * radiusMul, w, h, 100.0);
  // Two box passes per axis approximate the vendor's disc closely enough at
  // these radii and cost a fraction of a real convolution.
  blur4(blur, tmp, w, h, r, r, 2);

  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r0: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b0: f32 = load<f32>(cur + u + 8);
    const l0: f32 = luma709(r0 > 0.0 ? r0 : 0.0, g0 > 0.0 ? g0 : 0.0, b0 > 0.0 ? b0 : 0.0);
    // Highlights Only is a percentage: at 0 the whole image glows, at 100 only
    // the brightest parts do. `bias` shifts the knee before that.
    let gate: f32 = 1.0;
    if (hiOnly > 0.0) {
      const knee: f32 = clamp01(0.85 - hiOnly * 0.0075 + bias * 0.1);
      gate = smoothstep(knee, knee + 0.25, l0);
    } else if (bias != 0.0) {
      gate = smoothstep(clamp01(0.35 - bias * 0.2), 0.9, l0);
    }
    const br: f32 = load<f32>(blur + u) * gate * amount;
    const bg: f32 = load<f32>(blur + u + 4) * gate * amount;
    const bb: f32 = load<f32>(blur + u + 8) * gate * amount;
    if (mode == 0) {
      // screen, the way a diffusion filter sits on the print
      store<f32>(cur + u, r0 + br * tr - r0 * br * tr);
      store<f32>(cur + u + 4, g0 + bg * tg - g0 * bg * tg);
      store<f32>(cur + u + 8, b0 + bb * tb - b0 * bb * tb);
    } else {
      // pop: the blurred copy is used as a local average, so subtracting it
      // restores detail and adding it back with a curve drives the contrast.
      const k: f32 = 1.0 + amount;
      store<f32>(cur + u, r0 * k - br * tr);
      store<f32>(cur + u + 4, g0 * k - bg * tg);
      store<f32>(cur + u + 8, b0 * k - bb * tb);
    }
  }
}

function tDiff(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const size: f32 = g(a, 0), grade: f32 = gd(a, 1, 2.6);
  const glow: f32 = clamp01(gd(a, 2, 60.0) / 100.0);
  const hi: f32 = clamp01(gd(a, 3, 90.0));
  const bias: f32 = gd(a, 4, 0.0);
  const ex: f32 = Mathf.pow(2.0, gd(a, 5, 0.0));
  if (ex != 1.0) diffusionExpo(cur, n, ex);
  diffusion(cur, n, w, h, a, size, glow * clampf(grade * 0.4, 0.1, 3.0), 1.0,
            hi, bias, gd(a, 6, 1.0), gd(a, 7, 1.0), gd(a, 8, 1.0), 0);
}

function tOdif(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const density: f32 = clamp01(g(a, 0) / 100.0);
  const size: f32 = g(a, 1);
  const falloff: f32 = clampf(gd(a, 2, 100.0) / 100.0, 0.1, 2.0);
  const glow: f32 = clamp01(gd(a, 3, 0.0));
  const hi: f32 = clamp01(gd(a, 4, 50.0));
  const lustre: f32 = clamp01(gd(a, 5, 50.0) / 100.0);
  const amount: f32 = density * (0.6 + glow * 1.4) * (1.0 - lustre * 0.35);
  diffusion(cur, n, w, h, a, size, amount, 1.0 / falloff, hi, 0.0,
            gd(a, 6, 1.0), gd(a, 7, 1.0), gd(a, 8, 1.0), 0);
}

function tPop2(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const pop: f32 = g(a, 0) / 100.0;
  if (pop == 0.0) return;
  const size: f32 = g(a, 1);
  const detail: f32 = clamp01(gd(a, 2, 30.0) / 100.0);
  diffusion(cur, n, w, h, a, size, pop * 0.55, 1.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1);
  if (detail > 0.0) {
    // Preserve Detail subtracts a wider blur so the local contrast survives the
    // pop rather than flattening into a glow.
    const blur = bufp(0, n);
    const tmp = bufp(1, n);
    copyN(blur, cur, n);
    const r: f32 = radiusPx(size, w, h, 100.0) * 2.2;
    blur4(blur, tmp, w, h, r, r, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const k: f32 = pop * detail * 0.6;
      store<f32>(cur + u, load<f32>(cur + u) + (load<f32>(cur + u) - load<f32>(blur + u)) * k);
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) + (load<f32>(cur + u + 4) - load<f32>(blur + u + 4)) * k);
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) + (load<f32>(cur + u + 8) - load<f32>(blur + u + 8)) * k);
    }
  }
}

function tPopt(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const pop: f32 = g(a, 0) / 100.0;
  if (pop == 0.0) return;
  diffusion(cur, n, w, h, a, g(a, 1), pop * 0.5, 1.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1);
}

function diffusionExpo(cur: usize, n: i32, k: f32): void {
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) * k);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) * k);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) * k);
  }
}

// Haze / Flare. The vendor builds a soft bloom from the highlights, tints it,
// adds a reflection of the bright core and can shade the frame with a matte
// box. Only the bloom and the tint are reproduced: the matte box is a framing
// device whose coordinates are in the vendor's own screen space.
function tHaze(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const spill: f32 = clamp01(g(a, 0) / 100.0);
  const soft: f32 = clampf(g(a, 1) / 100.0, 0.0, 1.0);
  const reach: f32 = clampf(g(a, 2) / 100.0, 0.0, 1.0);
  if (spill <= 0.0) return;
  const ex: f32 = Mathf.pow(2.0, gd(a, 3, -1.0));
  const reflEx: f32 = Mathf.pow(2.0, gd(a, 4, 0.0));
  const refl: f32 = clamp01(gd(a, 5, 1.0));
  const tr: f32 = gd(a, 8, 1.0), tg: f32 = gd(a, 9, 1.0), tb: f32 = gd(a, 10, 1.0);

  const bloom = bufp(0, n);
  const tmp = bufp(1, n);
  // The highlight core: everything over a knee that reach controls.
  const knee: f32 = clampf(0.9 - reach * 0.6, 0.02, 0.95);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    const l: f32 = luma709(r > 0.0 ? r : 0.0, g0 > 0.0 ? g0 : 0.0, b > 0.0 ? b : 0.0);
    const k: f32 = smoothstep(knee, knee + 0.3, l) * ex;
    store<f32>(bloom + u, r * k * tr);
    store<f32>(bloom + u + 4, g0 * k * tg);
    store<f32>(bloom + u + 8, b * k * tb);
    store<f32>(bloom + u + 12, 0.0);
  }
  const wide: f32 = radiusPx(30.0 + soft * 70.0, w, h, 100.0) * 1.8;
  blur4(bloom, tmp, w, h, wide, wide, 2);

  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r0: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b0: f32 = load<f32>(cur + u + 8);
    // A tight reflection pass keeps a bright point from being swallowed by the
    // wide bloom.
    const kr: f32 = load<f32>(bloom + u) * spill;
    const kg: f32 = load<f32>(bloom + u + 4) * spill;
    const kb: f32 = load<f32>(bloom + u + 8) * spill;
    const rr: f32 = kr * refl * reflEx, rg: f32 = kg * refl * reflEx, rb: f32 = kb * refl * reflEx;
    store<f32>(cur + u, r0 + kr + rr - r0 * (kr + rr));
    store<f32>(cur + u + 4, g0 + kg + rg - g0 * (kg + rg));
    store<f32>(cur + u + 8, b0 + kb + rb - b0 * (kb + rb));
  }
}

// Anamorphic Flare: a horizontal streak built from the threshold, plus a
// mirrored reflection of it below. The streak is the classic one-pixel-wide
// core that widens with Size.
function tAnam(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const size: f32 = clampf(g(a, 0), 0.0, 400.0);
  const thresh: f32 = clampf(g(a, 1), 0.0, 1.0);
  const soft: f32 = clamp01(gd(a, 2, 50.0) / 100.0);
  const boost: f32 = Mathf.max(gd(a, 3, 1.0), 0.0);
  const refl: f32 = clamp01(gd(a, 5, 1.0));
  const bar = bufp(0, n);
  const tmp = bufp(1, n);
  fill(bar, n, 0.0);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
    const l: f32 = luma709(r > 0.0 ? r : 0.0, g0 > 0.0 ? g0 : 0.0, b > 0.0 ? b : 0.0);
    const k: f32 = smoothstep(thresh, thresh + 0.1 + soft * 0.4, l) * boost;
    store<f32>(bar + u, r * k);
    store<f32>(bar + u + 4, g0 * k);
    store<f32>(bar + u + 8, b * k);
  }
  // A horizontal-only blur: the anamorphic streak is a line, not a disc.
  const r: f32 = Mathf.max(size * 4.0, 1.0);
  blurChannels(bar, tmp, w, h, r, r, r, 0.0, 2);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const a0: f32 = load<f32>(cur + u + 12);
    store<f32>(cur + u, load<f32>(cur + u) + load<f32>(bar + u) * (1.0 + refl));
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) + load<f32>(bar + u + 4) * (1.0 + refl));
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) + load<f32>(bar + u + 8) * (1.0 + refl));
    store<f32>(cur + u + 12, a0);
  }
}

// Shutter Streak: the same construction with a single boost and a falloff.
function tStrk(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const size: f32 = clampf(g(a, 0), 0.0, 400.0);
  const boost: f32 = gd(a, 1, 1.0);
  const fall: f32 = clamp01(gd(a, 2, 0.5));
  const bar = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(bar, cur, n);
  const r: f32 = Mathf.max(size * 3.0, 1.0);
  blurChannels(bar, tmp, w, h, r, r * 0.25, r, 0.0, 2);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const k: f32 = boost * (1.0 - fall * 0.5);
    store<f32>(cur + u, load<f32>(cur + u) + load<f32>(bar + u) * k);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) + load<f32>(bar + u + 4) * k);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) + load<f32>(bar + u + 8) * k);
  }
}

// Edge Softness: a radial blur that is strongest at the frame edge. Blurred and
// original are mixed by a mask that follows the radius and spread.
function tEdgs(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const size: f32 = Mathf.max(g(a, 0), 0.0);
  const spread: f32 = clampf(gd(a, 5, 0.25), 0.0, 1.0);
  const rad: f32 = Mathf.max(gd(a, 4, 1.0), 0.02);
  const cx: f32 = 0.5 + gd(a, 2, 0.0) / 100.0;
  const cy: f32 = 0.5 + gd(a, 3, 0.0) / 100.0;
  const aspect: f32 = Mathf.max(gd(a, 6, 1.0), 0.05);
  if (size < 0.3) return;
  const blur = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(blur, cur, n);
  const r: f32 = radiusPx(size, w, h, 100.0);
  blur4(blur, tmp, w, h, r, r, 2);
  const sx: f32 = 1.0 / aspect;
  const inner: f32 = Mathf.max(1.0 - spread, 0.0) * rad;
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + <f32>0.5) / <f32>h - cy;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + <f32>0.5) / <f32>w - cx) * sx;
      const d: f32 = Mathf.sqrt(nx * nx + ny * ny);
      const k: f32 = smoothstep(inner, rad, d);
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      store<f32>(cur + u, mixf(load<f32>(cur + u), load<f32>(blur + u), k));
      store<f32>(cur + u + 4, mixf(load<f32>(cur + u + 4), load<f32>(blur + u + 4), k));
      store<f32>(cur + u + 8, mixf(load<f32>(cur + u + 8), load<f32>(blur + u + 8), k));
    }
  }
}

// Clarity: a local-contrast unsharp that leaves the very fine detail alone.
function tClar(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const amount: f32 = g(a, 0) / 100.0;
  if (amount <= 0.0) return;
  const blur = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(blur, cur, n);
  const r: f32 = radiusPx(6.0, w, h, 100.0) * 2.5;
  blur4(blur, tmp, w, h, r, r, 2);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const k: f32 = amount * 2.0;
    store<f32>(cur + u, load<f32>(cur + u) + (load<f32>(cur + u) - load<f32>(blur + u)) * k);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) + (load<f32>(cur + u + 4) - load<f32>(blur + u + 4)) * k);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) + (load<f32>(cur + u + 8) - load<f32>(blur + u + 8)) * k);
  }
}

// ---------------------------------------------------------------------------
// lens moves: chromatic aberration and distortion, both resampled

// Chromatic Aberration: the three channels are scaled about the frame centre by
// different amounts. The vendor's units are roughly percent of a half width.
function tChab(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const kr: f32 = g(a, 0), kg2: f32 = gd(a, 1, 0.0), kb: f32 = g(a, 2);
  if (kr == 0.0 && kg2 == 0.0 && kb == 0.0) return;
  const src = bufp(0, n);
  copyN(src, cur, n);
  const cx = <f32>w * 0.5, cy = <f32>h * 0.5;
  for (let y = 0; y < h; y++) {
    const dy = <f32>y + <f32>0.5 - cy;
    for (let x = 0; x < w; x++) {
      const dx = <f32>x + <f32>0.5 - cx;
      const u = <usize>((y * w + x) * 16);
      const scaleR: f32 = 1.0 + kr * 0.02, scaleG: f32 = 1.0 + kg2 * 0.02, scaleB: f32 = 1.0 + kb * 0.02;
      const r: f32 = sampleBilinear(src, w, h, dx / scaleR + cx - <f32>0.5, dy / scaleR + cy - <f32>0.5, 0, 3);
      const g0: f32 = sampleBilinear(src, w, h, dx / scaleG + cx - <f32>0.5, dy / scaleG + cy - <f32>0.5, 1, 3);
      const b: f32 = sampleBilinear(src, w, h, dx / scaleB + cx - <f32>0.5, dy / scaleB + cy - <f32>0.5, 2, 3);
      store<f32>(cur + u, r);
      store<f32>(cur + u + 4, g0);
      store<f32>(cur + u + 8, b);
    }
  }
}

// Lens Distortion: barrel/pincushion about the centre, plus a flatten that
// stretches the result back out horizontally.
function tLnsd(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const dist: f32 = g(a, 0) / 100.0;
  const flat: f32 = clampf(gd(a, 1, 0.0) / 100.0, 0.0, 1.0);
  if (dist == 0.0 && flat == 0.0) return;
  const src = bufp(0, n);
  copyN(src, cur, n);
  const cx = <f32>w * 0.5, cy = <f32>h * 0.5;
  const norm = <f32>(w < h ? h : w) * 0.5;
  const sx: f32 = 1.0 / (1.0 + flat * 0.5);
  for (let y = 0; y < h; y++) {
    const ny: f32 = (<f32>y + <f32>0.5 - cy) / norm;
    for (let x = 0; x < w; x++) {
      const nx: f32 = ((<f32>x + <f32>0.5 - cx) * sx) / norm;
      const r2: f32 = nx * nx + ny * ny;
      const k: f32 = 1.0 + dist * r2;
      const u = <usize>((y * w + x) * 16);
      const qx: f32 = nx * k * norm + cx - <f32>0.5;
      const qy: f32 = ny * k * norm + cy - <f32>0.5;
      store<f32>(cur + u, sampleBilinear(src, w, h, qx, qy, 0, 3));
      store<f32>(cur + u + 4, sampleBilinear(src, w, h, qx, qy, 1, 3));
      store<f32>(cur + u + 8, sampleBilinear(src, w, h, qx, qy, 2, 3));
    }
  }
}

// Swing-Tilt: a graduated blur across a line, which is how the tool is drawn —
// two points define the band the image stays sharp inside.
function tFilmSwing(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  const size: f32 = Mathf.max(g(a, 0), 0.0);
  const x1: f32 = 0.5 + gd(a, 2, 0.0) / 100.0;
  const y1: f32 = 0.5 + gd(a, 3, 0.0) / 100.0;
  const x2: f32 = 0.5 + gd(a, 4, 0.0) / 100.0;
  const y2: f32 = 0.5 + gd(a, 5, 0.0) / 100.0;
  const centre: f32 = gd(a, 6, 0.0) / 100.0;
  if (size < 0.3) return;
  const blur = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(blur, cur, n);
  const r: f32 = radiusPx(size, w, h, 100.0);
  blur4(blur, tmp, w, h, r, r, 2);
  // Distance from the sharp band, in frame-height units.
  let ax: f32 = x2 - x1, ay: f32 = y2 - y1;
  const len: f32 = Mathf.sqrt(ax * ax + ay * ay);
  if (len < 1e-4) { ax = 1.0; ay = 0.0; } else { ax /= len; ay /= len; }
  const nx: f32 = -ay, ny: f32 = ax;
  const band: f32 = 0.18 + centre * 0.3;
  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y + <f32>0.5) / <f32>h - y1;
    for (let x = 0; x < w; x++) {
      const px: f32 = (<f32>x + <f32>0.5) / <f32>w - x1;
      const d: f32 = Mathf.abs(px * nx + py * ny);
      const k: f32 = smoothstep(band, band + <f32>0.3, d);
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      store<f32>(cur + u, mixf(load<f32>(cur + u), load<f32>(blur + u), k));
      store<f32>(cur + u + 4, mixf(load<f32>(cur + u + 4), load<f32>(blur + u + 4), k));
      store<f32>(cur + u + 8, mixf(load<f32>(cur + u + 8), load<f32>(blur + u + 8), k));
    }
  }
}

// ---------------------------------------------------------------------------
// graduated ramps

// Gradient and Grad Exposure: a linear ramp between two points tints or stops
// the frame. The vendor stores the points as percent offsets from the centre,
// the same convention as the shape tools.
function gradRamp(cur: usize, n: i32, w: i32, h: i32, a: usize,
                 shape: i32, wBase: i32): void {
  const x1: f32 = 0.5 + g(a, wBase) / 100.0;
  const y1: f32 = 0.5 + g(a, wBase + 1) / 100.0;
  const x2: f32 = 0.5 + g(a, wBase + 2) / 100.0;
  const y2: f32 = 0.5 + g(a, wBase + 3) / 100.0;
  const fall: f32 = clampf(gd(a, wBase + 4, 0.5), 0.01, 1.0);
  const m: f32 = clamp01(gd(a, wBase + 5, 100.0) / 100.0);
  let ax: f32 = x2 - x1, ay: f32 = y2 - y1;
  const len2: f32 = ax * ax + ay * ay;
  if (len2 < 1e-8) return;
  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y + <f32>0.5) / <f32>h - y1;
    for (let x = 0; x < w; x++) {
      const px: f32 = (<f32>x + <f32>0.5) / <f32>w - x1;
      let t: f32 = (px * ax + py * ay) / len2;
      t = clamp01(t);
      const k: f32 = smoothstep(0.0, fall, t) * m;
      if (k <= 0.0) continue;
      const u = <usize>((y * w + x) * 16);
      if (shape == 0) {
        // Gradient multiplies by a colour that ramps in with the mask.
        const r0: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b0: f32 = load<f32>(cur + u + 8);
        const rr: f32 = gd(a, wBase + 7, 0.0), rg: f32 = gd(a, wBase + 8, 0.0), rb: f32 = gd(a, wBase + 9, 0.0);
        store<f32>(cur + u, r0 * (1.0 + (rr - 1.0) * k));
        store<f32>(cur + u + 4, g0 * (1.0 + (rg - 1.0) * k));
        store<f32>(cur + u + 8, b0 * (1.0 + (rb - 1.0) * k));
      } else {
        const stops: f32 = g(a, 0);
        const gain: f32 = Mathf.pow(2.0, stops * k);
        store<f32>(cur + u, load<f32>(cur + u) * gain);
        store<f32>(cur + u + 4, load<f32>(cur + u + 4) * gain);
        store<f32>(cur + u + 8, load<f32>(cur + u + 8) * gain);
      }
    }
  }
}

function tGrad(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  gradRamp(cur, n, w, h, a, 0, 0);
}

function tGrex(cur: usize, n: i32, w: i32, h: i32, a: usize): void {
  gradRamp(cur, n, w, h, a, 1, 1);
}

// ---------------------------------------------------------------------------
// grain

// One grain sample: a hash of the pixel cell and the frame index, so a still
// frame gets a fixed grain field and a moving one gets a new field each frame.
@inline function grain(cx: f32, cy: f32, seed: f32): f32 {
  return hash2(cx * 1.37 + seed * 0.719, cy * 1.91 - seed * 0.417) * 2.0 - 1.0;
}

function addGrain(cur: usize, w: i32, h: i32,
                  amt: f32, cell: f32, mono: bool, t: f32,
                  supS: f32, supH: f32, thrS: f32, thrH: f32): void {
  if (amt <= 0.0) return;
  const seed: f32 = Mathf.floor(t * 24.0);
  const inv: f32 = 1.0 / Mathf.max(cell, <f32>0.5);
  for (let y = 0; y < h; y++) {
    const fy = <f32>y * inv;
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const r: f32 = load<f32>(cur + u), g0: f32 = load<f32>(cur + u + 4), b: f32 = load<f32>(cur + u + 8);
      const l: f32 = clamp01(luma709(r > 0.0 ? r : 0.0, g0 > 0.0 ? g0 : 0.0, b > 0.0 ? b : 0.0));
      // Suppression pulls the grain out of the deepest shadows and the hottest
      // highlights, which is where film has the least of it.
      let k: f32 = amt;
      if (supS > 0.0) k *= 1.0 - supS * clamp01(1.0 - l / (thrS > 1e-3 ? thrS : 1e-3));
      if (supH > 0.0) k *= 1.0 - supH * clamp01((l - thrH) / (1.0 - thrH > 1e-3 ? 1.0 - thrH : 1e-3));
      if (k <= 0.0) continue;
      const fx = <f32>x * inv;
      if (mono) {
        const n0: f32 = grain(fx, fy, seed) * k * <f32>0.25;
        store<f32>(cur + u, r + n0);
        store<f32>(cur + u + 4, g0 + n0);
        store<f32>(cur + u + 8, b + n0);
      } else {
        store<f32>(cur + u, r + grain(fx, fy, seed) * k * <f32>0.25);
        store<f32>(cur + u + 4, g0 + grain(fx + <f32>31.7, fy, seed) * k * <f32>0.25);
        store<f32>(cur + u + 8, b + grain(fx - <f32>17.3, fy, seed) * k * <f32>0.25);
      }
    }
  }
}

function tFgrn(cur: usize, n: i32, w: i32, h: i32, a: usize, t: f32): void {
  const mode = <i32>Mathf.round(gd(a, 0, 1.0));
  const amt: f32 = clampf(g(a, 1), 0.0, 20.0) / 100.0;
  const supS: f32 = clamp01(gd(a, 2, 0.0) / 100.0);
  const thrS: f32 = clampf(gd(a, 3, 0.15), 0.0, 1.0);
  const supH: f32 = clamp01(gd(a, 4, 0.0) / 100.0);
  const thrH: f32 = clampf(gd(a, 5, 0.6), 0.0, 1.0);
  // Colour modes 0..3 are the classic sub-sampled sets; the cell size differs
  // per mode, and mode 1 (the common one) is a fine single-scale grain.
  const cell: f32 = <f32>(mode == 0 ? 1.0 : (mode == 1 ? 1.4 : (mode == 2 ? 2.0 : 2.8)));
  addGrain(cur, w, h, amt, cell, false, t, supS, supH, thrS, thrH);
}

function tReno(cur: usize, n: i32, w: i32, h: i32, a: usize, t: f32): void {
  const sharpen: f32 = gd(a, 0, 0.0) / 100.0;
  if (sharpen > 0.0) tClarAmount(cur, n, w, h, sharpen);
  const amt: f32 = clampf(gd(a, 2, 0.0), 0.0, 20.0) / 100.0;
  if (amt <= 0.0) return;
  const mono: bool = gd(a, 6, 0.0) > 0.5;
  const size: f32 = clampf(gd(a, 3, 35.0), 1.0, 200.0);
  const cell: f32 = 1.0 + size * 0.02;
  const supH: f32 = clamp01(gd(a, 13, 60.0) / 100.0);
  const supS: f32 = clamp01(gd(a, 15, 85.0) / 100.0);
  addGrain(cur, w, h, amt, cell, mono, t, supS * 0.3, supH * 0.3, 0.15, 0.65);
}

function tClarAmount(cur: usize, n: i32, w: i32, h: i32, amount: f32): void {
  const blur = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(blur, cur, n);
  const r: f32 = Mathf.max(radiusPx(6.0, w, h, 100.0) * 2.0, 1.0);
  blur4(blur, tmp, w, h, r, r, 2);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(cur + u, load<f32>(cur + u) + (load<f32>(cur + u) - load<f32>(blur + u)) * amount * 2.0);
    store<f32>(cur + u + 4, load<f32>(cur + u + 4) + (load<f32>(cur + u + 4) - load<f32>(blur + u + 4)) * amount * 2.0);
    store<f32>(cur + u + 8, load<f32>(cur + u + 8) + (load<f32>(cur + u + 8) - load<f32>(blur + u + 8)) * amount * 2.0);
  }
}

// Telecine Net: a fine mesh laid over the frame, plus a bloom. The mesh is a
// two-frequency sine grid, which is what the tool's grain pattern looks like.
function tTele(cur: usize, n: i32, w: i32, h: i32, a: usize, t: f32): void {
  const size: f32 = clampf(g(a, 0), 1.0, 400.0);
  const strength: f32 = clamp01(g(a, 1) / 100.0);
  if (strength <= 0.0) return;
  const ex: f32 = Mathf.pow(2.0, gd(a, 2, 1.0));
  const cell: f32 = Mathf.max(size * <f32>0.3, 1.0);
  const fade: f32 = Mathf.floor(t * 24.0) * 0.03;
  for (let y = 0; y < h; y++) {
    const ny = <f32>y / cell;
    for (let x = 0; x < w; x++) {
      const nx = <f32>x / cell;
      const m: f32 = (Mathf.sin(nx * 6.28318 + fade) * Mathf.sin(ny * 6.28318 - fade) * 0.5 + 0.5);
      const k: f32 = 1.0 - strength * <f32>0.35 * m;
      const u = <usize>((y * w + x) * 16);
      store<f32>(cur + u, load<f32>(cur + u) * k * ex);
      store<f32>(cur + u + 4, load<f32>(cur + u + 4) * k * ex);
      store<f32>(cur + u + 8, load<f32>(cur + u + 8) * k * ex);
    }
  }
}

// ---------------------------------------------------------------------------

export function spatialTool(code: i32, cur: usize, n: i32, a: usize,
                           w: i32, h: i32, t: f32): bool {
  if (code == T_edgs) { tEdgs(cur, n, w, h, a); return true; }
  if (code == T_pop2) { tPop2(cur, n, w, h, a); return true; }
  if (code == T_popt) { tPopt(cur, n, w, h, a); return true; }
  if (code == T_diff) { tDiff(cur, n, w, h, a); return true; }
  if (code == T_odif) { tOdif(cur, n, w, h, a); return true; }
  if (code == T_haze) { tHaze(cur, n, w, h, a); return true; }
  if (code == T_anam) { tAnam(cur, n, w, h, a); return true; }
  if (code == T_strk) { tStrk(cur, n, w, h, a); return true; }
  if (code == T_Clar) { tClar(cur, n, w, h, a); return true; }
  if (code == T_film) { tFilmSwing(cur, n, w, h, a); return true; }
  if (code == T_chab) { tChab(cur, n, w, h, a); return true; }
  if (code == T_lnsd) { tLnsd(cur, n, w, h, a); return true; }
  if (code == T_grad) { tGrad(cur, n, w, h, a); return true; }
  if (code == T_grex) { tGrex(cur, n, w, h, a); return true; }
  if (code == T_fgrn) { tFgrn(cur, n, w, h, a, t); return true; }
  if (code == T_reno) { tReno(cur, n, w, h, a, t); return true; }
  if (code == T_tele) { tTele(cur, n, w, h, a, t); return true; }
  return false;
}
