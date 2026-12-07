import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, fbm2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-flux","name":"S_TextureFlux","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureFlux: flowing noise field tinted by Color0, driven only by relative frequency, seed and shift.","params":[
{"id":"frequency_rel_x","name":"Frequency Rel X","type":"slider","default":2.64,"min":0.01,"max":40,"sliderMax":10,"decimals":3},
{"id":"seed","name":"Seed","type":"slider","default":2.6,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.2667,0.3333]},
{"id":"color0","name":"Color0","type":"color","default":[1,0.2,0.445,1]}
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

  const relX = Mathf.max(fp(params, 0), <f32>0.0001);
  const seed = fp(params, 1);
  const cx = fp(params, 2), cy = fp(params, 3);
  const cr = fp(params, 4), cg = fp(params, 5), cb = fp(params, 6), ca = fp(params, 7);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  const f = relX;

  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y * invBase - cy) * f;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = (<f32>x * invBase - cx) * f;
      // Two noise fields drifting against each other read as flow rather than
      // as static texture.
      const a = fbm2(px + t * <f32>0.31, py - t * <f32>0.17, 5, seed);
      const b = fbm2(px - t * <f32>0.13, py + t * <f32>0.23, 3, seed + <f32>41.0);
      const v = clamp01(a * <f32>0.65 + b * <f32>0.35);
      store<f32>(p + o, cr * v);
      store<f32>(p + o + 4, cg * v);
      store<f32>(p + o + 8, cb * v);
      store<f32>(p + o + 12, ca * v);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
