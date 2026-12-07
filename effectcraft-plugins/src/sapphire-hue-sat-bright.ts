import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, offsetDarks, PI } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-hue-sat-bright","name":"S_HueSatBright","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_HueSatBright: hue rotation in revolutions, saturation, brightness, colour scale and dark offset, optionally preserving luminance.","params":[
{"id":"hue_shift","name":"Hue Shift","type":"slider","default":0,"min":-1,"max":1,"sliderMax":1,"decimals":3},
{"id":"preserve_luma","name":"Preserve Luma","type":"checkbox","default":false},
{"id":"saturation","name":"Saturation","type":"slider","default":1,"min":-2,"max":8,"sliderMax":3,"decimals":2},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":8,"sliderMax":3,"decimals":2},
{"id":"scale_colors","name":"Scale Colors","type":"color","default":[1,1,1,1]},
{"id":"offset_darks","name":"Offset Darks","type":"slider","default":0,"min":-8,"max":2,"decimals":2}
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

  const hue = fp(params, 0);
  const preserve = fp(params, 1) >= 0.5;
  const sat = fp(params, 2);
  const bright = fp(params, 3);
  const kr = fp(params, 4), kg = fp(params, 5), kb = fp(params, 6);
  const darks = fp(params, 7);

  // Hue rotation matrix (Sapphire uses the 0.213/0.715/0.072 luma weights).
  const ang: f32 = hue * <f32>(PI * 2.0);
  const cs: f32 = Mathf.cos(ang), sn: f32 = Mathf.sin(ang);
  const m00: f32 = 0.213 + cs * 0.787 - sn * 0.213;
  const m01: f32 = 0.715 - cs * 0.715 - sn * 0.715;
  const m02: f32 = 0.072 - cs * 0.072 + sn * 0.928;
  const m10: f32 = 0.213 - cs * 0.213 + sn * 0.143;
  const m11: f32 = 0.715 + cs * 0.285 + sn * 0.140;
  const m12: f32 = 0.072 - cs * 0.072 - sn * 0.283;
  const m20: f32 = 0.213 - cs * 0.213 - sn * 0.787;
  const m21: f32 = 0.715 - cs * 0.715 + sn * 0.715;
  const m22: f32 = 0.072 + cs * 0.928 + sn * 0.072;

  for (let o = 0; o < n * 4; o += 16) {
    const r: f32 = load<f32>(src + <usize>o);
    const g: f32 = load<f32>(src + <usize>o + 4);
    const b: f32 = load<f32>(src + <usize>o + 8);
    const a: f32 = load<f32>(src + <usize>o + 12);
    const l0: f32 = luma709(r > 0.0 ? r : <f32>0.0, g > 0.0 ? g : <f32>0.0, b > 0.0 ? b : <f32>0.0);

    let rr: f32 = m00 * r + m01 * g + m02 * b;
    let gg: f32 = m10 * r + m11 * g + m12 * b;
    let bb: f32 = m20 * r + m21 * g + m22 * b;

    if (preserve) {
      const l1: f32 = luma709(rr > 0.0 ? rr : <f32>0.0,
                              gg > 0.0 ? gg : <f32>0.0,
                              bb > 0.0 ? bb : <f32>0.0);
      if (l1 > 1e-5) {
        const k: f32 = l0 / l1;
        rr *= k; gg *= k; bb *= k;
      }
    }

    const l2: f32 = luma709(rr, gg, bb);
    rr = l2 + (rr - l2) * sat;
    gg = l2 + (gg - l2) * sat;
    bb = l2 + (bb - l2) * sat;

    rr = offsetDarks(rr * bright * kr, darks);
    gg = offsetDarks(gg * bright * kg, darks);
    bb = offsetDarks(bb * bright * kb, darks);

    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, gg);
    store<f32>(p + <usize>o + 8, bb);
    store<f32>(p + <usize>o + 12, a);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
