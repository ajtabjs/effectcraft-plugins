import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, lumaTo, max3, screen, overlay,
  blurChan, blurChannels
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-glow-edges","name":"S_GlowEdges","category":"Lighting","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_GlowEdges: glows extracted from the source's edges, with edge smoothness and threshold, per-channel widths and screen/mult/add/difference/overlay combine.","params":[
{"id":"glow_brightness","name":"Glow Brightness","type":"slider","default":2,"min":0,"max":20,"sliderMax":6,"decimals":2},
{"id":"color","name":"Color","type":"color","default":[1,1,1,1]},
{"id":"glow_width","name":"Glow Width","type":"slider","default":0.224,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"width_x","name":"Width X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"width_y","name":"Width Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"width_r","name":"Width Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"width_g","name":"Width Green","type":"slider","default":1.2,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"width_b","name":"Width Blue","type":"slider","default":1.4,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"edges_smooth","name":"Edges Smooth","type":"slider","default":0,"min":0,"max":2,"sliderMax":0.5,"decimals":3},
{"id":"edges_brightness","name":"Edges Brightness","type":"slider","default":1,"min":0,"max":8,"sliderMax":3,"decimals":2},
{"id":"edges_threshold","name":"Edges Threshold","type":"slider","default":0.5,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"show","name":"Show","type":"popup","options":["Result","Edges"],"default":0},
{"id":"combine","name":"Combine","type":"popup","options":["Mult","Add","Screen","Difference","Overlay"],"default":2},
{"id":"affect_alpha","name":"Affect Alpha","type":"slider","default":1,"min":0,"max":2,"sliderMax":1,"decimals":2},
{"id":"glow_from_alpha","name":"Glow From Alpha","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"glow_under_source","name":"Glow Under Source","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"light_background","name":"Light Background","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":2},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function comb(a: f32, b: f32, mode: i32): f32 {
  if (mode == 0) return a * b;
  if (mode == 1) return a + b;
  if (mode == 2) return screen(clamp01(a), clamp01(b));
  if (mode == 3) return Mathf.abs(a - b);
  return overlay(clamp01(a), clamp01(b));
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const luma = bufp(1, n);
  const blurred = bufp(2, n);
  const edges = bufp(3, n);
  const bright = bufp(4, n);
  const glow = bufp(5, n);
  const tmp = bufp(6, n);
  copyN(src, p, n);

  const glowBright = fp(params, 0);
  const cr = fp(params, 1), cg = fp(params, 2), cb = fp(params, 3);
  const glowWidth = fp(params, 4);
  const wx = fp(params, 5), wy = fp(params, 6);
  const wr = fp(params, 7), wg = fp(params, 8), wb = fp(params, 9);
  const edgesSmooth = fp(params, 10);
  const edgesBright = fp(params, 11);
  const edgesThr = fp(params, 12);
  const show = <i32>fp(params, 13);
  const combine = <i32>fp(params, 14);
  const affectAlpha = fp(params, 15);
  const fromAlpha = clamp01(fp(params, 16));
  const underSource = clamp01(fp(params, 17));
  const lightBg = clamp01(fp(params, 18));
  const sourceOpacity = clamp01(fp(params, 19));
  const bgBrightness = fp(params, 20);

  const maxdim = <f32>Mathf.max(<f32>w, <f32>h);
  const smoothPx = Mathf.max(<f32>1.0, edgesSmooth * maxdim * 0.5);

  lumaTo(src, luma, n);
  copyN(blurred, luma, n);
  blurChan(blurred, tmp, w, h, smoothPx, 0, 1);

  for (let o = 0; o < n * 4; o += 16) {
    const l = load<f32>(luma + <usize>o);
    const bl = load<f32>(blurred + <usize>o);
    let e: f32 = (l - bl) * 4.0 * edgesBright - edgesThr * 0.01;
    if (e < 0.0) e = 0.0;
    if (luma709(load<f32>(src + <usize>o) > 0.0 ? load<f32>(src + <usize>o) : 0.0,
                load<f32>(src + <usize>o + 4) > 0.0 ? load<f32>(src + <usize>o + 4) : 0.0,
                load<f32>(src + <usize>o + 8) > 0.0 ? load<f32>(src + <usize>o + 8) : 0.0) < 0.002) e = 0.0;
    store<f32>(edges + <usize>o, e);
    store<f32>(edges + <usize>o + 4, e);
    store<f32>(edges + <usize>o + 8, e);
    store<f32>(edges + <usize>o + 12, 1.0);
  }

  if (show == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01(load<f32>(edges + <usize>o)));
      store<f32>(p + <usize>o + 4, clamp01(load<f32>(edges + <usize>o + 4)));
      store<f32>(p + <usize>o + 8, clamp01(load<f32>(edges + <usize>o + 8)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  for (let o = 0; o < n * 4; o += 16) {
    const e = load<f32>(edges + <usize>o) * glowBright;
    const aa = load<f32>(src + <usize>o + 12);
    const white = fromAlpha;
    store<f32>(bright + <usize>o, (e * cr) * (1.0 - white) + e * white);
    store<f32>(bright + <usize>o + 4, (e * cg) * (1.0 - white) + e * white);
    store<f32>(bright + <usize>o + 8, (e * cb) * (1.0 - white) + e * white);
    store<f32>(bright + <usize>o + 12, e * (1.0 - white) + clamp01(aa) * white);
  }

  copyN(glow, bright, n);
  const base = glowWidth * maxdim;
  blurChannels(glow, tmp, w, h,
               Mathf.max(base * wx * wr, <f32>0.0),
               Mathf.max(base * wy * wg, <f32>0.0),
               Mathf.max(base * wx * wb, <f32>0.0),
               Mathf.max(base * wy * wg, <f32>0.0), 3);

  for (let o = 0; o < n * 4; o += 16) {
    const sr = load<f32>(src + <usize>o) * sourceOpacity;
    const sg = load<f32>(src + <usize>o + 4) * sourceOpacity;
    const sb = load<f32>(src + <usize>o + 8) * sourceOpacity;
    const sa = load<f32>(src + <usize>o + 12) * sourceOpacity;
    const gr = load<f32>(glow + <usize>o) * (1.0 + lightBg);
    const gg = load<f32>(glow + <usize>o + 4) * (1.0 + lightBg);
    const gb = load<f32>(glow + <usize>o + 8) * (1.0 + lightBg);

    let rr: f32, rg: f32, rb: f32;
    if (underSource > 0.0) {
      const br = comb(sr * bgBrightness, gr, combine);
      const bg = comb(sg * bgBrightness, gg, combine);
      const bb = comb(sb * bgBrightness, gb, combine);
      rr = sr + br * underSource;
      rg = sg + bg * underSource;
      rb = sb + bb * underSource;
    } else {
      rr = comb(sr * bgBrightness, gr, combine);
      rg = comb(sg * bgBrightness, gg, combine);
      rb = comb(sb * bgBrightness, gb, combine);
    }

    const ga = clamp01(max3(gr, gg, gb) * affectAlpha);
    const alpha = clamp01(sa + ga * (1.0 - sa));

    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, rg);
    store<f32>(p + <usize>o + 8, rb);
    store<f32>(p + <usize>o + 12, alpha);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
