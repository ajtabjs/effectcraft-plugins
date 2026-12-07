import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len } from "./abi";

const MANIFEST = `{"api":1,"id":"org.effectcraft.probe","name":"Probe","category":"Stylize","version":"0.1.0","params":[{"id":"amount","name":"Amount","type":"slider","default":1,"min":0,"max":2}]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32, params: i32, nparams: i32, time: f64, scale: f64): i32 {
  const p = <usize>pixels;
  const n = <usize>(width * height * 4);
  const a = load<f32>(params);
  for (let i: usize = 0; i < n; i += 4) {
    store<f32>(p + i * 4, load<f32>(p + i * 4) * <f32>a);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
