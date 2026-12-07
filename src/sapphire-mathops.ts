import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, luma709, screen, overlay } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-mathops","name":"S_MathOps","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_MathOps: combines the layer with a second colour using one of seventeen math operations, each input pre-shaped by its own lights/darks/saturation.","params":[
{"id":"source_b","name":"Source B Color","type":"color","default":[0.5,0.5,0.5,1]},
{"id":"operation","name":"Operation","type":"popup","options":["Add","Subtract","Multiply","Divide","Screen","Average","Overlay","Minimum","Maximum","Difference","Xor","Xor Bits","And Bits","Or Bits","Mod","Round","Bounce"],"default":2},
{"id":"swap_inputs","name":"Swap Inputs","type":"checkbox","default":false},
{"id":"a_lights","name":"A Lights","type":"slider","default":1.05,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"a_darks","name":"A Darks","type":"slider","default":-0.03,"min":-1,"max":1,"decimals":3},
{"id":"a_saturation","name":"A Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"b_lights","name":"B Lights","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"b_darks","name":"B Darks","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"b_saturation","name":"B Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"dest_lights","name":"Dest Lights","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"dest_darks","name":"Dest Darks","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"dest_saturation","name":"Dest Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Lights and Darks are a black/white point pair applied per channel, so the
// same helper shapes A, B and the destination.
@inline function levels(v: f32, lights: f32, darks: f32): f32 {
  const span: f32 = lights - darks;
  if (Mathf.abs(span) < <f32>0.0001) return v;
  return (v - darks) / span;
}

@inline function satur(v: f32, l: f32, s: f32): f32 {
  return l + (v - l) * s;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const bR = fp(params, 0), bG = fp(params, 1), bB = fp(params, 2), bA = fp(params, 3);
  const op = <i32>fp(params, 4);
  const swap = fp(params, 5) >= 0.5;
  const aL = fp(params, 6), aD = fp(params, 7), aS = fp(params, 8);
  const bL = fp(params, 9), bD = fp(params, 10), bS = fp(params, 11);
  const dL = fp(params, 12), dD = fp(params, 13), dS = fp(params, 14);
  const opacity = <i32>fp(params, 15);

  // Prep each input once: B is a flat colour so its shaping is constant.
  const shR = levels(bR, bL, bD);
  const shG = levels(bG, bL, bD);
  const shB = levels(bB, bL, bD);
  const shLuma = luma709(shR, shG, shB);
  const cbR = satur(shR, shLuma, bS);
  const cbG = satur(shG, shLuma, bS);
  const cbB = satur(shB, shLuma, bS);
  const allOpaque = opacity == 0;
  const asPremult = opacity == 2;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
      // Premultiplied source: un-premultiply so the math works on colours.
      const inv: f32 = sa > <f32>0.0001 ? <f32>1.0 / sa : <f32>1.0;
      let uR: f32 = sr * inv, uG: f32 = sg * inv, uB: f32 = sb * inv;
      uR = levels(uR, aL, aD);
      uG = levels(uG, aL, aD);
      uB = levels(uB, aL, aD);
      const uL = luma709(uR, uG, uB);
      const aR = satur(uR, uL, aS);
      const aG = satur(uG, uL, aS);
      const aB = satur(uB, uL, aS);

      const x0 = swap ? cbR : aR, x1 = swap ? aR : cbR;
      const y0 = swap ? cbG : aG, y1 = swap ? aG : cbG;
      const z0 = swap ? cbB : aB, z1 = swap ? aB : cbB;

      let rR = operate(x0, x1, op);
      let rG = operate(y0, y1, op);
      let rB = operate(z0, z1, op);

      rR = levels(rR, dL, dD);
      rG = levels(rG, dL, dD);
      rB = levels(rB, dL, dD);
      const rL = luma709(rR, rG, rB);
      rR = satur(rR, rL, dS);
      rG = satur(rG, rL, dS);
      rB = satur(rB, rL, dS);

      // Result alpha follows the source; the destination only ever modulates
      // colour, exactly like the original.
      const outA: f32 = allOpaque ? <f32>1.0 : sa;
      const k: f32 = asPremult ? sa : outA;
      store<f32>(p + o, rR * k);
      store<f32>(p + o + 4, rG * k);
      store<f32>(p + o + 8, rB * k);
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

// The bitwise operations in the popup work on 0..255 integers in the original;
// scale in, operate, scale back.
@inline function operate(a: f32, b: f32, op: i32): f32 {
  if (op == 0) return a + b;
  if (op == 1) return a - b;
  if (op == 2) return a * b;
  if (op == 3) return Mathf.abs(b) < <f32>0.000001 ? <f32>0.0 : a / b;
  if (op == 4) return screen(clamp01(a), clamp01(b));
  if (op == 5) return (a + b) * <f32>0.5;
  if (op == 6) return overlay(clamp01(a), clamp01(b));
  if (op == 7) return a < b ? a : b;
  if (op == 8) return a > b ? a : b;
  if (op == 9) return Mathf.abs(a - b);
  if (op == 10 || op == 11) {
    const ia = <i32>Mathf.round(clamp01(a) * <f32>255.0);
    const ib = <i32>Mathf.round(clamp01(b) * <f32>255.0);
    const r = op == 10 ? (ia ^ ib) : (ia ^ ib);
    return <f32>r * <f32>0.00392157;
  }
  if (op == 12) {
    const ia = <i32>Mathf.round(clamp01(a) * <f32>255.0);
    const ib = <i32>Mathf.round(clamp01(b) * <f32>255.0);
    return <f32>(ia & ib) * <f32>0.00392157;
  }
  if (op == 13) {
    const ia = <i32>Mathf.round(clamp01(a) * <f32>255.0);
    const ib = <i32>Mathf.round(clamp01(b) * <f32>255.0);
    return <f32>(ia | ib) * <f32>0.00392157;
  }
  if (op == 14) return Mathf.abs(b) < <f32>0.000001 ? <f32>0.0 : a - b * Mathf.floor(a / b);
  if (op == 15) return Mathf.round(a);
  // Bounce: reflect the value back into 0..1 as many times as it overshoots.
  let v = a;
  for (let i = 0; i < 16; i++) {
    if (v >= <f32>0.0 && v <= <f32>1.0) break;
    if (v > <f32>1.0) v = <f32>2.0 - v;
    if (v < <f32>0.0) v = -v;
  }
  return v;
}

ec_set_manifest(MANIFEST);
