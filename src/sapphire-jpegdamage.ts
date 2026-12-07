import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, hash2, PI } from "./core";

// S_JpegDamage: an 8x8 DCT pass with a quantisation table the parameters scale.
// Quantising the coefficients and transforming back is exactly what a JPEG does,
// so the blocking, the mosquito ringing around edges and the colour bleed all
// fall out of the maths rather than being faked with noise.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-jpegdamage","name":"S_JpegDamage","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_JpegDamage: DCT quantisation damage with per-axis and per-band frequency scaling, luma/chroma gating, block errors and per-frame jitter.","params":[
{"id":"quality","name":"Quality","type":"slider","default":0.111,"min":0,"max":1,"decimals":4},
{"id":"res_factor","name":"Res Factor","type":"slider","default":8,"min":4,"max":64,"sliderMax":32,"decimals":2},
{"id":"res_rel_x","name":"Res Rel X","type":"slider","default":1,"min":0.05,"max":4,"sliderMax":2,"decimals":4},
{"id":"frequency","name":"Frequency","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"scale_all","name":"All Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"scale_x","name":"X Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"scale_y","name":"Y Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"scale_low","name":"Low Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"scale_mid","name":"Mid Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"scale_high","name":"High Freq Scale","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"affect_luma","name":"Affect Luma","type":"slider","default":1,"min":0,"max":1,"decimals":4},
{"id":"affect_chroma","name":"Affect Chroma","type":"slider","default":1,"min":0,"max":1,"decimals":4},
{"id":"errors","name":"Errors","type":"slider","default":0,"min":0,"max":1,"decimals":4},
{"id":"err_rate","name":"Error Rate","type":"slider","default":0.02,"min":0,"max":1,"decimals":4},
{"id":"err_density","name":"Error Density","type":"slider","default":0.3,"min":0,"max":1,"decimals":4},
{"id":"err_amp","name":"Error Amp","type":"slider","default":0.6,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"err_coherence","name":"Error Coherence","type":"slider","default":0.5,"min":0,"max":1,"decimals":4},
{"id":"jitter_frames","name":"Jitter Frames","type":"slider","default":0,"min":0,"max":60,"sliderMax":30,"decimals":2},
{"id":"rand_seed","name":"Rand Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// 8-point DCT-II, two separable passes. `inb` is 64 samples in row-major, `outb`
// the 64 coefficients. The 1/2 scale per pass gives the standard 1/4 overall,
// and the DC term carries 1/sqrt(2) so the basis stays orthonormal.
@inline function fdct8(inb: usize, outb: usize, ct: usize, tmp: usize): void {
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let s: f32 = 0.0;
      const ro = <usize>(v * 8);
      const co = <usize>(u * 8);
      for (let x = 0; x < 8; x++) {
        s += load<f32>(inb + (ro + <usize>x) * 4) * load<f32>(ct + (co + <usize>x) * 4);
      }
      store<f32>(tmp + <usize>(v * 8 + u) * 4, u == 0 ? s * <f32>0.35355339 : s * <f32>0.5);
    }
  }
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let s: f32 = 0.0;
      const co = <usize>(v * 8);
      for (let y = 0; y < 8; y++) {
        s += load<f32>(tmp + <usize>(y * 8 + u) * 4) * load<f32>(ct + (co + <usize>y) * 4);
      }
      store<f32>(outb + <usize>(v * 8 + u) * 4, v == 0 ? s * <f32>0.35355339 : s * <f32>0.5);
    }
  }
}

