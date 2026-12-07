import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, fill, pathBlur,
  sampleBilinear, estimateLogScale, PI
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-blur-mo-curves","name":"S_BlurMoCurves","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_BlurMoCurves: applies the Z Dist, Rotate and Shift transform and motion-blurs along its path. In EffectCraft the curve speed is also read from the neighbouring frames, and the Speed sliders cover transforms animated on the effect itself.","params":[
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"mode","name":"Mode","type":"popup","options":["Transform and Blur","Blur Only"],"default":0},
{"id":"z_dist","name":"Z Dist","type":"slider","default":1,"min":0.001,"max":10,"sliderMax":4},
{"id":"rotate","name":"Rotate","type":"angle","default":0},
{"id":"shift_x","name":"Shift X","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"shift_y","name":"Shift Y","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"shutter_duration","name":"Shutter Duration","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"shutter_shift","name":"Shutter Shift","type":"slider","default":0,"min":-2,"max":2,"decimals":2},
{"id":"exposure_bias","name":"Exposure Bias","type":"slider","default":0.5,"min":0,"max":1,"decimals":2},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":2},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":2},
{"id":"blur_res","name":"Blur Res","type":"popup","options":["Full","Half","Quarter"],"default":0},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1},
{"id":"zoom_speed","name":"Z Dist Speed","type":"slider","default":0,"min":-50,"max":50,"sliderMax":20,"decimals":2},
{"id":"rotate_speed","name":"Rotate Speed","type":"slider","default":0,"min":-180,"max":180,"sliderMax":60,"decimals":2},
{"id":"shift_speed_x","name":"Shift Speed X","type":"slider","default":0,"min":-1000,"max":1000,"sliderMax":300,"decimals":2},
{"id":"shift_speed_y","name":"Shift Speed Y","type":"slider","default":0,"min":-1000,"max":1000,"sliderMax":300,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 2; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function wrapMode(v: i32): i32 {
  if (v == 1) return 1;      // Tile -> repeat
  if (v == 2) return 2;      // Reflect -> mirror
  return 0;                  // No -> transparent
}

function warpImage(dst: usize, src: usize, w: i32, h: i32,
                   cx: f32, cy: f32, sc: f32, angDeg: f32,
                   shx: f32, shy: f32, mode: i32, subpixel: bool): void {
  const rad = angDeg * <f32>(PI / 180.0);
  const ca = Mathf.cos(rad), sa = Mathf.sin(rad);
  for (let y = 0; y < h; y++) {
    const dy: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const dx: f32 = <f32>x - cx;
      const qx = cx + (dx * ca + dy * sa) * sc - shx;
      const qy = cy + (dy * ca - dx * sa) * sc - shy;
      const o = <usize>((y * w + x) * 16);
      if (subpixel) {
        store<f32>(dst + o, sampleBilinear(src, w, h, qx, qy, 0, mode));
        store<f32>(dst + o + 4, sampleBilinear(src, w, h, qx, qy, 1, mode));
        store<f32>(dst + o + 8, sampleBilinear(src, w, h, qx, qy, 2, mode));
        store<f32>(dst + o + 12, sampleBilinear(src, w, h, qx, qy, 3, mode));
      } else {
        const xi = <i32>Mathf.round(qx), yi = <i32>Mathf.round(qy);
        store<f32>(dst + o, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 0, mode));
        store<f32>(dst + o + 4, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 1, mode));
        store<f32>(dst + o + 8, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 2, mode));
        store<f32>(dst + o + 12, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 3, mode));
      }
    }
  }
}

