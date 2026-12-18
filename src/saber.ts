// Independent Saber-inspired energy outline and glow effect for EffectCraft.
// Uses only the public EffectCraft WebAssembly ABI and this repository's core.
import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blur4, hash2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.saber","name":"Saber","category":"Stylize","version":"0.1.0","author":"EffectCraft community reimplementation","description":"Animated energy outline and luminous glow from a layer's alpha or luminance matte.","params":[
{"id":"source_mode","name":"Source","type":"popup","options":["Alpha Outline","Luminance Outline","Alpha + Luminance","Beam"],"default":0},
{"id":"beam_start","name":"Beam Start","type":"point","default":[0.25,0.5]},
{"id":"beam_end","name":"Beam End","type":"point","default":[0.75,0.5]},
{"id":"threshold","name":"Threshold","type":"slider","default":10,"min":0,"max":100},
{"id":"core_width","name":"Core Width / Beam Width","type":"slider","default":3,"min":0.2,"max":40},
{"id":"glow_radius","name":"Glow Radius","type":"slider","default":18,"min":0,"max":100,"sliderMax":60},
{"id":"glow_intensity","name":"Glow Intensity","type":"slider","default":3,"min":0,"max":12,"sliderMax":6},
{"id":"core_intensity","name":"Core Intensity","type":"slider","default":2.5,"min":0,"max":10},
{"id":"energy_color","name":"Energy Color","type":"color","default":[0.04,0.42,1,1]},
{"id":"core_color","name":"Core Color","type":"color","default":[0.75,0.92,1,1]},
{"id":"flicker","name":"Flicker","type":"slider","default":18,"min":0,"max":100},
{"id":"turbulence","name":"Turbulence","type":"slider","default":22,"min":0,"max":100},
{"id":"speed","name":"Animation Speed","type":"slider","default":1,"min":0,"max":8},
{"id":"composite","name":"Composite","type":"popup","options":["Add","Screen","Glow Only"],"default":1},
{"id":"mix","name":"Original Mix","type":"slider","default":0,"min":0,"max":100},
{"id":"clip_to_mask","name":"Clip Glow to Mask","type":"checkbox","default":0}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function maxf(a: f32, b: f32): f32 { return a > b ? a : b; }
@inline function minf(a: f32, b: f32): f32 { return a < b ? a : b; }

