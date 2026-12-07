import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, luma709, max3, screen, overlay,
  blurChannels, hash2
} from "./core";
import * as core from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-glow","name":"Sapphire Glow","category":"Lighting","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Glow: thresholded multi-width RGB glow with screen/add/overlay composition, atmosphere and alpha handling.","params":[
{"id":"brightness","name":"Brightness","type":"slider","default":2,"min":0,"max":20,"sliderMax":6},
{"id":"color","name":"Color","type":"color","default":[1,1,1,1]},
{"id":"threshold","name":"Threshold","type":"slider","default":0.5,"min":0,"max":4,"sliderMax":1.5},
{"id":"threshold_add_color","name":"Threshold Add Color","type":"color","default":[0,0,0,1]},
{"id":"glow_width","name":"Glow Width","type":"slider","default":0.4,"min":0,"max":2,"sliderMax":1},
{"id":"width_x","name":"Width X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_y","name":"Width Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_r","name":"Width Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"width_g","name":"Width Green","type":"slider","default":1.2,"min":0,"max":4,"sliderMax":2},
{"id":"width_b","name":"Width Blue","type":"slider","default":1.4,"min":0,"max":4,"sliderMax":2},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"show","name":"Show","type":"popup","options":["Result","Threshold"],"default":0},
{"id":"combine","name":"Combine","type":"popup","options":["Screen","Add","Mult","Difference","Overlay"],"default":0},
{"id":"edge","name":"Edge Mode","type":"popup","options":["Transparent","Reflect","Repeat","Clamp to Edge"],"default":1},
{"id":"affect_alpha","name":"Affect Alpha","type":"slider","default":1,"min":0,"max":2,"sliderMax":1},
{"id":"from_alpha","name":"Glow From Alpha","type":"slider","default":0,"min":0,"max":1},
{"id":"under_source","name":"Glow Under Source","type":"slider","default":0,"min":0,"max":1},
{"id":"light_bg","name":"Light Background","type":"slider","default":0,"min":0,"max":1},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"atmo_amp","name":"Atmosphere Amp","type":"slider","default":0,"min":0,"max":4,"sliderMax":2},
{"id":"atmo_freq","name":"Atmosphere Freq","type":"slider","default":1,"min":0.1,"max":20,"sliderMax":10},
{"id":"atmo_detail","name":"Atmosphere Detail","type":"slider","default":0.6,"min":0,"max":1},
{"id":"atmo_seed","name":"Atmosphere Seed","type":"slider","default":0.123,"min":0,"max":100,"sliderMax":10},
{"id":"atmo_speed","name":"Atmosphere Speed","type":"slider","default":1,"min":-10,"max":10,"sliderMax":5}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function edgeModeFrom(v: i32): i32 {
  if (v == 0) return 0;
  if (v == 1) return 2;
  if (v == 2) return 1;
  return 3;
}

