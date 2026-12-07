import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear } from "./core";

// BCC+ Directional Blur. The "+" series is a different engine from the older
// BCC Directional Blur: lengths are per channel, the kernel quality is a choice,
// and the frame is blended back over the original rather than applied.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-plus-directional-blur","name":"BCC+Directional Blur","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC+ Directional Blur: linear motion blur along a direction with selectable kernel quality, independent X/Y and per-channel lengths, and edge handling.","params":[
{"id":"direction","name":"Direction","type":"angle","default":45},
{"id":"quality","name":"Blur Quality","type":"popup","options":["Box","Pyramid","Pyramid Smoother","Gaussian"],"default":1},
{"id":"blur","name":"Blur","type":"slider","default":63,"min":0,"max":800},
{"id":"blur_x","name":"Blur X","type":"slider","default":0,"min":-400,"max":400},
{"id":"blur_y","name":"Blur Y","type":"slider","default":0,"min":-400,"max":400},
{"id":"blur_r","name":"Blur Red","type":"slider","default":100,"min":0,"max":400},
{"id":"blur_g","name":"Blur Green","type":"slider","default":100,"min":0,"max":400},
{"id":"blur_b","name":"Blur Blue","type":"slider","default":100,"min":0,"max":400},
{"id":"blur_a","name":"Blur Alpha","type":"slider","default":100,"min":0,"max":400},
{"id":"edge_mode","name":"Edge Mode","type":"popup","options":["Transparent","Repeat","Reflect"],"default":2},
{"id":"draft","name":"Draft","type":"checkbox","default":false},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Kernel falloff over the normalised tap position. Box is flat, Gaussian is the
// usual exp(-2t^2) shape, and the two Pyramid entries trade a little ringing for
// more taps in the same cost budget.
@inline function tapWeight(t: f32, quality: i32): f32 {
  if (quality == 0) return <f32>1.0;
  if (quality == 3) return Mathf.exp(-<f32>2.6 * t * t);
  if (quality == 2) {
    const a = Mathf.abs(t);
    return <f32>1.0 - a * a * (<f32>1.4 - <f32>0.4 * a);
  }
  const a2 = Mathf.abs(t);
  return <f32>1.0 - a2 * a2;
}

// Blur one channel of the frame along (dx, dy) for len pixels.
function blurChannel(dst: usize, src: usize, w: i32, h: i32,
                     dx: f32, dy: f32, len: f32,
                     quality: i32, chan: i32, mode: i32, taps: i32): void {
  const span = Mathf.abs(len);
  if (span < <f32>0.35) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16 + chan * 4);
        store<f32>(dst + o, load<f32>(src + o));
      }
    }
    return;
  }
  const inv: f32 = <f32>1.0 / <f32>(taps - 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc: f32 = <f32>0.0;
      let wsum: f32 = <f32>0.0;
      for (let i = 0; i < taps; i++) {
        const t: f32 = <f32>i * inv;
        const s: f32 = t - <f32>0.5;
        const wt: f32 = tapWeight(s * <f32>2.0, quality);
        if (wt <= <f32>0.0) continue;
        const fx: f32 = <f32>x + dx * s * len;
        const fy: f32 = <f32>y + dy * s * len;
        acc += sampleBilinear(src, w, h, fx, fy, chan, mode) * wt;
        wsum += wt;
      }
      const iv: f32 = wsum > <f32>0.0 ? <f32>1.0 / wsum : <f32>0.0;
      store<f32>(dst + <usize>((y * w + x) * 16 + chan * 4), acc * iv);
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

  const dir = fp(params, 0) * <f32>(3.141592653589793 / 180.0);
  const quality = <i32>fp(params, 1);
  const blur = Mathf.max(fp(params, 2) * sc, <f32>0.0);
  const bx = fp(params, 3) * sc;
  const by = fp(params, 4) * sc;
  const kr = fp(params, 5) * <f32>0.01;
  const kg = fp(params, 6) * <f32>0.01;
  const kb = fp(params, 7) * <f32>0.01;
  const ka = fp(params, 8) * <f32>0.01;
  const edgeSel = <i32>fp(params, 9);
  const edge = edgeSel == 0 ? 0 : (edgeSel == 1 ? 1 : 2);
  const draft = fp(params, 10) >= <f32>0.5;
  const mixOrig = clamp01(fp(params, 11) * <f32>0.01);

  const src = bufp(0, n);
  const blurred = bufp(1, n);
  copyN(src, p, n);

  // The axis is the dialled direction; Blur X and Blur Y stretch the frame along
  // the two screen axes on top of it, so the effective vector is their sum.
  const dx = Mathf.cos(dir) * blur + bx;
  const dy = Mathf.sin(dir) * blur + by;
  const len = Mathf.sqrt(dx * dx + dy * dy);

  if (len < <f32>0.35) {
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const sr = load<f32>(src + u), sg = load<f32>(src + u + 4);
      const sb = load<f32>(src + u + 8), sa = load<f32>(src + u + 12);
      store<f32>(p + u, sr);
      store<f32>(p + u + 4, sg);
      store<f32>(p + u + 8, sb);
      store<f32>(p + u + 12, sa);
    }
    return 0;
  }

  const ux = dx / len, uy = dy / len;

  // Tap count follows the length and the quality: a box kernel needs the most
  // taps to hide banding, a Gaussian needs the fewest.
  let taps = <i32>(Mathf.ceil(len * <f32>(draft ? <f32>0.5 : <f32>1.0)));
  if (quality == 0) taps = <i32>(Mathf.ceil(len * <f32>1.5));
  if (draft) taps = <i32>(<f32>taps * <f32>0.5);
  if (taps < 3) taps = 3;
  // A box kernel needs at least one tap per pixel of travel to avoid stairs; the
  // shaped kernels integrate their falloff so they can afford fewer.
  if (taps > 200) taps = 200;
  if (taps > 64 && quality == 3) taps = 64;
  if (taps > 128 && quality >= 1) taps = 128;

  // Per-channel lengths scale the same direction vector, so a red-only blur
  // separates the colour along the motion axis exactly as the original does.
  blurChannel(blurred, src, w, h, ux, uy, len * kr, quality, 0, edge, taps);
  blurChannel(blurred, src, w, h, ux, uy, len * kg, quality, 1, edge, taps);
  blurChannel(blurred, src, w, h, ux, uy, len * kb, quality, 2, edge, taps);
  blurChannel(blurred, src, w, h, ux, uy, len * ka, quality, 3, edge, taps);

  const keep: f32 = <f32>1.0 - mixOrig;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    for (let c = 0; c < 4; c++) {
      const s = load<f32>(src + u + <usize>(c * 4));
      const b = load<f32>(blurred + u + <usize>(c * 4));
      store<f32>(p + u + <usize>(c * 4), s + (b - s) * keep);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
