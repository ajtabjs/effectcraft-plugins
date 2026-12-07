import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, sampleBilinear, blurChannels } from "./core";

// uni.Chromatic Aberration: each colour channel is sampled through its own
// radial distortion. A real lens bends the three wavelengths differently, so
// blue converges harder than red and edges pick up fringes; the per-channel
// Distortion/Scale pair is that bend, and Lens Distortion adds the shared
// barrel term all three have.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.uni-chromatic-aberration","name":"Chromatic Aberration","category":"Distort","version":"1.0.0","author":"EffectCraft reimplementation","description":"Red Giant Chromatic Aberration: per-channel radial distortion with master scaling, optional barrel/pincushion lens term, edge softening and radial blur.","params":[
{"id":"master_distortion","name":"Master Distortion","type":"slider","default":0.7,"min":-4,"max":4,"sliderMax":2,"decimals":3},
{"id":"master_scale","name":"Master Scale","type":"slider","default":2,"min":0.1,"max":8,"sliderMax":4,"decimals":3},
{"id":"red_distortion","name":"Red Distortion","type":"slider","default":46,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"red_scale","name":"Red Scale","type":"slider","default":1.01,"min":0.5,"max":1.5,"sliderMax":1.2,"decimals":4},
{"id":"green_distortion","name":"Green Distortion","type":"slider","default":35,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"green_scale","name":"Green Scale","type":"slider","default":1,"min":0.5,"max":1.5,"sliderMax":1.2,"decimals":4},
{"id":"blue_distortion","name":"Blue Distortion","type":"slider","default":20,"min":-200,"max":200,"sliderMax":100,"decimals":2},
{"id":"blue_scale","name":"Blue Scale","type":"slider","default":0.99,"min":0.5,"max":1.5,"sliderMax":1.2,"decimals":4},
{"id":"lens_distortion","name":"Lens Distortion","type":"slider","default":0,"min":-1,"max":1,"decimals":4},
{"id":"flatten","name":"Flatten","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"blur","name":"Blur","type":"slider","default":0,"min":0,"max":40,"sliderMax":20,"decimals":3},
{"id":"radial_blur","name":"Radial Blur","type":"slider","default":0,"min":0,"max":40,"sliderMax":20,"decimals":3},
{"id":"edge_radius","name":"Edge Radius","type":"slider","default":800,"min":0,"max":4000,"sliderMax":2000,"decimals":1},
{"id":"edge_falloff","name":"Edge Falloff","type":"slider","default":800,"min":0,"max":4000,"sliderMax":2000,"decimals":1},
{"id":"aspect","name":"Aspect","type":"slider","default":1,"min":0.1,"max":4,"sliderMax":2,"decimals":3},
{"id":"edge_blur","name":"Edge Blur","type":"checkbox","default":false}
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

  const src = bufp(0, n);
  const tmp = bufp(1, n);
  copyN(src, p, n);

  const master = fp(params, 0);
  const mscale = Mathf.max(fp(params, 1), <f32>0.1);
  // Distortion figures come in around +-200; 0.0025 turns 50 into a strong but
  // usable bend rather than sampling a thousand pixels away.
  const kR = fp(params, 2) * <f32>0.0025 * master;
  const sR = fp(params, 3);
  const kG = fp(params, 4) * <f32>0.0025 * master;
  const sG = fp(params, 5);
  const kB = fp(params, 6) * <f32>0.0025 * master;
  const sB = fp(params, 7);
  const lens = fp(params, 8);
  const flatten = clamp01(fp(params, 9));
  const blurAmt = fp(params, 10) * sc;
  const radial = fp(params, 11) * sc;
  const edgeR = fp(params, 12) * <f32>0.5;
  const edgeF = Mathf.max(fp(params, 13) * <f32>0.5, <f32>1.0);
  const aspect = Mathf.max(fp(params, 14), <f32>0.1);
  const edgeOn = fp(params, 15) >= 0.5;
  const scaleInv = <f32>1.0 / mscale;

  const halfW = <f32>w * 0.5, halfH = <f32>h * 0.5;
  const maxR = Mathf.max(halfW, halfH);
  const invMaxR2: f32 = <f32>1.0 / (maxR * maxR);
  const taps = radial > <f32>0.5 ? 5 : 1;
  const invTaps: f32 = <f32>1.0 / <f32>taps;

  for (let y = 0; y < h; y++) {
    const dy: f32 = <f32>y + 0.5 - halfH;
    for (let x = 0; x < w; x++) {
      const dx: f32 = <f32>x + 0.5 - halfW;
      const o = <usize>((y * w + x) * 16);

      const ux = dx, uy = dy / aspect;
      const r2 = (ux * ux + uy * uy) * invMaxR2;
      // Barrel term shared by all three channels; flatten collapses the
      // displacement toward the centre as the radius grows.
      const bend = (lens * r2 + flatten * r2 * <f32>0.5);
      const keep: f32 = <f32>1.0 - flatten * clamp01(r2);

      let accR: f32 = 0.0, accG: f32 = 0.0, accB: f32 = 0.0, accA: f32 = 0.0;
      for (let t = 0; t < taps; t++) {
        const rt: f32 = taps == 1 ? <f32>0.0
          : (<f32>t / <f32>(taps - 1) - <f32>0.5) * radial * <f32>0.05;
        const gR = (sR * scaleInv) * (<f32>1.0 + kR * r2 + bend) * (<f32>1.0 + rt);
        const gG = (sG * scaleInv) * (<f32>1.0 + kG * r2 + bend) * (<f32>1.0 + rt);
        const gB = (sB * scaleInv) * (<f32>1.0 + kB * r2 + bend) * (<f32>1.0 + rt);
        accR += sampleBilinear(src, w, h, halfW + ux * gR - <f32>0.5,
                              halfH + uy * gR - <f32>0.5, 0, 3);
        const sxg = halfW + ux * gG - <f32>0.5;
        const syg = halfH + uy * gG - <f32>0.5;
        accG += sampleBilinear(src, w, h, sxg, syg, 1, 3);
        accB += sampleBilinear(src, w, h, halfW + ux * gB - <f32>0.5,
                              halfH + uy * gB - <f32>0.5, 2, 3);
        accA += sampleBilinear(src, w, h, sxg, syg, 3, 3);
      }
      store<f32>(p + o, Mathf.max(accR * invTaps * keep, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max(accG * invTaps * keep, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max(accB * invTaps * keep, <f32>0.0));
      store<f32>(p + o + 12, accA * invTaps);
    }
  }

  if (blurAmt >= <f32>0.4) {
    copyN(tmp, p, n);
    const soft = bufp(2, n);
    blurChannels(tmp, soft, w, h, blurAmt, blurAmt, blurAmt, blurAmt, 2);
    copyN(p, tmp, n);
  } else if (edgeOn) {
    // Edge-only softening: outside edge_radius the result is pulled toward a
    // blurred copy, which hides the hard sampling breaks at the border.
    const soft = bufp(2, n);
    copyN(soft, p, n);
    const rad = Mathf.max(edgeF * <f32>0.02, <f32>0.5);
    blurChannels(soft, tmp, w, h, rad, rad, rad, rad, 2);
    for (let y = 0; y < h; y++) {
      const dy: f32 = <f32>y + 0.5 - halfH;
      for (let x = 0; x < w; x++) {
        const dx: f32 = <f32>x + 0.5 - halfW;
        const r = Mathf.sqrt(dx * dx + dy * dy);
        const m = clamp01((r - edgeR) / edgeF);
        if (m <= 0.0) continue;
        const o = <usize>((y * w + x) * 16);
        for (let c = 0; c < 4; c++) {
          const u = o + <usize>(c * 4);
          const a = load<f32>(p + u), b = load<f32>(soft + u);
          store<f32>(p + u, a + (b - a) * m);
        }
      }
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
