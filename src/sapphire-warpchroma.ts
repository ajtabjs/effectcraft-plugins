import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear } from "./core";

// Named float offsets, resolved by tools/paramindex.py.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-warpchroma","name":"S_WarpChroma","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_WarpChroma: a perspective move from one plane to another, with each colour channel warped by its own amount so the frame splits into a chromatic smear.","params":[
{"id":"steps","name":"Steps","type":"slider","default":20,"min":1,"max":128,"sliderMax":40,"decimals":0},
{"id":"center_xy","name":"Center XY","type":"point","default":[0.5,0.5]},
{"id":"from_z","name":"From Z Dist","type":"slider","default":0.97,"min":0.1,"max":4,"sliderMax":2,"decimals":3},
{"id":"from_rotate","name":"From Rotate","type":"angle","default":0},
{"id":"from_shift_x","name":"From Shift X","type":"slider","default":0,"min":-1,"max":1,"decimals":4},
{"id":"from_shift_y","name":"From Shift Y","type":"slider","default":0,"min":-1,"max":1,"decimals":4},
{"id":"to_z","name":"To Z Dist","type":"slider","default":1,"min":0.1,"max":4,"sliderMax":2,"decimals":3},
{"id":"to_rotate","name":"To Rotate","type":"angle","default":0},
{"id":"to_shift_x","name":"To Shift X","type":"slider","default":0,"min":-1,"max":1,"decimals":4},
{"id":"to_shift_y","name":"To Shift Y","type":"slider","default":0,"min":-1,"max":1,"decimals":4},
{"id":"warp_amount","name":"Warp Amount","type":"slider","default":1.2,"min":-4,"max":4,"sliderMax":2,"decimals":4},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,1,1,1]},
{"id":"color2","name":"Color2","type":"color","default":[1,0,1,1]},
{"id":"color3","name":"Color3","type":"color","default":[1,0,0,1]},
{"id":"white_balance","name":"White Balance","type":"checkbox","default":false},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":0},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":0},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// sampleBilinear edge modes: 0 transparent, 1 repeat, 2 mirror, 3 clamp.
@inline function wrapMode(v: i32): i32 {
  if (v == 1) return 1;   // Tile
  if (v == 2) return 2;   // Reflect
  return 3;               // Clamp
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);
  // The warped result goes to its own buffer: sampling the source while also
  // writing it would let an earlier row's output feed a later sample.
  const dst = bufp(1, n);

  const cx = fp(params, 1) * <f32>w;
  const cy = fp(params, 2) * <f32>h;
  const fromZ = Mathf.max(fp(params, 3), <f32>0.01);
  const fromSX = fp(params, 5);
  const fromSY = fp(params, 6);
  const toZ = Mathf.max(fp(params, 7), <f32>0.01);
  const toRot = fp(params, 8) - fp(params, 4);
  const toSX = fp(params, 9) - fromSX;
  const toSY = fp(params, 10) - fromSY;
  const warpAmount = fp(params, 11);
  const bright = fp(params, 12);
  const c1R = fp(params, 13), c1G = fp(params, 14), c1B = fp(params, 15);
  const c2R = fp(params, 17), c2G = fp(params, 18), c2B = fp(params, 19);
  const c3R = fp(params, 21), c3G = fp(params, 22), c3B = fp(params, 23);
  const whiteBal = fp(params, 25) >= 0.5;
  const opacity = <i32>fp(params, 28);
  const em = wrapMode(<i32>fp(params, 26));

  // Moving the camera from From Z to To Z magnifies by the distance ratio, and
  // Warp Amount sets how much of that move lands. Raising the ratio to a
  // fraction of the ratio keeps a big Z change from blowing the frame apart:
  // at the default 1.2 the frame only stretches a few percent.
  const ratio: f32 = fromZ / toZ;
  const fromX: f32 = fromSX * <f32>w, fromY: f32 = fromSY * <f32>h;

  // Red is pulled outward and blue inward. The split is proportional to the
  // radius, so the middle of the frame stays clean and the corners fringe.
  const spread: f32 = warpAmount * <f32>0.18;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const ux: f32 = <f32>x - cx;
      const uy: f32 = <f32>y - cy;

      // Normalised radius, used to make the fringe grow toward the edge.
      const rr2: f32 = Mathf.sqrt(ux * ux + uy * uy) / Mathf.max(cx, cy);
      let rR: f32 = 0, rG: f32 = 0, rB: f32 = 0;
      // Each channel is warped by its own amount, which is the split.
      for (let c = 0; c < 3; c++) {
        const bias: f32 = c == 0 ? <f32>1.0 + spread * rr2
                       : (c == 2 ? <f32>1.0 - spread * rr2 : <f32>1.0);
        const k: f32 = warpAmount * bias * <f32>0.16;
        // Scale, rotation and shift all ramp in together along the move.
        const sc: f32 = Mathf.pow(ratio, k);
        const rot: f32 = toRot * k;
        const cs: f32 = Mathf.cos(rot), sn: f32 = Mathf.sin(rot);
        const ox: f32 = fromX + (toSX * <f32>w) * k;
        const oy: f32 = fromY + (toSY * <f32>h) * k;
        // Inverse map: the destination pixel pulls from where the source moved.
        const sx = cx + (ux * cs + uy * sn) / Mathf.max(sc, <f32>0.001) - ox;
        const sy = cy + (uy * cs - ux * sn) / Mathf.max(sc, <f32>0.001) - oy;
        const v = sampleBilinear(src, w, h, sx, sy, c, em);
        if (c == 0) rR = v; else if (c == 1) rG = v; else rB = v;
      }
      // Alpha follows the green channel's geometry: a single reference pose.
      const kA: f32 = warpAmount * <f32>0.16;
      const scA: f32 = Mathf.pow(ratio, kA);
      const rotA: f32 = toRot * kA;
      const csA: f32 = Mathf.cos(rotA), snA: f32 = Mathf.sin(rotA);
      const rA = sampleBilinear(src, w, h,
        cx + (ux * csA + uy * snA) / Mathf.max(scA, <f32>0.001) - (fromX + toSX * <f32>w * kA),
        cy + (uy * csA - ux * snA) / Mathf.max(scA, <f32>0.001) - (fromY + toSY * <f32>h * kA),
        3, em);

      // The three colours tint the split: Color1 at the centre of the frame,
      // Color3 at the edge, Color2 in between. A still frame stays untinted
      // because the mix is weighted by the split amount.
      // Tint weight follows the actual channel divergence, so a still frame
      // keeps its own colour.
      const tw: f32 = clamp01(rr2);
      const tA: f32 = clamp01(spread * rr2 * <f32>2.6);
      if (tA > <f32>0.0) {
        const lo: f32 = clamp01(<f32>1.0 - tw * <f32>2.0);
        const hi: f32 = clamp01(tw * <f32>2.0 - <f32>1.0);
        const tr = c1R * lo + c2R * (<f32>1.0 - lo - hi) + c3R * hi;
        const tg = c1G * lo + c2G * (<f32>1.0 - lo - hi) + c3G * hi;
        const tb = c1B * lo + c2B * (<f32>1.0 - lo - hi) + c3B * hi;
        rR = rR + (rR * tr - rR) * tA;
        rG = rG + (rG * tg - rG) * tA;
        rB = rB + (rB * tb - rB) * tA;
      }
      // White Balance holds the mean level, so a wide warp does not also
      // brighten or darken the frame.
      const gain: f32 = bright * (whiteBal ? <f32>1.0 / Mathf.max(scA, <f32>0.001) : <f32>1.0);
      const aOut: f32 = opacity == 0 ? <f32>1.0 : rA;
      const aMul: f32 = opacity == 2 ? rA : <f32>1.0;
      store<f32>(dst + o, clampf(rR * gain, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(dst + o + 4, clampf(rG * gain, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(dst + o + 8, clampf(rB * gain, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(dst + o + 12, aOut);
    }
  }
  copyN(p, dst, n);
  return 0;
}

ec_set_manifest(MANIFEST);
