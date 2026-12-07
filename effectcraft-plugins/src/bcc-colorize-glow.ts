import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, fill, clamp01, luma709, max3, screen, overlay, blur4
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-colorize-glow","name":"BCC Colorize Glow","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Colorize Glow: edge-and-luma glow colorized through a five-stop gradient.","params":[
{"id":"edge_intensity","name":"Edge Intensity","type":"slider","default":40,"min":0,"max":200,"sliderMax":100},
{"id":"smooth_details","name":"Smooth Details","type":"slider","default":1.5,"min":0,"max":20,"sliderMax":10},
{"id":"edge_bloom","name":"Edge Bloom","type":"slider","default":1.5,"min":0,"max":20,"sliderMax":10},
{"id":"cartoon_threshold","name":"Cartoon Threshold","type":"slider","default":127,"min":0,"max":255},
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":5,"min":0,"max":100,"sliderMax":40},
{"id":"spread","name":"Spread","type":"slider","default":50,"min":0,"max":100},
{"id":"blur_quality","name":"Blur Quality","type":"popup","options":["Low","Medium","High","Ultra"],"default":2},
{"id":"threshold","name":"Threshold","type":"slider","default":6,"min":0,"max":100},
{"id":"overdrive_amount","name":"Overdrive Amount","type":"slider","default":50,"min":0,"max":200,"sliderMax":100},
{"id":"overdrive_soften","name":"Overdrive Soften","type":"slider","default":50,"min":0,"max":100},
{"id":"softness","name":"Softness","type":"slider","default":6,"min":0,"max":100},
{"id":"intensity","name":"Intensity","type":"slider","default":100,"min":0,"max":400,"sliderMax":200},
{"id":"glow_offset","name":"Glow Offset","type":"slider","default":0,"min":-100,"max":100},
{"id":"c2_on","name":"Color 2 On","type":"checkbox","default":true},
{"id":"c3_on","name":"Color 3 On","type":"checkbox","default":true},
{"id":"c4_on","name":"Color 4 On","type":"checkbox","default":true},
{"id":"c5_on","name":"Color 5 On","type":"checkbox","default":true},
{"id":"color1","name":"Color 1","type":"color","default":[0.271,0.09,0.063,1]},
{"id":"color2","name":"Color 2","type":"color","default":[0.392,0.114,0.114,1]},
{"id":"color3","name":"Color 3","type":"color","default":[0.522,0.133,0,1]},
{"id":"color4","name":"Color 4","type":"color","default":[1,0.667,0,1]},
{"id":"color5","name":"Color 5","type":"color","default":[0.992,0.773,0.341,1]},
{"id":"black_point","name":"Black Point","type":"slider","default":0,"min":0,"max":100},
{"id":"white_point","name":"White Point","type":"slider","default":100,"min":0,"max":200,"sliderMax":150},
{"id":"squeeze","name":"Squeeze","type":"slider","default":0,"min":-100,"max":100},
{"id":"loop_mode","name":"Loop Mode","type":"popup","options":["Repeat","Ping-Pong","Clamp"],"default":0},
{"id":"loop_count","name":"Loop Count","type":"slider","default":1,"min":0.1,"max":10,"sliderMax":5},
{"id":"gradient_offset","name":"Gradient Offset","type":"slider","default":0,"min":-100,"max":100},
{"id":"hue","name":"Hue","type":"angle","default":0},
{"id":"saturation","name":"Saturation","type":"slider","default":0,"min":-2,"max":4,"sliderMax":2},
{"id":"lightness","name":"Lightness","type":"slider","default":0,"min":-1,"max":1},
{"id":"opaque_glow","name":"Opaque Glow","type":"checkbox","default":false},
{"id":"glow_opacity","name":"Glow Opacity","type":"slider","default":100,"min":0,"max":100},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Add","Screen","Multiply","Overlay","Color"],"default":4},
{"id":"apply_mix","name":"Apply Mix","type":"slider","default":100,"min":0,"max":100},
{"id":"mix_original","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function tri01(v: f32): f32 {
  let t = v - Mathf.floor(v);
  return t < 0.5 ? t * 2.0 : 2.0 - t * 2.0;
}

