import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, screen, overlay, fbm2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-weave","name":"S_TextureWeave","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureWeave: crossed horizontal and vertical noise bands with independent frequency, octaves and drift, plus a sharpen pass and Sapphire's combine modes.","params":[
{"id":"frequency","name":"Frequency","type":"slider","default":20,"min":0.01,"max":200,"sliderMax":40,"decimals":3},
{"id":"h_freq_rel_x","name":"H Freq Rel X","type":"slider","default":0.2,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"h_octaves","name":"H Octaves","type":"slider","default":2,"min":1,"max":12,"decimals":0},
{"id":"h_speed_x","name":"H Speed X","type":"slider","default":1,"min":-10,"max":10,"sliderMax":4,"decimals":3},
{"id":"v_frequency","name":"V Frequency","type":"slider","default":1,"min":0.01,"max":200,"sliderMax":40,"decimals":3},
{"id":"v_freq_rel_y","name":"V Freq Rel Y","type":"slider","default":0.2,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"v_octaves","name":"V Octaves","type":"slider","default":2,"min":1,"max":12,"decimals":0},
{"id":"v_speed_y","name":"V Speed Y","type":"slider","default":0,"min":-10,"max":10,"sliderMax":4,"decimals":3},
{"id":"seed","name":"Seed","type":"slider","default":0.123,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.6667,0.5556]},
{"id":"shift_speed_x","name":"Shift Speed X","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"shift_speed_y","name":"Shift Speed Y","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"sharpen","name":"Sharpen","type":"slider","default":5.1,"min":0,"max":50,"sliderMax":20,"decimals":2},
{"id":"sharpen_width","name":"Sharpen Width","type":"slider","default":0.1,"min":0.001,"max":1,"decimals":4},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,0.243,0.025,0.025]},
{"id":"color0","name":"Color0","type":"color","default":[1,1,0.188,1]},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// One family of threads: a periodic profile across the axis the threads run
// perpendicular to, with the thread position wandered by noise so the weave is
// not a rigid comb. `sharpen` narrows the thread cross-section.
@inline function threads(across: f32, along: f32, freq: f32, oct: i32,
                         seed: f32, sharpen: f32): f32 {
  // Offset the row position by low-frequency noise along the thread.
  const wander = (fbm2(along * freq, <f32>0.37, oct, seed) - <f32>0.5) * <f32>0.35;
  const p = (across + wander) * freq;
  const f = p - Mathf.floor(p);
  // A round thread cross-section: 1 at the centre of the thread, 0 between.
  const d = Mathf.abs(f - <f32>0.5) * <f32>2.0;
  const k = sharpen <= <f32>0.0 ? <f32>1.0 : (<f32>1.0 + sharpen * <f32>5.0);
  return Mathf.pow(<f32>1.0 - d, k);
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
  const hRelX = Mathf.max(fp(params, 1), <f32>0.0001);
  const hOct = <i32>fp(params, 2);
  const hSpeedX = fp(params, 3);
  const vFreq = fp(params, 4);
  const vRelY = Mathf.max(fp(params, 5), <f32>0.0001);
  const vOct = <i32>fp(params, 6);
  const vSpeedY = fp(params, 7);
  const seed = fp(params, 8);
  const shx = fp(params, 9), shy = fp(params, 10);
  const shSpeedX = fp(params, 11), shSpeedY = fp(params, 12);
  const sharpen = fp(params, 13);
  const sharpenW = fp(params, 14);
  const bright1 = fp(params, 15);
  const c1r = fp(params, 16), c1g = fp(params, 17), c1b = fp(params, 18), c1a = fp(params, 19);
  const c0r = fp(params, 20), c0g = fp(params, 21), c0b = fp(params, 22), c0a = fp(params, 23);
  const offset0 = fp(params, 24);
  const bgBright = fp(params, 25);
  const combine = <i32>fp(params, 26);
  const inOpacity = <i32>fp(params, 27);
  const outOpacity = <i32>fp(params, 28);
  const blurMask = fp(params, 29);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  // Shift XY arrives in pixels; the thread field works in frame fractions, so
  // the shift is normalised here and the speed term stays in fractions too.
  const cx = shx * invBase + shSpeedX * t * <f32>0.1;
  const cy = shy * invBase + shSpeedY * t * <f32>0.1;
  const hOff = hSpeedX * t * <f32>0.1;
  const vOff = vSpeedY * t * <f32>0.1;
  // Thread aspect: H threads run along X so their profile is across Y, and V
  // threads are the mirror. Rel X / Rel Y stretch the noise that wanders each
  // family along its own axis, which is what turns a comb into a weave.
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;
  // Sharpen narrows the thread cross-section, so more of the field is dark.
  const sharp = clamp01(sharpen * <f32>0.02) * (sharpenW > <f32>0.0 ? <f32>1.0 : <f32>0.0);

  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y * invBase - cy);
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = (<f32>x * invBase - cx);

      const a = threads(py, px * hRelX + hOff, freq, hOct, seed, sharp);
      const b = threads(px, py * vRelY + vOff, vFreq, vOct, seed + <f32>37.0, sharp);
      // Both families are drawn as threads; the crossings are a little brighter
      // than the runs, which is what reads as a weave instead of a grid.
      let v = a > b ? a : b;
      const cross = a * b;
      v = v * (<f32>0.72 + <f32>0.28 * cross);
      v = v + offset0;

      const u = clamp01(v);
      const tr = (c0r + (c1r - c0r) * u) * bright1;
      const tg = (c0g + (c1g - c0g) * u) * bright1;
      const tb = (c0b + (c1b - c0b) * u) * bright1;
      const ta = c0a + (c1a - c0a) * u;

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
        vr = overlay(clamp01(br), clamp01(tr));
        vg = overlay(clamp01(bgg), clamp01(tg));
        vb = overlay(clamp01(bb), clamp01(tb));
        va = sa;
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

ec_set_manifest(MANIFEST);
