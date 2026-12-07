import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, sampleBilinear } from "./core";
import { flowEstimate, flowGridW, flowAt, flowVec } from "./temporal";

// Twixtor retimes by inventing frames that were never shot. Between two real
// frames it estimates where every pixel moved, then pulls both frames along
// that path to the moment being asked for and blends them: the earlier frame
// is pushed forward, the later one pulled back, so a moving edge lands at the
// same place in both and the cross-fade stays sharp instead of smearing.
//
// The host hands over the two neighbours, so retiming is expressed through the
// blend weight rather than by asking for frame N: Speed % sets how far the
// source position advances per frame, and its fractional part is the phase.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.twixtor","name":"Twixtor","category":"Time","version":"1.0.0","author":"EffectCraft reimplementation","description":"Twixtor: motion-compensated retiming. Speed % sets playback rate and the plug-in synthesises the in-between frames from an optical-flow field, with optional motion blur compensation.","params":[
{"id":"speed","name":"Speed %","type":"slider","default":100,"min":1,"max":1000,"sliderMax":400,"decimals":1},
{"id":"frame_interp","name":"Frame Interp","type":"popup","options":["Blend only","Motion weighted","Motion compensated"],"default":2},
{"id":"warping","name":"Warping","type":"popup","options":["None","Linear","Spline","Ultra"],"default":2},
{"id":"sensitivity","name":"Motion Sensitivity","type":"slider","default":70,"min":0,"max":100,"decimals":1},
{"id":"blur_comp","name":"Motion Blur Compensation","type":"slider","default":0,"min":0,"max":1,"sliderMax":1,"decimals":2},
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
  const speed = Mathf.max(fp(params, 0), <f32>0.01) * <f32>0.01;
  const interp = <i32>Mathf.round(fp(params, 1));
  const warp = <i32>Mathf.round(fp(params, 2));
  const blurComp = clamp01(fp(params, 4));
  const showVectors = fp(params, 5) >= 0.5;

  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  // Blend-only mode has no motion to compensate, so it fades straight across.
  if (interp == 0 || warp == 0) {
    const havePrev = (flags & 1) != 0;
    const haveNext = (flags & 2) != 0;
    if (!havePrev || !haveNext) return 0;
    const pos: f64 = time * <f64>speed;
    const phase = <f32>(pos - Math.floor(pos));
    const a = <usize>prev, b = <usize>next;
    for (let o = 0; o < n * 4; o += 4) {
      const u = <usize>o;
      const va = load<f32>(a + u);
      const vb = load<f32>(b + u);
      store<f32>(p + u, va + (vb - va) * phase);
    }
    return 0;
  }

  const havePrev = (flags & 1) != 0;
  const haveNext = (flags & 2) != 0;
  if (!havePrev || !haveNext) return 0;

  // Source position in frame units. Only its fractional part survives into
  // this call: a whole number of source frames means the frame *is* a real
  // one, and retiming has nothing to invent.
  const pos: f64 = time * <f64>speed;
  let phase = <f32>(pos - Math.floor(pos));
  if (phase > 0.5) phase -= 1.0;
  if (Mathf.abs(phase) < 0.02) return 0;
  if (phase < 0.0) phase += 1.0;

  const a = <usize>prev;
  const b = <usize>next;
  flowEstimate(a, b, w, h);

  const gridScale: f32 = <f32>flowGridW() / <f32>w;
  const toPixels: f32 = <f32>w / <f32>flowGridW();

  if (showVectors) {
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const l = load<f32>(src + u) * 0.299 + load<f32>(src + u + 4) * 0.587
              + load<f32>(src + u + 8) * 0.114;
      store<f32>(p + u, l * 0.25);
      store<f32>(p + u + 4, l * 0.25);
      store<f32>(p + u + 8, l * 0.25);
      store<f32>(p + u + 12, 1.0);
    }
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        flowAt(<f32>x * gridScale, <f32>y * gridScale);
        const vx = flowVec[0] * toPixels, vy = flowVec[1] * toPixels;
        const mag = Mathf.sqrt(vx * vx + vy * vy);
        if (mag < 0.2) continue;
        const steps = <i32>Mathf.min(mag * 2.0 + 1.0, <f32>20.0);
        for (let s = 1; s <= steps; s++) {
          const t = <f32>s / <f32>steps;
          const px = <i32>(<f32>x + vx * t);
          const py = <i32>(<f32>y + vy * t);
          if (px < 0 || px >= w || py < 0 || py >= h) break;
          const o = <usize>((py * w + px) * 16);
          store<f32>(p + o, 0.2);
          store<f32>(p + o + 4, 1.0);
          store<f32>(p + o + 8, 0.4);
        }
      }
    }
    return 0;
  }

  // The field runs a->b. Pixel `x` in the interpolated frame sits between the
  // two, so each source is sampled from wherever its own content has travelled
  // to by then: A forward by phase, B backward by (1 - phase).
  const wa: f32 = 1.0 - phase;
  const wb: f32 = phase;
  const taps: i32 = blurComp > 0.02 ? 5 : 1;
  const invTaps: f32 = 1.0 / <f32>taps;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      flowAt(<f32>x * gridScale, <f32>y * gridScale);
      const fx = flowVec[0] * toPixels;
      const fy = flowVec[1] * toPixels;

      let ar: f32 = 0.0, ag: f32 = 0.0, ab: f32 = 0.0, aa: f32 = 0.0;
      for (let s = 0; s < taps; s++) {
        const off: f32 = taps == 1 ? 0.0
          : (<f32>s / <f32>(taps - 1) - 0.5) * blurComp;
        const ax = <f32>x - fx * (phase + off);
        const ay = <f32>y - fy * (phase + off);
        const bx = <f32>x + fx * (wa - off);
        const by = <f32>y + fy * (wa - off);
        for (let c = 0; c < 4; c++) {
          const m = sampleBilinear(a, w, h, ax, ay, c, 3) * wa
                  + sampleBilinear(b, w, h, bx, by, c, 3) * wb;
          if (c == 0) ar += m; else if (c == 1) ag += m;
          else if (c == 2) ab += m; else aa += m;
        }
      }
      store<f32>(p + o, ar * invTaps);
      store<f32>(p + o + 4, ag * invTaps);
      store<f32>(p + o + 8, ab * invTaps);
      store<f32>(p + o + 12, aa * invTaps);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
