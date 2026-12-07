import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, screen, overlay, blur4
} from "./core";
import * as core from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-glow","name":"BCC Glow","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Glow: thresholded colour-cycling glow with aspect, compositing and original mix.","params":[
{"id":"glow_channels","name":"Glow Channels","type":"popup","options":["RGB","Red","Green","Blue","Alpha"],"default":0},
{"id":"threshold","name":"Glow Threshold","type":"slider","default":50,"min":0,"max":100},
{"id":"radius","name":"Glow Radius","type":"slider","default":15,"min":0,"max":400,"sliderMax":100},
{"id":"aspect","name":"Glow Aspect Ratio","type":"slider","default":0,"min":-1,"max":1},
{"id":"intensity","name":"Glow Intensity","type":"slider","default":1,"min":0,"max":10,"sliderMax":4},
{"id":"compositing","name":"Glow Compositing","type":"popup","options":["Add","Screen","Multiply","Overlay"],"default":1},
{"id":"color_loops","name":"Color Loops","type":"slider","default":1,"min":0,"max":10,"sliderMax":5},
{"id":"color_phase","name":"Color Phase","type":"angle","default":0},
{"id":"color_midpoint","name":"Color Midpoint","type":"slider","default":50,"min":0,"max":100},
{"id":"ab_bias","name":"A/B Bias","type":"slider","default":50,"min":0,"max":100},
{"id":"color_a","name":"Color A","type":"color","default":[0,0,0,1]},
{"id":"color_b","name":"Color B","type":"color","default":[1,1,1,1]},
{"id":"avoid_clipping","name":"Avoid Clipping","type":"checkbox","default":true},
{"id":"mix_original","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function tri(v: f32): f32 {
  let t = v - Mathf.floor(v);
  return t < 0.5 ? t * 2.0 : 2.0 - t * 2.0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const bright = bufp(1, n);
  const glow = bufp(2, n);
  const tmp = bufp(3, n);
  copyN(src, p, n);

  const channels = <i32>fp(params, 0);
  const threshold = clamp01(fp(params, 1) * 0.01);
  const radius = fp(params, 2) * <f32>scale;
  const aspect = fp(params, 3);
  const intensity = fp(params, 4);
  const compositing = <i32>fp(params, 5);
  const loops = fp(params, 6);
  const phase = fp(params, 7) / 360.0;
  const midpoint = clamp01(fp(params, 8) * 0.01);
  const abBias = clamp01(fp(params, 9) * 0.01);
  const ar = fp(params, 10), ag = fp(params, 11), ab = fp(params, 12);
  const br = fp(params, 14), bg = fp(params, 15), bb = fp(params, 16);
  const avoidClipping = fp(params, 18) >= 0.5;
  const mixOriginal = clamp01(fp(params, 19) * 0.01);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);
      let l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      if (channels == 1) l = r;
      else if (channels == 2) l = g;
      else if (channels == 3) l = b;
      else if (channels == 4) l = a;
      const k = l > threshold ? (l - threshold) / (l > 0.0 ? l : 1.0) : 0.0;
      store<f32>(bright + o, r * k);
      store<f32>(bright + o + 4, g * k);
      store<f32>(bright + o + 8, b * k);
      store<f32>(bright + o + 12, k);
    }
  }

  copyN(glow, bright, n);
  const sx = radius * (aspect < 0.0 ? 1.0 - aspect * 0.9 : 1.0);
  const sy = radius * (aspect > 0.0 ? 1.0 + aspect * 0.9 : 1.0);
  blur4(glow, tmp, w, h, sx, sy, 2);

  // Colour cycling across the frame: A and B alternate with the requested loops.
  const mid = midpoint * 2.0 - 1.0;
  const biasMix = abBias;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);
      const u = (<f32>x / <f32>w) * 0.65 + (<f32>y / <f32>h) * 0.35;
      let t = tri(u * loops + phase);
      t = clamp01(t + mid * 0.0);
      const m = clamp01(biasMix + (t - 0.5));
      const cr = ar + (br - ar) * m;
      const cg = ag + (bg - ag) * m;
      const cb = ab + (bb - ab) * m;
      const gr = load<f32>(glow + o) * intensity * cr;
      const gg = load<f32>(glow + o + 4) * intensity * cg;
      const gb = load<f32>(glow + o + 8) * intensity * cb;

      let rr: f32, rg: f32, rb: f32;
      if (compositing == 0) { rr = r + gr; rg = g + gg; rb = b + gb; }
      else if (compositing == 1) { rr = screen(clamp01(r), gr); rg = screen(clamp01(g), gg); rb = screen(clamp01(b), gb); }
      else if (compositing == 2) { rr = r * gr; rg = g * gg; rb = b * gb; }
      else { rr = overlay(clamp01(r), clamp01(gr)); rg = overlay(clamp01(g), clamp01(gg)); rb = overlay(clamp01(b), clamp01(gb)); }

      if (avoidClipping) {
        rr = clamp01(rr); rg = clamp01(rg); rb = clamp01(rb);
      }
      if (mixOriginal > 0.0) {
        rr = rr + (r - rr) * mixOriginal;
        rg = rg + (g - rg) * mixOriginal;
        rb = rb + (b - rb) * mixOriginal;
      }
      store<f32>(p + o, rr);
      store<f32>(p + o + 4, rg);
      store<f32>(p + o + 8, rb);
      store<f32>(p + o + 12, clamp01(a + Mathf.max(gr, Mathf.max(gg, gb)) * 0.25));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
