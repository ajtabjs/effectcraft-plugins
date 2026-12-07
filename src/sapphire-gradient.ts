import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, smoothstep, screen, hash2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-gradient","name":"S_Gradient","category":"Color Correction","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Gradient: linear gradient between two points with smooth curve, noise, background brightness and mult/add/screen/gradient-only combine.","params":[
{"id":"start_xy","name":"Start XY","type":"point","default":[0.5,0.0]},
{"id":"end_xy","name":"End XY","type":"point","default":[0.5,1.0]},
{"id":"start_color","name":"Start Color","type":"color","default":[1,1,1,1]},
{"id":"end_color","name":"End Color","type":"color","default":[0,0,0,1]},
{"id":"swap_colors","name":"Swap Colors","type":"checkbox","default":false},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"add_noise","name":"Add Noise","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"smooth_curve","name":"Smooth Curve","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Grad Only","Mult","Add","Screen","Difference"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":1},
{"id":"mask_use","name":"Mask Use","type":"popup","options":["Luma","Alpha"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":0,"min":0,"max":100,"sliderMax":30,"decimals":2},
{"id":"show_start","name":"Show Start","type":"checkbox","default":true},
{"id":"show_end","name":"Show End","type":"checkbox","default":true}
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
  copyN(src, p, n);

  const x0 = fp(params, 0), y0 = fp(params, 1);
  const x1 = fp(params, 2), y1 = fp(params, 3);
  let cr0 = fp(params, 4), cg0 = fp(params, 5), cb0 = fp(params, 6), ca0 = fp(params, 7);
  let cr1 = fp(params, 8), cg1 = fp(params, 9), cb1 = fp(params, 10), ca1 = fp(params, 11);
  if (fp(params, 12) >= 0.5) {
    let t: f32;
    t = cr0; cr0 = cr1; cr1 = t;
    t = cg0; cg0 = cg1; cg1 = t;
    t = cb0; cb0 = cb1; cb1 = t;
    t = ca0; ca0 = ca1; ca1 = t;
  }
  const brightness = fp(params, 13);
  const noise = clamp01(fp(params, 14));
  const curve = clamp01(fp(params, 15));
  const bgBright = fp(params, 16);
  const combine = <i32>fp(params, 17);
  const inOpacity = <i32>fp(params, 18);
  const outOpacity = <i32>fp(params, 19);

  // The gradient runs along start->end; distance is measured in pixels so the
  // two points mean the same thing at any frame size.
  const dx = x1 - x0, dy = y1 - y0;
  const len2 = Mathf.max(dx * dx + dy * dy, <f32>0.000001);
  const inv = <f32>1.0 / len2;

  const opaque = inOpacity == 0;
  const copyInputAlpha = outOpacity == 1;

  for (let y = 0; y < h; y++) {
    const py: f32 = <f32>y;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = <f32>x;
      let t: f32 = ((px - x0) * dx + (py - y0) * dy) * inv;
      t = clamp01(t);
      if (curve > 0.0) {
        const s = t * t * (3.0 - 2.0 * t);
        t = t + (s - t) * curve;
      }

      let gr = cr0 + (cr1 - cr0) * t;
      let gg = cg0 + (cg1 - cg0) * t;
      let gb = cb0 + (cb1 - cb0) * t;
      let ga = ca0 + (ca1 - ca0) * t;

      if (noise > 0.0) {
        const nz = (hash2(px + <f32>0.5, py + <f32>0.5) - <f32>0.5) * noise;
        gr += nz; gg += nz; gb += nz;
      }
      gr *= brightness; gg *= brightness; gb *= brightness;

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);

      let vr: f32, vg: f32, vb: f32, va: f32;
      if (combine == 0) {
        vr = gr; vg = gg; vb = gb;
        va = opaque ? <f32>1.0 : ga;
      } else if (combine == 1) {
        vr = sr * gr * bgBright; vg = sg * gg * bgBright; vb = sb * gb * bgBright;
        va = sa;
      } else if (combine == 2) {
        vr = sr * bgBright + gr; vg = sg * bgBright + gg; vb = sb * bgBright + gb;
        va = sa;
      } else if (combine == 3) {
        vr = screen(clamp01(sr * bgBright), clamp01(gr));
        vg = screen(clamp01(sg * bgBright), clamp01(gg));
        vb = screen(clamp01(sb * bgBright), clamp01(gb));
        va = sa;
      } else {
        const ar = Mathf.abs(sr * bgBright - gr);
        const ag = Mathf.abs(sg * bgBright - gg);
        const ab = Mathf.abs(sb * bgBright - gb);
        vr = ar; vg = ag; vb = ab;
        va = sa;
      }

      if (!opaque && combine == 0 && ga < 1.0) {
        vr = vr * ga + sr * (1.0 - ga);
        vg = vg * ga + sg * (1.0 - ga);
        vb = vb * ga + sb * (1.0 - ga);
      }
      if (copyInputAlpha) va = sa;

      store<f32>(p + o, vr);
      store<f32>(p + o + 4, vg);
      store<f32>(p + o + 8, vb);
      store<f32>(p + o + 12, va);
    }
  }

  return 0;
}

ec_set_manifest(MANIFEST);