function run(pixels: i32, width: i32, height: i32, params: i32,
             time: f64, scaleF: f64,
             prev: i32, next: i32, flags: i32): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const work = bufp(1, n);
  const outb = bufp(2, n);
  copyN(src, p, n);

  const scale = <f32>scaleF;
  const cx = fp(params, 0), cy = fp(params, 1);
  const mode = <i32>fp(params, 2);
  const z = Mathf.max(fp(params, 3), <f32>0.001);
  const rot = fp(params, 4);
  const shx = fp(params, 5) * scale, shy = fp(params, 6) * scale;
  const shutter = Mathf.max(fp(params, 7), <f32>0.0);
  // fp(params, 8) is Shutter Shift: the blur path is centred on the current
  // frame either way, so it does not change a one-frame blur.
  const bias = fp(params, 9);
  const brightness = fp(params, 10);
  const wrap = <i32>fp(params, 11), wrapY = <i32>fp(params, 12);
  const subpixel = fp(params, 14) >= 0.5;
  const zoomSpeed = fp(params, 16);
  const rotSpeed = fp(params, 17);
  const shSpeedX = fp(params, 18) * scale;
  const shSpeedY = fp(params, 19) * scale;

  let edge: i32;
  if (wrap == wrapY) edge = wrapMode(wrap);
  else if (wrap == 1 || wrapY == 1) edge = 1;
  else edge = 2;

  // ---- transform (Z Dist, Rotate, Shift about Center)
  if (mode == 0 && (z != 1.0 || rot != 0.0 || shx != 0.0 || shy != 0.0)) {
    // Z Dist is camera distance: > 1 moves the image farther and shrinks it,
    // so the sample offset scales by z itself (not 1/z).
    warpImage(work, src, w, h, cx, cy, z, rot, shx, shy, edge, subpixel);
  } else {
    copyN(work, src, n);
  }

  // ---- motion: neighbour frames where the layer itself moves, plus the
  // Speed sliders for a transform animated on this effect.
  let rateLog: f32 = 0.0;
  if (zoomSpeed != 0.0) rateLog += Mathf.log(1.0 + zoomSpeed * 0.01);
  if (shutter > 0.0) {
    const hasPrev = (flags & 1) != 0;
    const hasNext = (flags & 2) != 0;
    let rPrev: f32 = 0.0, rNext: f32 = 0.0;
    if (hasPrev) rPrev = estimateLogScale(src, <usize>prev, w, h, cx, cy, 0.22);
    if (hasNext) rNext = estimateLogScale(src, <usize>next, w, h, cx, cy, 0.22);
    if (hasPrev && hasNext) rateLog += (rNext - rPrev) * 0.5;
    else if (hasNext) rateLog += rNext;
    else if (hasPrev) rateLog -= rPrev;
  }
  let rateAng: f32 = rotSpeed * <f32>(PI / 180.0);
  const rateShX: f32 = shSpeedX;
  const rateShY: f32 = shSpeedY;

  const totalLog = rateLog * shutter;
  const totalAng = rateAng * shutter;
  const totalShX = rateShX * shutter;
  const totalShY = rateShY * shutter;

  const radius = Mathf.sqrt(<f32>w * <f32>w * 0.25 + <f32>h * <f32>h * 0.25);
  const motionPx = Mathf.abs(totalLog) * radius + Mathf.abs(totalAng) * radius
                 + Mathf.abs(totalShX) + Mathf.abs(totalShY);
  let samples = <i32>Mathf.ceil(motionPx * 0.9) + 4;
  if (samples < 4) samples = 4;
  if (samples > 64) samples = 64;

  pathBlur(outb, work, w, h, cx, cy, totalLog, totalAng, totalShX, totalShY,
           samples, bias, edge, subpixel);

  for (let o = 0; o < n * 4; o += 16) {
    store<f32>(p + <usize>o, load<f32>(outb + <usize>o) * brightness);
    store<f32>(p + <usize>o + 4, load<f32>(outb + <usize>o + 4) * brightness);
    store<f32>(p + <usize>o + 8, load<f32>(outb + <usize>o + 8) * brightness);
    store<f32>(p + <usize>o + 12, load<f32>(outb + <usize>o + 12) * brightness);
  }
  return 0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  return run(pixels, width, height, params, time, scale, 0, 0, 0);
}

export function ec_render2(pixels: i32, width: i32, height: i32,
                           params: i32, nparams: i32,
                           time: f64, scale: f64,
                           prev: i32, prevTime: f64,
                           next: i32, nextTime: f64, flags: i32): i32 {
  return run(pixels, width, height, params, time, scale, prev, next, flags);
}

ec_set_manifest(MANIFEST);
