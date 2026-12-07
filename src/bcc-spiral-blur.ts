import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, sampleBilinear, screen, overlay } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-spiral-blur","name":"BCC Spiral Blur","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Spiral Blur: rotational and zoom smear around the frame centre, with falloff, deviation cap and full apply-mode compositing.","params":[
{"id":"spin","name":"Spin Angle","type":"angle","default":30},
{"id":"zoom","name":"Zoom Amount","type":"slider","default":0,"min":-200,"max":200},
{"id":"falloff","name":"Smear Falloff","type":"slider","default":0,"min":0,"max":100},
{"id":"max_dev","name":"Maximum Deviation","type":"slider","default":255,"min":0,"max":255},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Normal","Lighten","Darken","Multiply","Screen","Difference","Lighter","Darker","Scale Multiply","Scale Screen","Difference X 2","Difference X 4","Add","Subtract","Overlay","Soft Light","50 50 Mix"],"default":0},
{"id":"apply_mix","name":"Apply Mix","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"show_path","name":"Show Motion Path","type":"checkbox","default":false},
{"id":"edge_mode","name":"Edge Mode","type":"popup","options":["Clamp","Repeat","Reflect"],"default":0},
{"id":"taps","name":"Quality","type":"slider","default":16,"min":4,"max":48}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// BCC's apply modes, reduced to the arithmetic ones; the hue-family entries
// have no analogue in a per-channel blend and fall back to Normal.
@inline function bmix(a: f32, b: f32, mode: i32): f32 {
  if (mode == 1 || mode == 6) return a > b ? a : b;
  if (mode == 2 || mode == 7) return a < b ? a : b;
  if (mode == 3 || mode == 8) return a * b;
  if (mode == 4 || mode == 9) return screen(clamp01(a), clamp01(b));
  if (mode == 5) return Mathf.abs(a - b);
  if (mode == 10) return Mathf.abs(a - b) * <f32>2.0;
  if (mode == 11) return Mathf.abs(a - b) * <f32>4.0;
  if (mode == 12) return a + b;
  if (mode == 13) return a - b;
  if (mode == 14) return overlay(clamp01(a), clamp01(b));
  if (mode == 15) {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    return lo <= <f32>0.5 ? a - (<f32>1.0 - <f32>2.0 * a) * a * (<f32>1.0 - b)
                          : a + (<f32>2.0 * a - <f32>1.0) * (hi - lo);
  }
  if (mode == 16) return (a + b) * <f32>0.5;
  return b;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;
  const src = bufp(0, n);
  const blur = bufp(1, n);
  copyN(src, p, n);

  const spinRad = fp(params, 0) * <f32>(3.141592653589793 / 180.0);
  const zoom = fp(params, 1) * <f32>0.01;
  const falloff = clamp01(fp(params, 2) * <f32>0.01);
  const maxDev = Mathf.max(fp(params, 3) * sc, <f32>0.0);
  const mode = <i32>fp(params, 4);
  const applyMix = clamp01(fp(params, 5) * <f32>0.01);
  const mixOrig = clamp01(fp(params, 6) * <f32>0.01);
  const showPath = fp(params, 7) >= <f32>0.5;
  const edgeSel = <i32>fp(params, 8);
  const edge = edgeSel == 0 ? 3 : (edgeSel == 1 ? 1 : 2);
  let taps = <i32>fp(params, 9);
  if (taps < 4) taps = 4; else if (taps > 48) taps = 48;

  const cx: f32 = <f32>w * <f32>0.5;
  const cy: f32 = <f32>h * <f32>0.5;
  const invTaps: f32 = <f32>1.0 / <f32>(taps - 1);
  // Both controls move a pixel by `|s| * r * (|spin| + |zoom|)` at the halfway
  // tap, so the deviation cap is a per-pixel rescale of the whole path.
  const rate = Mathf.abs(spinRad) + Mathf.abs(zoom);

  for (let y = 0; y < h; y++) {
    const dy0 = <f32>y + <f32>0.5 - cy;
    for (let x = 0; x < w; x++) {
      const dx0 = <f32>x + <f32>0.5 - cx;
      const r = Mathf.sqrt(dx0 * dx0 + dy0 * dy0);
      const o = <usize>((y * w + x) * 16);
      let k: f32 = <f32>1.0;
      if (rate > <f32>1e-6) {
        const dev = <f32>0.5 * r * rate;
        if (dev > maxDev && dev > <f32>1e-6) k = maxDev / dev;
      }
      if (k < <f32>1e-5) {
        const sr0 = load<f32>(src + o), sg0 = load<f32>(src + o + 4);
        const sb0 = load<f32>(src + o + 8), sa0 = load<f32>(src + o + 12);
        store<f32>(blur + o, sr0); store<f32>(blur + o + 4, sg0);
        store<f32>(blur + o + 8, sb0); store<f32>(blur + o + 12, sa0);
        continue;
      }
      let ar: f32 = 0.0, ag: f32 = 0.0, ab: f32 = 0.0, aa: f32 = 0.0;
      let wsum: f32 = 0.0;
      for (let i = 0; i < taps; i++) {
        const s = (<f32>i * invTaps - <f32>0.5) * k;
        // Falloff thins the tail: 0 is an even smear, 1 keeps only the centre.
        let wt: f32 = <f32>1.0 - falloff * Mathf.abs(s * <f32>2.0);
        if (wt <= 0.0) continue;
        const ang = -s * spinRad;
        const f = <f32>1.0 - s * zoom;
        const ca = Mathf.cos(ang), sa = Mathf.sin(ang);
        const fx = cx + (dx0 * ca - dy0 * sa) * f;
        const fy = cy + (dx0 * sa + dy0 * ca) * f;
        ar += sampleBilinear(src, w, h, fx, fy, 0, edge) * wt;
        ag += sampleBilinear(src, w, h, fx, fy, 1, edge) * wt;
        ab += sampleBilinear(src, w, h, fx, fy, 2, edge) * wt;
        aa += sampleBilinear(src, w, h, fx, fy, 3, edge) * wt;
        wsum += wt;
      }
      const iv: f32 = wsum > 0.0 ? <f32>1.0 / wsum : <f32>0.0;
      store<f32>(blur + o, ar * iv);
      store<f32>(blur + o + 4, ag * iv);
      store<f32>(blur + o + 8, ab * iv);
      store<f32>(blur + o + 12, aa * iv);
    }
  }

  // Motion path preview: the locus a centre point travels under the same
  // rotation and zoom, clipped to the frame. Draws the smear direction and the
  // effect of the deviation cap without needing a moving source.
  if (showPath && rate > <f32>1e-6) {
    const steps = 400;
    let r0: f32 = Mathf.sqrt(cx * cx + cy * cy) * <f32>0.5;
    const dev0 = <f32>0.5 * r0 * rate;
    if (dev0 > maxDev && dev0 > <f32>1e-6) r0 = r0 * (maxDev / dev0);
    for (let i = 0; i <= steps; i++) {
      const s = (<f32>i / <f32>steps) - <f32>0.5;
      const ang = -s * spinRad;
      const f = <f32>1.0 - s * zoom;
      const rr = r0 * f;
      const px = <i32>(cx + Mathf.sin(ang) * rr);
      const py = <i32>(cy + Mathf.cos(ang) * rr);
      if (px < 0 || px >= w || py < 0 || py >= h) continue;
      const po = <usize>((py * w + px) * 16);
      store<f32>(blur + po, <f32>1.0);
      store<f32>(blur + po + 4, <f32>1.0);
      store<f32>(blur + po + 8, <f32>1.0);
      store<f32>(blur + po + 12, <f32>1.0);
    }
  }

  for (let o2 = 0; o2 < n * 4; o2 += 16) {
    const o = <usize>o2;
    const sr = load<f32>(src + o), sg = load<f32>(src + o + 4);
    const sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
    const br = load<f32>(blur + o), bg = load<f32>(blur + o + 4);
    const bb = load<f32>(blur + o + 8), ba = load<f32>(blur + o + 12);
    let rr = sr + (bmix(sr, br, mode) - sr) * applyMix;
    let rg = sg + (bmix(sg, bg, mode) - sg) * applyMix;
    let rb = sb + (bmix(sb, bb, mode) - sb) * applyMix;
    let ra = sa + (ba - sa) * applyMix;
    rr = sr + (rr - sr) * (<f32>1.0 - mixOrig);
    rg = sg + (rg - sg) * (<f32>1.0 - mixOrig);
    rb = sb + (rb - sb) * (<f32>1.0 - mixOrig);
    ra = sa + (ra - sa) * (<f32>1.0 - mixOrig);
    store<f32>(p + o, rr);
    store<f32>(p + o + 4, rg);
    store<f32>(p + o + 8, rb);
    store<f32>(p + o + 12, ra);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
