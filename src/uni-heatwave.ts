import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear, fbm2, PI } from "./core";

// uni.Heatwave: a two-stage refraction. A flow field moves the heat noise across
// the frame; the noise's gradient becomes a displacement that bends the image;
// then a soft directional blur smears along the flow so the distortion reads as
// air shimmer rather than as a warped still.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.uni-heatwave","name":"Heatwave","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Red Giant Heatwave: flowing noise refraction with controllable detail, size and speed, plus a direction-following blur with feathering.","params":[
{"id":"wave_type","name":"Wave Type","type":"popup","options":["Default","Billowed","Ridged"],"default":0},
{"id":"heat_intensity","name":"Heat Intensity","type":"slider","default":1,"min":0,"max":5,"sliderMax":2.5,"decimals":3},
{"id":"flow_direction","name":"Flow Direction","type":"angle","default":90},
{"id":"flow_speed","name":"Flow Speed","type":"slider","default":50,"min":-400,"max":400,"sliderMax":200,"decimals":2},
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":25,"min":0,"max":200,"sliderMax":100,"decimals":2},
{"id":"heat_size","name":"Heat Size","type":"slider","default":95,"min":1,"max":600,"sliderMax":300,"decimals":2},
{"id":"heat_detail_amount","name":"Heat Detail Amount","type":"slider","default":42,"min":0,"max":100,"decimals":2},
{"id":"heat_detail_scale","name":"Heat Detail Scale","type":"slider","default":150,"min":1,"max":800,"sliderMax":400,"decimals":2},
{"id":"blur_size","name":"Blur Size","type":"slider","default":95,"min":1,"max":600,"sliderMax":300,"decimals":2},
{"id":"blur_feather","name":"Blur Feather","type":"slider","default":400,"min":0,"max":2000,"sliderMax":1000,"decimals":1},
{"id":"blur_detail_amount","name":"Blur Detail Amount","type":"slider","default":42,"min":0,"max":100,"decimals":2},
{"id":"blur_detail_scale","name":"Blur Detail Scale","type":"slider","default":50,"min":1,"max":800,"sliderMax":400,"decimals":2},
{"id":"blur_quality","name":"Blur Quality","type":"popup","options":["Fast","Medium","Accurate"],"default":1},
{"id":"heat_bias","name":"Heat Bias","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"output","name":"Output","type":"popup","options":["Final Image","Distortion","Blur"],"default":0},
{"id":"mix","name":"Mix","type":"slider","default":1,"min":0,"max":1,"decimals":3}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function bilerp(p00: usize, p10: usize, p01: usize, p11: usize,
                        tx: f32, ty: f32): f32 {
  const a = load<f32>(p00) + (load<f32>(p10) - load<f32>(p00)) * tx;
  const b = load<f32>(p01) + (load<f32>(p11) - load<f32>(p01)) * tx;
  return a + (b - a) * ty;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const warp = bufp(1, n);
  const out = bufp(2, n);
  copyN(src, p, n);

  const waveType = <i32>fp(params, 0);
  const intensity = fp(params, 1);
  const dir = fp(params, 2) * <f32>(PI / 180.0);
  const speed = fp(params, 3) * <f32>0.01;
  const blurAmt = fp(params, 4);
  const heatSize = Mathf.max(fp(params, 5), <f32>1.0);
  const detailAmt = clamp01(fp(params, 6) * <f32>0.01);
  const detailScale = Mathf.max(fp(params, 7), <f32>1.0);
  const blurSize = Mathf.max(fp(params, 8), <f32>1.0);
  const feather = Mathf.max(fp(params, 9), <f32>0.0);
  const blurDetAmt = clamp01(fp(params, 10) * <f32>0.01);
  const blurDetScale = Mathf.max(fp(params, 11), <f32>1.0);
  const quality = <i32>fp(params, 12);
  const bias = fp(params, 13);
  const show = <i32>fp(params, 14);
  const mix = clamp01(fp(params, 15));

  const t: f32 = <f32>time;
  const base = <f32>(w < h ? w : h);
  const invW = <f32>1.0 / base;

  // The flow carries the noise field: it advances along Flow Direction at Flow
  // Speed, so the shimmer visibly travels instead of wobbling in place.
  const cs = <f32>Mathf.cos(dir), sn = <f32>Mathf.sin(dir);
  const fdx = cs * speed * t, fdy = sn * speed * t;

  const nScale: f32 = <f32>1.0 / (heatSize * <f32>0.01);
  const nScale2: f32 = <f32>1.0 / (detailScale * <f32>0.01);
  const dispBase = intensity * base * <f32>0.004;
  const amp = <f32>(waveType == 2 ? 2.0 : 1.0);
  const octaves1: i32 = 3;
  const octaves2: i32 = quality == 0 ? 2 : (quality == 1 ? 3 : 4);
  const d = dispBase * amp;

  // The displacement field is low frequency, so it is evaluated on a coarse
  // lattice and interpolated. Sampling the fbm per output pixel would cost four
  // noise evaluations per pixel and dominate the render.
  let k: i32 = 1;
  while ((w / k) * (h / k) > 90000) k *= 2;
  const gw = w / k + 2, gh = h / k + 2;
  const fx = bufp(3, gw * gh);
  const fy = bufp(4, gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const ny = <f32>(gy * k) * invW;
    for (let gx = 0; gx < gw; gx++) {
      const nx = <f32>(gx * k) * invW;
      const u1 = (nx + fdx) * nScale * <f32>8.0;
      const v1 = (ny + fdy) * nScale * <f32>8.0;
      let nv = fbm2(u1, v1, octaves1, <f32>0.0);
      if (detailAmt > 0.0) {
        const nd = fbm2((nx + fdx) * nScale2 * <f32>24.0,
                        (ny + fdy) * nScale2 * <f32>24.0, octaves2, <f32>11.0);
        nv = nv + (nd - <f32>0.5) * detailAmt;
      }
      if (waveType == 2) nv = <f32>1.0 - Mathf.abs(nv * <f32>2.0 - <f32>1.0);
      else if (waveType == 1) nv = Mathf.abs(nv * <f32>2.0 - <f32>1.0);

      const e: f32 = <f32>0.006;
      const nxv = fbm2((nx + e + fdx) * nScale * <f32>8.0, v1, octaves1, <f32>0.0);
      const nyv = fbm2(u1, (ny + e + fdy) * nScale * <f32>8.0, octaves1, <f32>0.0);

      // Normalise the gradient's magnitude but never its direction discontinuously:
      // scaling to unit length flips the vector at every noise extremum and the
      // warp tears there. Multiplying by a fixed gain and then clamping the length
      // keeps the field smooth.
      const gdx = (nxv - nv) * <f32>120.0, gdy = (nyv - nv) * <f32>120.0;
      const glen = Mathf.sqrt(gdx * gdx + gdy * gdy);
      let ux = gdx, uy = gdy;
      if (glen > <f32>1.0) { ux = gdx / glen; uy = gdy / glen; }

      const gi = gy * gw + gx;
      store<f32>(fx + <usize>(gi * 4), ux * d);
      store<f32>(fy + <usize>(gi * 4), uy * d);
    }
  }

  const invK: f32 = <f32>1.0 / <f32>k;
  for (let y = 0; y < h; y++) {
    const gy: f32 = <f32>y * invK;
    const y0 = <i32>gy;
    const y1 = y0 + 1 < gh ? y0 + 1 : gh - 1;
    const ty = gy - <f32>y0;
    for (let x = 0; x < w; x++) {
      const gx: f32 = <f32>x * invK;
      const x0 = <i32>gx;
      const x1 = x0 + 1 < gw ? x0 + 1 : gw - 1;
      const tx = gx - <f32>x0;
      const i00 = <usize>((y0 * gw + x0) * 4);
      const i10 = <usize>((y0 * gw + x1) * 4);
      const i01 = <usize>((y1 * gw + x0) * 4);
      const i11 = <usize>((y1 * gw + x1) * 4);
      const ox = bilerp(fx + i00, fx + i10, fx + i01, fx + i11, tx, ty);
      const oy = bilerp(fy + i00, fy + i10, fy + i01, fy + i11, tx, ty);

      const o = <usize>((y * w + x) * 16);
      const sxr = <f32>x + ox, syr = <f32>y + oy;
      store<f32>(warp + o, sampleBilinear(src, w, h, sxr, syr, 0, 3));
      store<f32>(warp + o + 4, sampleBilinear(src, w, h, sxr, syr, 1, 3));
      store<f32>(warp + o + 8, sampleBilinear(src, w, h, sxr, syr, 2, 3));
      store<f32>(warp + o + 12, sampleBilinear(src, w, h, sxr, syr, 3, 3));

      if (show == 1) {
        const dd = Mathf.max(Mathf.abs(d) * <f32>60.0, <f32>0.0001);
        store<f32>(p + o, clampf(<f32>0.5 + ox / dd, <f32>0.0, <f32>1.0));
        store<f32>(p + o + 4, clampf(<f32>0.5 + oy / dd, <f32>0.0, <f32>1.0));
        store<f32>(p + o + 8, <f32>0.0);
        store<f32>(p + o + 12, <f32>1.0);
      }
    }
  }
  if (show == 1) return 0;

  // Blur along the flow direction. The feather widens the kernel across the
  // flow, which is what turns a hard directional smear into soft air.
  const len = Mathf.min(blurAmt * <f32>0.08 + blurSize * <f32>0.002, <f32>60.0) * sc;
  const blDet = Mathf.min(blurDetScale * <f32>0.002, <f32>8.0);
  if (len >= <f32>0.25) {
    let taps: i32 = <i32>Mathf.round(Mathf.max(len * <f32>1.5, <f32>1.0));
    if (taps > 48) taps = 48;
    if (taps < 1) taps = 1;
    const invTaps: f32 = <f32>1.0 / <f32>taps;
    const px = cs * <f32>0.6, py = sn * <f32>0.6;
    const nx2 = -sn, ny2 = cs;
    const featherAmt = feather * <f32>0.02;
    for (let y = 0; y < h; y++) {
      const ny = <f32>y * invW;
      for (let x = 0; x < w; x++) {
        const nx = <f32>x * invW;
        let wob: f32 = <f32>0.0;
        if (blurDetAmt > 0.0) {
          const nn = fbm2((nx + fdx) * blurDetScale * <f32>0.01,
                          (ny + fdy) * blurDetScale * <f32>0.01, 2, <f32>3.0);
          wob = (nn - <f32>0.5) * blurDetAmt * blDet;
        }
        const o = <usize>((y * w + x) * 16);
        let ar: f32 = 0.0, ag: f32 = 0.0, ab: f32 = 0.0, aa: f32 = 0.0;
        for (let s = 0; s < taps; s++) {
          const q: f32 = <f32>s * invTaps - <f32>0.5;
          const f: f32 = q * len;
          // Feather is the blade's width across the flow, so it fans the taps
          // out sideways. Scaling it by the tap's along-flow position would make
          // the width grow with the blur length and space the taps so far apart
          // that the smear reads as repeated copies.
          const off = wob + q * featherAmt;
          const sx = <f32>x + px * f + nx2 * off;
          const sy = <f32>y + py * f + ny2 * off;
          ar += sampleBilinear(warp, w, h, sx, sy, 0, 2);
          ag += sampleBilinear(warp, w, h, sx, sy, 1, 2);
          ab += sampleBilinear(warp, w, h, sx, sy, 2, 2);
          aa += sampleBilinear(warp, w, h, sx, sy, 3, 2);
        }
        store<f32>(out + o, ar * invTaps);
        store<f32>(out + o + 4, ag * invTaps);
        store<f32>(out + o + 8, ab * invTaps);
        store<f32>(out + o + 12, aa * invTaps);
      }
    }
  } else {
    copyN(out, warp, n);
  }

  if (show == 2) {
    copyN(p, out, n);
    return 0;
  }

  // Heat Bias lifts or drops the whole refraction so the shimmer can be pushed
  // toward one side without touching the noise itself.
  const biasAdd = bias * <f32>0.05;
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const sr = load<f32>(src + u), sg = load<f32>(src + u + 4),
          sb = load<f32>(src + u + 8);
    store<f32>(p + u, Mathf.max(sr + (load<f32>(out + u) + biasAdd - sr) * mix, <f32>0.0));
    store<f32>(p + u + 4, Mathf.max(sg + (load<f32>(out + u + 4) + biasAdd - sg) * mix, <f32>0.0));
    store<f32>(p + u + 8, Mathf.max(sb + (load<f32>(out + u + 8) + biasAdd - sb) * mix, <f32>0.0));
    store<f32>(p + u + 12, load<f32>(src + u + 12));
  }
  return 0;
}

ec_set_manifest(MANIFEST);
