import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, blurChannels, saturate, PI } from "./core";

// S_Hotspots: finds the brightest surviving points of the image and blooms
// them. Blurring first is the whole trick — the blur smears small detail into
// its neighbours so only the real specular cores survive the threshold, which
// is why the blur radius controls how small a highlight has to be to count.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-hotspots","name":"S_Hotspots","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Hotspots: isolates the brightest points of a blurred copy and blooms them back over the source, with saturation, brightness and a colour push.","params":[
{"id":"blur_input","name":"Blur Input","type":"slider","default":7,"min":0,"max":50,"sliderMax":25,"decimals":3},
{"id":"threshold","name":"Threshold","type":"slider","default":0.5,"min":0,"max":1,"decimals":4},
{"id":"threshold_add_color","name":"Threshold Add Color","type":"color","default":[1,0,0,1]},
{"id":"saturation","name":"Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":6,"sliderMax":3,"decimals":3},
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
  const soft = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);
  copyN(soft, src, n);

  const blurAmt = fp(params, 0) * (<f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF);
  const threshold = clamp01(fp(params, 1));
  const addR = fp(params, 2), addG = fp(params, 3), addB = fp(params, 4);
  const sat = fp(params, 6);
  const bright = fp(params, 7);
  const opacity = <i32>fp(params, 8);

  // Blur at a bounded radius so a large frame does not stall the pass.
  const rad = Mathf.min(Mathf.max(blurAmt, <f32>0.0), <f32>64.0);
  if (rad >= <f32>0.3) blurChannels(soft, tmp, w, h, rad, rad, rad, rad, 2);

  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;
  const thrK = Mathf.max(<f32>1.0 - threshold, <f32>0.001);

  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const sr = load<f32>(src + u), sg = load<f32>(src + u + 4),
          sb = load<f32>(src + u + 8), sa = load<f32>(src + u + 12);
    let br = load<f32>(soft + u), bg = load<f32>(soft + u + 4),
        bb = load<f32>(soft + u + 8);

    // Luma above the threshold survives, scaled by how far above it is.
    const l = br * <f32>0.299 + bg * <f32>0.587 + bb * <f32>0.114;
    if (l > threshold) {
      const q: f32 = (l - threshold) / thrK;
      br *= q; bg *= q; bb *= q;
      // Add Color pushes the selected pixels toward the chosen hue before the
      // saturation stage, which is what gives the effect its colour cast.
      br += addR * q * <f32>0.35;
      bg += addG * q * <f32>0.35;
      bb += addB * q * <f32>0.35;
    } else {
      br = <f32>0.0; bg = <f32>0.0; bb = <f32>0.0;
    }

    const qr = saturate(br, bg, bb, sat, 0) * bright;
    const qg = saturate(br, bg, bb, sat, 1) * bright;
    const qb = saturate(br, bg, bb, sat, 2) * bright;
    br = qr; bg = qg; bb = qb;

    let outA: f32;
    if (opaqueAll) outA = <f32>1.0;
    else if (asPremult) outA = sa;
    else outA = sa;
    const aMul: f32 = asPremult ? sa : <f32>1.0;

    store<f32>(p + u, Mathf.max((sr + br) * aMul, <f32>0.0));
    store<f32>(p + u + 4, Mathf.max((sg + bg) * aMul, <f32>0.0));
    store<f32>(p + u + 8, Mathf.max((sb + bb) * aMul, <f32>0.0));
    store<f32>(p + u + 12, outA);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
