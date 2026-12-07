import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear, fbm2, smoothstep, PI } from "./core";

// S_WarpPuddle: a shallow water surface. Concentric rings ripple outward from the
// puddle's centre, the ring field's slope bends the image, and the whole surface
// is confined to an annulus (Inner/Outer Radius) so the warp fades out at the
// puddle's edge instead of smearing the entire frame.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-warppuddle","name":"S_WarpPuddle","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_WarpPuddle: concentric ripple refraction confined to a radial puddle, with frequency, rotation, phase animation and edge wrap modes.","params":[
{"id":"amplitude","name":"Amplitude","type":"slider","default":0.05,"min":0,"max":1,"decimals":4},
{"id":"frequency","name":"Frequency","type":"slider","default":1.11,"min":0,"max":40,"sliderMax":20,"decimals":4},
{"id":"rel_height","name":"Rel Height","type":"slider","default":0.75,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"rotate_puddle","name":"Rotate Puddle","type":"angle","default":0},
{"id":"center_xy","name":"Center XY","type":"point","default":[0.5,0.5]},
{"id":"phase_start","name":"Phase Start","type":"slider","default":0,"min":-20,"max":20,"sliderMax":10,"decimals":3},
{"id":"phase_speed","name":"Phase Speed","type":"slider","default":1,"min":-8,"max":8,"sliderMax":4,"decimals":3},
{"id":"inner_radius","name":"Inner Radius","type":"slider","default":0,"min":0,"max":2000,"sliderMax":1000,"decimals":1},
{"id":"inner_softness","name":"Inner Softness","type":"slider","default":96,"min":0,"max":1000,"sliderMax":500,"decimals":1},
{"id":"outer_radius","name":"Outer Radius","type":"slider","default":1344,"min":0,"max":4000,"sliderMax":2000,"decimals":1},
{"id":"outer_softness","name":"Outer Softness","type":"slider","default":403.2,"min":0,"max":1000,"sliderMax":500,"decimals":1},
{"id":"z_dist","name":"Z Dist","type":"slider","default":1,"min":0.05,"max":8,"sliderMax":4,"decimals":3},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":1},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":1},
{"id":"filter","name":"Filter","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"matte_use","name":"Matte Use","type":"popup","options":["Luma","Alpha"],"default":1},
{"id":"invert_matte","name":"Invert Matte","type":"checkbox","default":false},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function sampleAt(ptr: usize, w: i32, h: i32, fx: f32, fy: f32,
                          c: i32, mode: i32): f32 {
  let x = <i32>fx, y = <i32>fy;
  if (mode == 3 || mode == 1 || mode == 2) {
    if (x < 0) x = 0; else if (x >= w) x = w - 1;
    if (y < 0) y = 0; else if (y >= h) y = h - 1;
  } else if (x < 0 || y < 0 || x >= w || y >= h) return 0.0;
  return load<f32>(ptr + <usize>((y * w + x) * 16 + c * 4));
}

// Edge modes: 0 transparent, 1 tile, 2 reflect, 3 clamp.
@inline function wrapCoord(v: f32, n: f32, mode: i32): f32 {
  if (mode == 0) return v;
  if (mode == 1) {
    let t = v - Mathf.floor(v / n) * n;
    return t;
  }
  if (mode == 2) {
    const period = n * <f32>2.0;
    let t = v - Mathf.floor(v / period) * period;
    if (t > n) t = period - t;
    return t;
  }
  return v < 0.0 ? 0.0 : (v > n - <f32>1.0 ? n - <f32>1.0 : v);
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const out = bufp(1, n);
  copyN(src, p, n);

  const amp = fp(params, 0);
  const freq = fp(params, 1);
  const relH = fp(params, 2);
  const rot = fp(params, 3) * <f32>(PI / 180.0);
  const cx = fp(params, 4), cy = fp(params, 5);
  const phase0 = fp(params, 6);
  const phaseSpeed = fp(params, 7);
  const innerR = fp(params, 8) * sc;
  const innerS = Mathf.max(fp(params, 9) * sc, <f32>1.0);
  const outerR = fp(params, 10) * sc;
  const outerS = Mathf.max(fp(params, 11) * sc, <f32>1.0);
  const zDist = Mathf.max(fp(params, 12), <f32>0.05);
  const wrapX = <i32>fp(params, 13);
  const wrapY = <i32>fp(params, 14);
  const filt = clamp01(fp(params, 15));
  const matteUse = <i32>fp(params, 16);
  const invert = fp(params, 17) >= 0.5;
  const opacity = <i32>fp(params, 18);

  const base = <f32>(w < h ? w : h);
  const t: f32 = <f32>time;
  const phase = phase0 + phaseSpeed * t;
  const fw = <f32>w, fh = <f32>h;
  const ccx = cx, ccy = cy;
  const cs = <f32>Mathf.cos(rot), sn = <f32>Mathf.sin(rot);

  // Ring spacing in pixels. Frequency is cycles-per-frame-unit, so scaling by the
  // short side keeps the ripple density stable across layer sizes.
  const spacing = Mathf.max(base / Mathf.max(freq, <f32>0.01), <f32>2.0);
  // Displacement budget: amplitude is a fraction of the ring spacing, which is
  // what makes the ripple look like a height field rather than a wobble.
  const dispScale = amp * spacing * relH;
  const edgeAlphaIn = innerS;
  const edgeAlphaOut = outerS;
  const closed = outerR <= <f32>0.5;
  const maxR = closed ? base : outerR;

  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;

  for (let y = 0; y < h; y++) {
    const dy0: f32 = <f32>y + <f32>0.5 - ccy;
    for (let x = 0; x < w; x++) {
      const dx0: f32 = <f32>x + <f32>0.5 - ccx;
      const o = <usize>((y * w + x) * 16);

      // Rotate the puddle: the rings become ellipses when the axes are rotated,
      // then squashed by Z Dist to fake perspective.
      const rx = dx0 * cs + dy0 * sn;
      const ry = (-dx0 * sn + dy0 * cs) / zDist;
      const r = Mathf.sqrt(rx * rx + ry * ry);

      // Radial confinement: full strength between the radii, fading over the
      // softness bands on either side.
      let gate: f32 = <f32>1.0;
      if (innerR > <f32>0.5) gate *= smoothstep(innerR - edgeAlphaIn, innerR, r);
      if (!closed) gate *= <f32>1.0 - smoothstep(outerR, outerR + edgeAlphaOut, r);
      gate = clamp01(gate);

      // The surface height is a sine of the radius, phase-animated outward. Its
      // slope is the horizontal displacement of the refraction.
      const ph = r / spacing * <f32>(2.0 * PI) - phase;
      const slope = <f32>Mathf.cos(ph) * dispScale;
      // A second, slower ring at half the frequency gives the surface some depth
      // rather than a single clean sine.
      const ph2 = r / (spacing * <f32>2.3) * <f32>(2.0 * PI) - phase * <f32>0.6 + <f32>1.7;
      const slope2 = <f32>Mathf.cos(ph2) * dispScale * <f32>0.45;
      const total = (slope + slope2) * gate;

      // Push along the (normalised) radial direction from the centre.
      let ux: f32 = <f32>0.0, uy: f32 = <f32>0.0;
      if (r > <f32>0.0001) { ux = rx / r; uy = ry / r; }
      // Back out of the rotation so the displacement lands in image space.
      const dix = ux * cs - uy * sn;
      const diy = ux * sn + uy * cs;

      let sxr = <f32>x + dix * total;
      let syr = <f32>y + diy * total;
      if (wrapX != 3) sxr = wrapCoord(sxr, fw, wrapX);
      if (wrapY != 3) syr = wrapCoord(syr, fh, wrapY);

      // Filter blends a bilinear fetch with a cross of four taps. At 0 the taps
      // collapse to the centre sample (nearest), at 1 to a plain bilinear.
      const em = wrapX == 0 ? 0 : 3;
      const r0 = filt >= <f32>0.999
        ? sampleBilinear(src, w, h, sxr, syr, 0, em)
        : sampleBilinear(src, w, h, sxr, syr, 0, em) * filt
          + sampleAt(src, w, h, sxr, syr, 0, em) * (<f32>1.0 - filt);
      const g0 = filt >= <f32>0.999
        ? sampleBilinear(src, w, h, sxr, syr, 1, em)
        : sampleBilinear(src, w, h, sxr, syr, 1, em) * filt
          + sampleAt(src, w, h, sxr, syr, 1, em) * (<f32>1.0 - filt);
      const b0 = filt >= <f32>0.999
        ? sampleBilinear(src, w, h, sxr, syr, 2, em)
        : sampleBilinear(src, w, h, sxr, syr, 2, em) * filt
          + sampleAt(src, w, h, sxr, syr, 2, em) * (<f32>1.0 - filt);

      // Matte: alpha or luma of the source gates the ripples, so a layer's own
      // matte can shape where the puddle appears.
      let m: f32 = <f32>1.0;
      if (matteUse == 1) m = load<f32>(src + o + 12);
      else {
        m = load<f32>(src + o) * <f32>0.299 + load<f32>(src + o + 4) * <f32>0.587
          + load<f32>(src + o + 8) * <f32>0.114;
      }
      if (invert) m = <f32>1.0 - m;
      const k = gate > <f32>0.0 ? (<f32>1.0 - gate) + gate * m : <f32>1.0;

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
      const aMul: f32 = asPremult ? sa : <f32>1.0;
      const outA: f32 = opaqueAll ? <f32>1.0 : sa;

      store<f32>(p + o, Mathf.max((sr + (r0 - sr) * k) * aMul, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max((sg + (g0 - sg) * k) * aMul, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max((sb + (b0 - sb) * k) * aMul, <f32>0.0));
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
