import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf } from "./core";

// Sample Image. Reads an average colour from a disc of the frame and paints the
// whole layer with it. Presets use it to drive a colour parameter from the
// picture underneath, so the sampled value is kept unclamped on the way out.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sample-image","name":"Sample Image","category":"Utility","version":"1.0.0","author":"EffectCraft reimplementation","description":"Samples the average colour of a disc at the given centre and radius and fills the layer with it.","params":[
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"radius","name":"Radius","type":"slider","default":0.5,"min":0,"max":2,"decimals":4},
{"id":"softness","name":"Edge Softness","type":"slider","default":0,"min":0,"max":1,"decimals":4},
{"id":"mode","name":"Output","type":"popup","options":["Fill Layer","Average Only","Show Sample Area"],"default":0},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  // Pixels, not a fraction: the host has already scaled the stored value.
  const cxP = fp(params, 0);
  const cyP = fp(params, 1);
  // Radius is normalised to the frame height, so a value of 0.5 covers a disc as
  // tall as the frame.
  const rad: f32 = Mathf.max(fp(params, 2), <f32>0.0) * <f32>h;
  const soft: f32 = Mathf.max(fp(params, 3), <f32>0.0) * rad;
  const mode = <i32>fp(params, 4);
  const mixOrig = clamp01(fp(params, 5) * <f32>0.01);

  const src = bufp(0, n);
  copyN(src, p, n);
  if (rad <= <f32>0.0) return 0;

  const cx: f32 = cxP;
  const cy: f32 = cyP;

  // Averaging stride: a big disc does not need every pixel, and stepping keeps
  // the cost flat regardless of radius.
  const step: i32 = rad > <f32>48.0 ? <i32>(rad / <f32>48.0) : 1;
  const r2: f32 = rad * rad;
  const inner: f32 = Mathf.max(rad - soft, <f32>0.0);
  const inner2: f32 = inner * inner;

  let ar: f32 = <f32>0.0, ag: f32 = <f32>0.0, ab: f32 = <f32>0.0, aa: f32 = <f32>0.0;
  let wsum: f32 = <f32>0.0;
  for (let y = 0; y < h; y += step) {
    const dy: f32 = (<f32>y + <f32>0.5) - cy;
    for (let x = 0; x < w; x += step) {
      const dx: f32 = (<f32>x + <f32>0.5) - cx;
      const d2: f32 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      // Soft edge: weight ramps from 1 at the inner radius down to 0 at the rim.
      let wt: f32 = <f32>1.0;
      if (soft > <f32>0.0 && d2 > inner2) {
        const d: f32 = Mathf.sqrt(d2);
        wt = <f32>1.0 - (d - inner) / Mathf.max(rad - inner, <f32>0.0001);
        if (wt < <f32>0.0) wt = <f32>0.0;
      }
      const u = <usize>((y * w + x) * 16);
      ar += load<f32>(src + u) * wt;
      ag += load<f32>(src + u + 4) * wt;
      ab += load<f32>(src + u + 8) * wt;
      aa += load<f32>(src + u + 12) * wt;
      wsum += wt;
    }
  }
  if (wsum <= <f32>0.0) return 0;
  const iv: f32 = <f32>1.0 / wsum;
  const sr = ar * iv, sg = ag * iv, sb = ab * iv, sa = aa * iv;

  const keep: f32 = <f32>1.0 - mixOrig;
  const stampR = mode == 2 ? sr : sr;
  for (let y = 0; y < h; y++) {
    const dy: f32 = (<f32>y + <f32>0.5) - cy;
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      if (mode == 2) {
        // Diagnostic view: the sample disc stays as the image, everything else
        // fades, which is how you aim the sampler.
        const dx: f32 = (<f32>x + <f32>0.5) - cx;
        const d2: f32 = dx * dx + dy * dy;
        const m: f32 = d2 <= r2 ? <f32>1.0 : <f32>0.12;
        store<f32>(p + u, load<f32>(src + u) * m);
        store<f32>(p + u + 4, load<f32>(src + u + 4) * m);
        store<f32>(p + u + 8, load<f32>(src + u + 8) * m);
        continue;
      }
      if (mode == 1) {
        // Average only: leave the frame alone, so the value can be picked up by an
        // expression or a downstream effect without changing the picture.
        continue;
      }
      store<f32>(p + u, load<f32>(src + u) + (stampR - load<f32>(src + u)) * keep);
      store<f32>(p + u + 4, load<f32>(src + u + 4) + (sg - load<f32>(src + u + 4)) * keep);
      store<f32>(p + u + 8, load<f32>(src + u + 8) + (sb - load<f32>(src + u + 8)) * keep);
      store<f32>(p + u + 12, load<f32>(src + u + 12) + (sa - load<f32>(src + u + 12)) * keep);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
