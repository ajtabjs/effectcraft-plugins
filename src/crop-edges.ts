import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01 } from "./core";

// Crop Edges. Trims the outer border of the frame and softens the cut with a
// feather, so the image can be inset inside a comp without changing its size.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.crop-edges","name":"Crop Edges","category":"Utility","version":"1.0.0","author":"EffectCraft reimplementation","description":"Trims the frame border and feathers the cut, insetting the image without changing the comp size.","params":[
{"id":"crop_amount","name":"Crop Amount (per edge)","type":"slider","default":5,"min":0,"max":100,"decimals":2},
{"id":"feather","name":"Feather","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Blend with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  // Amount is a percentage of the shorter side, so the crop looks the same on a
  // landscape and a portrait frame, and it is capped at just under half the
  // shorter side so the two edges can never cross.
  const shortSide: f32 = <f32>(w < h ? w : h);
  const amt = clamp01(fp(params, 0) * <f32>0.01);
  const crop: f32 = Mathf.min(amt * shortSide * <f32>0.5, shortSide * <f32>0.499);
  const mixOrig = clamp01(fp(params, 2) * <f32>0.01);
  const keep: f32 = <f32>1.0 - mixOrig;
  // The feather spreads inward from the crop line, so it is capped at the crop
  // distance itself — a larger value would fade the entire frame instead of just
  // softening the edge.
  // The feather is a fraction of the crop distance, so 100% fades the whole
  // inset band and a small value leaves the interior sharp.
  const feather: f32 = fp(params, 1) * <f32>0.01 * crop * sc;
  if (crop <= <f32>0.0) return 0;

  const src = bufp(0, n);
  copyN(src, p, n);

  // The feather is measured inward from the crop line, so a feather of 0 gives a
  // hard cut and a large one fades the whole border to nothing.
  const fe: f32 = feather > <f32>0.0001 ? feather : <f32>0.0001;
  const hard: bool = feather <= <f32>0.0001;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const fx: f32 = <f32>x + <f32>0.5;
      const fy: f32 = <f32>y + <f32>0.5;
      // Nearest of the four edge distances. Minimum rather than sum keeps the
      // corners square instead of rounding them.
      let d: f32 = fx - crop;
      const dr: f32 = <f32>w - crop - fx;
      const dt: f32 = fy - crop;
      const db: f32 = <f32>h - crop - fy;
      if (dr < d) d = dr;
      if (dt < d) d = dt;
      if (db < d) d = db;
      const m: f32 = hard ? (d >= <f32>0.0 ? <f32>1.0 : <f32>0.0)
                          : (d <= <f32>0.0 ? <f32>0.0 : (d >= fe ? <f32>1.0 : d / fe));
      // Premultiplied mask: colour and alpha scale together, so the feathered
      // edge fades without a dark fringe.
      const k: f32 = m * keep;
      store<f32>(p + u, load<f32>(src + u) * k);
      store<f32>(p + u + 4, load<f32>(src + u + 4) * k);
      store<f32>(p + u + 8, load<f32>(src + u + 8) * k);
      store<f32>(p + u + 12, load<f32>(src + u + 12) * k);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
