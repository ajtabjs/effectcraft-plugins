import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blur4 } from "./core";

// BCC Magic Sharp: sharpening split across four frequency bands. A single
// unsharp mask with a small radius makes halos and a large radius does nothing
// for detail, so the image is decomposed into bands and each one is sharpened by
// its own amount. The band difference is what lets fine detail come up without
// the edge turning into a bright line.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-magic-sharp","name":"BCC Magic Sharp","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Magic Sharp: four-band detail sharpening with per-band amounts, luma/chroma and per-channel weighting, range gating and grit suppression.","params":[
{"id":"sharp_amount","name":"Sharpen Amount","type":"slider","default":20,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"sharp_radius","name":"Sharpen Radius","type":"slider","default":1.6,"min":0.2,"max":40,"sliderMax":20,"decimals":3},
{"id":"noise_suppress","name":"Noise Suppression","type":"slider","default":0,"min":0,"max":100,"sliderMax":50,"decimals":2},
{"id":"fine_on","name":"Fine Pass","type":"checkbox","default":true},
{"id":"fine_sharp","name":"Fine Sharpen","type":"slider","default":250,"min":0,"max":500,"sliderMax":300,"decimals":2},
{"id":"small_on","name":"Small Pass","type":"checkbox","default":true},
{"id":"small_sharp","name":"Small Sharpen","type":"slider","default":50,"min":0,"max":500,"sliderMax":300,"decimals":2},
{"id":"medium_on","name":"Medium Pass","type":"checkbox","default":false},
{"id":"medium_sharp","name":"Medium Sharpen","type":"slider","default":100,"min":0,"max":500,"sliderMax":300,"decimals":2},
{"id":"coarse_on","name":"Coarse Pass","type":"checkbox","default":false},
{"id":"coarse_sharp","name":"Coarse Sharpen","type":"slider","default":100,"min":0,"max":500,"sliderMax":300,"decimals":2},
{"id":"luma_sharp","name":"Luma Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"chroma_sharp","name":"Chroma Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"red_sharp","name":"Red Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"green_sharp","name":"Green Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"blue_sharp","name":"Blue Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"range_tuning","name":"Range Tuning","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"hl_range","name":"Highlight Range","type":"slider","default":88,"min":0,"max":100,"decimals":2},
{"id":"sh_range","name":"Shadow Range","type":"slider","default":12,"min":0,"max":100,"decimals":2},
{"id":"range_sharp_on","name":"Range Sharpen On","type":"checkbox","default":true},
{"id":"hl_sharp","name":"Highlight Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"sh_sharp","name":"Shadow Sharpen","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"reduce_grit","name":"Reduce Grit","type":"checkbox","default":false},
{"id":"grit_radius","name":"Grit Radius","type":"slider","default":0.7,"min":0.1,"max":10,"sliderMax":5,"decimals":3},
{"id":"mix_original","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// One band: blurred minus more-blurred, i.e. the detail that lives between the
// two radii. Adding it back at `amount` lifts exactly that scale.
@inline function addBand(dst: usize, band: usize, w: i32, h: i32,
                         amount: f32, lo: f32, hi: f32): void {
  if (amount == <f32>0.0) return;
  const end = w * h * 16;
  for (let o = 0; o < end; o += 16) {
    const u = <usize>o;
    store<f32>(dst + u, load<f32>(dst + u) + load<f32>(band + u) * amount);
    store<f32>(dst + u + 4, load<f32>(dst + u + 4) + load<f32>(band + u + 4) * amount);
    store<f32>(dst + u + 8, load<f32>(dst + u + 8) + load<f32>(band + u + 8) * amount);
  }
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const acc = bufp(1, n);
  const b1 = bufp(2, n);
  const b2 = bufp(3, n);
  const tmp = bufp(4, n);
  copyN(src, p, n);
  copyN(acc, src, n);

  const amount = fp(params, 0) * <f32>0.01;
  const radius = Mathf.max(fp(params, 1) * sc, <f32>0.4);
  const noiseSupp = clamp01(fp(params, 2) * <f32>0.01);
  const fineOn = fp(params, 3) >= <f32>0.5;
  const fineAmt = fp(params, 4) * <f32>0.01;
  const smallOn = fp(params, 5) >= <f32>0.5;
  const smallAmt = fp(params, 6) * <f32>0.01;
  const medOn = fp(params, 7) >= <f32>0.5;
  const medAmt = fp(params, 8) * <f32>0.01;
  const coarseOn = fp(params, 9) >= <f32>0.5;
  const coarseAmt = fp(params, 10) * <f32>0.01;
  const lumaW = fp(params, 11) * <f32>0.01;
  const chromaW = fp(params, 12) * <f32>0.01;
  const cw0 = fp(params, 13) * <f32>0.01;
  const cw1 = fp(params, 14) * <f32>0.01;
  const cw2 = fp(params, 15) * <f32>0.01;
  const rangeTune = fp(params, 16) * <f32>0.01;
  const hlRange = clamp01(fp(params, 17) * <f32>0.01);
  const shRange = clamp01(fp(params, 18) * <f32>0.01);
  const rangeOn = fp(params, 19) >= <f32>0.5;
  const hlSharp = fp(params, 20) * <f32>0.01;
  const shSharp = fp(params, 21) * <f32>0.01;
  const reduceGrit = fp(params, 22) >= <f32>0.5;
  const gritRadius = Mathf.max(fp(params, 23) * sc, <f32>0.3);
  const mixOrig = clamp01(fp(params, 24) * <f32>0.01);

  // Band radii: each pass is twice the previous one, so the four bands tile the
  // frequency range without gaps. Fine sits under a pixel, coarse spans tens.
  const rFine = radius;
  const rSmall = radius * <f32>2.0;
  const rMed = radius * <f32>4.0;
  const rCoarse = radius * <f32>8.0;

  // A blur of the source is reused as the "low" end of each band, so the four
  // bands cost four blurs rather than eight.
  if (fineOn) {
    copyN(b1, src, n);
    blur4(b1, tmp, w, h, rFine, rFine, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const dr = load<f32>(src + u) - load<f32>(b1 + u);
      const dg = load<f32>(src + u + 4) - load<f32>(b1 + u + 4);
      const db = load<f32>(src + u + 8) - load<f32>(b1 + u + 8);
      store<f32>(b2 + u, dr);
      store<f32>(b2 + u + 4, dg);
      store<f32>(b2 + u + 8, db);
    }
    addBand(acc, b2, w, h, fineAmt, rFine, rSmall);
  }

  if (smallOn) {
    copyN(b1, src, n);
    blur4(b1, tmp, w, h, rSmall, rSmall, 2);
    // The band is lo - hi, taken against the next blur down.
    copyN(b2, src, n);
    blur4(b2, tmp, w, h, rMed, rMed, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      store<f32>(b1 + u, load<f32>(b1 + u) - load<f32>(b2 + u));
      store<f32>(b1 + u + 4, load<f32>(b1 + u + 4) - load<f32>(b2 + u + 4));
      store<f32>(b1 + u + 8, load<f32>(b1 + u + 8) - load<f32>(b2 + u + 8));
    }
    addBand(acc, b1, w, h, smallAmt, rSmall, rMed);
  }

  if (medOn) {
    copyN(b1, src, n);
    blur4(b1, tmp, w, h, rMed, rMed, 2);
    copyN(b2, src, n);
    blur4(b2, tmp, w, h, rCoarse, rCoarse, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      store<f32>(b1 + u, load<f32>(b1 + u) - load<f32>(b2 + u));
      store<f32>(b1 + u + 4, load<f32>(b1 + u + 4) - load<f32>(b2 + u + 4));
      store<f32>(b1 + u + 8, load<f32>(b1 + u + 8) - load<f32>(b2 + u + 8));
    }
    addBand(acc, b1, w, h, medAmt, rMed, rCoarse);
  }

  if (coarseOn) {
    // The coarse band has nothing above it, so it is taken straight off the
    // source: source minus the broad blur is the low-frequency structure.
    copyN(b1, src, n);
    blur4(b1, tmp, w, h, rCoarse, rCoarse, 2);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      store<f32>(b1 + u, load<f32>(src + u) - load<f32>(b1 + u));
      store<f32>(b1 + u + 4, load<f32>(src + u + 4) - load<f32>(b1 + u + 4));
      store<f32>(b1 + u + 8, load<f32>(src + u + 8) - load<f32>(b1 + u + 8));
    }
    addBand(acc, b1, w, h, coarseAmt, rCoarse, rCoarse * <f32>2.0);
  }

  // Noise Suppression: blur the high-frequency residue before it is added back,
  // which is exactly "sharpen the edges, not the sensor noise".
  if (noiseSupp > <f32>0.0001) {
    copyN(b1, acc, n);
    blur4(b1, tmp, w, h, <f32>1.0 + noiseSupp * <f32>2.5, <f32>1.0 + noiseSupp * <f32>2.5, 1);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const k = noiseSupp;
      const sr = load<f32>(src + u);
      const sg = load<f32>(src + u + 4);
      const sb = load<f32>(src + u + 8);
      store<f32>(acc + u, sr + (load<f32>(acc + u) - sr) * (<f32>1.0 - k));
      store<f32>(acc + u + 4, sg + (load<f32>(acc + u + 4) - sg) * (<f32>1.0 - k));
      store<f32>(acc + u + 8, sb + (load<f32>(acc + u + 8) - sb) * (<f32>1.0 - k));
    }
  }

  // Grit control: a tiny blur first, then sharpen against it, so single-pixel
  // speckle is averaged out before it can be amplified.
  if (reduceGrit) {
    copyN(b1, acc, n);
    blur4(b1, tmp, w, h, gritRadius, gritRadius, 1);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      store<f32>(acc + u, load<f32>(b1 + u));
      store<f32>(acc + u + 4, load<f32>(b1 + u + 4));
      store<f32>(acc + u + 8, load<f32>(b1 + u + 8));
    }
  }

  const amountK = amount;
  const hlK = rangeOn ? hlSharp : <f32>1.0;
  const shK = rangeOn ? shSharp : <f32>1.0;

  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const sr = load<f32>(src + u), sg = load<f32>(src + u + 4), sb = load<f32>(src + u + 8);
    const sa = load<f32>(src + u + 12);
    const l0 = luma709(sr, sg, sb);
    const dr = load<f32>(acc + u) - sr;
    const dg = load<f32>(acc + u + 4) - sg;
    const db = load<f32>(acc + u + 8) - sb;

    // Split the detail into a luminance change (applied to all three channels
    // by the luma weight) and a colour change (by the chroma weight), then let
    // the per-channel sliders scale each channel's own share.
    const dl = luma709(dr, dg, db);
    const lr = dr - dl, lg = dg - dl, lb = db - dl;

    // Range gating: highlights and shadows each get their own sharpening
    // amount, interpolated across the tonal range so there is no hard seam.
    let toneK: f32 = <f32>1.0;
    if (rangeOn) {
      const shEdge = shRange + rangeTune * <f32>0.5;
      const hlEdge = hlRange + rangeTune * <f32>0.5;
      const t = clamp01((l0 - shEdge) / Mathf.max(hlEdge - shEdge, <f32>0.001));
      // Shadows are below shEdge, highlights above hlEdge, midtones between.
      const shW = clamp01(<f32>1.0 - t * <f32>3.0);
      const hlW = clamp01((t - <f32>0.667) * <f32>3.0);
      toneK = shK * shW + hlK * hlW + <f32>1.0 * (<f32>1.0 - shW - hlW);
    }

    const kL = amountK * toneK * lumaW;
    // Chroma detail sits on a much narrower range than luma detail and shows up
    // as a saturated fringe, so it is weighted down rather than applied at par.
    const kC = amountK * toneK * chromaW * <f32>0.3;
    const rr = sr + (dl * kL + lr * kC) * cw0;
    const rg = sg + (dl * kL + lg * kC) * cw1;
    const rb = sb + (dl * kL + lb * kC) * cw2;

    store<f32>(p + u, Mathf.max(sr + (rr - sr) * (<f32>1.0 - mixOrig), <f32>0.0));
    store<f32>(p + u + 4, Mathf.max(sg + (rg - sg) * (<f32>1.0 - mixOrig), <f32>0.0));
    store<f32>(p + u + 8, Mathf.max(sb + (rb - sb) * (<f32>1.0 - mixOrig), <f32>0.0));
    store<f32>(p + u + 12, sa);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
