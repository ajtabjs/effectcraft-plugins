import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, smoothstep, screen, blurChannels, PI
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-vignette","name":"S_Vignette","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Vignette: ellipse or rectangle vignette with soft edge, rotation, blur and composite/multiply/add/screen combine modes.","params":[
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"squareness","name":"Squareness","type":"slider","default":0,"min":0,"max":1,"decimals":2},
{"id":"radius","name":"Radius","type":"slider","default":0.9,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"rel_height","name":"Rel Height","type":"slider","default":0.75,"min":0.05,"max":4,"sliderMax":2,"decimals":2},
{"id":"rel_width","name":"Rel Width","type":"slider","default":1,"min":0.05,"max":4,"sliderMax":2,"decimals":2},
{"id":"rotate","name":"Rotate","type":"angle","default":0},
{"id":"edge_softness","name":"Edge Softness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"smooth_curve","name":"Smooth Curve","type":"slider","default":0.4,"min":0,"max":1,"decimals":2},
{"id":"color","name":"Color","type":"color","default":[0,0,0,1]},
{"id":"opacity","name":"Opacity","type":"slider","default":1,"min":0,"max":2,"sliderMax":1,"decimals":2},
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":0,"min":0,"max":1,"sliderMax":0.2,"decimals":3},
{"id":"blur_inside","name":"Blur Inside","type":"checkbox","default":false},
{"id":"source_brightness","name":"Source Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"combine","name":"Combine","type":"popup","options":["Composite","Mult","Add","Screen","Subtract Inv","Vignette Only"],"default":0}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const blur = bufp(1, n);
  const tmp = bufp(2, n);
  copyN(src, p, n);

  const cx = fp(params, 0), cy = fp(params, 1);
  const squareness = clamp01(fp(params, 2));
  const radius = Mathf.max(fp(params, 3), <f32>0.0001);
  const relH = Mathf.max(fp(params, 4), <f32>0.01);
  const relW = Mathf.max(fp(params, 5), <f32>0.01);
  const rotDeg = fp(params, 6);
  const soft = Mathf.max(fp(params, 7), <f32>0.0001);
  const curve = clamp01(fp(params, 8));
  const cr = fp(params, 9), cg = fp(params, 10), cb = fp(params, 11), ca = fp(params, 12);
  const opacity = fp(params, 13);
  const blurAmount = fp(params, 14);
  const blurInside = fp(params, 15) >= 0.5;
  const srcBright = fp(params, 16);
  const combine = <i32>fp(params, 17);

  const base = <f32>Mathf.max(<f32>w, <f32>h) * 0.5;
  const a = radius * relW * base;
  const b = radius * relH * base;
  const rad = rotDeg * <f32>(PI / 180.0);
  const cs = Mathf.cos(rad), sn = Mathf.sin(rad);

  if (blurAmount > 0.0) {
    copyN(blur, src, n);
    const rr = Mathf.min(blurAmount * <f32>Mathf.max(<f32>w, <f32>h) * 0.25, <f32>96.0);
    blurChannels(blur, tmp, w, h, rr, rr, rr, rr, 2);
  }

  for (let y = 0; y < h; y++) {
    const dy: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const dx: f32 = <f32>x - cx;
      const rx = dx * cs + dy * sn;
      const ry = dy * cs - dx * sn;
      const ex = rx / a, ey = ry / b;
      const ellipse = Mathf.sqrt(ex * ex + ey * ey);
      const box = Mathf.max(Mathf.abs(ex), Mathf.abs(ey));
      const d = ellipse + (box - ellipse) * squareness;

      // 0 well inside, 1 outside the soft edge band.
      let t = clamp01((d - (1.0 - soft)) / (soft * 2.0));
      if (curve > 0.0) {
        const s = t * t * (3.0 - 2.0 * t);
        t = t + (s - t) * curve;
      }
      const m = t * clamp01(opacity);

      const o = <usize>((y * w + x) * 16);
      let vr = load<f32>(src + o) * srcBright;
      let vg = load<f32>(src + o + 4) * srcBright;
      let vb = load<f32>(src + o + 8) * srcBright;
      let va = load<f32>(src + o + 12);

      if (blurAmount > 0.0) {
        const bm: f32 = blurInside ? (1.0 - m) : m;
        if (bm > 0.0) {
          vr += (load<f32>(blur + o) * srcBright - vr) * bm;
          vg += (load<f32>(blur + o + 4) * srcBright - vg) * bm;
          vb += (load<f32>(blur + o + 8) * srcBright - vb) * bm;
          va += (load<f32>(blur + o + 12) - va) * bm;
        }
      }

      let mr: f32, mg: f32, mb: f32;
      if (combine == 0) {
        mr = cr; mg = cg; mb = cb;
      } else if (combine == 1) {
        mr = vr * cr; mg = vg * cg; mb = vb * cb;
      } else if (combine == 2) {
        mr = vr + cr; mg = vg + cg; mb = vb + cb;
      } else if (combine == 3) {
        mr = screen(clamp01(vr), cr); mg = screen(clamp01(vg), cg); mb = screen(clamp01(vb), cb);
      } else if (combine == 4) {
        mr = vr - (1.0 - cr); mg = vg - (1.0 - cg); mb = vb - (1.0 - cb);
      } else {
        mr = 1.0; mg = 1.0; mb = 1.0;
      }

      vr += (mr - vr) * m;
      vg += (mg - vg) * m;
      vb += (mb - vb) * m;
      if (combine == 0 && m > 0.0) va += (clamp01(ca) - va) * m;

      store<f32>(p + o, vr);
      store<f32>(p + o + 4, vg);
      store<f32>(p + o + 8, vb);
      store<f32>(p + o + 12, va);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
