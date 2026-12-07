import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, saturate, blurChannels, PI } from "./core";

// S_PsykoStripes: a sinusoidal band pattern laid over the image, with the
// bands running at an angle, each colour channel at its own frequency and
// phase, and the whole pattern optionally scaled by how bright the source is.
// At high magnitudes the bands read as hard-edged stripes; near zero they are a
// slow colour wash.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-psykostripes","name":"S_PsykoStripes","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_PsykoStripes: rotating sine bands with per-channel frequency and phase, source-driven scaling and phase animation.","params":[
{"id":"stripe_dir","name":"Stripe Dir","type":"angle","default":90},
{"id":"stripe_mag","name":"Stripe Mag","type":"slider","default":1.21,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"source_blur","name":"Source Blur","type":"slider","default":21.12,"min":0,"max":100,"sliderMax":50,"decimals":3},
{"id":"source_scale","name":"Source Scale","type":"slider","default":1,"min":0.05,"max":8,"sliderMax":4,"decimals":3},
{"id":"freq_colors","name":"Freq Colors","type":"slider","default":1,"min":0,"max":40,"sliderMax":20,"decimals":4},
{"id":"freq_red","name":"Freq Red","type":"slider","default":1,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"freq_green","name":"Freq Green","type":"slider","default":1.1,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"freq_blue","name":"Freq Blue","type":"slider","default":1.2,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"phase_start","name":"Phase Start","type":"slider","default":3.54,"min":-20,"max":20,"sliderMax":10,"decimals":3},
{"id":"phase_speed","name":"Phase Speed","type":"slider","default":0.5,"min":-8,"max":8,"sliderMax":4,"decimals":4},
{"id":"phase_red","name":"Phase Red","type":"slider","default":0,"min":-6.3,"max":6.3,"sliderMax":3.2,"decimals":3},
{"id":"phase_green","name":"Phase Green","type":"slider","default":0,"min":-6.3,"max":6.3,"sliderMax":3.2,"decimals":3},
{"id":"phase_blue","name":"Phase Blue","type":"slider","default":0,"min":-6.3,"max":6.3,"sliderMax":3.2,"decimals":3},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color","name":"Color","type":"color","default":[1,1,1,1]},
{"id":"offset","name":"Offset","type":"slider","default":0.27,"min":-1,"max":1,"decimals":4},
{"id":"saturation","name":"Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"scale_by_source","name":"Scale By Source","type":"checkbox","default":false},
{"id":"scale_by_src_amp","name":"Scale By Src Amp","type":"slider","default":1,"min":0,"max":2,"decimals":3},
{"id":"mix_with_source","name":"Mix With Source","type":"slider","default":0,"min":0,"max":1,"decimals":4},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":1}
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
  const soft = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);
  copyN(soft, src, n);

  const dir = fp(params, 0) * <f32>(PI / 180.0);
  const mag = fp(params, 1);
  const srcBlur = fp(params, 2) * (<f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF);
  const srcScale = Mathf.max(fp(params, 3), <f32>0.05);
  const fColors = fp(params, 4);
  const fR = fp(params, 5), fG = fp(params, 6), fB = fp(params, 7);
  const phase0 = fp(params, 8);
  const phaseSpeed = fp(params, 9);
  const phR = fp(params, 10), phG = fp(params, 11), phB = fp(params, 12);
  const bright = fp(params, 13);
  const cr = fp(params, 14), cg = fp(params, 15), cb = fp(params, 16);
  const offset = fp(params, 18);
  const sat = fp(params, 19);
  const scaleBySrc = fp(params, 20) >= 0.5;
  const srcAmp = fp(params, 21);
  const mixSrc = clamp01(fp(params, 22));
  const copyAlpha = <i32>fp(params, 23) == 1;

  const rad = Mathf.min(Mathf.max(srcBlur, <f32>0.0), <f32>80.0);
  if (rad >= <f32>0.3) blurChannels(soft, tmp, w, h, rad, rad, rad, rad, 2);

  const t: f32 = <f32>time;
  const phase = phase0 + phaseSpeed * t;
  const cs = <f32>Mathf.cos(dir), sn = <f32>Mathf.sin(dir);

  // One band cycle per `period` pixels across the frame, so the pattern's
  // density does not change with the layer size.
  const base = <f32>(w < h ? w : h);
  const period = Mathf.max(base * <f32>0.08 / srcScale, <f32>1.0);
  const k = <f32>(2.0 * PI) / period;
  // Freq Colors multiplies all three channel frequencies at once.
  const fMul = fColors;

  for (let y = 0; y < h; y++) {
    const fy = <f32>y;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const u: f32 = <f32>x * cs + fy * sn;

      let r: f32 = Mathf.sin(u * k * fR * fMul + phase + phR) * <f32>0.5 + <f32>0.5;
      let g: f32 = Mathf.sin(u * k * fG * fMul + phase + phG) * <f32>0.5 + <f32>0.5;
      let b: f32 = Mathf.sin(u * k * fB * fMul + phase + phB) * <f32>0.5 + <f32>0.5;

      // Offset lifts or drops the whole band set before the magnitude is
      // applied, which is what turns smooth bands into clipped stripes.
      r = clamp01((r + offset) * mag);
      g = clamp01((g + offset) * mag);
      b = clamp01((b + offset) * mag);

      // The bands take the effect colour's tint.
      const tr = r * cr, tg = g * cg, tb = b * cb;
      r = saturate(tr, tg, tb, sat, 0);
      g = saturate(tr, tg, tb, sat, 1);
      b = saturate(tr, tg, tb, sat, 2);

      if (scaleBySrc) {
        const sl = load<f32>(soft + o) * <f32>0.299
                 + load<f32>(soft + o + 4) * <f32>0.587
                 + load<f32>(soft + o + 8) * <f32>0.114;
        const m: f32 = <f32>1.0 - srcAmp + clamp01(sl) * srcAmp;
        r *= m; g *= m; b *= m;
      }

      r *= bright; g *= bright; b *= bright;

      if (mixSrc > 0.0) {
        r = r + (load<f32>(src + o) - r) * mixSrc;
        g = g + (load<f32>(src + o + 4) - g) * mixSrc;
        b = b + (load<f32>(src + o + 8) - b) * mixSrc;
      }

      store<f32>(p + o, r);
      store<f32>(p + o + 4, g);
      store<f32>(p + o + 8, b);
      store<f32>(p + o + 12, copyAlpha ? load<f32>(src + o + 12) : <f32>1.0);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
