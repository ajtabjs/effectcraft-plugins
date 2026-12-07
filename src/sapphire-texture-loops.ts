import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, smoothstep, screen, fbm2, luma709
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-loops","name":"S_TextureLoops","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureLoops: concentric loop field with three extra loop sets of their own frequency, thickness, brightness and colour, animated phase and Sapphire's combine modes.","params":[
{"id":"frequency","name":"Frequency","type":"slider","default":3,"min":0.01,"max":100,"sliderMax":20,"decimals":3},
{"id":"loop_freq","name":"Loop Freq","type":"slider","default":4,"min":0,"max":50,"sliderMax":16,"decimals":3},
{"id":"phase_speed","name":"Phase Speed","type":"slider","default":0.1,"min":-10,"max":10,"sliderMax":2,"decimals":3},
{"id":"phase_start","name":"Phase Start","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"smooth","name":"Smooth","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"color0","name":"Color0","type":"color","default":[1,1,0.665,0.482]},
{"id":"loops_details","name":"Loops Details","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.5,0.5]},
{"id":"color1","name":"Color1","type":"color","default":[1,1,0.353,1]},
{"id":"frequency_rel_x","name":"Frequency Rel X","type":"slider","default":1,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"seed","name":"Seed","type":"slider","default":1,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"thickness","name":"Thickness","type":"slider","default":0.1,"min":0.001,"max":1,"decimals":4},
{"id":"softness","name":"Softness","type":"slider","default":0.2,"min":0,"max":1,"decimals":3},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"saturation","name":"Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"loops1_freq","name":"Loops1 Freq","type":"slider","default":1,"min":0,"max":50,"sliderMax":16,"decimals":3},
{"id":"loops2_freq","name":"Loops2 Freq","type":"slider","default":1,"min":0,"max":50,"sliderMax":16,"decimals":3},
{"id":"loops3_freq","name":"Loops3 Freq","type":"slider","default":1,"min":0,"max":50,"sliderMax":16,"decimals":3},
{"id":"loops1_thick","name":"Loops1 Thick","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"loops2_thick","name":"Loops2 Thick","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"loops3_thick","name":"Loops3 Thick","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"loops1_bright","name":"Loops1 Bright","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"loops2_bright","name":"Loops2 Bright","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"loops3_bright","name":"Loops3 Bright","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"loops1_color","name":"Loops1 Color","type":"color","default":[1,1,1,1]},
{"id":"loops2_color","name":"Loops2 Color","type":"color","default":[1,1,1,1]},
{"id":"loops3_color","name":"Loops3 Color","type":"color","default":[1,1,1,1]},
{"id":"invert","name":"Invert","type":"checkbox","default":false},
{"id":"combine_loops","name":"Combine Loops","type":"popup","options":["Add","Screen","Diff","Comp"],"default":0},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// One loop set: concentric rings around a centre. `details` displaces the ring
// radius with fractal noise so the loops are not perfect circles, and
// `thickness`/`softness` shape the ring profile: a thin bright tube fading to
// the background colour between rings.
@inline function loopField(rx: f32, ry: f32, freq: f32, phase: f32,
                           thick: f32, soft: f32, details: f32, seed: f32): f32 {
  const d = Mathf.sqrt(rx * rx + ry * ry);
  let t = d * freq + phase;
  if (details > 0.0) {
    t += (fbm2(rx * 6.0 + seed, ry * 6.0 - seed, 3, seed) - 0.5) * details * 2.0;
  }
  const r = t - Mathf.floor(t);
  const dist = r < 0.5 ? r : 1.0 - r;       // 0 on a ring, 0.5 between rings
  const w = thick < 0.001 ? <f32>0.001 : thick;
  const q = dist / w;
  if (q >= 1.0) return 0.0;
  const g: f32 = Mathf.exp(-q * q * 3.0);
  const hard: f32 = <f32>1.0 - q;
  const s: f32 = soft < 0.0 ? <f32>0.0 : (soft > 1.0 ? <f32>1.0 : soft);
  return hard + (g - hard) * s;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const freq = fp(params, 0);
  const loopFreq = fp(params, 1);
  const phaseSpeed = fp(params, 2);
  const phaseStart = fp(params, 3);
  const smooth = clamp01(fp(params, 4));
  const c0r = fp(params, 5), c0g = fp(params, 6), c0b = fp(params, 7), c0a = fp(params, 8);
  const details = fp(params, 9);
  const cx = fp(params, 10), cy = fp(params, 11);
  const c1r = fp(params, 12), c1g = fp(params, 13), c1b = fp(params, 14), c1a = fp(params, 15);
  const relX = Mathf.max(fp(params, 16), <f32>0.0001);
  const seed = fp(params, 17);
  const thickness = Mathf.max(fp(params, 18), <f32>0.001);
  const softness = clamp01(fp(params, 19));
  const bright1 = fp(params, 20);
  const offset0 = fp(params, 21);
  const sat = fp(params, 22);
  const l1f = fp(params, 23), l2f = fp(params, 24), l3f = fp(params, 25);
  const l1t = fp(params, 26), l2t = fp(params, 27), l3t = fp(params, 28);
  const l1b = fp(params, 29), l2b = fp(params, 30), l3b = fp(params, 31);
  const l1r = fp(params, 32), l1g = fp(params, 33), l1bl = fp(params, 34), l1a = fp(params, 35);
  const l2r = fp(params, 36), l2g = fp(params, 37), l2bl = fp(params, 38), l2a = fp(params, 39);
  const l3r = fp(params, 40), l3g = fp(params, 41), l3bl = fp(params, 42), l3a = fp(params, 43);
  const invert = fp(params, 44) >= 0.5;
  const combineLoops = <i32>fp(params, 45);
  const bgBright = fp(params, 46);
  const combine = <i32>fp(params, 47);
  const inOpacity = <i32>fp(params, 48);
  const outOpacity = <i32>fp(params, 49);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  const phase = (phaseStart + phaseSpeed * t) * <f32>6.2831853;
  const f0 = freq * loopFreq;
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;
  const satOn = Mathf.abs(sat - <f32>1.0) > <f32>0.0001;

  for (let y = 0; y < h; y++) {
    const dy: f32 = (<f32>y - cy) * invBase;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const dx: f32 = (<f32>x - cx) * invBase * relX;

      let v = loopField(dx, dy, f0, phase, thickness, softness, details, seed);
      // The three extra loop sets differ only in frequency, width and colour.
      // The extra loop sets are off when their thickness is zero; the default
      // preset leaves all three at 0 and they must contribute nothing.
      if (l1t > 0.0) {
        const a = loopField(dx, dy, f0 * l1f, phase * <f32>1.37, Mathf.max(l1t, <f32>0.001),
                            softness, details, seed + <f32>11.0) * l1b;
        v = blend(v, a, combineLoops);
      }
      if (l2t > 0.0) {
        const a = loopField(dx, dy, f0 * l2f, phase * <f32>0.71, Mathf.max(l2t, <f32>0.001),
                            softness, details, seed + <f32>23.0) * l2b;
        v = blend(v, a, combineLoops);
      }
      if (l3t > 0.0) {
        const a = loopField(dx, dy, f0 * l3f, phase * <f32>1.93, Mathf.max(l3t, <f32>0.001),
                            softness, details, seed + <f32>37.0) * l3b;
        v = blend(v, a, combineLoops);
      }

      if (smooth > 0.0) {
        const s = v * v * (<f32>3.0 - <f32>2.0 * v);
        v = v + (s - v) * smooth;
      }
      if (invert) v = <f32>1.0 - v;
      v = v + offset0;

      // Colour: Color0 where the field is 0, Color1 where it is 1.
      const u = clamp01(v);
      let tr = (c0r + (c1r - c0r) * u) * bright1;
      let tg = (c0g + (c1g - c0g) * u) * bright1;
      let tb = (c0b + (c1b - c0b) * u) * bright1;
      const ta = c0a + (c1a - c0a) * u;
      // Extra loop colours tint their share of the field.
      if (l1t > 0.0) { tr += l1r * l1b * u; tg += l1g * l1b * u; tb += l1bl * l1b * u; }
      if (l2t > 0.0) { tr += l2r * l2b * u; tg += l2g * l2b * u; tb += l2bl * l2b * u; }
      if (l3t > 0.0) { tr += l3r * l3b * u; tg += l3g * l3b * u; tb += l3bl * l3b * u; }

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
      const br = sr * bgBright, bgg = sg * bgBright, bb = sb * bgBright;

      let vr: f32, vg: f32, vb: f32, va: f32;
      if (combine == 0) {
        vr = tr; vg = tg; vb = tb;
        va = opaque ? <f32>1.0 : (ta < sa ? ta : sa);
      } else if (combine == 1) {
        vr = br * tr; vg = bgg * tg; vb = bb * tb; va = sa;
      } else if (combine == 2) {
        vr = br + tr; vg = bgg + tg; vb = bb + tb; va = sa;
      } else if (combine == 3) {
        vr = screen(clamp01(br), clamp01(tr));
        vg = screen(clamp01(bgg), clamp01(tg));
        vb = screen(clamp01(bb), clamp01(tb));
        va = sa;
      } else if (combine == 4) {
        vr = Mathf.abs(br - tr); vg = Mathf.abs(bgg - tg); vb = Mathf.abs(bb - tb); va = sa;
      } else {
        vr = br < 0.5 ? 2.0 * br * tr : 1.0 - 2.0 * (1.0 - br) * (1.0 - tr);
        vg = bgg < 0.5 ? 2.0 * bgg * tg : 1.0 - 2.0 * (1.0 - bgg) * (1.0 - tg);
        vb = bb < 0.5 ? 2.0 * bb * tb : 1.0 - 2.0 * (1.0 - bb) * (1.0 - tb);
        va = sa;
      }

      if (satOn) {
        // Channels must be saturated together: saturate() takes the current
        // triplet, so read them before any of them is overwritten.
        const l = luma709(vr, vg, vb);
        const nr = l + (vr - l) * sat;
        const ng = l + (vg - l) * sat;
        const nb2 = l + (vb - l) * sat;
        vr = nr; vg = ng; vb = nb2;
      }
      if (copyAlpha) va = sa;

      store<f32>(p + o, vr);
      store<f32>(p + o + 4, vg);
      store<f32>(p + o + 8, vb);
      store<f32>(p + o + 12, va);
    }
  }
  return 0;
}

@inline function blend(a: f32, b: f32, mode: i32): f32 {
  if (mode == 1) return screen(a < 0.0 ? 0.0 : (a > 1.0 ? 1.0 : a),
                               b < 0.0 ? 0.0 : (b > 1.0 ? 1.0 : b));
  if (mode == 2) return Mathf.abs(a - b);
  if (mode == 3) return a + b * (<f32>1.0 - a);
  return a + b;
}

ec_set_manifest(MANIFEST);
