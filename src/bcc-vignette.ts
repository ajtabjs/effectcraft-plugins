import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, smoothstep, screen, blurChannels, PI
} from "./core";

// BCC Vignette: darkens (or blurs) everything outside an ellipse or rectangle
// centred on `center`. Radius is a percentage of the frame's half-extent, so
// 100% reaches the edge midpoints; squareness folds the ellipse into a box and
// stretch makes it taller than it is wide.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-vignette","name":"BCC Vignette","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Vignette: colour or blur vignette with squareness, softness, stretch and rotation, in five combine modes.","params":[
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"style","name":"Style","type":"popup","options":["Color","Blur","Color and Blur"],"default":0},
{"id":"radius","name":"Radius","type":"slider","default":50,"min":0,"max":200,"sliderMax":150},
{"id":"color","name":"Vignette Color","type":"color","default":[0,0,0,1]},
{"id":"color_opacity","name":"Vignette Color Opacity","type":"slider","default":70,"min":0,"max":100},
{"id":"blur_offset","name":"Blur Offset","type":"slider","default":0,"min":-100,"max":100},
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":20,"min":0,"max":200},
{"id":"squareness","name":"Squareness","type":"slider","default":0,"min":0,"max":100},
{"id":"softness","name":"Softness","type":"slider","default":60,"min":0,"max":100},
{"id":"smooth_softness","name":"Smooth Softness","type":"slider","default":40,"min":0,"max":100},
{"id":"legacy_softness","name":"Use Legacy Softness","type":"checkbox","default":false},
{"id":"stretch","name":"Stretch","type":"slider","default":0,"min":-100,"max":100},
{"id":"rotate","name":"Rotate","type":"angle","default":0},
{"id":"source_intensity","name":"Source Intensity","type":"slider","default":100,"min":0,"max":200},
{"id":"combine","name":"Combine","type":"popup","options":["Composite","Mult","Add","Screen","Subtract Inv"],"default":0},
{"id":"mix","name":"Mix with Original","type":"slider","default":100,"min":0,"max":100}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;

  const src = bufp(0, n);
  const blurred = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);

  const cx = fp(params, 0), cy = fp(params, 1);
  const style = <i32>Mathf.round(fp(params, 2));
  const radius = Mathf.max(fp(params, 3) * <f32>0.01, <f32>1e-4);
  const cr = fp(params, 4), cg = fp(params, 5), cb = fp(params, 6);
  const cop = clamp01(fp(params, 8) * <f32>0.01);
  const blurOffset = fp(params, 9) * <f32>0.01;
  const blurAmount = fp(params, 10);
  const square = clamp01(fp(params, 11) * <f32>0.01);
  const soft = clamp01(fp(params, 12) * <f32>0.01);
  const smoothSoft = clamp01(fp(params, 13) * <f32>0.01);
  const legacy = fp(params, 14) >= 0.5;
  const stretch = fp(params, 15) * <f32>0.01;
  const rot = fp(params, 16) * <f32>(PI / 180.0);
  const srcGain = Mathf.max(fp(params, 17), <f32>0.0) * <f32>0.01;
  const combine = <i32>Mathf.round(fp(params, 18));
  const mix = clamp01(fp(params, 19) * <f32>0.01);

  // Radius lives in half-frame units, so a circle stays a circle on any
  // aspect: the two axes are normalised by their own half extent first.
  // radius is a fraction of the half-frame, so 0.5 is a quarter-frame radius.
  const halfMin = <f32>(w < h ? w : h) * 0.5;
  const vScale: f32 = 1.0 + stretch;
  const farY: f32 = vScale > 0.05 ? vScale : <f32>0.05;

  const doBlur = style == 1 || style == 2;
  if (doBlur && blurAmount > 0.0) {
    copyN(blurred, src, n);
    const amount = blurAmount * <f32>0.01 * <f32>(w < h ? w : h) * <f32>0.12 * <f32>scale;
    const rr = Mathf.min(Mathf.max(amount, <f32>0.0), <f32>200.0);
    blurChannels(blurred, tmp, w, h, rr, rr, rr, rr, 2);
  }

  // Softness is the width of the transition band in radius units. Legacy mode
  // uses a shallow linear ramp instead of the smooth one.
  const band = Mathf.max(soft, <f32>0.002) * 1.4;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);

      // Pixel position relative to the centre, in half-frame units.
      let ux = (<f32>x + 0.5 - cx) / <f32>halfMin;
      let uy = (<f32>y + 0.5 - cy) / farY / <f32>halfMin;
      if (rot != 0.0) {
        const cs = <f32>Mathf.cos(rot), sn = <f32>Mathf.sin(rot);
        const rx = ux * cs - uy * sn;
        const ry = ux * sn + uy * cs;
        ux = <f32>rx; uy = <f32>ry;
      }
      const nx: f32 = ux / radius, ny: f32 = uy / radius;
      const ellipse: f32 = Mathf.sqrt(nx * nx + ny * ny);
      const box: f32 = Mathf.max(<f32>Mathf.abs(nx), <f32>Mathf.abs(ny));
      const d = ellipse + (box - ellipse) * square;

      // k 0 inside the shape, 1 fully outside.
      let k: f32;
      if (legacy) {
        k = clamp01((d - (1.0 - band)) / (band * 2.0));
      } else {
        k = smoothstep(1.0 - band, 1.0 + band, d);
        if (smoothSoft > 0.0) {
          const s = k * k * (3.0 - 2.0 * k);
          k = k + (s - k) * smoothSoft;
        }
      }

      // Per-pixel blur amount: only outside the shape, offset shifts the ramp.
      const kb = clamp01(k + blurOffset);

      let rr = load<f32>(src + o) * srcGain;
      let rg = load<f32>(src + o + 4) * srcGain;
      let rb = load<f32>(src + o + 8) * srcGain;
      const ra = load<f32>(src + o + 12);

      // Colour part: blend towards the vignette colour by opacity.
      if (style == 0 || style == 2) {
        const a = k * cop;
        if (combine == 0) {
          rr = rr + (cr - rr) * a;
          rg = rg + (cg - rg) * a;
          rb = rb + (cb - rb) * a;
        } else if (combine == 1) {
          rr = rr * (1.0 + (cr - 1.0) * a);
          rg = rg * (1.0 + (cg - 1.0) * a);
          rb = rb * (1.0 + (cb - 1.0) * a);
        } else if (combine == 2) {
          rr += cr * a; rg += cg * a; rb += cb * a;
        } else if (combine == 3) {
          const sr = clamp01(rr), sg = clamp01(rg), sb = clamp01(rb);
          rr = sr + (screen(sr, clamp01(cr)) - sr) * a;
          rg = sg + (screen(sg, clamp01(cg)) - sg) * a;
          rb = sb + (screen(sb, clamp01(cb)) - sb) * a;
        } else {
          rr -= (1.0 - cr) * a;
          rg -= (1.0 - cg) * a;
          rb -= (1.0 - cb) * a;
        }
      }

      // Blur part: pull towards the blurred copy where kb is set.
      if (doBlur && blurAmount > 0.0 && kb > 0.0) {
        rr = rr + (load<f32>(blurred + o) * srcGain - rr) * kb;
        rg = rg + (load<f32>(blurred + o + 4) * srcGain - rg) * kb;
        rb = rb + (load<f32>(blurred + o + 8) * srcGain - rb) * kb;
      }

      const sr0 = load<f32>(src + o);
      const sg0 = load<f32>(src + o + 4);
      const sb0 = load<f32>(src + o + 8);
      store<f32>(p + o, sr0 + (rr - sr0) * mix);
      store<f32>(p + o + 4, sg0 + (rg - sg0) * mix);
      store<f32>(p + o + 8, sb0 + (rb - sb0) * mix);
      store<f32>(p + o + 12, ra);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
