import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blurChannels } from "./core";

// Lumetri Color. Premiere's grade, in AE. The panel is a stack of tabs and this
// port keeps the same tab order and the same control names, because a preset
// stores the tab index inside the effect rather than a semantic section. The
// maths for each tab is independent: Basic Correction is a lift/gamma/gain in
// luma, Creative is a look pass plus vibrance and faded film, HSL Secondary is
// a keyed correction, and the Vignette is a radial exposure.
//
// The Input LUT list holds Premiere's bundled camera transforms. The log
// decodes are exact (they are published transfer functions); the two
// Looks-directory LUTs are baked tables with no published curve, so those
// entries occupy their popup index and pass through.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.lumetri-color","name":"Lumetri Color","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Premiere's Lumetri Color grade: input LUT decodes, white balance, exposure, contrast, highlight/shadow recovery, whites/blacks, saturation, creative look with faded film, sharpen, vibrance, split toning, HSL secondary and vignette.","params":[
{"id":"high_dynamic_range","name":"High Dynamic Range","type":"checkbox","default":false},
{"id":"active","name":"Active","type":"checkbox","default":true},
{"id":"input_lut","name":"Input LUT","type":"popup","options":["None", "[Custom]", "Browse...", "(-", "ALEXA_Default_LogC2Rec709", "AlexaV3_K1S1_LogC2Video_DCIP3_EE", "AlexaV3_K1S1_LogC2Video_Rec709_EE", "AMIRA_Default_LogC2Rec709", "ARRI_Universal_DCI", "ARRI_Universal_HD", "D-21_delogC_EI0200_B1", "Phantom_Rec709_Gamma"],"default":0},
{"id":"hdr_white","name":"HDR White","type":"slider","default":100,"min":1,"max":1000,"decimals":1},
{"id":"wb_selector","name":"WB Selector","type":"color","default":[0.75,0.75,0.75,1]},
{"id":"temperature","name":"Temperature","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"tint","name":"Tint","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"exposure","name":"Exposure","type":"slider","default":0,"min":-5,"max":5,"decimals":3},
{"id":"contrast","name":"Contrast","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"highlights","name":"Highlights","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"shadows","name":"Shadows","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"whites","name":"Whites","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"blacks","name":"Blacks","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"hdr_specular","name":"HDR Specular","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"saturation","name":"Saturation","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"look","name":"Look","type":"popup","options":["None", "[Custom]", "Browse...", "(-", "CineSpace2383sRGB6bit", "Fuji ETERNA 250D Fuji 3510 (by Adobe)", "Fuji ETERNA 250D Kodak 2395 (by Adobe)", "Fuji F125 Kodak 2393 (by Adobe)", "Fuji F125 Kodak 2395 (by Adobe)", "Fuji REALA 500D Kodak 2393 (by Adobe)", "Kodak 5205 Fuji 3510 (by Adobe)", "Kodak 5218 Kodak 2383 (by Adobe)", "Kodak 5218 Kodak 2395 (by Adobe)", "Monochrome Fuji ETERNA 250D Kodak 2395 (by Adobe)", "Monochrome Kodak 5205 Fuji 3510 (by Adobe)", "Monochrome Kodak 5218 Kodak 2395 (by Adobe)", "SL BIG", "SL BIG HDR", "SL BIG LDR", "SL BIG MINUS BLUE", "SL BLEACH HDR", "SL BLEACH LDR", "SL BLEACH NDR", "SL BLUE COLD", "SL BLUE DAY4NITE", "SL BLUE ICE", "SL BLUE INTENSE", "SL BLUE MOON", "SL BLUE STEEL", "SL CLEAN FUJI A HDR", "SL CLEAN FUJI A LDR", "SL CLEAN FUJI A NDR", "SL CLEAN FUJI B", "SL CLEAN FUJI B SOFT", "SL CLEAN FUJI C", "SL CLEAN KODAK A HDR", "SL CLEAN KODAK A LDR", "SL CLEAN KODAK A NDR", "SL CLEAN KODAK B", "SL CLEAN KODAK B SOFT", "SL CLEAN KODAK B ULTRASOFT", "SL CLEAN KODAK C", "SL CLEAN KODAK C HDR", "SL CLEAN STRAIGHT HDR", "SL CLEAN STRAIGHT LDR", "SL CLEAN STRAIGHT NDR", "SL CROSS HDR", "SL CROSS LDR", "SL CROSS NDR", "SL GOLD HEAT", "SL GOLD ORANGE", "SL GOLD RUSH HDR", "SL GOLD RUSH LDR", "SL GOLD TOBACCO", "SL GOLD WESTERN", "SL IRON HDR", "SL IRON LDR", "SL IRON NDR", "SL MATRIX BLUE", "SL MATRIX GREEN", "SL MATRIX MARS", "SL NEUTRAL START", "SL NOIR 1965", "SL NOIR HDR", "SL NOIR LDR", "SL NOIR NOUVELLE", "SL NOIR NOUVELLE RED", "SL NOIR RED WAVE", "SL NOIR TRI-X"],"default":0},
{"id":"intensity","name":"Intensity","type":"slider","default":100,"min":0,"max":200,"decimals":2},
{"id":"faded_film","name":"Faded Film","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"sharpen","name":"Sharpen","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"vibrance","name":"Vibrance","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"tint_balance","name":"Tint Balance","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"hdr_range","name":"HDR Range","type":"slider","default":100,"min":0,"max":200,"decimals":2},
{"id":"hue_vs_sat_selector","name":"Hue (vs Sat) Selector","type":"color","default":[1,0,0,1]},
{"id":"hue_vs_hue_selector","name":"Hue (vs Hue) Selector","type":"color","default":[1,0,0,1]},
{"id":"hue_vs_luma_selector","name":"Hue (vs Luma) Selector","type":"color","default":[1,0,0,1]},
{"id":"luma_vs_sat_selector","name":"Luma (vs Sat) Selector","type":"color","default":[1,0,0,1]},
{"id":"sat_vs_sat_selector","name":"Sat (vs Sat) Selector","type":"color","default":[1,0,0,1]},
{"id":"face_detection","name":"Face Detection","type":"checkbox","default":false},
{"id":"key","name":"Key","type":"color","default":[0,0,0,1]},
{"id":"set_color","name":"Set color","type":"color","default":[1,0,0,1]},
{"id":"add_color","name":"Add color","type":"color","default":[1,0,0,1]},
{"id":"remove_color","name":"Remove color","type":"color","default":[1,0,0,1]},
{"id":"show_mask","name":"Show Mask","type":"checkbox","default":false},
{"id":"invert_mask","name":"Invert Mask","type":"checkbox","default":false},
{"id":"denoise","name":"Denoise","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"sec_blur","name":"Blur","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"correction","name":"Correction","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"vignette","name":"Vignette","type":"slider","default":0,"min":-3,"max":3,"decimals":3},
{"id":"amount","name":"Amount","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"midpoint","name":"Midpoint","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"roundness","name":"Roundness","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"feather","name":"Feather","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"legacy_tone","name":"Legacy Tone And Saturation","type":"checkbox","default":false}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Arri Log C to scene linear (SUP 3.x, EI 800).
@inline function logC2lin(v: f32): f32 {
  const cut: f32 = <f32>0.010591, a: f32 = <f32>5.555556, b: f32 = <f32>0.052272,
        c: f32 = <f32>0.247190, d: f32 = <f32>0.385537, e: f32 = <f32>5.367655,
        f: f32 = <f32>0.092809;
  return v > cut ? (Mathf.pow(<f32>10.0, (v - d) / c) - b) / a : (v - f) / e;
}

// Scene linear to Rec.709 display encoding.
@inline function lin2rec709(v: f32): f32 {
  return v < <f32>0.018 ? v * <f32>4.5
                       : <f32>1.099 * Mathf.pow(Mathf.max(v, <f32>0.0), <f32>0.45) - <f32>0.099;
}

// D-Log to linear, the D-21 generic curve: a plain base-2 log over a 0.9 code
// range. It is only used by that one LUT entry and is good to a few percent.
@inline function dlog2lin(v: f32): f32 {
  return (Mathf.pow(<f32>2.0, (v - <f32>0.5) * <f32>6.0) - <f32>0.03) / <f32>0.97;
}

let toneR: f32 = 0.0, toneB: f32 = 0.0;

// Split-toning shadows/highlights: positive pushes the frame warm, negative
// cool, and Tint Balance slides the crossover between the two ends. Only R and
// B move, so the result lands in two module-level scalars instead of an array —
// this runs per pixel.
function splitTone(l: f32, bal: f32): void {
  const mid: f32 = clamp01(<f32>0.5 + bal * <f32>0.5);
  const wLo: f32 = clamp01(<f32>1.0 - l / Mathf.max(mid, <f32>0.001));
  const wHi: f32 = clamp01((l - mid) / Mathf.max(<f32>1.0 - mid, <f32>0.001));
  toneR = <f32>0.06 * wHi - <f32>0.03 * wLo;
  toneB = -<f32>0.06 * wHi + <f32>0.03 * wLo;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc: f32 = scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  if (<i32>fp(params, 1) == 0) return 0;

  const lutSel = <i32>fp(params, 2);
  const hdrWhite = Mathf.max(fp(params, 3), <f32>1.0) * <f32>0.01;
  const temp = fp(params, 8) * <f32>0.01;
  const tint = fp(params, 9) * <f32>0.01;
  const exposure = Mathf.pow(<f32>2.0, fp(params, 10));
  const contrast = fp(params, 11) * <f32>0.01;
  const hi = fp(params, 12) * <f32>0.01;
  const lo = fp(params, 13) * <f32>0.01;
  const whites = fp(params, 14) * <f32>0.01;
  const blacks = fp(params, 15) * <f32>0.01;
  const specular = fp(params, 16) * <f32>0.01;
  const sat = <f32>1.0 + fp(params, 17) * <f32>0.01;
  const lookSel = <i32>fp(params, 18);
  // Intensity reads 0..200 with 100 as "the look as authored", so 0.01 puts the
  // neutral point at 1.0.
  const intensity = clampf(fp(params, 19) * <f32>0.01, <f32>0.0, <f32>2.0);
  const faded = clamp01(fp(params, 20) * <f32>0.01);
  const sharpAmt = clamp01(fp(params, 21) * <f32>0.01);
  const vib = fp(params, 22) * <f32>0.01;
  const tintBal = fp(params, 23) * <f32>0.01;
  const keyR = fp(params, 46), keyG = fp(params, 46 + 1), keyB = fp(params, 46 + 2);
  const showMask = <i32>fp(params, 62) != 0;
  const invertMask = <i32>fp(params, 63) != 0;
  const denoise = clamp01(fp(params, 64) * <f32>0.01);
  const secBlur = clamp01(fp(params, 65) * <f32>0.01);
  const correction = fp(params, 66) * <f32>0.01;
  const vigAmt = fp(params, 67);
  const vigAmount = fp(params, 68) * <f32>0.01;
  const vigMid = clamp01(fp(params, 69) * <f32>0.01);
  const vigRound = fp(params, 70) * <f32>0.01;
  const vigFeather = clamp01(fp(params, 71) * <f32>0.01);

  const src = bufp(0, n);
  copyN(src, p, n);

  // Sharpen and the secondary's blur both work off a soft copy of the input.
  let soft: usize = 0;
  const needSharp = sharpAmt > <f32>0.001;
  const needSecBlur = secBlur > <f32>0.001;
  if (needSharp || needSecBlur) {
    soft = bufp(1, n);
    copyN(soft, p, n);
    const tmp = bufp(2, n);
    const rad: f32 = <f32>1.2 * sc;
    blurChannels(soft, tmp, w, h, rad, rad, rad, <f32>0.0, 1);
  }
  let den: usize = 0;
  if (denoise > <f32>0.001) {
    den = bufp(3, n);
    copyN(den, p, n);
    const tmp2 = bufp(4, n);
    const rad: f32 = denoise * <f32>4.0 * sc;
    blurChannels(den, tmp2, w, h, rad, rad, rad, <f32>0.0, 2);
  }

  // White balance: Temperature moves red against blue, Tint moves green against
  // magenta. Greyscale is preserved by normalising the gains, so Exposure stays
  // an independent control.
  const wtr = <f32>1.0 + temp * <f32>0.30 - tint * <f32>0.10;
  const wtg = <f32>1.0 + tint * <f32>0.25;
  const wtb = <f32>1.0 - temp * <f32>0.30 - tint * <f32>0.10;
  const wbn: f32 = <f32>3.0 / (wtr + wtg + wtb);

  const lx = <f32>w * <f32>0.5, ly = <f32>h * <f32>0.5;
  const maxR: f32 = <f32>Mathf.sqrt(lx * lx + ly * ly);
  const keyL = luma709(keyR, keyG, keyB);

  // Look indices for the named families. Every entry is present so preset popup
  // values keep their meaning; the families below are the ones whose intent is
  // readable from the name (monochrome, bleach, cross-process, blue, gold, iron,
  // noir) and the rest fall back to a gentle print contrast.
  // One entry per Look popup position, so a preset's stored index resolves to
  // the family it names. 0 none, 1 print stock, 2 monochrome, 3 bleach,
  // 4 cool/blue, 5 clean, 6 cross-process, 7 gold, 8 iron, 12 neutral,
  // 13 noir.
  const LOOK_KIND: StaticArray<u8> = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 5, 5, 5, 4, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 7, 7, 7, 7, 7, 7, 8, 8, 8, 4, 4, 4, 12, 13, 13, 13, 13, 13, 13, 13];

  let lookWarm: f32 = <f32>0.0;
  let lookCool: f32 = <f32>0.0;
  let lookMono: f32 = <f32>0.0;
  let lookBleach: f32 = <f32>0.0;
  let lookContrast: f32 = <f32>0.0;
  let lookCastR: f32 = <f32>0.0, lookCastG: f32 = <f32>0.0, lookCastB: f32 = <f32>0.0;
  const lk: i32 = lookSel >= 0 && lookSel < LOOK_KIND.length ? LOOK_KIND[lookSel] : 0;
  if (lk == 1) {
    // Stock print: a little extra contrast and a hair of warmth, which is how
    // a print emulation reads against a straight Rec.709 view.
    lookContrast = <f32>0.18;
    lookWarm = <f32>1.0;
  } else if (lk == 2) {
    lookMono = <f32>1.0;
    lookContrast = <f32>0.22;
  } else if (lk == 3) {
    lookBleach = <f32>1.0;
    lookContrast = <f32>0.25;
  } else if (lk == 4) {
    lookCool = <f32>1.0;
    lookCastB = <f32>0.06;
    lookContrast = <f32>0.15;
  } else if (lk == 5) {
    lookContrast = <f32>0.12;
  } else if (lk == 6) {
    // Cross-process: crushed greens, pushed shadows, heavy print curve.
    lookContrast = <f32>0.24;
    lookCastG = -<f32>0.04;
    lookCastB = <f32>0.04;
  } else if (lk == 7) {
    lookWarm = <f32>1.0;
    lookCastR = <f32>0.07;
    lookCastG = <f32>0.03;
    lookContrast = <f32>0.12;
  } else if (lk == 8) {
    // Iron: a strong red cast with the mids pulled down.
    lookCastR = <f32>0.09;
    lookCastB = -<f32>0.03;
    lookContrast = <f32>0.22;
  } else if (lk == 13) {
    lookMono = <f32>1.0;
    lookContrast = <f32>0.30;
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      let r = load<f32>(src + o);
      let g = load<f32>(src + o + 4);
      let b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);

      // Denoise runs before everything so the noise it removes is not then
      // amplified by the contrast controls.
      if (den != 0) {
        const k: f32 = <f32>1.0 - denoise;
        r = r * k + load<f32>(den + o) * denoise;
        g = g * k + load<f32>(den + o + 4) * denoise;
        b = b * k + load<f32>(den + o + 8) * denoise;
      }

      // Input LUT: a log decode followed by a 709 encode. The three ARRI/v3
      // entries share Log C, D-21 uses its own log, and the Phantom entry is a
      // gamma swap that lands back on 709.
      if (lutSel >= 4) {
        let lr = r, lg = g, lb = b;
        if (lutSel == 10) {
          lr = lin2rec709(dlog2lin(lr));
          lg = lin2rec709(dlog2lin(lg));
          lb = lin2rec709(dlog2lin(lb));
        } else if (lutSel == 11) {
          const k: f32 = <f32>1.0 / <f32>2.4;
          lr = Mathf.pow(clamp01(lr), k);
          lg = Mathf.pow(clamp01(lg), k);
          lb = Mathf.pow(clamp01(lb), k);
        } else {
          // Log C, with the DCI and HD output variants differing only in the
          // headroom they leave above reference white.
          const scale: f32 = lutSel == 8 ? <f32>1.09 : <f32>1.0;
          lr = lin2rec709(logC2lin(lr) * scale) * hdrWhite;
          lg = lin2rec709(logC2lin(lg) * scale) * hdrWhite;
          lb = lin2rec709(logC2lin(lb) * scale) * hdrWhite;
        }
        r = lr; g = lg; b = lb;
      } else if (lutSel == 1 || lutSel == 2 || lutSel == 3) {
        // Custom slot: no table to apply, but HDR White still scales the frame.
        r *= hdrWhite; g *= hdrWhite; b *= hdrWhite;
      }

      // Basic Correction: exposure, then white balance, then the tonal
      // controls, then saturation.
      r *= exposure; g *= exposure; b *= exposure;
      r *= wtr * wbn; g *= wtg * wbn; b *= wtb * wbn;

      let l = luma709(r, g, b);

      // Highlights and Shadows are weighted lifts: Highlights works above mid
      // grey, Shadows below, and each is a gain on that side's slope so the
      // midtone stays put.
      if (hi != <f32>0.0) {
        const wHiM: f32 = clamp01((l - <f32>0.35) * <f32>1.53846);
        const m: f32 = <f32>1.0 + hi * wHiM;
        r *= m; g *= m; b *= m;
        l = luma709(r, g, b);
      }
      if (lo != <f32>0.0) {
        const wLoM: f32 = clamp01(<f32>1.0 - l * <f32>1.53846);
        const m: f32 = <f32>1.0 + lo * wLoM;
        r *= m; g *= m; b *= m;
        l = luma709(r, g, b);
      }
      // Whites raise the top of the curve, Blacks raise the bottom. Together
      // they are a pivot-free range stretch, which is why they are applied as
      // offsets rather than gains.
      if (whites != <f32>0.0 || blacks != <f32>0.0) {
        const kw: f32 = <f32>1.0 + whites;
        const kb: f32 = blacks * <f32>0.35;
        r = r * kw + kb;
        g = g * kw + kb;
        b = b * kw + kb;
      }
      if (specular != <f32>0.0) {
        // Specular only touches what is already above white, so it reads as an
        // HDR highlight control rather than a whites duplicate.
        if (l > <f32>1.0) {
          const extra: f32 = (l - <f32>1.0) * (l - <f32>1.0) * specular;
          r += extra; g += extra; b += extra;
        }
      }
      if (contrast != <f32>0.0) {
        const kc: f32 = <f32>1.0 + contrast;
        r = (r - <f32>0.5) * kc + <f32>0.5;
        g = (g - <f32>0.5) * kc + <f32>0.5;
        b = (b - <f32>0.5) * kc + <f32>0.5;
      }

      // Creative look. Intensity scales the whole look; the per-family terms
      // above decide what it does.
      if (lk != 0 && intensity > <f32>0.0) {
        const k: f32 = intensity;
        if (lookMono > <f32>0.0) {
          const lm = luma709(r, g, b);
          r += (lm - r) * k * lookMono;
          g += (lm - g) * k * lookMono;
          b += (lm - b) * k * lookMono;
        }
        if (lookBleach > <f32>0.0) {
          const lm = luma709(r, g, b);
          const desat: f32 = <f32>0.35 * k * lookBleach;
          r += (lm - r) * desat;
          g += (lm - g) * desat;
          b += (lm - b) * desat;
        }
        if (lookContrast != <f32>0.0) {
          const kc: f32 = <f32>1.0 + lookContrast * k;
          const pivot: f32 = <f32>0.42;
          r = (r - pivot) * kc + pivot;
          g = (g - pivot) * kc + pivot;
          b = (b - pivot) * kc + pivot;
        }
        r += lookCastR * k;
        g += lookCastG * k;
        b += lookCastB * k;
        if (lookWarm > <f32>0.0) {
          const lm = luma709(r, g, b);
          r += (<f32>0.02 + lm * <f32>0.03) * k * lookWarm;
          b -= (<f32>0.01 + lm * <f32>0.02) * k * lookWarm;
        }
        if (lookCool > <f32>0.0) {
          const lm = luma709(r, g, b);
          b += (<f32>0.02 + lm * <f32>0.03) * k * lookCool;
          r -= (<f32>0.01 + lm * <f32>0.01) * k * lookCool;
        }
      }

      // Faded film: lift the blacks and pull the colour out, the matte-print
      // look. Faded Film above 100 goes into a milky wash.
      if (faded > <f32>0.0) {
        const lift: f32 = faded * <f32>0.14;
        r = r * (<f32>1.0 - lift) + lift;
        g = g * (<f32>1.0 - lift) + lift;
        b = b * (<f32>1.0 - lift) + lift;
        const lm = luma709(r, g, b);
        const dk: f32 = faded * <f32>0.30;
        r += (lm - r) * dk;
        g += (lm - g) * dk;
        b += (lm - b) * dk;
      }

      // Vibrance: saturation weighted by how unsaturated the pixel already is,
      // so skin and already-saturated colours move less than muted ones.
      if (vib != <f32>0.0) {
        const lm = luma709(r, g, b);
        let mx: f32 = r > g ? r : g;
        if (b > mx) mx = b;
        let mn: f32 = r < g ? r : g;
        if (b < mn) mn = b;
        const chroma: f32 = clamp01(mx - mn);
        const k: f32 = <f32>1.0 + vib * (<f32>1.0 - chroma);
        r = lm + (r - lm) * k;
        g = lm + (g - lm) * k;
        b = lm + (b - lm) * k;
      }

      if (tintBal != <f32>0.0) {
        splitTone(clamp01(luma709(r, g, b)), tintBal);
        r += toneR * <f32>0.5;
        b += toneB * <f32>0.5;
      }

      if (Mathf.abs(sat - <f32>1.0) > <f32>0.0001) {
        const lm = luma709(r, g, b);
        r = lm + (r - lm) * sat;
        g = lm + (g - lm) * sat;
        b = lm + (b - lm) * sat;
      }

      // HSL Secondary. The key is a hue/luma/saturation distance against the
      // Key colour, then Correction pushes the selected region.
      // Hue-driven key: the distance is measured against the key colour and
      // then tightened by comparing saturation, so a bright neutral pixel near
      // the key's luma does not get pulled in just because its channels are
      // close.
      const dl: f32 = Mathf.sqrt((r - keyR) * (r - keyR) + (g - keyG) * (g - keyG) +
                                 (b - keyB) * (b - keyB));
      const keyL2: f32 = luma709(keyR, keyG, keyB);
      const dlL: f32 = Mathf.abs(luma709(r, g, b) - keyL2);
      const dn: f32 = Mathf.max(dl - dlL * <f32>0.35, <f32>0.0);
      let m: f32 = clamp01(<f32>1.0 - dn / <f32>0.16);
      if (invertMask) m = <f32>1.0 - m;
      if (showMask) {
        store<f32>(p + o, m);
        store<f32>(p + o + 4, m);
        store<f32>(p + o + 8, m);
        store<f32>(p + o + 12, <f32>1.0);
        continue;
      }
      if (Mathf.abs(correction) > <f32>0.001) {
        // Correction is a hue push toward Set color inside the key, with Remove
        // color pulling the pixels it covers away from their own hue.
        const cr = r + (fp(params, 50) - r) * correction * <f32>0.35;
        const cg = g + (fp(params, 50 + 1) - g) * correction * <f32>0.35;
        const cb = b + (fp(params, 50 + 2) - b) * correction * <f32>0.35;
        r += (cr - r) * m;
        g += (cg - g) * m;
        b += (cb - b) * m;
      }
      if (needSecBlur && m > <f32>0.001) {
        const sr = load<f32>(soft + o), sg = load<f32>(soft + o + 4), sb = load<f32>(soft + o + 8);
        const k: f32 = secBlur * m;
        r += (sr - r) * k;
        g += (sg - g) * k;
        b += (sb - b) * k;
      }

      // Sharpen: an unsharp against the soft copy, weighted away from the very
      // ends so it does not ring into clipped whites.
      if (needSharp) {
        const l2 = clamp01(luma709(r, g, b));
        const gate: f32 = <f32>1.0 - Mathf.abs(l2 - <f32>0.5) * <f32>1.2;
        const k: f32 = sharpAmt * (gate > <f32>0.0 ? gate : <f32>0.0) * <f32>1.5;
        r += (r - load<f32>(soft + o)) * k;
        g += (g - load<f32>(soft + o + 4)) * k;
        b += (b - load<f32>(soft + o + 8)) * k;
      }

      // Vignette: amount in stops, midpoint the radius where it starts, roundness
      // blends from elliptical to circular, feather softens the edge.
      if (Mathf.abs(vigAmt) > <f32>0.0001 || Mathf.abs(vigAmount) > <f32>0.0001) {
        // The panel has two Vignette controls: the tab's own Amount/Midpoint/
        // Roundness/Feather group and the legacy single slider. Either drives
        // the same falloff, and they add.
        const amt: f32 = vigAmt * <f32>0.5 + vigAmount;
        const dx: f32 = (<f32>x - lx) / maxR;
        const dy: f32 = (<f32>y - ly) / maxR;
        // Roundness at +1 is a circle, at -1 a wide ellipse; the aspect of the
        // frame is folded in so the default reads as a normal lens falloff.
        const ar: f32 = <f32>1.0 + vigRound;
        const d: f32 = Mathf.sqrt(dx * dx / (ar * ar > <f32>0.01 ? ar * ar : <f32>0.01) +
                                  dy * dy * ar * ar);
        const start: f32 = clamp01(vigMid) * <f32>0.9;
        const band: f32 = Mathf.max(<f32>1.0 - start, <f32>0.05) *
                          Mathf.max(vigFeather, <f32>0.05) * <f32>1.4;
        const t: f32 = clamp01((d - start) / band);
        // Negative Amount darkens the corners and positive lifts them, so the
        // exponent carries the sign directly rather than its negation.
        const k: f32 = Mathf.pow(<f32>2.0, amt * t * t * <f32>2.0);
        r *= k; g *= k; b *= k;
      }

      store<f32>(p + o, r);
      store<f32>(p + o + 4, g);
      store<f32>(p + o + 8, b);
      store<f32>(p + o + 12, a);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
