import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clampf, hash2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-flicker","name":"S_Flicker","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Flicker: random and wave luminance flicker with separate red, green and blue phase, per-channel amplitude and a seed.","params":[
{"id":"amplitude","name":"Amplitude","type":"slider","default":0.08,"min":-1,"max":1,"sliderMax":0.5,"decimals":4},
{"id":"rand_luma_amp","name":"Rand Luma Amp","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"rand_color_amp","name":"Rand Color Amp","type":"slider","default":0.12,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"rand_freq","name":"Rand Freq","type":"slider","default":8,"min":0,"max":120,"sliderMax":30,"decimals":2},
{"id":"wave","name":"Wave","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"wave_amp","name":"Wave Amp","type":"slider","default":0,"min":-2,"max":2,"sliderMax":1,"decimals":4},
{"id":"wave_freq","name":"Wave Freq","type":"slider","default":5,"min":0,"max":120,"sliderMax":30,"decimals":2},
{"id":"wave_r_phase","name":"Wave R Phase","type":"angle","default":0},
{"id":"wave_g_phase","name":"Wave G Phase","type":"angle","default":0},
{"id":"wave_b_phase","name":"Wave B Phase","type":"angle","default":0},
{"id":"red_amp","name":"Red Amp","type":"slider","default":1,"min":-2,"max":2,"sliderMax":1,"decimals":3},
{"id":"green_amp","name":"Green Amp","type":"slider","default":1,"min":-2,"max":2,"sliderMax":1,"decimals":3},
{"id":"blue_amp","name":"Blue Amp","type":"slider","default":1,"min":-2,"max":2,"sliderMax":1,"decimals":3},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"seed","name":"Seed","type":"slider","default":0.12299,"min":0,"max":1000,"sliderMax":100,"decimals":4}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Flicker is a per-frame gain, so it never touches the pixel layout: the frame
// is scaled in place and no scratch buffers are needed. Random noise is a hash
// of the frame index so a re-render of the same time gives the same value.
export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const n = width * height * 4;
  const p = <usize>pixels;

  const amplitude = fp(params, 0);
  const randLuma = fp(params, 1);
  const randColor = fp(params, 2);
  const randFreq = Mathf.max(fp(params, 3), <f32>0.0);
  const wave = clampf(fp(params, 4), <f32>0.0, <f32>1.0);
  const waveAmp = fp(params, 5);
  const waveFreq = Mathf.max(fp(params, 6), <f32>0.0);
  const phR = fp(params, 7) * <f32>(3.141592653589793 / 180.0);
  const phG = fp(params, 8) * <f32>(3.141592653589793 / 180.0);
  const phB = fp(params, 9) * <f32>(3.141592653589793 / 180.0);
  const ampR = fp(params, 10), ampG = fp(params, 11), ampB = fp(params, 12);
  const brightness = fp(params, 13);
  const seed = fp(params, 14);

  const t: f32 = <f32>time;
  const rs = seed + <f32>0.5;

  // One random value per frame step of Rand Freq, plus a slow colour drift.
  const step = Mathf.floor(t * randFreq);
  const rl = hash2(step, rs) * <f32>2.0 - <f32>1.0;
  const rcR = hash2(step, rs + <f32>11.0) * <f32>2.0 - <f32>1.0;
  const rcG = hash2(step, rs + <f32>23.0) * <f32>2.0 - <f32>1.0;
  const rcB = hash2(step, rs + <f32>37.0) * <f32>2.0 - <f32>1.0;

  const gainL = <f32>1.0 + amplitude * randLuma * rl;
  let gR = gainL + amplitude * randColor * rcR;
  let gG = gainL + amplitude * randColor * rcG;
  let gB = gainL + amplitude * randColor * rcB;

  if (wave != 0.0) {
    const w = Mathf.sin(t * waveFreq * <f32>6.2831853) * waveAmp * wave;
    gR += w * Mathf.cos(phR);
    gG += w * Mathf.cos(phG);
    gB += w * Mathf.cos(phB);
  }

  gR = Mathf.max(gR * ampR * brightness, <f32>0.0);
  gG = Mathf.max(gG * ampG * brightness, <f32>0.0);
  gB = Mathf.max(gB * ampB * brightness, <f32>0.0);

  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    store<f32>(p + u, load<f32>(p + u) * gR);
    store<f32>(p + u + 4, load<f32>(p + u + 4) * gG);
    store<f32>(p + u + 8, load<f32>(p + u + 8) * gB);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
