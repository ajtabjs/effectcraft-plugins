// Diagnostic: paints every raw f64 parameter slot as a band so the host's unit
// convention for point/colour params can be read off directly.
//   red   = clamp(|v| / 1000, 0..1)  -> the integer part of a pixel value
//   green = |v| mod 1                -> the fractional part of a normalised value
//   blue  = 1 when v is negative
import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";

const MANIFEST = `{"api":1,"id":"org.effectcraft.probe.params","name":"Probe Params","category":"Stylize","version":"1.0.0","params":[
{"id":"pt","name":"Point","type":"point","default":[0.5,0.5]},
{"id":"pt2","name":"Point 2","type":"point","default":[0.25,0.75]},
{"id":"col","name":"Color","type":"color","default":[1,0.5,0.25,1]}]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const p = <usize>pixels;
  const w = width, h = height;
  const slots = nparams > 40 ? 40 : nparams;
  for (let s = 0; s < slots; s++) {
    const v: f64 = fp(params, s);
    const av: f64 = v < 0.0 ? -v : v;
    let coarse: f64 = av / 1000.0;
    if (coarse > 1.0) coarse = 1.0;
    const fine: f64 = av - Math.floor(av);
    const neg: f32 = v < 0.0 ? <f32>1.0 : <f32>0.0;
    const y0 = <i32>(<i64>h * <i64>s / <i64>slots);
    const y1 = <i32>(<i64>h * <i64>(s + 1) / <i64>slots);
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        store<f32>(p + o, <f32>coarse);
        store<f32>(p + o + 4, <f32>fine);
        store<f32>(p + o + 8, neg);
        store<f32>(p + o + 12, <f32>1.0);
      }
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
