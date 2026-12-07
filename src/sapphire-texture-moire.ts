import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, luma709, fbm2, texCombine } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-moire","name":"S_TextureMoire","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureMoire: two independent ring patterns A and B that interfere to produce moire banding, each with its own centre, colour, frequency and rotation.","params":[
{"id":"a_center_xy","name":"A Center XY","type":"point","default":[0.45,0.42]},
{"id":"b_center_xy","name":"B Center XY","type":"point","default":[0.4733,0.3225]},
{"id":"frequency","name":"Frequency","type":"slider","default":1.3,"min":0.01,"max":100,"sliderMax":20,"decimals":3},
{"id":"rel_freq_red","name":"Rel Freq Red","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"rel_freq_green","name":"Rel Freq Green","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"rel_freq_blue","name":"Rel Freq Blue","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"double_space_rings","name":"Double Space Rings","type":"checkbox","default":false},
{"id":"phase_start","name":"Phase Start","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"phase_speed","name":"Phase Speed","type":"slider","default":0.35,"min":-10,"max":10,"sliderMax":2,"decimals":3},
{"id":"phase_red","name":"Phase Red","type":"slider","default":0.2,"min":-10,"max":10,"decimals":3},
{"id":"phase_green","name":"Phase Green","type":"slider","default":0.1,"min":-10,"max":10,"decimals":3},
{"id":"phase_blue","name":"Phase Blue","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"moire_phase","name":"Moire Phase","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"moire_speed","name":"Moire Speed","type":"slider","default":0.4,"min":-10,"max":10,"sliderMax":2,"decimals":3},
{"id":"a_details","name":"A Details","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"a_brightness","name":"A Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"a_color","name":"A Color","type":"color","default":[1,0.498,0.498,0.498]},
{"id":"a_rel_freq","name":"A Rel Freq","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"a_rel_width","name":"A Rel Width","type":"slider","default":1,"min":0.01,"max":4,"sliderMax":2,"decimals":3},
{"id":"a_rotate","name":"A Rotate","type":"slider","default":0,"min":-360,"max":360,"decimals":2},
{"id":"b_details","name":"B Details","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"b_brightness","name":"B Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"b_color","name":"B Color","type":"color","default":[1,0.498,0.498,0.498]},
{"id":"b_rel_freq","name":"B Rel Freq","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"b_rel_width","name":"B Rel Width","type":"slider","default":1,"min":0.01,"max":4,"sliderMax":2,"decimals":3},
{"id":"b_rotate","name":"B Rotate","type":"slider","default":0,"min":-360,"max":360,"decimals":2},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1.5,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,1,1,1]},
{"id":"color0","name":"Color0","type":"color","default":[1,0,0,1]},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"saturation","name":"Saturation","type":"slider","default":3,"min":0,"max":6,"sliderMax":3,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// One ring set: a soft band per unit of distance from the centre. `width`
// changes how sharp the band edge is, `details` warps the radius so the rings
// are not perfect circles.
@inline function ring(dx: f32, dy: f32, freq: f32, phase: f32,
                      width: f32, details: f32, seed: f32): f32 {
  let d = Mathf.sqrt(dx * dx + dy * dy);
  if (details > 0.0) {
    d += (fbm2(dx * <f32>3.0 + seed, dy * <f32>3.0 - seed, 3, seed) - <f32>0.5) * details * <f32>0.15;
  }
  const s: f32 = <f32>0.5 + <f32>0.5 * Mathf.cos(d * freq * <f32>6.2831853 + phase * <f32>6.2831853);
  const w: f32 = width < <f32>0.05 ? <f32>0.05 : width;
  return w == <f32>1.0 ? s : Mathf.pow(s, w);
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  // Centres arrive in pixels; the ring maths is in frame fractions.
  const axPx = fp(params, 0), ayPx = fp(params, 1);
  const bxPx = fp(params, 2), byPx = fp(params, 3);
  const freq = fp(params, 4);
  const rfR = fp(params, 5), rfG = fp(params, 6), rfB = fp(params, 7);
  const dbl = fp(params, 8) >= 0.5;
  const phaseStart = fp(params, 9);
  const phaseSpeed = fp(params, 10);
  const phR = fp(params, 11), phG = fp(params, 12), phB = fp(params, 13);
  const moirePhase = fp(params, 14);
  const moireSpeed = fp(params, 15);
  const aDetails = fp(params, 16);
  const aBright = fp(params, 17);
  const ar = fp(params, 18), ag = fp(params, 19), ab = fp(params, 20), aa = fp(params, 21);
  const aRelFreq = fp(params, 22);
  const aRelWidth = fp(params, 23);
  const aRot = fp(params, 24);
  const bDetails = fp(params, 25);
  const bBright = fp(params, 26);
  const br2 = fp(params, 27), bg2 = fp(params, 28), bb2 = fp(params, 29), ba2 = fp(params, 30);
  const bRelFreq = fp(params, 31);
  const bRelWidth = fp(params, 32);
  const bRot = fp(params, 33);
  const bright1 = fp(params, 34);
  const c1r = fp(params, 35), c1g = fp(params, 36), c1b = fp(params, 37), c1a = fp(params, 38);
  const c0r = fp(params, 39), c0g = fp(params, 40), c0b = fp(params, 41), c0a = fp(params, 42);
  const offset0 = fp(params, 43);
  const sat = fp(params, 44);
  const bgBright = fp(params, 45);
  const combine = <i32>fp(params, 46);
  const inOpacity = <i32>fp(params, 47);
  const outOpacity = <i32>fp(params, 48);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const ax = axPx / <f32>w, ay = ayPx / <f32>h;
  const bx = bxPx / <f32>w, by = byPx / <f32>h;
  const t = <f32>time;
  const phase = phaseStart + phaseSpeed * t;
  const moire = moirePhase + moireSpeed * t;
  const aAng = aRot * <f32>0.0174533;
  const bAng = bRot * <f32>0.0174533;
  const aCa = Mathf.cos(aAng), aSa = Mathf.sin(aAng);
  const bCa = Mathf.cos(bAng), bSa = Mathf.sin(bAng);
  const dblK: f32 = dbl ? <f32>2.0 : <f32>1.0;
  const fR = freq * rfR * dblK;
  const fG = freq * rfG * dblK;
  const fB = freq * rfB * dblK;
  const fa = freq * aRelFreq;
  const fb = freq * bRelFreq;
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;
  const satOn = Mathf.abs(sat - <f32>1.0) > <f32>0.0001;

  for (let y = 0; y < h; y++) {
    const py: f32 = <f32>y * invBase;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = <f32>x * invBase;

      // A is rotated about its own centre, B about its own.
      const adx0 = px - ax, ady0 = py - ay;
      const adx = adx0 * aCa - ady0 * aSa;
      const ady = adx0 * aSa + ady0 * aCa;
      const bdx0 = px - bx, bdy0 = py - by;
      const bdx = bdx0 * bCa - bdy0 * bSa;
      const bdy = bdx0 * bSa + bdy0 * bCa;

      const ringA = ring(adx, ady, fa, phase, aRelWidth, aDetails, <f32>3.0);
      // B carries the moire phase, so B drifts against A and the two beat.
      const ringB = ring(bdx, bdy, fb, phase + moire, bRelWidth, bDetails, <f32>11.0);

      // Per-channel spacing: each colour has its own ring count, which fringes
      // the interference pattern.
      const vR = ring(adx, ady, fR, phase + phR, aRelWidth, aDetails, <f32>3.0)
               * aBright * ar + ringB * bBright * br2;
      const vG = ring(adx, ady, fG, phase + phG, aRelWidth, aDetails, <f32>3.0)
               * aBright * ag + ringB * bBright * bg2;
      const vB = ring(adx, ady, fB, phase + phB, aRelWidth, aDetails, <f32>3.0)
               * aBright * ab + ringB * bBright * bb2;

      const u = clamp01((ringA + ringB) * <f32>0.5 + offset0);
      const tr = (c0r + (c1r - c0r) * u) * bright1 * vR;
      const tg = (c0g + (c1g - c0g) * u) * bright1 * vG;
      const tb = (c0b + (c1b - c0b) * u) * bright1 * vB;
      const ta = c0a + (c1a - c0a) * u;

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
      texCombine(p, src, o, tr, tg, tb, ta, sr, sg, sb, sa, bgBright, combine);

      if (satOn) {
        const vr = load<f32>(p + o), vg = load<f32>(p + o + 4), vb = load<f32>(p + o + 8);
        const l = luma709(vr, vg, vb);
        store<f32>(p + o, l + (vr - l) * sat);
        store<f32>(p + o + 4, l + (vg - l) * sat);
        store<f32>(p + o + 8, l + (vb - l) * sat);
      }
      if (copyAlpha) store<f32>(p + o + 12, sa);
      else if (opaque && combine == 0) store<f32>(p + o + 12, 1.0);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
