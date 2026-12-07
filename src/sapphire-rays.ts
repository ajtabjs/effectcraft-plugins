import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, fbm2, blur4, downsampleK, upsample2
} from "./core";

// Named float offsets, resolved by tools/paramindex.py.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-rays","name":"S_Rays","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Rays: light or dark rays radiating from a centre point, with per-channel reach, threshold, shimmer and atmosphere.","params":[
{"id":"background","name":"Background","type":"checkbox","default":true},
{"id":"effect","name":"Effect","type":"popup","options":["Light Rays","Dark Rays"],"default":0},
{"id":"center_xy","name":"Center XY","type":"point","default":[0.5,0.3819]},
{"id":"rays_length","name":"Rays Length","type":"slider","default":0.67,"min":0,"max":3,"sliderMax":1.5,"decimals":4},
{"id":"length_red","name":"Length Red","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"length_green","name":"Length Green","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"length_blue","name":"Length Blue","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"reverse_rays","name":"Reverse Rays","type":"checkbox","default":false},
{"id":"rays_brightness","name":"Rays Brightness","type":"slider","default":0.6,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"rays_darkness","name":"Rays Darkness","type":"slider","default":3,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"blur_rays","name":"Blur Rays","type":"slider","default":0.1,"min":0,"max":20,"sliderMax":6,"decimals":3},
{"id":"blur_rays_rel_x","name":"Blur Rays Rel X","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"blur_rays_rel_y","name":"Blur Rays Rel Y","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"rays_color","name":"Rays Color","type":"color","default":[1,1,1,1]},
{"id":"bias_outer_bright","name":"Bias Outer Bright","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"rays_res","name":"Rays Res","type":"popup","options":["Full","Half","Quarter"],"default":1},
{"id":"threshold","name":"Threshold","type":"slider","default":0.4,"min":0,"max":1,"decimals":3},
{"id":"shimmer","name":"Shimmer","type":"checkbox","default":false},
{"id":"shimmer_amp","name":"Shimmer Amp","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"shimmer_freq","name":"Shimmer Freq","type":"slider","default":40,"min":0,"max":400,"sliderMax":100,"decimals":2},
{"id":"shimmer_seed","name":"Shimmer Seed","type":"slider","default":0.123,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"shimmer_shift_x","name":"Shimmer Shift X","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"shimmer_shift_y","name":"Shimmer Shift Y","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"shimmer_speed_x","name":"Shimmer Speed X","type":"slider","default":0,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"shimmer_speed_y","name":"Shimmer Speed Y","type":"slider","default":0,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"atmosphere","name":"Atmosphere","type":"checkbox","default":false},
{"id":"atmosphere_amp","name":"Atmosphere Amp","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"atmosphere_freq","name":"Atmosphere Freq","type":"slider","default":1,"min":0.01,"max":20,"sliderMax":6,"decimals":3},
{"id":"atmosphere_detail","name":"Atmosphere Detail","type":"slider","default":0.6,"min":0,"max":1,"decimals":3},
{"id":"atmosphere_speed","name":"Atmosphere Speed","type":"slider","default":1,"min":-8,"max":8,"sliderMax":4,"decimals":3},
{"id":"affect_alpha","name":"Affect Alpha","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"rays_from_alpha","name":"Rays From Alpha","type":"checkbox","default":false},
{"id":"rays_under_source","name":"Rays Under Source","type":"checkbox","default":false},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"use_source_chroma","name":"Use Source Chroma","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"show_center","name":"Show Center","type":"checkbox","default":false}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// March from a pixel toward the centre in `steps` equal fractions of the way,
// averaging the seed field. Marching *toward* the centre is what makes the
// streak converge on the highlight instead of smearing away from it.
// March from a pixel toward the centre, taking the brightest sample along the
// way. An average would dim the streak by the fraction of the walk that lands
// on a highlight; a max keeps the streak at the highlight's own brightness,
// which is what light rays look like.
// Gather toward the centre along the line from this pixel, stopping at the
// centre or at `reach` pixels, whichever comes first. Taking the brightest
// sample rather than an average is what keeps a streak at the brightness of
// the highlight that cast it.
@inline function march(seedF: usize, ww: i32, hh: i32, cx: f32, cy: f32,
                       x: i32, y: i32, reach: f32, steps: i32, ch: usize): f32 {
  if (reach <= <f32>0.0) return 0.0;
  const dx: f32 = <f32>x - cx, dy: f32 = <f32>y - cy;
  const dist = Mathf.sqrt(dx * dx + dy * dy);
  if (dist < <f32>0.001) {
    return load<f32>(seedF + <usize>((y * ww + x) * 16) + ch);
  }
  // How far along the way to the centre this ray gets, in 0..1.
  const fMax: f32 = Mathf.min(<f32>1.0, reach / dist);
  const inv: f32 = <f32>1.0 / <f32>steps;
  let best: f32 = 0.0;
  for (let s = 0; s < steps; s++) {
    const f: f32 = <f32>s * inv * fMax;
    let sx = <i32>(cx + dx * (<f32>1.0 - f));
    let sy = <i32>(cy + dy * (<f32>1.0 - f));
    if (sx < 0) sx = 0; else if (sx >= ww) sx = ww - 1;
    if (sy < 0) sy = 0; else if (sy >= hh) sy = hh - 1;
    const v = load<f32>(seedF + <usize>((sy * ww + sx) * 16) + ch);
    if (v > best) best = v;
  }
  return best;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const background = fp(params, 0) >= 0.5;
  const darkRays = <i32>fp(params, 1) == 1;
  // Points arrive in pixels: the host scales the stored 0..1 value by the
  // frame size before the plug-in sees it.
  const cx = fp(params, 2);
  const cy = fp(params, 2 + 1);
  const raysLen = fp(params, 4) * <f32>1.6;
  const reverse = fp(params, 8) >= 0.5;
  const raysBright = fp(params, 9);
  const raysDark = fp(params, 10);
  const blurRays = fp(params, 11);
  const blurRelX = Mathf.max(fp(params, 12), <f32>0.01);
  const blurRelY = Mathf.max(fp(params, 13), <f32>0.01);
  const rcR = fp(params, 14), rcG = fp(params, 14 + 1),
        rcB = fp(params, 14 + 2);
  const biasOuter = clamp01(fp(params, 18));
  const raysRes = <i32>fp(params, 19);
  const threshold = clamp01(fp(params, 20));
  const shimmer = fp(params, 21) >= 0.5;
  const shAmp = fp(params, 22);
  const shFreq = fp(params, 23);
  const shSeed = fp(params, 24);
  const shShiftX = fp(params, 25);
  const shShiftY = fp(params, 26);
  const shSpeedX = fp(params, 27);
  const shSpeedY = fp(params, 28);
  const atmo = fp(params, 29) >= 0.5;
  const atmoAmp = fp(params, 30);
  const atmoFreq = fp(params, 31);
  const atmoDetail = clamp01(fp(params, 32));
  const atmoSpeed = fp(params, 33);
  const affectAlpha = clamp01(fp(params, 34));
  const fromAlpha = fp(params, 35) >= 0.5;
  const underSource = fp(params, 36) >= 0.5;
  const sourceOpacity = clamp01(fp(params, 37));
  const bgBright = fp(params, 38);
  const srcChroma = clamp01(fp(params, 39));
  const opacity = <i32>fp(params, 40);

  const t = <f32>time;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  // Build the ray field at a bounded resolution. A full-resolution accumulation
  // at the host's 4096x4096 cap would exhaust the heap, so scale down until the
  // working grid fits, blur and upsample once at the end.
  let k: i32 = raysRes == 0 ? 1 : (raysRes == 1 ? 2 : 4);
  while ((w / k) * (h / k) > 900000) k *= 2;
  const ww = w / k, hh = h / k, nn = ww * hh * 4;
  const seedF = bufp(1, nn);
  const scratch = bufp(2, nn);
  const smallSrc = bufp(3, nn);
  const raysLow = bufp(4, nn);
  // The upsampled ray field is full resolution, so it needs its own slot.
  const raysFull = bufp(5, n);
  downsampleK(src, smallSrc, w, h, k);

  // Threshold: only the bright (or opaque) parts of the source cast rays.
  const thrK: f32 = Mathf.max(<f32>1.0 - threshold, <f32>0.001);
  for (let i = 0; i < ww * hh; i++) {
    const o = <usize>(i * 16);
    const r = load<f32>(smallSrc + o), g = load<f32>(smallSrc + o + 4),
          b = load<f32>(smallSrc + o + 8), a = load<f32>(smallSrc + o + 12);
    const v: f32 = fromAlpha ? a : luma709(r, g, b);
    if (v <= threshold) {
      store<f32>(seedF + o, 0.0); store<f32>(seedF + o + 4, 0.0);
      store<f32>(seedF + o + 8, 0.0); store<f32>(seedF + o + 12, 0.0);
      continue;
    }
    const q: f32 = (v - threshold) / thrK;
    store<f32>(seedF + o, r * q);
    store<f32>(seedF + o + 4, g * q);
    store<f32>(seedF + o + 8, b * q);
    store<f32>(seedF + o + 12, a * q);
  }

  const cxL: f32 = cx / <f32>k, cyL: f32 = cy / <f32>k;
  const baseLow: f32 = Mathf.max(<f32>ww, <f32>hh);
  const steps: i32 = <i32>Mathf.round(clampf(raysLen * <f32>24.0, <f32>4.0, <f32>48.0));
  // Reverse Rays walks away from the centre instead of toward it, which a
  // negative reach does for free in the march loop.
  const revK: f32 = reverse ? <f32>-1.0 : <f32>1.0;
  const reach: f32 = raysLen * baseLow * <f32>0.5;
  const rr: f32 = reach * clamp01(fp(params, 5)) * revK;
  const rg: f32 = reach * clamp01(fp(params, 6)) * revK;
  const rb: f32 = reach * clamp01(fp(params, 7)) * revK;
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      const o = <usize>((y * ww + x) * 16);
      store<f32>(raysLow + o, march(seedF, ww, hh, cxL, cyL, x, y, rr, steps, 0));
      store<f32>(raysLow + o + 4, march(seedF, ww, hh, cxL, cyL, x, y, rg, steps, 4));
      store<f32>(raysLow + o + 8, march(seedF, ww, hh, cxL, cyL, x, y, rb, steps, 8));
      store<f32>(raysLow + o + 12, march(seedF, ww, hh, cxL, cyL, x, y, rg, steps, 12));
    }
  }

  // Rel X and Rel Y are separate radii, so this is the two-axis blur rather
  // than the single-radius one.
  const rad = blurRays * sc / <f32>k;
  if (rad >= <f32>0.35) {
    blur4(raysLow, scratch, ww, hh, rad * blurRelX, rad * blurRelY, 2);
  }

  upsample2(raysLow, ww, hh, raysFull, w, h, false);

  const shimmerOn = shimmer && Mathf.abs(shAmp) > <f32>0.0001;
  const atmoOn = atmo && Mathf.abs(atmoAmp) > <f32>0.0001;
  const shOffX = shShiftX + shSpeedX * t;
  const shOffY = shShiftY + shSpeedY * t;
  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;

  for (let y = 0; y < h; y++) {
    const dyn = <f32>y * invBase * <f32>2.0 - <f32>1.0;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);

      let r = load<f32>(raysFull + o), g = load<f32>(raysFull + o + 4),
          b = load<f32>(raysFull + o + 8);

      // Bias Outer Bright fades the rays toward the frame edge.
      let gain: f32 = <f32>1.0;
      if (biasOuter > <f32>0.0) {
        const dxn = <f32>x * invBase * <f32>2.0 - <f32>1.0;
        const d2 = (dxn * dxn + dyn * dyn) * <f32>0.5;
        gain = <f32>1.0 - biasOuter * clamp01(d2);
      }
      if (shimmerOn) {
        const n = fbm2(<f32>x * invBase * shFreq + shOffX,
                       <f32>y * invBase * shFreq + shOffY, 3, shSeed) - <f32>0.5;
        gain *= <f32>1.0 + n * shAmp;
      }
      if (atmoOn) {
        const n = fbm2(<f32>x * invBase * atmoFreq + t * atmoSpeed,
                       <f32>y * invBase * atmoFreq - t * atmoSpeed,
                       4, shSeed + <f32>11.0);
        gain *= <f32>1.0 + (n - <f32>0.5) * atmoAmp * (<f32>1.0 + atmoDetail);
      }
      // Use Source Chroma pulls the ray colour toward the pixel's own hue.
      const lr = luma709(r, g, b);
      r = rcR * (r + (lr - r) * srcChroma) * gain;
      g = rcG * (g + (lr - g) * srcChroma) * gain;
      b = rcB * (b + (lr - b) * srcChroma) * gain;

      const bgR = background ? sr * bgBright : sr;
      const bgG = background ? sg * bgBright : sg;
      const bgB = background ? sb * bgBright : sb;

      let outR: f32, outG: f32, outB: f32;
      if (darkRays) {
        // Dark rays subtract: the accumulation darkens the source.
        const lum = clamp01((r + g + b) * <f32>0.3333) * raysDark;
        outR = bgR * (<f32>1.0 - clamp01(lum));
        outG = bgG * (<f32>1.0 - clamp01(lum));
        outB = bgB * (<f32>1.0 - clamp01(lum));
      } else {
        outR = bgR * sourceOpacity + r * raysBright;
        outG = bgG * sourceOpacity + g * raysBright;
        outB = bgB * sourceOpacity + b * raysBright;
        if (underSource) {
          const kS: f32 = clamp01(sourceOpacity);
          outR = outR * (<f32>1.0 - kS) + clamp01(sr * bgBright) * kS;
          outG = outG * (<f32>1.0 - kS) + clamp01(sg * bgBright) * kS;
          outB = outB * (<f32>1.0 - kS) + clamp01(sb * bgBright) * kS;
        }
      }

      let outA: f32;
      if (opaqueAll) outA = <f32>1.0;
      else if (asPremult) outA = sa;
      else outA = Mathf.max(sa, clamp01((r + g + b) * <f32>0.3333) * affectAlpha);
      const aMul: f32 = asPremult ? sa : <f32>1.0;
      store<f32>(p + o, Mathf.max(outR * aMul, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max(outG * aMul, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max(outB * aMul, <f32>0.0));
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
