import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, hash2, sampleBilinear, blurChannels,
  screen, overlay, PI
} from "./core";

// Twitch fires discrete events rather than continuous motion. Each sub-effect
// (blur, colour, light, scale, slide, time) has its own event period and its
// own seed, so they drift in and out of sync exactly the way the original does
// when you stagger the "Twitches [sec]" fields.
//
// One event occupies `P = twitches / rate` seconds. Inside that window the
// envelope rises over `Ease In`, holds, then falls over `Ease Out`; the pulse
// value itself is a hash of the event index, so a given frame always twitches
// the same way and scrubbing does not reshuffle the timeline.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.twitch","name":"Twitch","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Twitch: random per-event glitch with separate blur, colour, light, scale, slide and time twitches. Each has its own interval and seed.","params":[
{"id":"amount","name":"Amount","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"speed","name":"speed","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"ease_in","name":"Ease In","type":"slider","default":1,"min":0,"max":10,"sliderMax":4,"decimals":2},
{"id":"ease_out","name":"Ease Out","type":"slider","default":1,"min":0,"max":10,"sliderMax":4,"decimals":2},
{"id":"seed","name":"Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},
{"id":"border","name":"Border","type":"popup","options":["Mirror","Tile","Ignore","Expand"],"default":0},
{"id":"show_twitch_only","name":"Show Twitch Only","type":"checkbox","default":false},

{"id":"blur_twitches","name":"Blur Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"blur_tint","name":"Blur Tint","type":"color","default":[1,1,1,1]},
{"id":"blur_opacity","name":"Blur Opacity","type":"slider","default":100,"min":0,"max":100,"decimals":1},
{"id":"blur_transfer_mode","name":"Blur Transfer Mode","type":"popup","options":["None","Normal","Screen","Add","Multiply","Overlay"],"default":1},
{"id":"blur_boost","name":"Blur Boost","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"blur_holdout","name":"Blur Holdout","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"blur_holdout_sharpness","name":"Blur Holdout Sharpness","type":"slider","default":1,"min":0.1,"max":10,"sliderMax":4,"decimals":2},
{"id":"blur_aspect","name":"Blur Aspect","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"use_lens_blur","name":"Use Lens Blur","type":"checkbox","default":false},
{"id":"unique_blur_seed","name":"Unique Blur Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},

{"id":"color_twitches","name":"Color Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"color_amount","name":"Color Amount","type":"slider","default":50,"min":0,"max":600,"sliderMax":300,"decimals":1},
{"id":"colorize","name":"Colorize","type":"color","default":[1,1,1,1]},
{"id":"color_randomize","name":"Color Randomize","type":"slider","default":0,"min":0,"max":100,"decimals":1},
{"id":"unique_color_seed","name":"Unique Color Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},

{"id":"light_twitches","name":"Light Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"light_amount","name":"Light Amount","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"light_behaviour","name":"Light Behaviour","type":"popup","options":["Brighter","Darker","Both"],"default":0},
{"id":"unique_light_seed","name":"Unique Light Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},

{"id":"scale_twitches","name":"Scale Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"scale_amount","name":"Scale Amount","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"scale_origin","name":"Scale Origin","type":"point","default":[0.5,0.5]},
{"id":"scale_origin_randomize","name":"Scale Origin Randomize","type":"slider","default":0,"min":0,"max":100,"decimals":1},
{"id":"scale_motion_blur","name":"Scale Motion Blur","type":"slider","default":0,"min":0,"max":100,"decimals":1},
{"id":"unique_scale_seed","name":"Unique Scale Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},

{"id":"slide_twitches","name":"Slide Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"slide_amount","name":"Slide Amount","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"slide_direction","name":"Slide Direction","type":"angle","default":0},
{"id":"slide_spread","name":"Slide Spread","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"slide_rgb_split","name":"Slide RGB Split","type":"slider","default":0,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"slide_motion_blur","name":"Slide Motion Blur","type":"slider","default":100,"min":0,"max":100,"decimals":1},
{"id":"unique_slide_seed","name":"Unique Slide Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2},

{"id":"time_twitches","name":"Time Twitches [sec]","type":"slider","default":1,"min":0.01,"max":60,"sliderMax":8,"decimals":3},
{"id":"time_amount","name":"Time Amount","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":1},
{"id":"time_direction","name":"Time Direction","type":"popup","options":["Both","Forward Only","Backward Only"],"default":0},
{"id":"unique_time_seed","name":"Unique Time Seed","type":"slider","default":0,"min":0,"max":1000,"sliderMax":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 2; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Envelope for one event stream: 0 before the event, 1 at its peak, and a
// smooth attack/release across the period. `pulse` is the per-event random
// value in -1..1.
@inline function envelope(t: f32, period: f32, easeIn: f32, easeOut: f32): f32 {
  const p = Mathf.max(period, <f32>0.001);
  const ph = t / p;
  const n = Mathf.floor(ph);
  const u = ph - n;
  const a = clampf(easeIn / p, <f32>0.0, <f32>0.5);
  const r = clampf(easeOut / p, <f32>0.0, <f32>0.5);
  let v: f32 = 1.0;
  if (a > 0.0 && u < a) v = u / a;
  else if (r > 0.0 && u > <f32>1.0 - r) v = (<f32>1.0 - u) / r;
  return clamp01(v);
}

@inline function pulseAt(t: f32, period: f32, seed: f32, salt: f32): f32 {
  const p = Mathf.max(period, <f32>0.001);
  const n = Mathf.floor(t / p);
  return hash2(n, seed + salt) * <f32>2.0 - <f32>1.0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  return run(pixels, width, height, params, time, 0, 0, 0);
}

export function ec_render2(pixels: i32, width: i32, height: i32,
                           params: i32, nparams: i32,
                           time: f64, scaleF: f64,
                           prev: i32, prevTime: f64,
                           next: i32, nextTime: f64,
                           flags: i32): i32 {
  return run(pixels, width, height, params, time, prev, next, flags);
}

function run(pixels: i32, width: i32, height: i32, params: i32,
             time: f64, prev: i32, next: i32, flags: i32): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const amount = fp(params, 0) * <f32>0.01;
  const speed = fp(params, 1) * <f32>0.02;      // 50 -> 1.0x
  const easeIn = Mathf.max(fp(params, 2), <f32>0.0);
  const easeOut = Mathf.max(fp(params, 3), <f32>0.0);
  const seed = fp(params, 4);
  const border = <i32>fp(params, 5);
  const showOnly = fp(params, 6) >= 0.5;

  const rate = Mathf.max(speed, <f32>0.01);
  const t: f32 = <f32>time;

  // Colour params occupy four floats (RGBA), points two, so the offsets below
  // are the manifest's cumulative layout rather than parameter ordinals.
  // ---- blur  (7)
  const blurPer = Mathf.max(fp(params, 7), <f32>0.01) / rate;
  const blurAmt = fp(params, 8) * <f32>0.01;
  const tintR = fp(params, 9), tintG = fp(params, 10), tintB = fp(params, 11);
  const blurOpacity = clamp01(fp(params, 13) * <f32>0.01);
  const blurMode = <i32>fp(params, 14);
  const blurBoost = fp(params, 15) * <f32>0.01;
  const holdout = clamp01(fp(params, 16));
  const holdSharp = Mathf.max(fp(params, 17), <f32>0.1);
  const blurAspect = clampf(fp(params, 18), <f32>-1.0, <f32>1.0);
  const lensBlur = fp(params, 19) >= 0.5;
  const blurSeed = seed + fp(params, 20);

  // ---- colour  (21)
  const colPer = Mathf.max(fp(params, 21), <f32>0.01) / rate;
  const colAmt = fp(params, 22) * <f32>0.01;
  const colR = fp(params, 23), colG = fp(params, 24), colB = fp(params, 25);
  const colRand = clamp01(fp(params, 27) * <f32>0.01);
  const colSeed = seed + fp(params, 28);

  // ---- light  (29)
  const litPer = Mathf.max(fp(params, 29), <f32>0.01) / rate;
  const litAmt = fp(params, 30) * <f32>0.01;
  const litBeh = <i32>fp(params, 31);
  const litSeed = seed + fp(params, 32);

  // ---- scale  (33)
  const sclPer = Mathf.max(fp(params, 33), <f32>0.01) / rate;
  const sclAmt = fp(params, 34) * <f32>0.01;
  const sclOx = fp(params, 35), sclOy = fp(params, 36);
  const sclRand = clamp01(fp(params, 37) * <f32>0.01);
  const sclMoBlur = clamp01(fp(params, 38) * <f32>0.01);
  const sclSeed = seed + fp(params, 39);

  // ---- slide  (40)
  const sldPer = Mathf.max(fp(params, 40), <f32>0.01) / rate;
  const sldAmt = fp(params, 41);
  const sldDir = fp(params, 42) * <f32>(PI / 180.0);
  const sldSpread = Mathf.max(fp(params, 43), <f32>0.0);
  const sldSplit = fp(params, 44);
  const sldMoBlur = clamp01(fp(params, 45) * <f32>0.01);
  const sldSeed = seed + fp(params, 46);

  // ---- time  (47)
  const timPer = Mathf.max(fp(params, 47), <f32>0.01) / rate;
  const timAmt = fp(params, 48) * <f32>0.01;
  const timDir = <i32>fp(params, 49);
  const timSeed = seed + fp(params, 50);

  // ---- envelopes and pulses
  const eBlur = envelope(t, blurPer, easeIn, easeOut) * Mathf.abs(pulseAt(t, blurPer, blurSeed, <f32>1.0)) * blurAmt * amount;
  const eCol = envelope(t, colPer, easeIn, easeOut) * Mathf.abs(pulseAt(t, colPer, colSeed, <f32>2.0)) * colAmt * amount;
  const eLit = envelope(t, litPer, easeIn, easeOut) * pulseAt(t, litPer, litSeed, <f32>3.0) * litAmt * amount;
  const eScl = envelope(t, sclPer, easeIn, easeOut) * pulseAt(t, sclPer, sclSeed, <f32>4.0) * sclAmt * amount;
  const eSld = envelope(t, sldPer, easeIn, easeOut) * pulseAt(t, sldPer, sldSeed, <f32>5.0) * (sldAmt * <f32>0.01) * amount;
  const eTim = envelope(t, timPer, easeIn, easeOut) * pulseAt(t, timPer, timSeed, <f32>6.0) * timAmt * amount;

  // ---- light factor. "Both" alternates polarity per event, which is why the
  // popup has three entries rather than a signed amount alone.
  let litFactor: f32 = 1.0;
  if (eLit != 0.0) {
    let dir: f32 = 1.0;
    if (litBeh == 1) dir = -1.0;
    else if (litBeh == 2) dir = eLit < 0.0 ? -1.0 : 1.0;
    litFactor = <f32>1.0 + eLit * dir * <f32>0.5;
    litFactor = Mathf.max(litFactor, <f32>0.0);
  }

  // ---- scale / slide geometry. Slide is measured in percent of the short
  // side, so `Slide Amount` 100 shifts a full frame width at full pulse.
  const sox = (sclOx + (sclRand != 0.0 ? pulseAt(t, sclPer, sclSeed, <f32>40.0) * sclRand * <f32>0.5 : <f32>0.0)) * <f32>w;
  const soy = (sclOy + (sclRand != 0.0 ? pulseAt(t, sclPer, sclSeed, <f32>41.0) * sclRand * <f32>0.5 : <f32>0.0)) * <f32>h;
  const zoom = Mathf.max(<f32>1.0 + eScl, <f32>0.05);
  const shortSide: f32 = <f32>(w < h ? w : h);
  const sldDist = eSld * sldSpread * shortSide;
  const sdx = Mathf.cos(sldDir) * sldDist;
  const sdy = Mathf.sin(sldDir) * sldDist;
  const splitPx = eSld * sldSplit * shortSide * <f32>0.01;

  // ---- blur buffer. The radius is expressed against the short side of the
  // frame so a glitch looks the same at 640x360 as at 4K: `Blur Amount` 100 is
  // a quarter of the short side at full pulse.
  let blurDone = false;
  let blurBuf: usize = 0;
  if (eBlur > <f32>0.0005 && blurAmt != 0.0) {
    blurBuf = bufp(1, n);
    const tmp = bufp(2, n);
    copyN(blurBuf, src, n);
    const short: f32 = <f32>(w < h ? w : h);
    const base = blurAmt * Mathf.abs(eBlur) * blurBoost * short * <f32>0.25 + <f32>0.5;
    let sx = base * (<f32>1.0 + blurAspect);
    let sy = base * (<f32>1.0 - blurAspect);
    // Lens blur widens the kernel and splits the channels, which is what gives
    // the chromatic edge the checkbox is named for.
    if (lensBlur) { sx *= <f32>1.35; sy *= <f32>1.35; }
    blurChannels(blurBuf, tmp, w, h, sx, sy, sx, sy, lensBlur ? 3 : 2);
    // Blur Tint multiplies the blurred copy, not the composite: a warm tint
    // gives warm blur while the sharp frame keeps its own colour.
    if (tintR != <f32>1.0 || tintG != <f32>1.0 || tintB != <f32>1.0) {
      for (let o = 0; o < n * 4; o += 16) {
        const u = <usize>o;
        store<f32>(blurBuf + u, load<f32>(blurBuf + u) * tintR);
        store<f32>(blurBuf + u + 4, load<f32>(blurBuf + u + 4) * tintG);
        store<f32>(blurBuf + u + 8, load<f32>(blurBuf + u + 8) * tintB);
      }
    }
    blurDone = true;
  }

  // ---- temporal frame for the time twitch
  let timeBuf: usize = 0;
  let timeMix: f32 = 0.0;
  const havePrev = (flags & 1) != 0 && prev != 0;
  const haveNext = (flags & 2) != 0 && next != 0;
  if (Mathf.abs(eTim) > <f32>0.0005) {
    if (timDir == 1 && haveNext) { timeBuf = <usize>next; timeMix = Mathf.abs(eTim); }
    else if (timDir == 2 && havePrev) { timeBuf = <usize>prev; timeMix = Mathf.abs(eTim); }
    else if (timDir == 0) {
      if (eTim > 0.0 && haveNext) { timeBuf = <usize>next; timeMix = eTim; }
      else if (eTim < 0.0 && havePrev) { timeBuf = <usize>prev; timeMix = -eTim; }
    }
    timeMix = clamp01(timeMix);
  }

  const mode = border == 0 ? 2 : (border == 1 ? 1 : (border == 2 ? 0 : 3));
  const cx: f32 = <f32>w * <f32>0.5;
  const cy: f32 = <f32>h * <f32>0.5;

  // ---- slide motion blur tap count
  const slideLen = Mathf.abs(sdx) + Mathf.abs(sdy);
  const sldSamples = (sldMoBlur > 0.0 && slideLen > 0.5)
    ? <i32>Mathf.max(<f32>2.0, Mathf.min(<f32>12.0, slideLen * sldMoBlur * <f32>0.5))
    : 1;
  const sldInv: f32 = <f32>1.0 / <f32>sldSamples;

  for (let y = 0; y < h; y++) {
    const fy: f32 = <f32>y;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const fx: f32 = <f32>x;

      // Destination -> source: undo the scale about the randomised origin,
      // then undo the slide. Sampling happens once per tap; the tap loop only
      // walks the slide vector, so motion blur costs nothing when slide is off.
      const bx = (fx - sox) / zoom + sox;
      const by = (fy - soy) / zoom + soy;

      let sr: f32 = 0.0, sg: f32 = 0.0, sb: f32 = 0.0, sa: f32 = 0.0;
      if (sldSamples > 1) {
        for (let s = 0; s < sldSamples; s++) {
          const k = <f32>s / <f32>(sldSamples - 1);
          const px = bx - sdx * k;
          const py = by - sdy * k;
          sr += sampleBilinear(src, w, h, px - splitPx, py, 0, mode) * sldInv;
          sg += sampleBilinear(src, w, h, px, py, 1, mode) * sldInv;
          sb += sampleBilinear(src, w, h, px + splitPx, py, 2, mode) * sldInv;
          sa += sampleBilinear(src, w, h, px, py, 3, mode) * sldInv;
        }
      } else {
        sr = sampleBilinear(src, w, h, bx - sdx - splitPx, by - sdy, 0, mode);
        sg = sampleBilinear(src, w, h, bx - sdx, by - sdy, 1, mode);
        sb = sampleBilinear(src, w, h, bx - sdx + splitPx, by - sdy, 2, mode);
        sa = sampleBilinear(src, w, h, bx - sdx, by - sdy, 3, mode);
      }

      // Blur composite.
      if (blurDone && blurOpacity > 0.0) {
        const qx = bx - sdx, qy = by - sdy;
        const br = sampleBilinear(blurBuf, w, h, qx, qy, 0, mode);
        const bg = sampleBilinear(blurBuf, w, h, qx, qy, 1, mode);
        const bb = sampleBilinear(blurBuf, w, h, qx, qy, 2, mode);
        const ba = sampleBilinear(blurBuf, w, h, qx, qy, 3, mode);

        // Holdout keeps the sharp frame in the bright areas, so the blur only
        // reads on the darker part of the image.
        let mix = blurOpacity * Mathf.min(eBlur * blurAmt * <f32>2.0, <f32>1.0);
        if (holdout > 0.0) {
          const l = clamp01((sr + sg + sb) * <f32>0.3333);
          mix *= clamp01(<f32>1.0 - Mathf.pow(l, holdSharp) * holdout);
        }
        if (mix > 0.0) {
          let nr: f32, ng: f32, nb: f32;
          if (blurMode == 1) { nr = br; ng = bg; nb = bb; }
          else if (blurMode == 2) { nr = screen(sr, br); ng = screen(sg, bg); nb = screen(sb, bb); }
          else if (blurMode == 3) { nr = sr + br; ng = sg + bg; nb = sb + bb; }
          else if (blurMode == 4) { nr = sr * br; ng = sg * bg; nb = sb * bb; }
          else if (blurMode == 5) { nr = overlay(sr, br); ng = overlay(sg, bg); nb = overlay(sb, bb); }
          else { nr = sr; ng = sg; nb = sb; }
          sr += (nr - sr) * mix;
          sg += (ng - sg) * mix;
          sb += (nb - sb) * mix;
          sa += (ba - sa) * mix;
        }
      }

      // Colour twitch: push toward the colorize hue, with the optional
      // randomize warping that hue per event.
      if (eCol > <f32>0.0005) {
        let tr = colR, tg = colG, tb = colB;
        if (colRand > 0.0) {
          const h1 = pulseAt(t, colPer, colSeed, <f32>50.0) * colRand;
          const h2 = pulseAt(t, colPer, colSeed, <f32>51.0) * colRand;
          tr = clamp01(tr + h1 * <f32>0.5);
          tg = clamp01(tg + h2 * <f32>0.5);
          tb = clamp01(tb - h1 * <f32>0.5);
        }
        const k = Mathf.min(eCol, <f32>1.0);
        const l = clamp01((sr + sg + sb) * <f32>0.3333);
        const cr = tr * l, cg = tg * l, cb = tb * l;
        const tint = clamp01(colAmt);
        sr += ((sr + (cr - sr) * tint) - sr) * k;
        sg += ((sg + (cg - sg) * tint) - sg) * k;
        sb += ((sb + (cb - sb) * tint) - sb) * k;
      }

      // Light twitch.
      if (litFactor != <f32>1.0) {
        sr = Mathf.max(sr * litFactor, <f32>0.0);
        sg = Mathf.max(sg * litFactor, <f32>0.0);
        sb = Mathf.max(sb * litFactor, <f32>0.0);
      }

      // Time twitch: pull the neighbouring frame in and blend toward it.
      if (timeMix > 0.0 && timeBuf != 0) {
        const ur = load<f32>(timeBuf + o), ug = load<f32>(timeBuf + o + 4),
              ub = load<f32>(timeBuf + o + 8), ua = load<f32>(timeBuf + o + 12);
        sr += (ur - sr) * timeMix;
        sg += (ug - sg) * timeMix;
        sb += (ub - sb) * timeMix;
        sa += (ua - sa) * timeMix;
      }

      if (showOnly) { sa = <f32>1.0; }

      store<f32>(p + o, sr);
      store<f32>(p + o + 4, sg);
      store<f32>(p + o + 8, sb);
      store<f32>(p + o + 12, sa);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
