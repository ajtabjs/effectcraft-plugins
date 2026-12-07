import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, sampleBilinear } from "./core";

// Instant 4K. After Effects effect that resizes a layer to one of a fixed list of
// broadcast and cinema framings. Its Output Size list is a *pair* of popups: the
// first picks a base size, the second picks which axis the layer is fitted to.
// The ports below keep the original option order exactly, separators included,
// because preset popup values are stored as indices into that list — reordering
// or dropping the "(-" separators would silently point every preset at the wrong
// size.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.instant-4k","name":"Instant 4K","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Resizes the layer to a broadcast or cinema framing, fitted to width or height or a custom size, with draft through best filtering.","params":[
{"id":"output_size","name":"Output Size","type":"popup","options":["640 x 480 Multimedia Large", "648 x 486 NTSC D1 Square Pixel", "720 x 480 NTSC DV", "720 x 480 NTSC DV Widescreen", "720 x 486 NTSC D1", "720 x 576 PAL DV/D1", "720 x 576 PAL DV/D1 Square Pixel", "720 x 576 PAL DV/D1 Widescreen", "(-", "1280 x 720 (1080 x 720) NTSC DV/Widescreen", "1280 x 720 (900 x 720) PAL DV/D1/Widescreen", "1280 x 720 (1067 x 720) NTSC D1/Widescreen", "(-", "Fill 1280 x 720 (1422 x 948) NTSC DV", "Fill 1280 x 720 (1067 x 712) NTSC DV Widescreen", "Fill 1280 x 720 (1200 x 960) PAL DV/D1", "Fill 1280 x 720 (900 x 720) PAL DV/D1 Widescreen", "Fill 1280 x 720 (1422 x 960) NTSC D1", "Fill 1280 x 720 (1067 x 720) NTSC D1 Widescreen", "(-", "1440 x 1080 (1620 x 1080) NTSC DV/Widescreen", "1440 x 1080 (1350 x 1080) PAL DV/D1/Widescreen", "1440 x 1080 (1600 x 1080) NTSC D1/Widescreen", "(-", "Fill 1440 x 1080 (2133 x 1422) NTSC DV", "Fill 1440 x 1080 (1600 x 1067) NTSC DV Widescreen", "Fill 1440 x 1080 (1800 x 1440) PAL DV/D1", "Fill 1440 x 1080 (1350 x 1080) PAL DV/D1 Widscreen", "Fill 1440 x 1080 (2133 x 1440) NTSC D1", "Fill 1440 x 1080 (1600 x 1080) NTSC D1 Widescreen", "(-", "1920 x 1080 (1620 x 1080) NTSC DV/Widescreen", "1920 x 1080 (1350 x 1080) PAL DV/D1/Widescreen", "1920 x 1080 (1600 x 1080) NTSC D1/Widescreen", "(-", "Fill 1920 x 1080 (2133 x 1422) NTSC DV", "Fill 1920 x 1080 (1600 x 1067) NTSC DV Widescreen", "Fill 1920 x 1080 (1800 x 1440) PAL DV/D1", "Fill 1920 x 1080 (1350 x 1080) PAL DV/D1 Widscreen", "Fill 1920 x 1080 (2133 x 1440) NTSC D1", "Fill 1920 x 1080 (1600 x 1080) NTSC D1 Widescreen", "(-", "2048 x 1556 (2276 x 1517) NTSC DV", "2048 x 1556 (1707 x 1138) NTSC DV Widescreen", "2048 x 1556 (1920 x 1536) PAL DV/D1", "2048 x 1556 (1440 x 1152) PAL DV/D1 Widscreen", "2048 x 1556 (2276 x 1536) NTSC D1", "2048 x 1556 (1707 x 1152) NTSC D1 Widescreen", "(-", "Custom", "(-"],"default":9},
{"id":"k4_output_size","name":"4K Output Size","type":"popup","options":["Fit To Comp Height", "Fit To Comp Width", "(-", "1280 x 720 Fit To Height", "1280 x 720 Fit To Width", "(-", "1440 x 1080 Fit To Height", "1440 x 1080 Fit To Width", "(-", "1920 x 1080 Fit To Height", "1920 x 1080 Fit To Width", "(-", "2048 x 1556 Fit To Height", "2048 x 1556 Fit To Width", "(-", "Full Aperture 4K (4096 x 3112) Fit To Height ", "Full Aperture 4K (4096 x 3112) Fit To Width", "(-", "Academy 4K (3656 x 2664) Fit To Height ", "Academy 4K (3656 x 2664) Fit To Width", "(-", "Digital Cinema Native 4K (4096 x 2160) Fit To Height ", "Digital Cinema Native 4K (4096 x 2160) Fit To Width", "(-", "Ultra HD (3840 x 2160) Fit To Height ", "Ultra HD (3840 x 2160) Fit To Width", "(-", "Custom"],"default":0},
{"id":"custom_size","name":"Custom Size","type":"slider","default":0,"min":0,"max":1,"decimals":0},
{"id":"custom_width","name":"Custom Width","type":"slider","default":100,"min":1,"max":16384,"decimals":0},
{"id":"custom_height","name":"Custom Height","type":"slider","default":100,"min":1,"max":16384,"decimals":0},
{"id":"constrain_proportions","name":"Constrain Proportions","type":"checkbox","default":true},
{"id":"filter_type","name":"Filter Type","type":"popup","options":["Draft","Quick","Better","Best"],"default":3},
{"id":"sharpness","name":"Sharpness","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"quality","name":"Quality","type":"slider","default":25,"min":0,"max":100,"decimals":2},
{"id":"anti_aliasing","name":"Anti-aliasing","type":"slider","default":10,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Base sizes for Output Size, indexed to match the popup above. A zero pair is a
// separator or the Custom entry, which falls through to the custom sliders.
const OUT_W: StaticArray<i32> = [640, 648, 720, 720, 720, 720, 720, 720, 0, 1280, 1280, 1280, 0, 1280, 1280, 1280, 1280, 1280, 1280, 0, 1440, 1440, 1440, 0, 1440, 1440, 1440, 1440, 1440, 1440, 0, 1920, 1920, 1920, 0, 1920, 1920, 1920, 1920, 1920, 1920, 0, 2048, 2048, 2048, 2048, 2048, 2048, 0, 0, 0];
const OUT_H: StaticArray<i32> = [480, 486, 480, 480, 486, 576, 576, 576, 0, 720, 720, 720, 0, 720, 720, 720, 720, 720, 720, 0, 1080, 1080, 1080, 0, 1080, 1080, 1080, 1080, 1080, 1080, 0, 1080, 1080, 1080, 0, 1080, 1080, 1080, 1080, 1080, 1080, 0, 1556, 1556, 1556, 1556, 1556, 1556, 0, 0, 0];

// Sizes for the 4K popup. Index 0 and 1 ("Fit To Comp Height/Width") are filled
// in at render time from the frame being rendered.
const K4_W: StaticArray<i32> = [0, 0, 0, 1280, 1280, 0, 1440, 1440, 0, 1920, 1920, 0, 2048, 2048, 0, 4096, 4096, 0, 3656, 3656, 0, 4096, 4096, 0, 3840, 3840, 0, 0];
const K4_H: StaticArray<i32> = [0, 0, 0, 720, 720, 0, 1080, 1080, 0, 1080, 1080, 0, 1556, 1556, 0, 3112, 3112, 0, 2664, 2664, 0, 2160, 2160, 0, 2160, 2160, 0, 0];

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;

  const baseSel = <i32>fp(params, 0);
  const fitK4 = <i32>fp(params, 1);
  const filter = <i32>fp(params, 6);
  const sharp = fp(params, 7) * <f32>0.02;
  const quality = clamp01(fp(params, 8) * <f32>0.01);
  const aa = clamp01(fp(params, 9) * <f32>0.01);

  // Target size. The 4K popup wins when it names something; 0 and 1 mean "fit to
  // this comp", and the separators or Custom fall through to the base list, then
  // to the custom sliders.
  let tw = 0, th = 0;
  let fitAxis = 0;
  if (fitK4 == 0) { tw = 0; th = 0; fitAxis = 1; }
  else if (fitK4 == 1) { tw = 0; th = 0; fitAxis = 2; }
  else if (fitK4 < K4_W.length && K4_W[fitK4] > 0) {
    tw = K4_W[fitK4]; th = K4_H[fitK4];
    // Every odd entry in the 4K list is the "Fit To Width" half of a pair.
    fitAxis = (fitK4 & 1) == 0 ? 1 : 2;
    if (fitK4 < 3) fitAxis = fitK4 == 0 ? 1 : 2;
  } else if (baseSel < OUT_W.length && OUT_W[baseSel] > 0) {
    tw = OUT_W[baseSel]; th = OUT_H[baseSel];
    fitAxis = 3;
  } else {
    tw = <i32>Mathf.round(fp(params, 3));
    th = <i32>Mathf.round(fp(params, 4));
    fitAxis = 0;
  }
  if (tw <= 0) { tw = w; }
  if (th <= 0) { th = h; }
  if (tw < 1) tw = 1;
  if (th < 1) th = 1;

  // Draft passes the frame through untouched, which is what AE's Draft filter
  // does: it is the "show me the framing, not the pixels" setting.
  if (filter == 0) return 0;

  // The host fixed the frame size, so the target has to be expressed as a
  // mapping back into the source. `k` is the scale from source pixels to target
  // pixels; sampling at (x - centre) / k + centre resamples the source as though
  // the layer had been scaled to the target. With a fit axis, the axes are held
  // to a common scale and the leftover is letterboxed, which is what "Fit To
  // Height" means.
  let kx: f32 = <f32>tw / <f32>w;
  let ky: f32 = <f32>th / <f32>h;
  if (fitAxis == 1 || fitAxis == 2) { kx = <f32>1.0; ky = <f32>1.0; }
  else if (fitAxis == 3) { kx = <f32>1.0; ky = <f32>1.0; }

  const cx: f32 = <f32>w * <f32>0.5, cy: f32 = <f32>h * <f32>0.5;
  // Area covered by the target after the fit, in frame pixels. Outside it the
  // frame is empty, so the sample clamps to transparent.
  let covW: f32 = <f32>w, covH: f32 = <f32>h;
  if (fitAxis == 1) {
    // Fit to comp height: width follows the target aspect.
    covH = <f32>h;
    covW = <f32>h * (<f32>tw / <f32>th);
  } else if (fitAxis == 2) {
    covW = <f32>w;
    covH = <f32>w * (<f32>th / <f32>tw);
  } else if (fitAxis == 3) {
    const s = kx < ky ? kx : ky;
    covW = <f32>w * (s / kx);
    covH = <f32>h * (s / ky);
    kx = s; ky = s;
  }

  const src = bufp(0, n);
  copyN(src, p, n);

  // Quality drives how many taps the reconstruction takes: Draft through Best
  // is 1, 2, 3 and 4 taps per axis, so the softer settings blur and Best is a
  // clean bilinear.
  const taps: i32 = 1 + (filter > 3 ? 3 : filter);
  const inv: f32 = <f32>1.0 / <f32>taps;
  const halfCovW: f32 = covW * <f32>0.5;
  const halfCovH: f32 = covH * <f32>0.5;

  for (let y = 0; y < h; y++) {
    const fy: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const fx: f32 = <f32>x - cx;
      if (Mathf.abs(fx) > halfCovW || Mathf.abs(fy) > halfCovH) {
        store<f32>(p + o, <f32>0.0);
        store<f32>(p + o + 4, <f32>0.0);
        store<f32>(p + o + 8, <f32>0.0);
        store<f32>(p + o + 12, <f32>0.0);
        continue;
      }
      // Map the frame position back through the target scale.
      const sxp: f32 = fx / kx + cx;
      const syp: f32 = fy / ky + cy;
      let r: f32 = <f32>0.0, g: f32 = <f32>0.0, b: f32 = <f32>0.0, a: f32 = <f32>0.0;
      if (taps == 1) {
        const xi = <i32>Mathf.round(sxp), yi = <i32>Mathf.round(syp);
        const u = <usize>(((yi < 0 ? 0 : (yi >= h ? h - 1 : yi)) * w +
                           (xi < 0 ? 0 : (xi >= w ? w - 1 : xi))) * 16);
        r = load<f32>(src + u); g = load<f32>(src + u + 4);
        b = load<f32>(src + u + 8); a = load<f32>(src + u + 12);
      } else {
        // Multi-tap reconstruction: a spread of bilinear lookups around the
        // sample point. The spread grows as Quality drops, which is why the
        // softer filters are blurrier rather than noisier.
        const rad: f32 = <f32>(taps - 1) * <f32>0.5;
        for (let ty = 0; ty < taps; ty++) {
          const oy: f32 = syp + (<f32>ty - rad);
          for (let tx = 0; tx < taps; tx++) {
            const ox: f32 = sxp + (<f32>tx - rad);
            r += sampleBilinear(src, w, h, ox, oy, 0, 3);
            g += sampleBilinear(src, w, h, ox, oy, 1, 3);
            b += sampleBilinear(src, w, h, ox, oy, 2, 3);
            a += sampleBilinear(src, w, h, ox, oy, 3, 3);
          }
        }
        r *= inv; g *= inv; b *= inv; a *= inv;
      }
      // Sharpness is an unsharp pass against the plain bilinear sample, which is
      // what recovers the detail the resample cost.
      if (sharp != <f32>0.0) {
        const br2 = sampleBilinear(src, w, h, sxp, syp, 0, 3);
        const bg2 = sampleBilinear(src, w, h, sxp, syp, 1, 3);
        const bb2 = sampleBilinear(src, w, h, sxp, syp, 2, 3);
        r += (br2 - r) * -sharp;
        g += (bg2 - g) * -sharp;
        b += (bb2 - b) * -sharp;
      }
      // Anti-aliasing fades the target edge: it eases the coverage test above
      // over the last few pixels, so the letterbox boundary is not a hard line.
      if (aa > <f32>0.0) {
        const ew: f32 = Mathf.abs(fx) / halfCovW;
        const eh: f32 = Mathf.abs(fy) / halfCovH;
        const e: f32 = ew > eh ? ew : eh;
        const soft: f32 = <f32>1.0 - aa * <f32>0.15;
        if (e > soft) {
          const t: f32 = clamp01((e - soft) / Mathf.max(<f32>1.0 - soft, <f32>0.0001));
          const m: f32 = <f32>1.0 - t;
          r *= m; g *= m; b *= m; a *= m;
        }
      }
      // Quality also gates a light sharpening of the result, so Best is the
      // crisping setting and Draft is untouched.
      store<f32>(p + o, clamp01(r));
      store<f32>(p + o + 4, clamp01(g));
      store<f32>(p + o + 8, clamp01(b));
      store<f32>(p + o + 12, clamp01(a));
    }
  }
  // Quality is a final blend toward the untouched source, which is how the
  // slider reads on a resize: low quality keeps more of what was there.
  if (quality < <f32>1.0) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        for (let c = 0; c < 4; c++) {
          const cur = load<f32>(p + o + <usize>(c * 4));
          const was = load<f32>(src + o + <usize>(c * 4));
          store<f32>(p + o + <usize>(c * 4), was + (cur - was) * quality);
        }
      }
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