@inline function sampleMatte(src: usize, x: i32, y: i32, w: i32,
                             mode: i32, threshold: f32): f32 {
  const o = <usize>((y * w + x) * 16);
  let matte: f32;
  if (mode == 0) {
    matte = load<f32>(src + o + 12);
  } else {
    const r = maxf(0.0, load<f32>(src + o));
    const g = maxf(0.0, load<f32>(src + o + 4));
    const b = maxf(0.0, load<f32>(src + o + 8));
    const lum = clamp01(luma709(r, g, b));
    if (mode == 1) matte = lum;
    else matte = maxf(load<f32>(src + o + 12), lum);
  }
  return clamp01((matte - threshold) / maxf(0.001, 1.0 - threshold));
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width < 3 || height < 3) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const original = bufp(0, n);
  const edgeMask = bufp(1, n);
  const glow = bufp(2, n);
  const blurTmp = bufp(3, n);
  copyN(original, p, n);

  // Parameter offsets follow EffectCraft's flattened ABI: each colour is RGBA.
  const sourceMode = <i32>fp(params, 0);
  const beamX1 = fp(params, 1), beamY1 = fp(params, 2);
  const beamX2 = fp(params, 3), beamY2 = fp(params, 4);
  const threshold = clamp01(fp(params, 5) * 0.01);
  const coreWidth = maxf(0.2, fp(params, 6) * <f32>scale);
  const glowRadius = clampf(fp(params, 7) * <f32>scale, 0.0, 180.0 * <f32>scale);
  const glowIntensity = fp(params, 8);
  const coreIntensity = fp(params, 9);
  const energyR = fp(params, 10), energyG = fp(params, 11), energyB = fp(params, 12);
  const coreR = fp(params, 14), coreG = fp(params, 15), coreB = fp(params, 16);
  const flicker = clamp01(fp(params, 18) * 0.01);
  const turbulence = clamp01(fp(params, 19) * 0.01);
  const speed = fp(params, 20);
  const composite = <i32>fp(params, 21);
  const mixOriginal = clamp01(fp(params, 22) * 0.01);
  const clipToMask = fp(params, 23) > 0.5;
  const t = <f32>time * speed;

  // Extract the contour. Beam mode skips matte sampling entirely. Alpha mode
  // reads only alpha; luminance is calculated only for luminance-based modes.
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;
      const o = <usize>((y * w + x) * 16);
      let edge: f32;

      if (sourceMode == 3) {
        const vx = beamX2 - beamX1, vy = beamY2 - beamY1;
        const wx = <f32>x - beamX1, wy = <f32>y - beamY1;
        const vv = maxf(0.0001, vx * vx + vy * vy);
        const along = clampf((wx * vx + wy * vy) / vv, 0.0, 1.0);
        const dx = wx - along * vx, dy = wy - along * vy;
        const distance = Mathf.sqrt(dx * dx + dy * dy);
        edge = clamp01(1.0 - distance / maxf(0.5, coreWidth * 0.75));
      } else {
        const left = sampleMatte(original, xm, y, w, sourceMode, threshold);
        const right = sampleMatte(original, xp, y, w, sourceMode, threshold);
        const up = sampleMatte(original, x, ym, w, sourceMode, threshold);
        const down = sampleMatte(original, x, yp, w, sourceMode, threshold);
        const gx = right - left, gy = down - up;
        edge = clamp01(Mathf.sqrt(gx * gx + gy * gy) * coreWidth);
      }

      store<f32>(edgeMask + o, edge);
      store<f32>(edgeMask + o + 4, edge);
      store<f32>(edgeMask + o + 8, edge);
      store<f32>(edgeMask + o + 12, edge);
    }
  }

  // The glow is a blurred contour, not a blurred solid matte. This produces
  // the characteristic luminous rim around text and alpha-matted shapes.
  copyN(glow, edgeMask, n);
  if (glowRadius > 0.35) blur4(glow, blurTmp, w, h, glowRadius, glowRadius, 1);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const coreMask = load<f32>(edgeMask + o);
      const halo = maxf(0.0, load<f32>(glow + o));
      let flickerWave: f32 = 1.0;
      let noiseGain: f32 = 1.0;
      if (flicker > 0.001) {
        flickerWave = 1.0 - flicker * (0.5 + 0.5 * Mathf.sin(t * 9.0 + <f32>x * 0.11 + <f32>y * 0.07));
      }
      if (turbulence > 0.001) {
        const n1 = hash2(<f32>x * 0.071 + t * 2.7, <f32>y * 0.083 - t * 1.9);
        const n2 = hash2(<f32>x * 0.019 - t * 0.8, <f32>y * 0.023 + t * 1.3);
        noiseGain = 1.0 + turbulence * ((n1 - 0.5) * 0.8 + (n2 - 0.5) * 0.4);
      }
      let core = clamp01(coreMask * flickerWave * noiseGain);
      let glowAmount = maxf(0.0, halo * glowIntensity * flickerWave * noiseGain);

      const sr = load<f32>(original + o), sg = load<f32>(original + o + 4);
      const sb = load<f32>(original + o + 8), sa = load<f32>(original + o + 12);

      // The host supplies the layer after its mask/alpha has been applied.
      // When enabled, constrain generated energy to that resulting alpha.
      if (clipToMask) {
        core *= clamp01(sa);
        glowAmount *= clamp01(sa);
      }
      const er = glowAmount * energyR + core * coreIntensity * coreR;
      const eg = glowAmount * energyG + core * coreIntensity * coreG;
      const eb = glowAmount * energyB + core * coreIntensity * coreB;
      let rr: f32, rg: f32, rb: f32;
      if (composite == 2) { rr = er; rg = eg; rb = eb; }
      else if (composite == 0) { rr = sr + er; rg = sg + eg; rb = sb + eb; }
      else {
        rr = 1.0 - (1.0 - clamp01(sr)) * (1.0 - clamp01(er));
        rg = 1.0 - (1.0 - clamp01(sg)) * (1.0 - clamp01(eg));
        rb = 1.0 - (1.0 - clamp01(sb)) * (1.0 - clamp01(eb));
      }
      rr = rr + (sr - rr) * mixOriginal;
      rg = rg + (sg - rg) * mixOriginal;
      rb = rb + (sb - rb) * mixOriginal;
      store<f32>(p + o, maxf(0.0, rr));
      store<f32>(p + o + 4, maxf(0.0, rg));
      store<f32>(p + o + 8, maxf(0.0, rb));
      store<f32>(p + o + 12, clipToMask ? sa : clamp01(maxf(sa, maxf(core, glowAmount * 0.2))));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