@inline function idct8(inb: usize, outb: usize, ct: usize, tmp: usize): void {
  for (let u = 0; u < 8; u++) {
    for (let y = 0; y < 8; y++) {
      let s: f32 = 0.0;
      for (let v = 0; v < 8; v++) {
        const cf: f32 = v == 0 ? <f32>0.35355339 : <f32>0.5;
        s += cf * load<f32>(inb + <usize>(v * 8 + u) * 4) * load<f32>(ct + <usize>(v * 8 + y) * 4);
      }
      store<f32>(tmp + <usize>(u * 8 + y) * 4, s);
    }
  }
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let s: f32 = 0.0;
      for (let u = 0; u < 8; u++) {
        const cf: f32 = u == 0 ? <f32>0.35355339 : <f32>0.5;
        s += cf * load<f32>(tmp + <usize>(u * 8 + y) * 4) * load<f32>(ct + <usize>(u * 8 + x) * 4);
      }
      store<f32>(outb + <usize>(y * 8 + x) * 4, s);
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

  const src = bufp(0, n);
  const chroma = bufp(1, n);
  copyN(src, p, n);
  copyN(chroma, p, n);

  const quality = clamp01(fp(params, 0));
  const resF = Mathf.max(fp(params, 1), <f32>4.0);
  const resX = Mathf.max(fp(params, 2), <f32>0.05);
  const freqW = Mathf.max(fp(params, 3), <f32>0.0);
  const sAll = Mathf.max(fp(params, 4), <f32>0.0);
  const sX = Mathf.max(fp(params, 5), <f32>0.0);
  const sY = Mathf.max(fp(params, 6), <f32>0.0);
  const sLow = Mathf.max(fp(params, 7), <f32>0.0);
  const sMid = Mathf.max(fp(params, 8), <f32>0.0);
  const sHigh = Mathf.max(fp(params, 9), <f32>0.0);
  const aLuma = clamp01(fp(params, 10));
  const aChroma = clamp01(fp(params, 11));
  const errOn = clamp01(fp(params, 12));
  const errRate = clamp01(fp(params, 13));
  const errDensity = clamp01(fp(params, 14));
  const errAmp = fp(params, 15);
  const errCoh = clamp01(fp(params, 16));
  const jitter = fp(params, 17);
  const seed = fp(params, 18);
  const opacity = <i32>fp(params, 19);

  // Chroma bleed first: average the colour differences over 2x2, which is the
  // subsampling a real encoder does before the DCT ever runs.
  if (aChroma > <f32>0.0001) {
    const ck = aChroma * <f32>0.85;
    for (let y = 0; y < h; y++) {
      const y1 = y + 1 < h ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const x1 = x + 1 < w ? x + 1 : w - 1;
        const o = <usize>((y * w + x) * 16);
        const oa = <usize>((y * w + x1) * 16);
        const ob = <usize>((y1 * w + x) * 16);
        const oc = <usize>((y1 * w + x1) * 16);
        for (let c = 0; c < 3; c++) {
          const u = <usize>(c * 4);
          const v = (load<f32>(src + o + u) + load<f32>(src + oa + u)
                   + load<f32>(src + ob + u) + load<f32>(src + oc + u)) * <f32>0.25;
          store<f32>(chroma + o + u, load<f32>(src + o + u) + (v - load<f32>(src + o + u)) * ck);
        }
      }
    }
  }

  // Cosine table, built once. ct[u*8 + x] = cos((2x+1) u pi / 16).
  const ct = bufp(2, 64);
  for (let u = 0; u < 8; u++) {
    for (let x = 0; x < 8; x++) {
      const xi: i32 = x * 2 + 1;
      const a = (<f32>xi * <f32>u * PI) / <f32>16.0;
      store<f32>(ct + <usize>(u * 8 + x) * 4, <f32>Mathf.cos(a));
    }
  }

  const inb = bufp(3, 64);
  const outb = bufp(4, 64);
  const tmpb = bufp(5, 64);

  // Natural-order quantisation tables: the luminance one first, then the chroma
  // one, which is coarser in the high frequencies because the eye is not.
  const qtab = bufp(6, 128);
  const lum: StaticArray<f32> = [
    16,11,10,16,24,40,51,61, 12,12,14,19,26,58,60,55,
    14,13,16,24,40,57,69,56, 14,17,22,29,51,87,80,62,
    18,22,37,56,68,109,103,77, 24,35,55,64,81,104,113,92,
    49,64,78,87,103,121,120,101, 72,92,95,98,112,100,103,99];
  const chm: StaticArray<f32> = [
    17,18,24,47,99,99,99,99, 18,21,26,66,99,99,99,99,
    24,26,56,99,99,99,99,99, 47,66,99,99,99,99,99,99,
    99,99,99,99,99,99,99,99, 99,99,99,99,99,99,99,99,
    99,99,99,99,99,99,99,99, 99,99,99,99,99,99,99,99];
  for (let i = 0; i < 64; i++) {
    store<f32>(qtab + <usize>i * 4, lum[i]);
    store<f32>(qtab + <usize>(64 + i) * 4, chm[i]);
  }

  // Block geometry. Res Factor sets the block edge in pixels; Res Rel X stretches
  // it horizontally so the blocks come out rectangular like an anamorphic encode.
  const bw = <i32>Mathf.max(resF * resX * sc, <f32>4.0);
  const bh = <i32>Mathf.max(resF * sc, <f32>4.0);

  // Quality maps onto libjpeg's 1..100 scale and then onto its step multiplier:
  // below 50 the steps grow as 5000/q, above it as 200-2q.
  const q100 = quality * <f32>99.0 + <f32>1.0;
  const qs = q100 < <f32>50.0 ? <f32>5000.0 / q100 : <f32>200.0 - q100 * <f32>2.0;
  const qScale = qs * <f32>0.01;
  const frame = <f32>Mathf.floor(<f32>time * <f32>24.0);

  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;

  // Chroma pass weight: heavier chroma handling processes the subsampled copy,
  // luma weight decides how much of the block result replaces the original.
  const lumaMix = aLuma;
  const chromaMix = aChroma;

  const nbX = (w + bw - 1) / bw;
  const nbY = (h + bh - 1) / bh;

  for (let by = 0; by < nbY; by++) {
    for (let bx = 0; bx < nbX; bx++) {
      // Per-block jitter: a fresh random offset each Jitter Frames frames.
      let jx: i32 = 0, jy: i32 = 0;
      if (jitter >= <f32>0.5) {
        const fr = <f32>Mathf.floor(frame / jitter);
        const r1 = hash2(<f32>bx * <f32>3.7 + seed, <f32>by * <f32>5.1 + fr);
        const r2 = hash2(<f32>by * <f32>4.3 + fr, <f32>bx * <f32>7.9 + seed);
        jx = <i32>((r1 - <f32>0.5) * <f32>bw);
        jy = <i32>((r2 - <f32>0.5) * <f32>bh);
      }

      const x0 = bx * bw + jx;
      const y0 = by * bh + jy;

      // Does this block get an error burst? A hash in [0,1) against the rate.
      let corrupt = false;
      let eAmpMul: f32 = 0.0;
      if (errOn > <f32>0.0001) {
        const r = hash2(<f32>bx * <f32>1.37 + seed * <f32>1.7,
                        <f32>by * <f32>2.11 + frame * <f32>0.31);
        corrupt = r < errRate * errOn;
        if (corrupt) {
          const ra = hash2(<f32>by * <f32>9.1 + <f32>3.3, <f32>bx * <f32>6.7 + seed);
          eAmpMul = errAmp * (<f32>0.3 + ra);
        }
      }

      if (lumaMix <= <f32>0.0001 && chromaMix <= <f32>0.0001) continue;
      for (let c = 0; c < 3; c++) {
        // Luma weight is the transform strength; chroma weight decides whether
        // the block is read back from the subsampled copy, which is what makes
        // colour move independently of brightness.
        const mix = lumaMix > chromaMix ? lumaMix : chromaMix;
        if (mix <= <f32>0.0001) continue;

        const cOff = <usize>(c * 4);
        const baseSrc = chromaMix > <f32>0.0001 ? chroma : src;

        // Gather the 8x8 sample grid across the block.
        for (let gy = 0; gy < 8; gy++) {
          let py = y0 + (gy * bh) / 8;
          if (py < 0) py = 0; else if (py >= h) py = h - 1;
          for (let gx = 0; gx < 8; gx++) {
            let px = x0 + (gx * bw) / 8;
            if (px < 0) px = 0; else if (px >= w) px = w - 1;
            // The DCT runs on 0..255 levels, not 0..1. The quantisation tables
            // are sized for that range; on unit-scale samples every DC term would
            // round to zero and the frame would go black.
            const s = load<f32>(baseSrc + <usize>((py * w + px) * 16) + cOff) * <f32>255.0;
            store<f32>(inb + <usize>(gy * 8 + gx) * 4, s);
          }
        }

        fdct8(inb, outb, ct, tmpb);

        // Quantise. Each coefficient's step is the JPEG-style base curve scaled
        // by the four user weights that apply to it.
        for (let v = 0; v < 8; v++) {
          for (let u = 0; u < 8; u++) {
            const fr = <f32>(u + v);
            // Base step from the standard table for this colour plane.
            let wgt = load<f32>(qtab + <usize>((c == 1 ? 0 : 64) + v * 8 + u) * 4);
            // A high Frequency value sharpens the band curve, so the damage
            // gathers in the fine detail instead of washing the whole block.
            const band = <f32>1.0 + freqW * fr * <f32>0.09;
            if (u > 0) wgt *= sX;
            if (v > 0) wgt *= sY;
            if (fr <= <f32>3.0) wgt *= sLow;
            else if (fr <= <f32>8.0) wgt *= sMid;
            else wgt *= sHigh;
            wgt *= sAll * band;

            const step = wgt * qScale;
            let q = load<f32>(outb + <usize>(v * 8 + u) * 4);
            if (step > <f32>0.0001) {
              q = q / step;
              q = q >= <f32>0.0 ? <f32>Mathf.floor(q + <f32>0.5) : -<f32>Mathf.floor(-q + <f32>0.5);
              q *= step;
            }
            store<f32>(outb + <usize>(v * 8 + u) * 4, q);
          }
        }

        // Error bursts overwrite coefficients. Coherence decides whether the
        // damage sits in the low band (flat colour patches, like a broken
        // macroblock) or scatters across every band (salt-and-pepper ringing).
        if (corrupt) {
          for (let v = 0; v < 8; v++) {
            for (let u = 0; u < 8; u++) {
              const fr = <f32>(u + v);
              const lowW = clamp01(<f32>1.0 - fr / <f32>9.0);
              const pick = errCoh * lowW + (<f32>1.0 - errCoh) * <f32>0.35;
              if (pick < errDensity) continue;
              const o2 = <usize>(v * 8 + u) * 4;
              const rr = hash2(<f32>(u * 8 + v) + seed * <f32>2.9,
                               <f32>(bx * 13 + by * 7) + frame);
              const noise = (rr - <f32>0.5) * eAmpMul * <f32>180.0;
              store<f32>(outb + o2, load<f32>(outb + o2) + noise);
            }
          }
        }

        idct8(outb, inb, ct, tmpb);

        // Write back with bilinear interpolation across the block, so a stretched
        // block edge stays a sharp rectangle edge rather than a stair pattern.
        const sx0 = bx * bw, sy0 = by * bh;
        const ew = bw - 1 > 0 ? bw - 1 : 1;
        const eh = bh - 1 > 0 ? bh - 1 : 1;
        for (let y = 0; y < bh; y++) {
          const py = sy0 + y;
          if (py < 0 || py >= h) continue;
          let fy = (<f32>y / <f32>eh) * <f32>7.0;
          if (fy < <f32>0.0) fy = <f32>0.0;
          if (fy > <f32>7.0) fy = <f32>7.0;
          let y0i = <i32>fy;
          const ty = fy - <f32>y0i;
          let y1i = y0i + 1 < 8 ? y0i + 1 : 7;
          for (let x = 0; x < bw; x++) {
            const px = sx0 + x;
            if (px < 0 || px >= w) continue;
            let fx = (<f32>x / <f32>ew) * <f32>7.0;
            if (fx < <f32>0.0) fx = <f32>0.0;
            if (fx > <f32>7.0) fx = <f32>7.0;
            const x0i = <i32>fx;
            const tx = fx - <f32>x0i;
            const x1i = x0i + 1 < 8 ? x0i + 1 : 7;

            const a = load<f32>(inb + <usize>(y0i * 8 + x0i) * 4);
            const b = load<f32>(inb + <usize>(y0i * 8 + x1i) * 4);
            const cc = load<f32>(inb + <usize>(y1i * 8 + x0i) * 4);
            const d = load<f32>(inb + <usize>(y1i * 8 + x1i) * 4);
            const top = a + (b - a) * tx;
            const bot = cc + (d - cc) * tx;
            const val = top + (bot - top) * ty;
            const o = <usize>((py * w + px) * 16) + cOff;
            const orig = load<f32>(src + o);
            let res = orig + (val * <f32>0.00392156862 - orig) * mix;
            if (res < <f32>0.0) res = <f32>0.0;
            store<f32>(p + o, res);
          }
        }
      }
    }
  }

  // Alpha handling is separate from the transform: the encoder never touched it.
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const sa = load<f32>(src + u + 12);
    const aMul: f32 = asPremult ? sa : <f32>1.0;
    const outA: f32 = opaqueAll ? <f32>1.0 : sa;
    store<f32>(p + u, Mathf.max(load<f32>(p + u) * aMul, <f32>0.0));
    store<f32>(p + u + 4, Mathf.max(load<f32>(p + u + 4) * aMul, <f32>0.0));
    store<f32>(p + u + 8, Mathf.max(load<f32>(p + u + 8) * aMul, <f32>0.0));
    store<f32>(p + u + 12, outA);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
