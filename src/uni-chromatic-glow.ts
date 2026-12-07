import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, blurChannels } from "./core";

// uni.Chromatic Glow: threshold the highlights, blur them into a halo, then
// pull the three channels apart. The split is what makes this different from a
// plain glow — the halo smears sideways in red, blue and green independently,
// so the bloom carries colour fringes instead of a white wash.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.uni-chromatic-glow","name":"Chromatic Glow","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Red Giant Chromatic Glow: thresholded bloom with independent per-channel blur, offset and mix, giving colour-fringed halos around highlights.","params":[
{"id":"threshold","name":"Threshold","type":"slider","default":0.8,"min":0,"max":2,"sliderMax":1,"decimals":4},
{"id":"highlight_cutoff","name":"Highlight Cutoff","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"threshold_blur","name":"Threshold Blur","type":"slider","default":7,"min":0,"max":80,"sliderMax":40,"decimals":2},
{"id":"intensity","name":"Intensity","type":"slider","default":3.5,"min":0,"max":20,"sliderMax":8,"decimals":3},
{"id":"boost","name":"Boost","type":"slider","default":0,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"glow_radius","name":"Glow Radius","type":"slider","default":40,"min":0,"max":300,"sliderMax":150,"decimals":2},
{"id":"radius_x","name":"Radius X","type":"slider","default":4,"min":0,"max":16,"sliderMax":8,"decimals":3},
{"id":"radius_y","name":"Radius Y","type":"slider","default":0.5,"min":0,"max":16,"sliderMax":8,"decimals":3},
{"id":"rgb_split_h","name":"RGB Split H","type":"slider","default":30,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"rgb_split_v","name":"RGB Split V","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"color_from_source","name":"Color from Source","type":"slider","default":100,"min":0,"max":100},
{"id":"tint","name":"Tint","type":"color","default":[1,1,0.62,1]},
{"id":"tint_strength","name":"Tint Strength","type":"slider","default":0,"min":0,"max":100},
{"id":"red_shift_h","name":"Red Shift H","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"red_shift_v","name":"Red Shift V","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"red_blur_h","name":"Red Blur H","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"red_blur_v","name":"Red Blur V","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"red_mix","name":"Red Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"green_shift_h","name":"Green Shift H","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"green_shift_v","name":"Green Shift V","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"green_blur_h","name":"Green Blur H","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"green_blur_v","name":"Green Blur V","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"green_mix","name":"Green Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"blue_shift_h","name":"Blue Shift H","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"blue_shift_v","name":"Blue Shift V","type":"slider","default":0,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"blue_blur_h","name":"Blue Blur H","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"blue_blur_v","name":"Blue Blur V","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"blue_mix","name":"Blue Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"blend_with_original","name":"Blend with Original","type":"slider","default":0,"min":0,"max":100},
{"id":"show_threshold","name":"Show Threshold","type":"checkbox","default":false}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const bright = bufp(1, n);
  const tmp = bufp(2, n);
  const halo = bufp(3, n);
  const chanA = bufp(4, n);
  const chanB = bufp(5, n);
  copyN(src, p, n);

  const threshold = fp(params, 0);
  const cutoff = Mathf.max(fp(params, 1), <f32>0.001);
  const thrBlur = fp(params, 2) * sc;
  const intensity = fp(params, 3);
  const boost = fp(params, 4);
  const glowR = Mathf.max(fp(params, 5) * sc, <f32>0.0);
  const radX = fp(params, 6);
  const radY = fp(params, 7);
  const splitH = fp(params, 8) * sc;
  const splitV = fp(params, 9) * sc;
  const colorFromSrc = clamp01(fp(params, 10) * <f32>0.01);
  const tintR = fp(params, 11), tintG = fp(params, 12), tintB = fp(params, 13);
  const tintAmt = clamp01(fp(params, 15) * <f32>0.01);
  const showThr = fp(params, 32) >= 0.5;

  // The halo is accumulated per channel, so it has to start clean — bufp hands
  // back whatever the last frame left in the slot.
  for (let o = 0; o < n * 4; o++) store<f32>(halo + <usize>o, 0.0);

  // Pass 1: isolate the highlights into a three-channel field.
  copyN(bright, src, n);
  if (thrBlur >= <f32>0.3) blurChannels(bright, tmp, w, h, thrBlur, thrBlur, 0.0, 0.0, 2);
  const cutK = Mathf.max(cutoff - threshold, <f32>0.0001);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r0 = load<f32>(bright + u), g0 = load<f32>(bright + u + 4),
          b0 = load<f32>(bright + u + 8);
    // Peak channel drives the threshold so a saturated colour still blooms.
    const l = Mathf.max(r0, Mathf.max(g0, b0));
    if (l <= threshold) {
      store<f32>(bright + u, 0.0);
      store<f32>(bright + u + 4, 0.0);
      store<f32>(bright + u + 8, 0.0);
      store<f32>(bright + u + 12, 0.0);
      continue;
    }
    const q = clamp01((l - threshold) / cutK);
    // Colour from Source keeps the highlight's own hue; at zero the halo goes
    // neutral and takes the tint instead.
    const k = <f32>0.35 + boost;
    store<f32>(bright + u, (r0 + (l - r0) * (<f32>1.0 - colorFromSrc)) * q * k);
    store<f32>(bright + u + 4, (g0 + (l - g0) * (<f32>1.0 - colorFromSrc)) * q * k);
    store<f32>(bright + u + 8, (b0 + (l - b0) * (<f32>1.0 - colorFromSrc)) * q * k);
    store<f32>(bright + u + 12, q);
  }

  if (showThr) {
    copyN(p, bright, n);
    return 0;
  }

  // Pass 2: one channel at a time — blur along its own two radii, offset it by
  // its own shift, then add it back only where the mix allows.
  const rgb = <f32>2.0;
  for (let c = 0; c < 3; c++) {
    const base = 16 + c * 5;
    // RGB Split is a symmetric fan: red goes one way, blue the other, green
    // stays put. Shifting all three by the same amount would just translate the
    // halo and never produce a fringe.
    const fan: f32 = c == 0 ? <f32>0.5 : (c == 2 ? <f32>-0.5 : <f32>0.0);
    const shiftH = splitH * fan + fp(params, base) * sc;
    const shiftV = splitV * fan + fp(params, base + 1) * sc;
    const blurH = fp(params, base + 2) * glowR * (<f32>0.25 + radX * <f32>0.1);
    const blurV = fp(params, base + 3) * glowR * (<f32>0.25 + radY * <f32>0.1);
    const mixA = clamp01(fp(params, base + 4) * <f32>0.01);

    // Isolate the channel's brightness in every channel so blurChannels can
    // operate on it (it is per-channel, not luminance-aware).
    const cu = <usize>(c * 4);
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const v = load<f32>(bright + u + cu);
      store<f32>(chanA + u, v);
      store<f32>(chanA + u + 4, v);
      store<f32>(chanA + u + 8, v);
      store<f32>(chanA + u + 12, v);
    }
    const bh = Mathf.min(blurH, <f32>200.0);
    const bv = Mathf.min(blurV, <f32>200.0);
    if (bh >= <f32>0.3 || bv >= <f32>0.3) {
      blurChannels(chanA, chanB, w, h, bh, bv, 0.0, 0.0, 2);
    }

    // Accumulate into the halo buffer at the channel's offset.
    const ox = <i32>Mathf.round(shiftH);
    const oy = <i32>Mathf.round(shiftV);
    for (let y = 0; y < h; y++) {
      let sy = y - oy;
      if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
      for (let x = 0; x < w; x++) {
        let sx = x - ox;
        if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
        const so = <usize>((sy * w + sx) * 16);
        const o = <usize>((y * w + x) * 16);
        const v = load<f32>(chanA + so) * mixA;
        store<f32>(halo + o + cu, load<f32>(halo + o + cu) + v);
      }
    }
  }

  // Pass 3: tint and composite over the source.
  const blend = clamp01(fp(params, 31) * <f32>0.01);
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const r0 = load<f32>(src + u), g0 = load<f32>(src + u + 4),
          b0 = load<f32>(src + u + 8), a0 = load<f32>(src + u + 12);
    let hr = load<f32>(halo + u), hg = load<f32>(halo + u + 4),
        hb = load<f32>(halo + u + 8);
    if (tintAmt > 0.0) {
      hr = hr + (hr * tintR - hr) * tintAmt;
      hg = hg + (hg * tintG - hg) * tintAmt;
      hb = hb + (hb * tintB - hb) * tintAmt;
    }
    const ir = r0 + hr * intensity * rgb * <f32>0.25;
    const ig = g0 + hg * intensity * rgb * <f32>0.25;
    const ib = b0 + hb * intensity * rgb * <f32>0.25;
    store<f32>(p + u, r0 + (ir - r0) * (<f32>1.0 - blend));
    store<f32>(p + u + 4, g0 + (ig - g0) * (<f32>1.0 - blend));
    store<f32>(p + u + 8, b0 + (ib - b0) * (<f32>1.0 - blend));
    store<f32>(p + u + 12, a0);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
