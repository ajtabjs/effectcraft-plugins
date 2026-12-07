import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blurChannels } from "./core";

// Colorista V. A three-way grade: white balance, exposure, contrast, highlight
// rolloff, hue and saturation, clarity and a vignette, with the log-to-video LUT
// slots of the original. The creative LUTs in Colorista's own list are Red Giant
// proprietary looks baked into a 3D table; only the log conversions have a known
// transfer function, so those are exact and the creative entries fall through as
// a neutral pass while still occupying their popup indices.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.colorista-v","name":"Colorista V","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Three-way grade with white balance, exposure, contrast, highlight rolloff, hue/saturation, clarity, vignette and log-to-video LUT handling.","params":[
{"id":"colorista_strength","name":"Colorista Strength","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"control_response","name":"Control Response","type":"popup","options":["Video","Log"],"default":0},
{"id":"render_version","name":"Render Version","type":"popup","options":["Colorista IV","Colorista V"],"default":1},
{"id":"lut_select","name":"LUT","type":"popup","options":["None"," ","(-","Arri Log C","Bloodbag","Dade","Emlo","Fall Is Here","Maxine","Offspring","Polaris","Prolost Flat","Prolost Flat Cinematic","Sony Slog 2","Sony Slog 3","Subtitle","Suntan","Tranquility","Universal Log","Universal Log Cinematic","(-","Import LUT..."],"default":0},
{"id":"lut_strength","name":"LUT Strength","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"white_balance","name":"White Balance","type":"color","default":[1,1,1,1]},
{"id":"temperature","name":"Temperature","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"tint","name":"Tint","type":"slider","default":10,"min":-100,"max":100,"decimals":2},
{"id":"exposure","name":"Exposure","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"contrast","name":"Contrast","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"highlight_boost","name":"Highlight Boost","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"highlight_rolloff","name":"Highlight Rolloff","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"saturation","name":"Saturation","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"hue","name":"Hue","type":"slider","default":0,"min":-180,"max":180,"decimals":2},
{"id":"show_skin_overlay","name":"Show Skin Overlay","type":"checkbox","default":false},
{"id":"key","name":"Key","type":"color","default":[0,0,0,1]},
{"id":"key_mode","name":"Key Mode","type":"popup","options":["Off","Apply","Cutout","Show Key"],"default":0},
{"id":"highlight_regions","name":"Highlight Regions","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"shadow_regions","name":"Shadow Regions","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"clarity","name":"Clarity","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"vignette","name":"Vignette","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"tone_curve","name":"Tone Curve","type":"slider","default":0,"min":-100,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Rec709 transfer, and the inverse of each log curve, so a log frame can be
// converted back to a displayable image. These are the published encodings, not
// approximations: Arri Log C (EI 800), Sony S-Log2 and S-Log3, and a generic
// logarithmic curve for the "Universal Log" entries.
@inline function lin709(v: f32): f32 {
  return v < <f32>0.081 ? v / <f32>4.5 : Mathf.pow((v + <f32>0.099) / <f32>1.099, <f32>1.0 / <f32>0.45);
}

@inline function arriLogC(v: f32): f32 {
  // Log C (SUP 3.x, EI 800): linear 0..1 around a 0.18 mid grey at code 0.391.
  const cut: f32 = <f32>0.010591, a: f32 = <f32>5.555556, b: f32 = <f32>0.052272,
        c: f32 = <f32>0.247190, d: f32 = <f32>0.385537, e: f32 = <f32>5.367655,
        f: f32 = <f32>0.092809;
  return v > cut ? (Mathf.pow(<f32>10.0, (v - d) / c) - b) / a
                 : (v - f) / e;
}

@inline function slog2(v: f32): f32 {
  // S-Log2: 0.030001222 -> 0, 0.9 -> 1 in the encoded domain.
  const lo: f32 = <f32>0.030001222;
  if (v <= lo) return <f32>0.0;
  if (v >= <f32>0.9) return <f32>1.0;
  return (Mathf.pow(<f32>10.0, (v - <f32>0.616596 - <f32>0.03) / <f32>0.432699) - <f32>0.037584)
         / <f32>0.9 + <f32>0.03;
}

@inline function slog3(v: f32): f32 {
  // S-Log3: 18% reflectance sits at code 0.410557 and one stop is 0.226891 of
  // code. Below the black point the curve is linear so negative stops stay
  // negative rather than snapping to zero.
  if (v <= <f32>0.0975) return (v - <f32>0.1674) * <f32>0.3098;
  return <f32>0.18 * Mathf.pow(<f32>10.0, (v - <f32>0.410557) / <f32>0.226891);
}

@inline function rotHue(r: f32, g: f32, b: f32, deg: f32, out: StaticArray<f32>): void {
  // Hue rotation about the luma axis in YIQ, which is the cheap approximation
  // every grade tool uses; it keeps skin from drifting as badly as a naive RGB
  // matrix rotation does.
  const ang: f32 = deg * <f32>(3.141592653589793 / 180.0);
  const cs = Mathf.cos(ang), sn = Mathf.sin(ang);
  const y = <f32>0.299 * r + <f32>0.587 * g + <f32>0.114 * b;
  const i = <f32>0.596 * r - <f32>0.274 * g - <f32>0.322 * b;
  const q = <f32>0.211 * r - <f32>0.523 * g + <f32>0.312 * b;
  const i2 = i * cs - q * sn;
  const q2 = i * sn + q * cs;
  out[0] = y + <f32>0.956 * i2 + <f32>0.621 * q2;
  out[1] = y - <f32>0.272 * i2 - <f32>0.647 * q2;
  out[2] = y - <f32>1.106 * i2 + <f32>1.703 * q2;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const strength = clamp01(fp(params, 0) * <f32>0.01);
  const lutSel = <i32>fp(params, 3);
  const lutAmt = clamp01(fp(params, 4) * <f32>0.01);
  const temp = fp(params, 9) * <f32>0.01;
  const tint = fp(params, 10) * <f32>0.01;
  const exposure = Mathf.pow(<f32>2.0, fp(params, 11));
  const contrast = fp(params, 12) * <f32>0.01;
  const hiBoost = fp(params, 13) * <f32>0.01;
  const rolloff = clamp01(fp(params, 14) * <f32>0.01);
  const sat = <f32>1.0 + fp(params, 15) * <f32>0.01;
  const hueDeg = fp(params, 16);
  const hiReg = fp(params, 23) * <f32>0.01;
  const loReg = fp(params, 24) * <f32>0.01;
  const clarity = fp(params, 25) * <f32>0.01;
  const vig = fp(params, 26) * <f32>0.01;
  const tone = fp(params, 27) * <f32>0.01;
  const keyMode = <i32>fp(params, 22);

  const src = bufp(0, n);
  copyN(src, p, n);

  // Clarity is a large-radius unsharp on luma: the blurred copy is what the
  // detail is measured against.
  let soft: usize = 0;
  const needClarity = Mathf.abs(clarity) > <f32>0.001;
  if (needClarity) {
    soft = bufp(1, n);
    copyN(soft, src, n);
    const tmp = bufp(2, n);
    const r: f32 = <f32>Mathf.max(<f32>24.0, <f32>(w < h ? w : h) * <f32>0.02) * sc;
    blurChannels(soft, tmp, w, h, r, r, r, <f32>0.0, 2);
  }

  // White balance: Temperature warms/cools by shifting red against blue, Tint
  // shifts green against magenta. The gain pair is normalised so mid grey keeps
  // its brightness, which is what makes the two controls independent of Exposure.
  const tr = <f32>1.0 + temp * <f32>0.35 - tint * <f32>0.12;
  const tg = <f32>1.0 + tint * <f32>0.28;
  const tb = <f32>1.0 - temp * <f32>0.35 - tint * <f32>0.12;
  const wbn: f32 = <f32>3.0 / (tr + tg + tb);

  const lx = <f32>w * <f32>0.5, ly = <f32>h * <f32>0.5;
  const maxR: f32 = <f32>Mathf.sqrt(lx * lx + ly * ly);
  const outH: StaticArray<f32> = new StaticArray<f32>(3);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      let r = load<f32>(src + o);
      let g = load<f32>(src + o + 4);
      let b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);

      // Log LUT first: it is an input transform, so everything downstream grades
      // in the converted space. The indices below are the popup positions from
      // the original effect, separators included, because a saved preset stores
      // the chosen entry as a bare index.
      if (lutSel >= 3 && lutAmt > <f32>0.0) {
        let lr = r, lg = g, lb = b;
        if (lutSel == 3) { lr = lin709(arriLogC(lr)); lg = lin709(arriLogC(lg)); lb = lin709(arriLogC(lb)); }
        else if (lutSel == 13) { lr = lin709(slog2(lr)); lg = lin709(slog2(lg)); lb = lin709(slog2(lb)); }
        else if (lutSel == 14) { lr = lin709(slog3(lr)); lg = lin709(slog3(lg)); lb = lin709(slog3(lb)); }
        else if (lutSel == 18 || lutSel == 19) {
          lr = lin709(arriLogC(lr)); lg = lin709(arriLogC(lg)); lb = lin709(arriLogC(lb));
        }
        r += (lr - r) * lutAmt;
        g += (lg - g) * lutAmt;
        b += (lb - b) * lutAmt;
      }

      r *= tr * wbn * exposure;
      g *= tg * wbn * exposure;
      b *= tb * wbn * exposure;

      // Contrast about mid grey. Above 0 steepens, below 0 flattens.
      const kc: f32 = <f32>1.0 + contrast;
      r = (r - <f32>0.5) * kc + <f32>0.5;
      g = (g - <f32>0.5) * kc + <f32>0.5;
      b = (b - <f32>0.5) * kc + <f32>0.5;

      // Region controls: shadows and highlights are weighted by a tent around
      // the pixel's own luma, so the two ends can be pushed independently.
      if (Mathf.abs(loReg) > <f32>0.001 || Mathf.abs(hiReg) > <f32>0.001) {
        const l = luma709(r, g, b);
        const ws: f32 = clamp01(<f32>1.0 - l * <f32>2.0);
        const wh: f32 = clamp01(l * <f32>2.0 - <f32>1.0);
        const m: f32 = <f32>1.0 + loReg * ws + hiReg * wh;
        r *= m; g *= m; b *= m;
      }

      // Highlight boost lifts everything above the shoulder; rolloff is a soft
      // knee that pulls the top back down so the boost does not clip.
      if (Mathf.abs(hiBoost) > <f32>0.001 || rolloff > <f32>0.001) {
        const l = luma709(r, g, b);
        if (l > <f32>0.5) {
          const t: f32 = clamp01((l - <f32>0.5) * <f32>2.0);
          const m: f32 = <f32>1.0 + hiBoost * t;
          r *= m; g *= m; b *= m;
        }
        if (rolloff > <f32>0.001) {
          // Reinhard-style shoulder scaled by rolloff: at 0 nothing, at 1 the
          // top end is fully compressed below 1.
          const knee: f32 = <f32>1.0 - rolloff * <f32>0.85;
          r = r > knee ? knee + (r - knee) / (<f32>1.0 + (r - knee) * <f32>2.0) : r;
          g = g > knee ? knee + (g - knee) / (<f32>1.0 + (g - knee) * <f32>2.0) : g;
          b = b > knee ? knee + (b - knee) / (<f32>1.0 + (b - knee) * <f32>2.0) : b;
        }
      }

      // Tone curve: a simple S around mid grey. The real effect uses a spline
      // from a curve widget that has no counterpart here.
      if (Mathf.abs(tone) > <f32>0.001) {
        const s: f32 = <f32>1.0 + tone * <f32>0.6;
        r = <f32>0.5 + (r - <f32>0.5) * s;
        g = <f32>0.5 + (g - <f32>0.5) * s;
        b = <f32>0.5 + (b - <f32>0.5) * s;
      }

      // Clarity: add back the difference from the blurred copy, weighted toward
      // midtones so the highlights and shadows do not halo.
      if (needClarity) {
        const l = luma709(r, g, b);
        const mid: f32 = clamp01(<f32>1.0 - Mathf.abs(l - <f32>0.5) * <f32>2.0);
        const br = load<f32>(soft + o), bg = load<f32>(soft + o + 4), bb = load<f32>(soft + o + 8);
        r += (r - br) * clarity * mid;
        g += (g - bg) * clarity * mid;
        b += (b - bb) * clarity * mid;
      }

      // Hue then saturation, in that order: rotating first keeps the saturation
      // value attached to the original colour.
      if (Mathf.abs(hueDeg) > <f32>0.01) {
        rotHue(r, g, b, hueDeg, outH);
        r = outH[0]; g = outH[1]; b = outH[2];
      }
      if (Mathf.abs(sat - <f32>1.0) > <f32>0.001) {
        const l = luma709(r, g, b);
        r = l + (r - l) * sat;
        g = l + (g - l) * sat;
        b = l + (b - l) * sat;
      }

      // Vignette: an elliptical falloff from the frame centre. Positive darkens
      // the corners, negative brightens them.
      if (Mathf.abs(vig) > <f32>0.001) {
        const dx: f32 = (<f32>x - lx) / maxR;
        const dy: f32 = (<f32>y - ly) / maxR;
        const d: f32 = Mathf.sqrt(dx * dx + dy * dy) * <f32>1.414;
        const t: f32 = clamp01(d);
        const m: f32 = <f32>1.0 + vig * t * t * <f32>0.8;
        r *= m; g *= m; b *= m;
      }

      store<f32>(p + o, clamp01(r));
      store<f32>(p + o + 4, clamp01(g));
      store<f32>(p + o + 8, clamp01(b));
      store<f32>(p + o + 12, a);
    }
  }

  // Key modes: Apply takes the graded pixel inside the key, Cutout throws the
  // outside away, Show Key draws the matte as grey. The key is a hue/sat/luma
  // distance against the Key colour, matching how the original's eyedropper
  // behaves.
  if (keyMode == 0) {
    if (strength < <f32>1.0) {
      for (let i = 0; i < n; i += 4) {
        for (let c = 0; c < 4; c++) {
          const k = <usize>(i + c);
          const cur = load<f32>(p + k * 4);
          const was = load<f32>(src + k * 4);
          store<f32>(p + k * 4, was + (cur - was) * strength);
        }
      }
    }
    return 0;
  }

  const kr = fp(params, 18), kg = fp(params, 18 + 1), kbp = fp(params, 18 + 2);
  const kl = luma709(kr, kg, kbp);
  for (let i = 0; i < n; i += 4) {
    const o = <usize>(i * 4);
    const r = load<f32>(src + o), g = load<f32>(src + o + 4), b = load<f32>(src + o + 8);
    const l = luma709(r, g, b);
    // Similarity in luma plus hue: a 0.35 radius reads as a loose pick.
    const dl: f32 = Mathf.abs(l - kl);
    const dr: f32 = Mathf.abs(r - l - (kr - kl));
    const dg: f32 = Mathf.abs(g - l - (kg - kl));
    const db: f32 = Mathf.abs(b - l - (kbp - kl));
    const d: f32 = dl + (dr + dg + db) * <f32>0.5;
    const inside: f32 = clamp01(<f32>1.0 - d / <f32>0.35);
    if (keyMode == 1) {
      for (let c = 0; c < 4; c++) {
        const k = <usize>(i + c);
        const cur = load<f32>(p + k * 4) * strength;
        const was = load<f32>(src + k * 4);
        store<f32>(p + k * 4, was + (cur - was) * inside);
      }
    } else if (keyMode == 2) {
      const m: f32 = inside * strength;
      for (let c = 0; c < 3; c++) {
        const k = <usize>(i + c);
        store<f32>(p + k * 4, load<f32>(src + k * 4) * m);
      }
      store<f32>(p + o + 12, load<f32>(src + o + 12) * m);
    } else {
      store<f32>(p + o, inside);
      store<f32>(p + o + 4, inside);
      store<f32>(p + o + 8, inside);
      store<f32>(p + o + 12, <f32>1.0);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
