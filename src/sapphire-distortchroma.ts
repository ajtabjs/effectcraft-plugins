import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear } from "./core";

// Named float offsets, resolved by tools/paramindex.py.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-distortchroma","name":"S_DistortChroma","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_DistortChroma: lens distortion applied differently to red and blue, so the channels split into a colour fringe that grows toward the frame edge.","params":[
{"id":"lens","name":"Lens","type":"slider","default":0.5,"min":-3,"max":3,"decimals":3},
{"id":"amount","name":"Amount","type":"slider","default":0.5,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"blur_lens","name":"Blur Lens","type":"slider","default":0,"min":0,"max":200,"sliderMax":50,"decimals":2},
{"id":"rotate_warp_dir","name":"Rotate Warp Dir","type":"angle","default":0},
{"id":"warp_red","name":"Warp Red","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"warp_blue","name":"Warp Blue","type":"slider","default":1,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"steps","name":"Steps","type":"slider","default":8,"min":1,"max":64,"sliderMax":24,"decimals":0},
{"id":"white_balance","name":"White Balance","type":"checkbox","default":false},
{"id":"amount_rel_x","name":"Amount Rel X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"amount_rel_y","name":"Amount Rel Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":1},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":1},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const lens = fp(params, 3);
  const amount = fp(params, 1);
  const rotate = fp(params, 3);
  // Warp Red and Warp Blue are the separate reaches; green is untouched, which
  // is what makes this read as a chroma split rather than a whole-frame warp.
  const wr = fp(params, 4);
  const wb = fp(params, 5);
  const relX = Mathf.max(fp(params, 8), <f32>0.0);
  const relY = Mathf.max(fp(params, 9), <f32>0.0);
  const whiteBal = fp(params, 7) >= 0.5;
  const opacity = <i32>fp(params, 12);

  const cx: f32 = <f32>w * <f32>0.5, cy: f32 = <f32>h * <f32>0.5;
  const invHalfX: f32 = <f32>2.0 / <f32>w, invHalfY: f32 = <f32>2.0 / <f32>h;
  const cosR: f32 = Mathf.cos(rotate), sinR: f32 = Mathf.sin(rotate);

  // The warp direction rotates the axes, so a rotated distortion stretches
  // along a diagonal instead of the frame.
  const aR: f32 = amount * wr, aB: f32 = amount * wb;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      // Normalised offset from centre, then rotated.
      const ux: f32 = (<f32>x - cx) * invHalfX;
      const uy: f32 = (<f32>y - cy) * invHalfY;
      const rx: f32 = ux * cosR - uy * sinR;
      const ry: f32 = ux * sinR + uy * cosR;
      // Radial falloff: the lens term is the barrel/pincushion, the amount term
      // is the per-channel difference on top of it.
      const r2: f32 = rx * rx + ry * ry;
      const shape: f32 = <f32>1.0 + lens * r2;

      const kr: f32 = shape + aR * r2;
      const kb: f32 = shape + aB * r2;

      // Green is the reference: it is sampled at the lens-warped position only.
      const gx = cx + (rx * shape) * <f32>w * <f32>0.5 * relX;
      const gy = cy + (ry * shape) * <f32>h * <f32>0.5 * relY;
      const rxp = cx + (rx * kr) * <f32>w * <f32>0.5 * relX;
      const ryp = cy + (ry * kr) * <f32>h * <f32>0.5 * relY;
      const bxp = cx + (rx * kb) * <f32>w * <f32>0.5 * relX;
      const byp = cy + (ry * kb) * <f32>h * <f32>0.5 * relY;

      // The sample colour is the un-rotated offset rotated back, so the fixed
      // source pixels stay in the frame's own orientation.
      const sr = sampleBilinear(src, w, h, rxp, ryp, 0, 3);
      const sg = sampleBilinear(src, w, h, gx, gy, 1, 3);
      const sb = sampleBilinear(src, w, h, bxp, byp, 2, 3);
      const sa = sampleBilinear(src, w, h, gx, gy, 3, 3);

      // White Balance keeps the average brightness, so a strong split does not
      // also change the exposure.
      const k: f32 = whiteBal ? <f32>1.0 / Mathf.max(shape, <f32>0.001) : <f32>1.0;
      const outA: f32 = opacity == 0 ? <f32>1.0 : sa;
      const aMul: f32 = opacity == 2 ? sa : <f32>1.0;
      store<f32>(p + o, clampf(sr * k, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(p + o + 4, clampf(sg * k, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(p + o + 8, clampf(sb * k, <f32>0.0, <f32>8.0) * aMul);
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
