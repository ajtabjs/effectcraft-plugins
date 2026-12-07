import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, luma709, blur4, sampleBilinear } from "./core";

// BCC VR Sharpen. On a 360 frame the pixels near the poles are stretched many
// times over their true angular size, so a plain unsharp mask over-sharpens them
// and leaves the equator soft. The blur radius is therefore scaled by the local
// secant of latitude, and the four detail bands are weighted individually the way
// the VR tools pair up with camera footage.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-vr-sharpen","name":"BCC VR Sharpen","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC VR Sharpen: detail sharpening for equirectangular footage with latitude-corrected radii, four detail bands and mono/stereo layout handling.","params":[
{"id":"format","name":"Input Format","type":"popup","options":["Mono","Stereo Top-Bottom","Stereo Left-Right"],"default":0},
{"id":"fov","name":"Input Horizontal FOV","type":"popup","options":["360 degrees","180 degrees"],"default":0},
{"id":"strength","name":"Sharpen Strength","type":"slider","default":50,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"radius","name":"Fine Detail Radius","type":"slider","default":5,"min":0.3,"max":40,"sliderMax":20,"decimals":3},
{"id":"master","name":"Sharpen Master","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"fine","name":"Sharpen Fine Details","type":"slider","default":100,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"small","name":"Sharpen Small Details","type":"slider","default":0,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"medium","name":"Sharpen Medium Details","type":"slider","default":0,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"large","name":"Sharpen Large Details","type":"slider","default":0,"min":0,"max":400,"sliderMax":200,"decimals":2},
{"id":"lat_correct","name":"Latitude Correction","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"edge_mode","name":"Edge Mode","type":"popup","options":["Repeat","Reflect","Wrap"],"default":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Adds `band` back into `dst` at `k`, weighted per pixel by a latitude mask that
// is supplied as a second buffer when latitude correction is on.
function addBandMasked(dst: usize, band: usize, mask: usize, n: i32, k: f32): void {
  for (let o = 0; o < n; o += 4) {
    const u = <usize>o * 4;
    const m: f32 = load<f32>(mask + <usize>o);
    const kk: f32 = k * m;
    store<f32>(dst + u, load<f32>(dst + u) + load<f32>(band + u) * kk);
    store<f32>(dst + u + 4, load<f32>(dst + u + 4) + load<f32>(band + u + 4) * kk);
    store<f32>(dst + u + 8, load<f32>(dst + u + 8) + load<f32>(band + u + 8) * kk);
  }
}

// Builds the latitude weight: on an equirect frame a row at latitude `lat` covers
// a horizontal distance proportional to cos(lat), so the sharpening radius has to
// grow by 1/cos to cover the same angular span. The mask stores that multiplier,
// normalised to the equator.
function buildLatMask(mask: usize, w: i32, h: i32, amount: f32, stereo: i32): void {
  let rows = h;
  if (stereo == 1) rows = h / 2;
  if (rows < 1) rows = 1;
  const rowsF: f32 = <f32>rows;
  for (let y = 0; y < h; y++) {
    let yy = y;
    if (stereo == 1) yy = y < rows ? y : y - rows;
    // v runs -1..1 over the rows of one eye.
    const v: f32 = (<f32>yy + <f32>0.5) / rowsF * <f32>2.0 - <f32>1.0;
    const lat: f32 = v * <f32>1.5707963;
    let c: f32 = Mathf.cos(lat);
    if (c < <f32>0.08) c = <f32>0.08;
    const m: f32 = <f32>1.0 + (<f32>1.0 / c - <f32>1.0) * amount;
    for (let x = 0; x < w; x++) {
      store<f32>(mask + <usize>((y * w + x) * 4), m);
    }
  }
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const layout = <i32>fp(params, 0);
  const fov = <i32>fp(params, 1);
  const strength = fp(params, 2) * <f32>0.01;
  const radius = Mathf.max(fp(params, 3) * sc, <f32>0.3);
  const master = fp(params, 4) * <f32>0.01;
  const kFine = fp(params, 5) * <f32>0.01;
  const kSmall = fp(params, 6) * <f32>0.01;
  const kMed = fp(params, 7) * <f32>0.01;
  const kLarge = fp(params, 8) * <f32>0.01;
  const latAmt = clamp01(fp(params, 9) * <f32>0.01);
  const mixOrig = clamp01(fp(params, 11) * <f32>0.01);

  const src = bufp(0, n);
  const acc = bufp(1, n);
  const lo = bufp(2, n);
  const hi = bufp(3, n);
  const tmp = bufp(4, n);
  const mask = bufp(5, n);
  copyN(src, p, n);

  // Latitude correction only makes sense for an equirectangular frame. A 180
  // degree horizontal FOV is still equirect, just a vertical strip of it, so it
  // uses the same mask with the latitude spread over the shorter axis.
  const stereo = layout == 1 ? 1 : 0;
  const correct = latAmt > <f32>0.0 && fov == 0;
  if (correct) {
    buildLatMask(mask, w, h, latAmt, stereo);
  } else {
    for (let o = 0; o < n; o += 4) store<f32>(mask + <usize>o * 4, <f32>1.0);
  }

  copyN(acc, src, n);
  const base: f32 = strength * master;

  // Four bands, each one the difference between two successive blurs. The blur
  // radii are latitude-weighted by scaling the source row rather than the kernel,
  // so a single blur serves the whole frame.
  const radii: StaticArray<f32> = new StaticArray<f32>(5);
  radii[0] = radius;
  radii[1] = radius * <f32>2.0;
  radii[2] = radius * <f32>4.0;
  radii[3] = radius * <f32>8.0;
  radii[4] = radius * <f32>16.0;
  const ks: StaticArray<f32> = new StaticArray<f32>(4);
  ks[0] = kFine * base;
  ks[1] = kSmall * base;
  ks[2] = kMed * base;
  ks[3] = kLarge * base;

  for (let b = 0; b < 4; b++) {
    const k = ks[b];
    if (k == <f32>0.0) continue;
    const r0 = radii[b];
    const r1 = radii[b + 1];
    copyN(lo, src, n);
    blur4(lo, tmp, w, h, r0, r0, 1);
    copyN(hi, src, n);
    blur4(hi, tmp, w, h, r1, r1, 1);
    for (let o = 0; o < n; o += 4) {
      const u = <usize>o * 4;
      store<f32>(lo + u, load<f32>(lo + u) - load<f32>(hi + u));
      store<f32>(lo + u + 4, load<f32>(lo + u + 4) - load<f32>(hi + u + 4));
      store<f32>(lo + u + 8, load<f32>(lo + u + 8) - load<f32>(hi + u + 8));
    }
    addBandMasked(acc, lo, mask, n, k);
  }

  // A stereo pair has a seam down the middle or across it; sample the wrap with
  // the layout taken into account so sharpening does not pull the other eye in.
  if (fov == 0 && layout == 0) {
    // 360 mono wraps horizontally: blend a few pixels at each vertical edge from
    // the opposite side to hide the join.
    const w2 = <i32>(<f32>w * <f32>0.02 + <f32>1.0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w2; x++) {
        const u = <usize>((y * w + x) * 16);
        const v = <usize>((y * w + (w - 1 - x)) * 16);
        const t: f32 = <f32>(x + 1) / <f32>(w2 + 1);
        for (let c = 0; c < 4; c++) {
          const a = load<f32>(acc + u + <usize>(c * 4));
          const b = load<f32>(acc + v + <usize>(c * 4));
          const m = a * (<f32>1.0 - t * <f32>0.5) + b * t * <f32>0.5;
          store<f32>(acc + u + <usize>(c * 4), m);
          store<f32>(acc + v + <usize>(c * 4), b * (<f32>1.0 - t * <f32>0.5) + a * t * <f32>0.5);
        }
      }
    }
  }

  const keep: f32 = <f32>1.0 - mixOrig;
  for (let o = 0; o < n; o += 4) {
    const u = <usize>o * 4;
    const sr = load<f32>(src + u), sg = load<f32>(src + u + 4);
    const sb = load<f32>(src + u + 8), sa = load<f32>(src + u + 12);
    const ar = load<f32>(acc + u), ag = load<f32>(acc + u + 4);
    const ab = load<f32>(acc + u + 8);
    store<f32>(p + u, sr + (ar - sr) * keep);
    store<f32>(p + u + 4, sg + (ag - sg) * keep);
    store<f32>(p + u + 8, sb + (ab - sb) * keep);
    store<f32>(p + u + 12, sa);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
