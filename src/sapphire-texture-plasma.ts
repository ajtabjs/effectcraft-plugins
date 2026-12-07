import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, fbm2, luma709, texCombine, blurChan } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-plasma","name":"S_TexturePlasma","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TexturePlasma: fractal noise layered into a plasma field with a glowing core, per-channel glow width and Sapphire's combine modes.","params":[
{"id":"noise_frequency","name":"Noise Frequency","type":"slider","default":1.75,"min":0.01,"max":100,"sliderMax":20,"decimals":3},
{"id":"noise_freq_rel_x","name":"Noise Freq Rel X","type":"slider","default":0.8,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"noise_octaves","name":"Noise Octaves","type":"slider","default":10,"min":1,"max":12,"decimals":0},
{"id":"noise_seed","name":"Noise Seed","type":"slider","default":0.12,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"add_grad_x","name":"Add Grad X","type":"slider","default":0.1,"min":-2,"max":2,"decimals":3},
{"id":"add_grad_y","name":"Add Grad Y","type":"slider","default":0,"min":-2,"max":2,"decimals":3},
{"id":"layers","name":"Layers","type":"slider","default":11.4,"min":1,"max":50,"sliderMax":20,"decimals":2},
{"id":"threshold","name":"Threshold","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.5,0.6667]},
{"id":"phase_start","name":"Phase Start","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"phase_speed","name":"Phase Speed","type":"slider","default":1,"min":-10,"max":10,"sliderMax":2,"decimals":3},
{"id":"brightness","name":"Brightness","type":"slider","default":2.24,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"color","name":"Color","type":"color","default":[1,1,1,1]},
{"id":"glow_brightness","name":"Glow Brightness","type":"slider","default":2.1,"min":0,"max":8,"sliderMax":4,"decimals":3},
{"id":"glow_color","name":"Glow Color","type":"color","default":[1,1,0,1]},
{"id":"glow_width","name":"Glow Width","type":"slider","default":90,"min":0,"max":1000,"sliderMax":200,"decimals":2},
{"id":"glow_width_red","name":"Glow Width Red","type":"slider","default":0.8,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"glow_width_grn","name":"Glow Width Grn","type":"slider","default":1.2,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"glow_width_blue","name":"Glow Width Blue","type":"slider","default":2,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":15,"min":0,"max":200,"sliderMax":50,"decimals":2}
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
  copyN(src, p, n);

  const freq = fp(params, 0);
  const relX = Mathf.max(fp(params, 1), <f32>0.0001);
  const oct = <i32>fp(params, 2);
  const seed = fp(params, 3);
  const gradX = fp(params, 4), gradY = fp(params, 5);
  const layers = fp(params, 6);
  const threshold = fp(params, 7);
  const cx = fp(params, 8), cy = fp(params, 9);
  const phaseStart = fp(params, 10);
  const phaseSpeed = fp(params, 11);
  const bright = fp(params, 12);
  const cr = fp(params, 13), cg = fp(params, 14), cb = fp(params, 15), ca = fp(params, 16);
  const glowBright = fp(params, 17);
  const gr = fp(params, 18), gg = fp(params, 19), gb = fp(params, 20), ga = fp(params, 21);
  const glowW = fp(params, 22);
  const gwR = fp(params, 23), gwG = fp(params, 24), gwB = fp(params, 25);
  const bgBright = fp(params, 26);
  const combine = <i32>fp(params, 27);
  const inOpacity = <i32>fp(params, 28);
  const outOpacity = <i32>fp(params, 29);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  const phase = phaseStart + phaseSpeed * t;
  const f = freq * relX;
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;
  const lay = layers < <f32>1.0 ? <f32>1.0 : layers;

  // The glow is built from the plasma field on two blurred copies, one per
  // width scale, then read back per channel with its own multiplier.
  const mask = bufp(1, n);
  const glowA = bufp(2, n);
  const glowB = bufp(3, n);
  const scratch = bufp(4, n);
  // Glow Width is in pixels; the buffer may be larger than the composition, so
  // follow the host's render scale.
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;
  const radiusA = Mathf.max(glowW * gwG * sc, <f32>1.0);
  const radiusB = Mathf.max(radiusA * math2, <f32>1.0);

  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y - cy) * invBase;
    for (let x = 0; x < w; x++) {
      const px: f32 = (<f32>x - cx) * invBase;
      let v = fbm2(px * f + phase, py * f - phase, oct, seed);
      // A fractal sum of value noise contracts toward its mean as octaves are
      // added: ten octaves only spans about 0.2..0.8. Stretching that back to a
      // usable range keeps the layered contours separated, and the 0.45 ceiling
      // leaves headroom for the default Brightness of 2.24, which is calibrated
      // against Sapphire's own field and would otherwise clip the frame to white.
      const stretch: f32 = <f32>1.0 + <f32>oct * <f32>0.1;
      v = clamp01((v - <f32>0.5) * stretch + <f32>0.5) * <f32>0.45;
      // Layers quantise the field so the plasma reads as stacked sheets.
      const q = v * lay;
      v = (Mathf.floor(q) + smoothing(q - Mathf.floor(q), threshold)) / lay;
      v += gradX * px + gradY * py;
      const o = <usize>((y * w + x) * 16);
      store<f32>(mask + o, v);
    }
  }
  copyN(glowA, mask, n);
  copyN(glowB, mask, n);
  blurChan(glowA, scratch, w, h, radiusA, 0, 4);
  blurChan(glowB, scratch, w, h, radiusB, 0, 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const v = clamp01(load<f32>(mask + o));
      // Two glows blended by channel width: red takes the sharp one, blue the
      // wide one, so the halo grades from tight to broad across the spectrum.
      const gA = clamp01(load<f32>(glowA + o));
      const gB = clamp01(load<f32>(glowB + o));
      const kR = clamp01(gwR * <f32>0.5);
      const kG = clamp01(gwG * <f32>0.5);
      const kB = clamp01(gwB * <f32>0.5);
      const hR = gA + (gB - gA) * kR;
      const hG = gA + (gB - gA) * kG;
      const hB = gA + (gB - gA) * kB;

      let tr = cr * v * bright + gr * hR * glowBright;
      let tg = cg * v * bright + gg * hG * glowBright;
      let tb = cb * v * bright + gb * hB * glowBright;
      // The glow contributes colour only; the alpha comes from Color0. Taking
      // the minimum of the two alphas made the whole frame transparent whenever
      // a preset left the glow colour's alpha near zero.
      const ta = ca;

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
      texCombine(p, src, o, tr, tg, tb, ta, sr, sg, sb, sa, bgBright, combine);
      if (copyAlpha) store<f32>(p + o + 12, sa);
      else if (opaque && combine == 0) store<f32>(p + o + 12, 1.0);
    }
  }
  return 0;
}

const math2: f32 = 2.6;

// A soft step: at threshold 0 it is a hard floor, at 1 it is a smooth ramp.
@inline function smoothing(f: f32, thr: f32): f32 {
  const k: f32 = thr < <f32>0.001 ? <f32>0.001 : thr;
  const t: f32 = f / k;
  return t >= 1.0 ? 1.0 : (t * t * (<f32>3.0 - <f32>2.0 * t));
}

ec_set_manifest(MANIFEST);