@inline function comb(a: f32, b: f32, mode: i32): f32 {
  if (mode == 0) return screen(clamp01(a), clamp01(b));
  if (mode == 1) return a + b;
  if (mode == 2) return a * b;
  if (mode == 3) return Mathf.abs(a - b);
  return overlay(clamp01(a), clamp01(b));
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

  const brightness = fp(params, 0);
  const cr = fp(params, 1), cg = fp(params, 2), cb = fp(params, 3);
  const threshold = Mathf.max(fp(params, 5), <f32>0.0);
  const tar = fp(params, 6), tag = fp(params, 7), tab = fp(params, 8);
  const glowWidth = fp(params, 10) * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;  const wx = fp(params, 11), wy = fp(params, 12);
  const wr = fp(params, 13), wg = fp(params, 14), wb = fp(params, 15);
  const show = <i32>fp(params, 17);
  const combine = <i32>fp(params, 18);
  const edge = edgeModeFrom(<i32>fp(params, 19));
  const affectAlpha = fp(params, 20);
  const fromAlpha = clamp01(fp(params, 21));
  const underSource = clamp01(fp(params, 22));
  const lightBg = clamp01(fp(params, 23));
  const sourceOpacity = clamp01(fp(params, 24));
  const bgBrightness = fp(params, 25);
  const atmoAmp = fp(params, 26);
  const atmoFreq = fp(params, 27);
  const atmoDetail = clamp01(fp(params, 28));
  const atmoSeed = fp(params, 29);
  const atmoSpeed = fp(params, 30);

  // Threshold pass. The glow keeps the source's colour, scaled by how far
  // above the threshold it is, and blended toward white for the alpha mode.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const r = load<f32>(src + o);
      const g = load<f32>(src + o + 4);
      const b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);
      const l = luma709(r > 0.0 ? r : 0.0, g > 0.0 ? g : 0.0, b > 0.0 ? b : 0.0);
      const addT = tar * r + tag * g + tab * b;
      const t = threshold + addT * 0.5;
      const lum = l > t ? (l - t) / (l > 0.0 ? l : 1.0) : 0.0;
      const k = lum + (clamp01(a) - lum) * fromAlpha;
      const whiteMix = fromAlpha;
      const rr = r * (1.0 - whiteMix) + whiteMix;
      const gg = g * (1.0 - whiteMix) + whiteMix;
      const bb = b * (1.0 - whiteMix) + whiteMix;
      store<f32>(bright + o, rr * k * brightness * cr);
      store<f32>(bright + o + 4, gg * k * brightness * cg);
      store<f32>(bright + o + 8, bb * k * brightness * cb);
      store<f32>(bright + o + 12, k);
    }
  }

  if (show == 1) {
    for (let o = 0; o < n * 4; o += 16) {
      store<f32>(p + <usize>o, clamp01(load<f32>(bright + <usize>o)));
      store<f32>(p + <usize>o + 4, clamp01(load<f32>(bright + <usize>o + 4)));
      store<f32>(p + <usize>o + 8, clamp01(load<f32>(bright + <usize>o + 8)));
      store<f32>(p + <usize>o + 12, 1.0);
    }
    return 0;
  }

  copyN(glow, bright, n);
  blurChannels(glow, tmp, w, h,
               Mathf.max(glowWidth * wx * wr, <f32>0.0),
               Mathf.max(glowWidth * wy * wg, <f32>0.0),
               Mathf.max(glowWidth * wx * wb, <f32>0.0),
               Mathf.max(glowWidth * wy * wg, <f32>0.0), 3);

  // Atmosphere: multiplicative dust noise.
  if (atmoAmp > 0.0) {
    const t = <f32>time * atmoSpeed;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const fx = <f32>x * atmoFreq * 0.0125 + atmoSeed;
        const fy = <f32>y * atmoFreq * 0.0125 + atmoSeed * 0.37 + t;
        const n0 = hash2(fx, fy);
        const n1 = hash2(fx * 2.13 + 7.0, fy * 2.13 + 3.0);
        const dust = n0 + (n1 - n0) * atmoDetail;
        const m: f32 = 1.0 + (dust - 0.5) * atmoAmp * 1.6;
        const k: f32 = m < 0.0 ? 0.0 : m;
        store<f32>(glow + o, load<f32>(glow + o) * k);
        store<f32>(glow + o + 4, load<f32>(glow + o + 4) * k);
        store<f32>(glow + o + 8, load<f32>(glow + o + 8) * k);
      }
    }
  }

  // Combine against the source acting as its own background.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o) * sourceOpacity;
      const sg = load<f32>(src + o + 4) * sourceOpacity;
      const sb = load<f32>(src + o + 8) * sourceOpacity;
      const sa = load<f32>(src + o + 12) * sourceOpacity;
      let gr = load<f32>(glow + o) * (1.0 + lightBg * 0.75);
      let gg = load<f32>(glow + o + 4) * (1.0 + lightBg * 0.75);
      let gb = load<f32>(glow + o + 8) * (1.0 + lightBg * 0.75);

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

      const ga = max3(gr, gg, gb) * affectAlpha;
      const alpha = clamp01(sa + ga * (1.0 - sa));

      store<f32>(p + o, rr);
      store<f32>(p + o + 4, rg);
      store<f32>(p + o + 8, rb);
      store<f32>(p + o + 12, alpha);
    }
  }

  return 0;
}

ec_set_manifest(MANIFEST);
