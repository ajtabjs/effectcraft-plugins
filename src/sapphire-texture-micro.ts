import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, screen, overlay, fbm2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-micro","name":"S_TextureMicro","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureMicro: fine multi-octave grain with a boil speed, threshold and Sapphire's combine modes.","params":[
{"id":"frequency","name":"Frequency","type":"slider","default":5.5,"min":0.01,"max":200,"sliderMax":40,"decimals":3},
{"id":"frequency_rel_x","name":"Frequency Rel X","type":"slider","default":0.6,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"octaves","name":"Octaves","type":"slider","default":12,"min":1,"max":12,"decimals":0},
{"id":"seed","name":"Seed","type":"slider","default":0.234,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"details","name":"Details","type":"slider","default":0.43,"min":0,"max":1,"decimals":3},
{"id":"boil_speed","name":"Boil Speed","type":"slider","default":1,"min":0,"max":20,"sliderMax":4,"decimals":3},
{"id":"shift_start_x","name":"Shift Start X","type":"slider","default":0,"min":-1000,"max":1000,"decimals":2},
{"id":"shift_start_y","name":"Shift Start Y","type":"slider","default":20,"min":-1000,"max":1000,"decimals":2},
{"id":"shift_speed_x","name":"Shift Speed X","type":"slider","default":0,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"shift_speed_y","name":"Shift Speed Y","type":"slider","default":0,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"threshold","name":"Threshold","type":"slider","default":0.2,"min":0,"max":1,"decimals":3},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,1,1,0]},
{"id":"color0","name":"Color0","type":"color","default":[1,1,1,1]},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2},
{"id":"show_shift_start","name":"Show Shift Start","type":"checkbox","default":false}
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

  const freq = fp(params, 0);
  const relX = Mathf.max(fp(params, 1), <f32>0.0001);
  const oct = <i32>fp(params, 2);
  const seed = fp(params, 3);
  const details = clamp01(fp(params, 4));
  const boil = fp(params, 5);
  const sx0 = fp(params, 6), sy0 = fp(params, 7);
  const spdX = fp(params, 8), spdY = fp(params, 9);
  const threshold = clamp01(fp(params, 10));
  const bright1 = fp(params, 11);
  const c1r = fp(params, 12), c1g = fp(params, 13), c1b = fp(params, 14), c1a = fp(params, 15);
  const c0r = fp(params, 16), c0g = fp(params, 17), c0b = fp(params, 18), c0a = fp(params, 19);
  const offset0 = fp(params, 20);
  const bgBright = fp(params, 21);
  const combine = <i32>fp(params, 22);
  const inOpacity = <i32>fp(params, 23);
  const outOpacity = <i32>fp(params, 24);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  // Shift Start/Speed are in pixels of the composition.
  const ox = (sx0 + spdX * t) * invBase;
  const oy = (sy0 + spdY * t) * invBase;
  const f = freq;
  const fx = f * relX;
  // Boil re-seeds the field at a fixed rate so the grain shimmers in steps.
  const boilSeed = Mathf.floor(boil * t);
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;
  // Threshold clips the bottom of the field and stretches what is left back to
  // 0..1, so 0 leaves the noise alone and 0.9 keeps only the brightest grain.
  const k = <f32>1.0 - threshold;
  const kk = k < <f32>0.001 ? <f32>0.001 : k;

  for (let y = 0; y < h; y++) {
    const py: f32 = <f32>y * invBase + oy;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = <f32>x * invBase + ox;
      let v = fbm2(px * fx, py * f, oct, seed + boilSeed);
      // Details mixes the raw field toward its high-frequency octave.
      if (details > 0.0) {
        const hi = fbm2(px * fx * <f32>4.0, py * f * <f32>4.0, 2, seed + boilSeed + <f32>7.0);
        v = v + (hi - v) * details;
      }
      // Twelve octaves of value noise only span roughly 0.2..0.8: the fractal
      // sum contracts toward its mean. Stretching the field back out is what
      // lets Threshold and Color1 do anything at all; without it every grain
      // lands in a narrow band and the texture reads as a flat sheet.
      v = clamp01((v - <f32>0.5) * (<f32>1.0 + <f32>oct * <f32>0.12) + <f32>0.5);
      // Threshold clips the field, then renormalises so the range stays 0..1.
      const s: f32 = (v - threshold) / kk;
      v = s <= 0.0 ? 0.0 : (s >= 1.0 ? 1.0 : s);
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
