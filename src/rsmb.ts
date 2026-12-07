import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, sampleBilinear } from "./core";
import { flowEstimate, flowGridW, flowAt, flowVec, flowFieldX, flowFieldY } from "./temporal";

// ReelSmart Motion Blur. The shutter is open across the frame's motion, so the
// result is an average of the frame along the path each pixel travelled. The
// path comes from the optical flow between `prev` and `next`: that pair spans
// two frame steps, so half of the estimate is one step's motion.
//
// RSMB's "Blur Amount" is in frame units, where 1.0 is a 360-degree shutter.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.rsmb","name":"RSMB","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"ReelSmart Motion Blur: motion blur along the estimated motion between neighbouring frames. Blur Amount is in frame units, 1.0 being a full 360-degree shutter.","params":[
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":1,"min":0,"max":8,"sliderMax":3,"decimals":3},
{"id":"sensitivity","name":"Motion Sensitivity","type":"slider","default":70,"min":0,"max":100,"decimals":1},
{"id":"match_frame","name":"Match Frame Size","type":"popup","options":["Whole Frame","Defined region plus 20%"],"default":0},
{"id":"quality","name":"Quality","type":"slider","default":12,"min":2,"max":48,"sliderMax":24,"decimals":0},
{"id":"show_vectors","name":"Show Motion Vectors","type":"checkbox","default":false}
]}`;

export function ec_api_version(): i32 { return 2; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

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
  const amount = Mathf.max(fp(params, 0), <f32>0.0);
  const sens = clamp01(fp(params, 1) * <f32>0.01);
  let samples = <i32>Mathf.max(fp(params, 3), <f32>2.0);
  if (samples > 48) samples = 48;
  const showVectors = fp(params, 4) >= 0.5;

  // No neighbours means no motion to measure; the frame passes through.
  const havePrev = (flags & 1) != 0;
  const haveNext = (flags & 2) != 0;
  if ((!havePrev && !haveNext) || amount <= 0.0) return 0;

  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;

  const src = bufp(0, n);
  copyN(src, p, n);

  const aSrc = havePrev ? <usize>prev : src;
  const bSrc = haveNext ? <usize>next : src;
  flowEstimate(aSrc, bSrc, w, h);

  const gridScale: f32 = <f32>flowGridW() / <f32>w;
  const toPixels: f32 = <f32>w / <f32>flowGridW();
  const tapsHalf = samples >> 1;
  const spanTap: i32 = tapsHalf == 0 ? 1 : tapsHalf;
  const inv: f32 = 1.0 / <f32>(tapsHalf * 2 + 1);

  if (showVectors) {
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const l = load<f32>(src + u) * 0.299 + load<f32>(src + u + 4) * 0.587
              + load<f32>(src + u + 8) * 0.114;
      store<f32>(p + u, l * 0.2);
      store<f32>(p + u + 4, l * 0.2);
      store<f32>(p + u + 8, l * 0.2);
      store<f32>(p + u + 12, 1.0);
    }
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        flowAt(<f32>x * gridScale, <f32>y * gridScale);
        const vx = flowVec[0] * toPixels, vy = flowVec[1] * toPixels;
        const mag = Mathf.sqrt(vx * vx + vy * vy);
        if (mag < 0.2) continue;
        const steps = <i32>Mathf.min(mag * 2.0 + 1.0, <f32>24.0);
        for (let s = 1; s <= steps; s++) {
          const t = <f32>s / <f32>steps;
          const px = <i32>(<f32>x + vx * t);
          const py = <i32>(<f32>y + vy * t);
          if (px < 0 || px >= w || py < 0 || py >= h) break;
          const o = <usize>((py * w + px) * 16);
          store<f32>(p + o, 1.0);
          store<f32>(p + o + 4, 0.3);
          store<f32>(p + o + 8, 0.1);
        }
      }
    }
    return 0;
  }

  const gain = amount * (0.4 + sens * 1.2);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      flowAt(<f32>x * gridScale, <f32>y * gridScale);
      // prev->next covers two frame steps, so one step is half the travel.
      const dx = flowVec[0] * toPixels * 0.5 * gain;
      const dy = flowVec[1] * toPixels * 0.5 * gain;
      const mag = Mathf.sqrt(dx * dx + dy * dy);
      if (mag < 0.35) continue;

      let ar: f32 = 0.0, ag: f32 = 0.0, ab: f32 = 0.0, aa: f32 = 0.0;
      for (let s = -tapsHalf; s <= tapsHalf; s++) {
        const t: f32 = <f32>s / <f32>spanTap;
        const sx = <f32>x + dx * t;
        const sy = <f32>y + dy * t;
        ar += sampleBilinear(src, w, h, sx, sy, 0, 3);
        ag += sampleBilinear(src, w, h, sx, sy, 1, 3);
        ab += sampleBilinear(src, w, h, sx, sy, 2, 3);
        aa += sampleBilinear(src, w, h, sx, sy, 3, 3);
      }
      store<f32>(p + o, ar * inv);
      store<f32>(p + o + 4, ag * inv);
      store<f32>(p + o + 8, ab * inv);
      store<f32>(p + o + 12, aa * inv);
    }
  }
  return 0;
}

// Debug hooks used only by the local render harness.
export function dbg_grid_w(): i32 { return flowGridW(); }
export function dbg_flow_x(): i32 { return <i32>flowFieldX(); }
export function dbg_flow_y(): i32 { return <i32>flowFieldY(); }

ec_set_manifest(MANIFEST);
