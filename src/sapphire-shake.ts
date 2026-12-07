import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear, hash2, PI } from "./core";

// S_Shake moves the whole frame, so it is a resample rather than a per-pixel
// operation. The offset is the sum of three independent parts, which is how the
// original layers hand-held wobble, a periodic sway and an occasional snap:
//
//   random  - a hash of floor(time * freq), so the value is constant between
//             steps instead of sliding every frame
//   wave    - a sine at its own frequency and phase
//   twitch  - a sparse spark driven by a second hash, gated by Twitch Frequency
//
// Per-axis amplitudes are in pixels at amplitude 1, matching the AE defaults of
// 192 across and 96 down.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-shake","name":"S_Shake","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Shake: random, wave and twitch shake in X, Y, Z and tilt with per-axis amplitude and frequency, motion blur, wrap and crop.","params":[
{"id":"amplitude","name":"Amplitude","type":"slider","default":0.05,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"frequency","name":"Frequency","type":"slider","default":8,"min":0,"max":60,"sliderMax":20,"decimals":2},
{"id":"phase","name":"Phase","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"stillness","name":"Stillness","type":"slider","default":0.7,"min":0,"max":1,"decimals":3},
{"id":"twitch_frequency","name":"Twitch Frequency","type":"slider","default":2,"min":0,"max":30,"sliderMax":8,"decimals":2},
{"id":"drift","name":"Drift","type":"slider","default":0.3,"min":0,"max":1,"decimals":3},
{"id":"center_bias","name":"Center Bias","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"z_dist","name":"Z Dist","type":"slider","default":1,"min":0.1,"max":4,"sliderMax":2,"decimals":3},
{"id":"motion_blur","name":"Motion Blur","type":"checkbox","default":false},
{"id":"mo_blur_length","name":"Mo Blur Length","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"seed","name":"Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":3},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":0},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":0},
{"id":"x_rand_amp","name":"X Rand Amp","type":"slider","default":192,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"x_rand_freq","name":"X Rand Freq","type":"slider","default":1,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"x_wave_amp","name":"X Wave Amp","type":"slider","default":0,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"x_wave_freq","name":"X Wave Freq","type":"slider","default":0.5,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"x_phase","name":"X Phase","type":"angle","default":0},
{"id":"y_rand_amp","name":"Y Rand Amp","type":"slider","default":96,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"y_rand_freq","name":"Y Rand Freq","type":"slider","default":1,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"y_wave_amp","name":"Y Wave Amp","type":"slider","default":0,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"y_wave_freq","name":"Y Wave Freq","type":"slider","default":0.5,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"y_phase","name":"Y Phase","type":"angle","default":0},
{"id":"z_rand_amp","name":"Z Rand Amp","type":"slider","default":0,"min":0,"max":2,"sliderMax":1,"decimals":4},
{"id":"z_rand_freq","name":"Z Rand Freq","type":"slider","default":1,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"z_wave_amp","name":"Z Wave Amp","type":"slider","default":0,"min":0,"max":2,"sliderMax":1,"decimals":4},
{"id":"z_wave_freq","name":"Z Wave Freq","type":"slider","default":0.5,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"z_phase","name":"Z Phase","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"tilt_rand_amp","name":"Tilt Rand Amp","type":"slider","default":0,"min":-180,"max":180,"sliderMax":45,"decimals":2},
{"id":"tilt_rand_freq","name":"Tilt Rand Freq","type":"slider","default":1,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"tilt_wave_amp","name":"Tilt Wave Amp","type":"slider","default":0,"min":-180,"max":180,"sliderMax":45,"decimals":2},
{"id":"tilt_wave_freq","name":"Tilt Wave Freq","type":"slider","default":0.5,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"tilt_phase","name":"Tilt Phase","type":"angle","default":0},
{"id":"red_amplitude","name":"Red Amplitude","type":"slider","default":1,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"green_amplitude","name":"Green Amplitude","type":"slider","default":1,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"blue_amplitude","name":"Blue Amplitude","type":"slider","default":1,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"red_phase","name":"Red Phase","type":"angle","default":0},
{"id":"green_phase","name":"Green Phase","type":"angle","default":0},
{"id":"blue_phase","name":"Blue Phase","type":"angle","default":0},
{"id":"rgb_randomness","name":"RGB Randomness","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"rgb_frequency","name":"RGB Frequency","type":"slider","default":2,"min":0,"max":20,"sliderMax":5,"decimals":3},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1},
{"id":"crop_input","name":"Crop Input","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"crop_left","name":"Crop Left","type":"slider","default":0,"min":0,"max":2000,"sliderMax":400,"decimals":2},
{"id":"crop_right","name":"Crop Right","type":"slider","default":0,"min":0,"max":2000,"sliderMax":400,"decimals":2},
{"id":"crop_top","name":"Crop Top","type":"slider","default":0,"min":0,"max":2000,"sliderMax":400,"decimals":2},
{"id":"crop_bottom","name":"Crop Bottom","type":"slider","default":0,"min":0,"max":2000,"sliderMax":400,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

function randAt(t: f32, freq: f32, seed: f32, salt: f32): f32 {
  const step = Mathf.floor(t * Mathf.max(freq, <f32>0.0001));
  return hash2(step, seed + salt) * <f32>2.0 - <f32>1.0;
}

function waveAt(t: f32, freq: f32, phaseDeg: f32): f32 {
  const ph = phaseDeg * <f32>(PI / 180.0);
  return Mathf.sin(t * freq * <f32>6.2831853 + ph);
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const amp = fp(params, 0);
  const freq = fp(params, 1);
  const phase = fp(params, 2);
  const stillness = clamp01(fp(params, 3));
  const twitchFreq = fp(params, 4);
  const drift = clamp01(fp(params, 5));
  const centerBias = fp(params, 6);
  const zDist = Mathf.max(fp(params, 7), <f32>0.1);
  const moBlur = fp(params, 8) >= 0.5;
  const moLen = fp(params, 9);
  const seed = fp(params, 10);
  const wrapX = <i32>fp(params, 11);
  const wrapY = <i32>fp(params, 12);

  const xRandAmp = fp(params, 13), xRandFreq = fp(params, 14);
  const xWaveAmp = fp(params, 15), xWaveFreq = fp(params, 16), xPhase = fp(params, 17);
  const yRandAmp = fp(params, 18), yRandFreq = fp(params, 19);
  const yWaveAmp = fp(params, 20), yWaveFreq = fp(params, 21), yPhase = fp(params, 22);
  const zRandAmp = fp(params, 23), zRandFreq = fp(params, 24);
  const zWaveAmp = fp(params, 25), zWaveFreq = fp(params, 26), zPhase = fp(params, 27);
  const tRandAmp = fp(params, 28), tRandFreq = fp(params, 29);
  const tWaveAmp = fp(params, 30), tWaveFreq = fp(params, 31), tPhase = fp(params, 32);

  const aR = fp(params, 33), aG = fp(params, 34), aB = fp(params, 35);
  const pR = fp(params, 36) * <f32>(PI / 180.0);
  const pG = fp(params, 37) * <f32>(PI / 180.0);
  const pB = fp(params, 38) * <f32>(PI / 180.0);
  const rgbRand = clamp01(fp(params, 39));
  const rgbFreq = fp(params, 40);
  const cropInput = clamp01(fp(params, 41));
  const cropL = fp(params, 42), cropR = fp(params, 43);
  const cropT = fp(params, 44), cropB = fp(params, 45);

  const t: f32 = <f32>time + phase;
  const sd: f32 = seed;

  // Stillness damps the shake but leaves `1 - stillness` of it, which is why
  // 0.7 is the default rather than 0.
  const damp = <f32>1.0 - stillness;
  const scaleAmt = amp * damp;
  const driftMul = <f32>1.0 + drift * Mathf.sin(t * <f32>1.7 + sd);

  const xr = randAt(t, freq * xRandFreq, sd, <f32>1.0) * xRandAmp;
  const yr = randAt(t, freq * yRandFreq, sd, <f32>2.0) * yRandAmp;
  const zr = randAt(t, freq * zRandFreq, sd, <f32>3.0) * zRandAmp;
  const tr = randAt(t, freq * tRandFreq, sd, <f32>4.0) * tRandAmp;

  const xw = waveAt(t, xWaveFreq, xPhase) * xWaveAmp;
  const yw = waveAt(t, yWaveFreq, yPhase) * yWaveAmp;
  const zw = waveAt(t, zWaveFreq, zPhase) * zWaveAmp;
  const tw = waveAt(t, tWaveFreq, tPhase) * tWaveAmp;

  // Twitch: a sparse spike. The gate fires only when the hashed step crosses a
  // threshold, so most steps contribute nothing and the rare one is large.
  let twitchX: f32 = 0.0, twitchY: f32 = 0.0;
  if (twitchFreq > 0.0) {
    const step = Mathf.floor(t * twitchFreq);
    const g = hash2(step, sd + <f32>77.0);
    if (g > <f32>0.86) {
      const k = (g - <f32>0.86) * <f32>7.0;
      twitchX = (hash2(step, sd + <f32>91.0) * <f32>2.0 - <f32>1.0) * k * xRandAmp;
      twitchY = (hash2(step, sd + <f32>113.0) * <f32>2.0 - <f32>1.0) * k * yRandAmp;
    }
  }

  const bias = centerBias * <f32>0.5;
  let ox = (xr + xw + twitchX) * scaleAmt * driftMul + bias * <f32>w;
  let oy = (yr + yw + twitchY) * scaleAmt * driftMul + bias * <f32>h;
  // Z distance scales the image directly: 1 leaves it alone, larger pulls it
  // back. The random/wave Z terms ride on top of that.
  let zoom = (<f32>1.0 + (zr + zw) * scaleAmt) / zDist;
  zoom = Mathf.max(zoom, <f32>0.05);
  const tiltDeg = (tr + tw) * scaleAmt;
  const tiltRad = tiltDeg * <f32>(PI / 180.0);
  const ct = Mathf.cos(tiltRad), st = Mathf.sin(tiltRad);

  // Motion blur smears the offset across `moLen` sub-samples; without it the
  // frame is resampled once.
  const samples = moBlur ? <i32>Mathf.max(<f32>2.0, Mathf.min(<f32>16.0, moLen * <f32>6.0)) : 1;
  const invSamples: f32 = <f32>1.0 / <f32>samples;

  const cx: f32 = <f32>w * <f32>0.5;
  const cy: f32 = <f32>h * <f32>0.5;
  // core.sampleEdge: 0 transparent, 1 repeat, 2 mirror, 3 clamp. The popup is
  // No / Tile / Reflect, which is exactly 0 / 1 / 2.
  const xm = wrapX;
  const ym = wrapY;

  const rgbStep = rgbRand > 0.0 ? randAt(t, rgbFreq, sd, <f32>55.0) * rgbRand : <f32>0.0;

  for (let y = 0; y < h; y++) {
    const fy: f32 = <f32>y;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const fx: f32 = <f32>x;
      let rr: f32 = 0.0, gg: f32 = 0.0, bb: f32 = 0.0, aa: f32 = 0.0;

      for (let s = 0; s < samples; s++) {
        // One sample means "this frame's offset, once". With motion blur the
        // samples sweep the whole path from 0 to the offset, so the first and
        // last sub-frames are the two ends of the smear.
        const k = samples > 1 ? <f32>s / <f32>(samples - 1) : <f32>1.0;
        // Sample the source at the *opposite* offset: moving the image by +ox
        // means reading it from -ox.
        const px = fx - cx - ox * k;
        const py = fy - cy - oy * k;
        const rx = (px * ct + py * st) / zoom;
        const ry = (py * ct - px * st) / zoom;

        // Each channel is resampled on its own grid: the amplitude scales the
        // offset and the phase rotates it, so a red/green offset gives fringing
        // exactly where the original does.
        const pr = pR, pg = pG, pb = pB;
        const cr = Mathf.cos(pr), srr = Mathf.sin(pr);
        const cg = Mathf.cos(pg), sgg = Mathf.sin(pg);
        const cb = Mathf.cos(pb), sbb = Mathf.sin(pb);
        const sxr = (rx * cr + ry * srr) * aR + cx;
        const syr = (ry * cr - rx * srr) * aR + cy;
        const sxg = (rx * cg + ry * sgg) * aG + cx;
        const syg = (ry * cg - rx * sgg) * aG + cy;
        const sxb = (rx * cb + ry * sbb) * aB + cx;
        const syb = (ry * cb - rx * sbb) * aB + cy;

        const sr = sampleBilinear(src, w, h, sxr + rgbStep, syr, 0, xm);
        const sg = sampleBilinear(src, w, h, sxg + rgbStep, syg, 1, ym);
        const sb = sampleBilinear(src, w, h, sxb + rgbStep, syb, 2, xm);
        const sa = sampleBilinear(src, w, h, rx + cx, ry + cy, 3, xm);
        rr += sr * invSamples;
        gg += sg * invSamples;
        bb += sb * invSamples;
        aa += sa * invSamples;
      }

      if (cropInput > 0.0) {
        const inL = fx >= cropL && fx < <f32>w - cropR;
        const inT = fy >= cropT && fy < <f32>h - cropB;
        if (!inL || !inT) {
          rr = 0.0; gg = 0.0; bb = 0.0; aa = 0.0;
        }
      }

      store<f32>(p + o, rr);
      store<f32>(p + o + 4, gg);
      store<f32>(p + o + 8, bb);
      store<f32>(p + o + 12, aa);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
