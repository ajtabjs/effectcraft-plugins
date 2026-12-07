// Diagnostic: marks the frame buffer's own edges so its placement in the
// composition can be measured. Red 2px border on the buffer edge, green at buffer (0,0).
import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len } from "./abi";

const MANIFEST = `{"api":1,"id":"org.effectcraft.probe.frame","name":"Probe Frame","category":"Stylize","version":"1.0.0","params":[
{"id":"x","name":"X","type":"slider","default":0,"min":0,"max":1}]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const p = <usize>pixels;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = <usize>((y * width + x) * 16);
      let r: f32 = 0.0, g: f32 = 0.0, b: f32 = 0.0;
      const edge = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
      if (edge) { r = 1.0; }
      if (x < 6 && y < 6) { r = 0.0; g = 1.0; }
      store<f32>(p + o, r);
      store<f32>(p + o + 4, g);
      store<f32>(p + o + 8, b);
      store<f32>(p + o + 12, 1.0);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
