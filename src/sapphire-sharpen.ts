import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, lumaTo, blurChan, blurChannels
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-sharpen","name":"S_Sharpen","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Sharpen: multi-scale unsharp sharpening with separate tiny, small, medium and large detail, luma/chroma and per-channel amounts.","params":[
{"id":"sharpen_amp","name":"Sharpen Amp","type":"slider","default":1,"min":-2,"max":6,"sliderMax":3,"decimals":2},
{"id":"edge_threshold","name":"Edge Threshold","type":"slider","default":0.15,"min":0,"max":1,"decimals":3},
{"id":"small_detail_size","name":"Small Detail Size","type":"slider","default":0.01,"min":0,"max":0.5,"sliderMax":0.1,"decimals":4},
{"id":"scale_tiny","name":"Scale Tiny Details","type":"slider","default":3,"min":0,"max":8,"sliderMax":4,"decimals":2},
{"id":"scale_small","name":"Scale Small Details","type":"slider","default":1.5,"min":0,"max":8,"sliderMax":4,"decimals":2},
{"id":"scale_medium","name":"Scale Medium Details","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":2},
{"id":"scale_large","name":"Scale Large Details","type":"slider","default":2,"min":0,"max":8,"sliderMax":4,"decimals":2},
{"id":"sharpen_width","name":"Sharpen Width","type":"slider","default":0.112,"min":0,"max":1,"sliderMax":0.4,"decimals":3},
{"id":"sharpen_luma","name":"Sharpen Luma","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"sharpen_chroma","name":"Sharpen Chroma","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"sharpen_r","name":"Sharpen Red","type":"slider","default":1,"min":-2,"max":4,"sliderMax":2,"decimals":2},
{"id":"sharpen_g","name":"Sharpen Green","type":"slider","default":1,"min":-2,"max":4,"sliderMax":2,"decimals":2},
{"id":"sharpen_b","name":"Sharpen Blue","type":"slider","default":1,"min":-2,"max":4,"sliderMax":2,"decimals":2},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1}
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
  const luma = bufp(1, n);
  const b0 = bufp(2, n);
  const b1 = bufp(3, n);
  const b2 = bufp(4, n);
  const b3 = bufp(5, n);
  const chroma = bufp(6, n);
  const tmp = bufp(7, n);
  copyN(src, p, n);

  const amp = fp(params, 0);
  const edgeThr = Mathf.max(fp(params, 1), <f32>0.001);
  const smallSize = fp(params, 2);
  const sTiny = fp(params, 3), sSmall = fp(params, 4);
  const sMedium = fp(params, 5), sLarge = fp(params, 6);
  const widthParam = fp(params, 7);
  const wLuma = fp(params, 8), wChroma = fp(params, 9);
  const wR = fp(params, 10), wG = fp(params, 11), wB = fp(params, 12);

  const maxdim = <f32>Mathf.max(<f32>w, <f32>h);
  const r0 = Mathf.max(smallSize * maxdim, <f32>1.0);
  const rW = Mathf.max(widthParam * maxdim * 0.5, <f32>1.0);
  const invW: f32 = 1.0 / rW;

  lumaTo(src, luma, n);
  copyN(b0, luma, n); blurChan(b0, tmp, w, h, r0 * 0.5, 0, 2);
  copyN(b1, luma, n); blurChan(b1, tmp, w, h, r0, 0, 2);
  copyN(b2, luma, n); blurChan(b2, tmp, w, h, r0 * 2.0, 0, 2);
  copyN(b3, luma, n); blurChan(b3, tmp, w, h, r0 * 4.0, 0, 2);

  // One extra blurred copy of the colour, for the chroma detail.
  const useChroma = wChroma != 0.0;
  if (useChroma) {
    copyN(chroma, src, n);
    blurChannels(chroma, tmp, w, h, r0 * 0.5, r0 * 0.5, r0 * 0.5, r0 * 0.5, 2);
  }

  for (let o = 0; o < n * 4; o += 16) {
    const sr = load<f32>(src + <usize>o);
    const sg = load<f32>(src + <usize>o + 4);
    const sb = load<f32>(src + <usize>o + 8);
    const bl = load<f32>(luma + <usize>o);

    const l0 = load<f32>(b0 + <usize>o);
    const l1 = load<f32>(b1 + <usize>o);
    const l2 = load<f32>(b2 + <usize>o);
    const l3 = load<f32>(b3 + <usize>o);

    const dTiny = bl - l0;
    const dSmall = l0 - l1;
    const dMedium = l1 - l2;
    const dLarge = l2 - l3;
    let detail: f32 = sTiny * dTiny + sSmall * dSmall + sMedium * dMedium + sLarge * dLarge;

    // Strong edges are sharpened less (Edge Threshold), but never to nothing.
    let mag: f32 = detail < 0.0 ? -detail : detail;
    if (mag > edgeThr) {
      const limit = clampf(edgeThr / Mathf.max(mag, <f32>1e-6), 0.0, 1.0);
      detail *= 0.25 + 0.75 * limit;
    }

    let nr = sr + amp * wR * wLuma * detail;
    let ng = sg + amp * wG * wLuma * detail;
    let nb = sb + amp * wB * wLuma * detail;

    if (useChroma) {
      const cr = load<f32>(chroma + <usize>o);
      const cg = load<f32>(chroma + <usize>o + 4);
      const cb = load<f32>(chroma + <usize>o + 8);
      const cbl = luma709(cr > 0.0 ? cr : 0.0, cg > 0.0 ? cg : 0.0, cb > 0.0 ? cb : 0.0);
      const cw = wChroma * invW;
      nr += amp * wR * cw * ((sr - bl) - (cr - cbl));
      ng += amp * wG * cw * ((sg - bl) - (cg - cbl));
      nb += amp * wB * cw * ((sb - bl) - (cb - cbl));
    }

    // Sharpening overshoots on both sides of an edge, but a premultiplied
    // buffer cannot carry a negative colour: it is not a representable pixel,
    // and the host would clamp it on display anyway. Clamp here so the value
    // that leaves the effect is the value that reaches the screen.
    store<f32>(p + <usize>o, nr > 0.0 ? nr : 0.0);
    store<f32>(p + <usize>o + 4, ng > 0.0 ? ng : 0.0);
    store<f32>(p + <usize>o + 8, nb > 0.0 ? nb : 0.0);
    store<f32>(p + <usize>o + 12, load<f32>(src + <usize>o + 12));
  }
  return 0;
}

ec_set_manifest(MANIFEST);
