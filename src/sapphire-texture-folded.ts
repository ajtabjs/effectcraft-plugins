import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, screen, overlay, fbm2 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-folded","name":"S_TextureFolded","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureFolded: fractal noise folded back on itself by a second noise field, giving layered creased bands.","params":[
{"id":"frequency","name":"Frequency","type":"slider","default":4,"min":0.01,"max":200,"sliderMax":40,"decimals":3},
{"id":"frequency_rel_x","name":"Frequency Rel X","type":"slider","default":1,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"octaves","name":"Octaves","type":"slider","default":1,"min":1,"max":12,"decimals":0},
{"id":"seed","name":"Seed","type":"slider","default":0.432,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"fold_amp","name":"Fold Amp","type":"slider","default":72,"min":0,"max":400,"sliderMax":100,"decimals":2},
{"id":"fold_freq","name":"Fold Freq","type":"slider","default":0.5,"min":0.001,"max":20,"sliderMax":6,"decimals":4},
{"id":"fold_octaves","name":"Fold Octaves","type":"slider","default":1,"min":1,"max":12,"decimals":0},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.5,0.5]},
{"id":"fold_start_x","name":"Fold Start X","type":"slider","default":0,"min":-1000,"max":1000,"decimals":3},
{"id":"fold_start_y","name":"Fold Start Y","type":"slider","default":0,"min":-1000,"max":1000,"decimals":3},
{"id":"fold_speed_x","name":"Fold Speed X","type":"slider","default":960,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"fold_speed_y","name":"Fold Speed Y","type":"slider","default":0,"min":-2000,"max":2000,"sliderMax":400,"decimals":2},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,0.874,0.394,0.394]},
{"id":"color0","name":"Color0","type":"color","default":[1,0.482,0,1]},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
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
  const foldAmp = fp(params, 4);
  const foldFreq = fp(params, 5);
  const foldOct = <i32>fp(params, 6);
  const cx = fp(params, 7), cy = fp(params, 8);
  const fStartX = fp(params, 9), fStartY = fp(params, 10);
  const fSpeedX = fp(params, 11), fSpeedY = fp(params, 12);
  const bright1 = fp(params, 13);
  const c1r = fp(params, 14), c1g = fp(params, 15), c1b = fp(params, 16), c1a = fp(params, 17);
  const c0r = fp(params, 18), c0g = fp(params, 19), c0b = fp(params, 20), c0a = fp(params, 21);
  const offset0 = fp(params, 22);
  const bgBright = fp(params, 23);
  const combine = <i32>fp(params, 24);
  const inOpacity = <i32>fp(params, 25);
  const outOpacity = <i32>fp(params, 26);
  const blurMask = fp(params, 27);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  // Fold Amp is in pixels of the composition; normalise it like a fraction.
  const amp = foldAmp * invBase;
  const fx = (fStartX + fSpeedX * t) * invBase * <f32>0.1;
  const fy = (fStartY + fSpeedY * t) * invBase * <f32>0.1;
  const f = freq * relX;
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;

  for (let y = 0; y < h; y++) {
    const py: f32 = (<f32>y - cy) * invBase;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px: f32 = (<f32>x - cx) * invBase;

      // The fold field displaces the sample position of the base noise.
      const dx = (fbm2(px * foldFreq + fx, py * foldFreq + fy, foldOct, seed + <f32>7.0) - <f32>0.5) * amp;
      const dy = (fbm2(px * foldFreq - fy, py * foldFreq - fx, foldOct, seed + <f32>19.0) - <f32>0.5) * amp;
      let v = fbm2((px + dx) * f, (py + dy) * f, oct, seed);
      // Folding: reflect the value across 0.5 as the displacement grows so
      // creases appear where the noise field doubles back.
      const fold = Mathf.abs(v - <f32>0.5) * <f32>2.0;
      v = v + (fold - v) * clamp01(amp * <f32>4.0);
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