@inline function grad(ptr: usize, base: i32, t: f32, c: i32): f32 {
  let x = clamp01(t) * 4.0;
  const i = <i32>Mathf.floor(x);
  const f = x - <f32>i;
  const a = <f32>load<f64>(ptr + <usize>((base + i * 4 + c) * 8));
  const b = <f32>load<f64>(ptr + <usize>((base + (i < 4 ? i + 1 : 4) * 4 + c) * 8));
  return a + (b - a) * f;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const blurA = bufp(1, n);
  const edge = bufp(2, n);
  const glow = bufp(3, n);
  const tmp = bufp(4, n);
  copyN(src, p, n);

  const edgeIntensity = fp(params, 0) * 0.01;
  const smooth = fp(params, 1) * <f32>scale;
  const bloom = fp(params, 2) * <f32>scale;
  const blurAmount = fp(params, 4) * <f32>scale;
  const spread = fp(params, 5) * 0.01;
  const quality = <i32>fp(params, 6) + 1;
  const threshold = clamp01(fp(params, 7) * 0.01);
  const overdrive = fp(params, 8) * 0.01;
  const softness = fp(params, 10) * 0.01;
  const intensity = fp(params, 11) * 0.01;
  const glowOffset = fp(params, 12) * 0.01;
  const blackPoint = clamp01(fp(params, 37) * 0.01);
  const whitePoint = Mathf.max(fp(params, 38) * 0.01, <f32>0.001);
  const squeeze = fp(params, 39) * 0.01;
  const loopMode = <i32>fp(params, 40);
  const loopCount = Mathf.max(fp(params, 41), <f32>0.01);
  const gradOffset = fp(params, 42) * 0.01;
  const hue = fp(params, 43) * <f32>(3.141592653589793 / 180.0);
  const saturation = fp(params, 44);
  const lightness = fp(params, 45);
  const opaqueGlow = fp(params, 46) >= 0.5;
  const glowOpacity = clamp01(fp(params, 47) * 0.01);
  const applyMode = <i32>fp(params, 48);
  const applyMix = clamp01(fp(params, 49) * 0.01);
  const mixOriginal = clamp01(fp(params, 50) * 0.01);

  // Cartoon-ish edge map: difference between the source and a small blur.
  copyN(blurA, src, n);
  blur4(blurA, tmp, w, h, 1.5, 1.5, 1);
  for (let o = 0; o < n * 4; o += 16) {
    const er = Mathf.abs(load<f32>(src + <usize>o) - load<f32>(blurA + <usize>o)) * edgeIntensity;
    const eg = Mathf.abs(load<f32>(src + <usize>o + 4) - load<f32>(blurA + <usize>o + 4)) * edgeIntensity;
    const eb = Mathf.abs(load<f32>(src + <usize>o + 8) - load<f32>(blurA + <usize>o + 8)) * edgeIntensity;
    store<f32>(edge + <usize>o, er);
    store<f32>(edge + <usize>o + 4, eg);
    store<f32>(edge + <usize>o + 8, eb);
    store<f32>(edge + <usize>o + 12, 1.0);
  }
  if (smooth > 0.5) blur4(edge, tmp, w, h, smooth, smooth, 1);

  // Glow source combines the edge map and the thresholded source.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      const k = l > threshold ? (l - threshold) / (l > 0.0 ? l : 1.0) : 0.0;
      store<f32>(glow + o, (r * k + load<f32>(edge + o)) * intensity);
      store<f32>(glow + o + 4, (g * k + load<f32>(edge + o + 4)) * intensity);
      store<f32>(glow + o + 8, (b * k + load<f32>(edge + o + 8)) * intensity);
      store<f32>(glow + o + 12, k);
    }
  }

  const sx = blurAmount * (squeeze < 0.0 ? 1.0 - squeeze : 1.0);
  const sy = blurAmount * (squeeze > 0.0 ? 1.0 + squeeze : 1.0);
  for (let q = 0; q < quality; q++) blur4(glow, tmp, w, h, sx, sy, 1);
  if (bloom > 0.5) {
    copyN(blurA, glow, n);
    blur4(blurA, tmp, w, h, bloom, bloom, 2);
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(glow + <usize>o, load<f32>(glow + <usize>o) + load<f32>(blurA + <usize>o) * 0.5);
      store<f32>(glow + <usize>o + 4, load<f32>(glow + <usize>o + 4) + load<f32>(blurA + <usize>o + 4) * 0.5);
      store<f32>(glow + <usize>o + 8, load<f32>(glow + <usize>o + 8) + load<f32>(blurA + <usize>o + 8) * 0.5);
    }
  }

  // Soften the glow edge and overdrive the bright cores.
  if (softness > 0.0) {
    const k: f32 = 1.0 + overdrive;
    for (let o = 0; o < n * 4; o += 16) {
      let rr = load<f32>(glow + <usize>o);
      let gg = load<f32>(glow + <usize>o + 4);
      let bb = load<f32>(glow + <usize>o + 8);
      rr = rr * k; gg = gg * k; bb = bb * k;
      if (softness > 0.0) {
        const l = luma709(rr, gg, bb);
        const m = l * softness;
        rr = rr + (m - rr) * softness;
        gg = gg + (m - gg) * softness;
        bb = bb + (m - bb) * softness;
      }
      store<f32>(glow + <usize>o, rr);
      store<f32>(glow + <usize>o + 4, gg);
      store<f32>(glow + <usize>o + 8, bb);
    }
  }

  // Colorize through the five-stop gradient, then hue/saturation/lightness.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const rr = load<f32>(glow + o);
      const gg = load<f32>(glow + o + 4);
      const bb = load<f32>(glow + o + 8);
      const l = luma709(rr, gg, bb);
      const nv = clamp01((l - blackPoint) / (whitePoint - blackPoint));
      let t = nv * loopCount + gradOffset + glowOffset;
      if (loopMode == 0) t = t - Mathf.floor(t);
      else if (loopMode == 1) t = tri01(t);
      else t = clamp01(t);
      let cr = grad(params, 17, t, 0);
      let cg = grad(params, 17, t, 1);
      let cb = grad(params, 17, t, 2);
      const c2 = fp(params, 13) >= 0.5, c3 = fp(params, 14) >= 0.5;
      const c4 = fp(params, 15) >= 0.5, c5 = fp(params, 16) >= 0.5;
      if (!c2 && t > 0.25) { cr = grad(params, 17, 0.25, 0); cg = grad(params, 17, 0.25, 1); cb = grad(params, 17, 0.25, 2); }
      if (!c3 && t > 0.5) { cr = grad(params, 17, 0.5, 0); cg = grad(params, 17, 0.5, 1); cb = grad(params, 17, 0.5, 2); }
      if (!c4 && t > 0.75) { cr = grad(params, 17, 0.75, 0); cg = grad(params, 17, 0.75, 1); cb = grad(params, 17, 0.75, 2); }
      if (!c5 && t > 0.99) { cr = grad(params, 17, 1.0, 0); cg = grad(params, 17, 1.0, 1); cb = grad(params, 17, 1.0, 2); }

      // Hue rotation around the luma axis.
      if (hue != 0.0) {
        const ch = Mathf.cos(hue), sh = Mathf.sin(hue);
        const nr: f32 = (0.299 + 0.701 * ch + 0.168 * sh) * cr + (0.587 - 0.587 * ch + 0.330 * sh) * cg + (0.114 - 0.114 * ch - 0.497 * sh) * cb;
        const ng: f32 = (0.299 - 0.299 * ch - 0.328 * sh) * cr + (0.587 + 0.413 * ch + 0.035 * sh) * cg + (0.114 - 0.114 * ch + 0.292 * sh) * cb;
        const nb: f32 = (0.299 - 0.300 * ch + 1.250 * sh) * cr + (0.587 - 0.588 * ch - 1.050 * sh) * cg + (0.114 + 0.886 * ch - 0.203 * sh) * cb;
        cr = nr; cg = ng; cb = nb;
      }
      if (saturation != 0.0) {
        const lm = luma709(cr, cg, cb);
        cr = lm + (cr - lm) * (1.0 + saturation);
        cg = lm + (cg - lm) * (1.0 + saturation);
        cb = lm + (cb - lm) * (1.0 + saturation);
      }
      cr = cr + lightness; cg = cg + lightness; cb = cb + lightness;
      const outr = cr * l * glowOpacity + rr * (1.0 - glowOpacity);
      const outg = cg * l * glowOpacity + gg * (1.0 - glowOpacity);
      const outb = cb * l * glowOpacity + bb * (1.0 - glowOpacity);
      store<f32>(glow + o, outr);
      store<f32>(glow + o + 4, outg);
      store<f32>(glow + o + 8, outb);
    }
  }

  for (let o = 0; o < n * 4; o += 16) {
    const sr = load<f32>(src + <usize>o);
    const sg = load<f32>(src + <usize>o + 4);
    const sb = load<f32>(src + <usize>o + 8);
    const sa = load<f32>(src + <usize>o + 12);
    const gr = load<f32>(glow + <usize>o);
    const gg = load<f32>(glow + <usize>o + 4);
    const gb = load<f32>(glow + <usize>o + 8);
    const l = luma709(sr, sg, sb);
    let rr: f32, rg: f32, rb: f32;
    if (applyMode == 0) { rr = sr + gr; rg = sg + gg; rb = sb + gb; }
    else if (applyMode == 1) { rr = screen(clamp01(sr), gr); rg = screen(clamp01(sg), gg); rb = screen(clamp01(sb), gb); }
    else if (applyMode == 2) { rr = sr * gr; rg = sg * gg; rb = sb * gb; }
    else if (applyMode == 3) { rr = overlay(clamp01(sr), clamp01(gr)); rg = overlay(clamp01(sg), clamp01(gg)); rb = overlay(clamp01(sb), clamp01(gb)); }
    else { rr = gr * l; rg = gg * l; rb = gb * l; }
    rr = sr + (rr - sr) * applyMix;
    rg = sg + (rg - sg) * applyMix;
    rb = sb + (rb - sb) * applyMix;
    if (mixOriginal > 0.0) {
      rr = rr + (sr - rr) * mixOriginal;
      rg = rg + (sg - rg) * mixOriginal;
      rb = rb + (sb - rb) * mixOriginal;
    }
    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, rg);
    store<f32>(p + <usize>o + 8, rb);
    store<f32>(p + <usize>o + 12, opaqueGlow ? 1.0 : sa);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
