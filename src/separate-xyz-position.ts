import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len } from "./abi";

// Separate XYZ Position. In After Effects this effect renders nothing: it exists
// to expose three sliders that expressions pick up, which is how rigs feed a
// world position around without a pick-whip. There is no expression channel to
// write into here, so the port is an exact pass-through that carries the same
// three sliders, which is what lets every preset built on top of it load and
// animate instead of reporting a missing effect.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.separate-xyz-position","name":"Separate XYZ Position","category":"Utility","version":"1.0.0","author":"EffectCraft reimplementation","description":"Exposes separate X, Y and Z position sliders for expressions to read. Renders nothing; the frame passes through untouched.","params":[
{"id":"x_position","name":"X Position","type":"slider","default":0,"min":-32768,"max":32768,"decimals":2},
{"id":"y_position","name":"Y Position","type":"slider","default":0,"min":-32768,"max":32768,"decimals":2},
{"id":"z_position","name":"Z Position","type":"slider","default":0,"min":-32768,"max":32768,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  return 0;
}

ec_set_manifest(MANIFEST);
