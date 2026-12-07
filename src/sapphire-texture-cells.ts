import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, screen, overlay, luma709 } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-texture-cells","name":"S_TextureCells","category":"Generate","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_TextureCells: Voronoi cell field with soft walls, rotating centres and Sapphire's combine modes.","params":[
{"id":"frequency","name":"Frequency","type":"slider","default":16,"min":0.01,"max":200,"sliderMax":40,"decimals":3},
{"id":"frequency_rel_x","name":"Frequency Rel X","type":"slider","default":1,"min":0.01,"max":10,"sliderMax":4,"decimals":3},
{"id":"seed","name":"Seed","type":"slider","default":0.234,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"rotate_centers","name":"Rotate Centers","type":"slider","default":0,"min":-360,"max":360,"decimals":2},
{"id":"rotate_speed","name":"Rotate Speed","type":"slider","default":-90,"min":-720,"max":720,"sliderMax":180,"decimals":2},
{"id":"shift_xy","name":"Shift XY","type":"point","default":[0.6667,0.7407]},
{"id":"brightness1","name":"Brightness1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"color1","name":"Color1","type":"color","default":[1,1,1,1]},
{"id":"color0","name":"Color0","type":"color","default":[1,0.494,0,1]},
{"id":"offset0","name":"Offset0","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"invert","name":"Invert","type":"checkbox","default":false},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"combine","name":"Combine","type":"popup","options":["Texture Only","Mult","Add","Screen","Difference","Overlay"],"default":0},
{"id":"input_opacity","name":"Input Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"output_opacity","name":"Output Opacity","type":"popup","options":["All Opaque","Copy From Input"],"default":0},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Cell field: the wall between two cells is bright, the cell interior is dark.
// `soft` widens the wall by pushing the F2-F1 gradient through a ramp.
@inline function cellField(x: f32, y: f32, seed: f32, soft: f32): f32 {
  const xf = Mathf.floor(x), yf = Mathf.floor(y);
  let f1: f32 = 8.0, f2: f32 = 8.0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xf + <f32>i, cy = yf + <f32>j;
      const jx = Mathf.sin(cx * <f32>127.1 + cy * <f32>311.7 + seed * <f32>74.7) * <f32>43758.5453;
      const jy = Mathf.sin(cx * <f32>269.5 + cy * <f32>183.3 + seed * <f32>51.3) * <f32>43758.5453;
      const ox = jx - Mathf.floor(jx);
      const oy = jy - Mathf.floor(jy);
      const dx = cx + ox - x;
      const dy = cy + oy - y;
      const d = dx * dx + dy * dy;
      if (d < f1) { f2 = f1; f1 = d; }
      else if (d < f2) { f2 = d; }
    }
  }
  // The gap is measured in cell units, so the wall width is a fraction of a
  // cell and the texture scales with Frequency instead of the pixel grid.
  const gap = Mathf.sqrt(f2) - Mathf.sqrt(f1);
  // gap is zero on the wall between two cells and grows into the cell body, so
  // the wall is 1 and the interior falls to 0.
  let t: f32 = <f32>1.0 - gap / soft;
  if (t < 0.0) t = 0.0;
  return t * t * (<f32>3.0 - <f32>2.0 * t);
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
  const relX = Mathf.max(fp(params, 1), <f32>0.0001);
  const seed = fp(params, 2);
  const rotStart = fp(params, 3);
  const rotSpeed = fp(params, 4);
  const cx = fp(params, 5), cy = fp(params, 6);
  const bright1 = fp(params, 7);
  const c1r = fp(params, 8), c1g = fp(params, 9), c1b = fp(params, 10), c1a = fp(params, 11);
  const c0r = fp(params, 12), c0g = fp(params, 13), c0b = fp(params, 14), c0a = fp(params, 15);
  const offset0 = fp(params, 16);
  const invert = fp(params, 17) >= 0.5;
  const bgBright = fp(params, 18);
  const combine = <i32>fp(params, 19);
  const inOpacity = <i32>fp(params, 20);
  const outOpacity = <i32>fp(params, 21);
  const blurMask = fp(params, 22);

  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const t = <f32>time;
  // Rotation happens around the shift point, in fractions of the short side.
  const ang = (rotStart + rotSpeed * t) * <f32>0.0174533;
  const ca = Mathf.cos(ang), sa = Mathf.sin(ang);
  const f = freq;
  const soft = <f32>0.12 + clamp01(blurMask * <f32>0.005) * <f32>0.8;
  const opaque = inOpacity == 0;
  const copyAlpha = outOpacity == 1;

  for (let y = 0; y < h; y++) {
    const vy: f32 = (<f32>y - cy) * invBase;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const vx0: f32 = (<f32>x - cx) * invBase;
      // Rotate into cell space, then squash X by the relative frequency.
      const vx: f32 = (vx0 * ca - vy * sa) * f * relX;
      const vy2: f32 = (vx0 * sa + vy * ca) * f;

      let v = cellField(vx, vy2, seed, soft);
      if (invert) v = <f32>1.0 - v;
      v = v + offset0;

      const u = clamp01(v);
      const tr = (c0r + (c1r - c0r) * u) * bright1;
      const tg = (c0g + (c1g - c0g) * u) * bright1;
      const tb = (c0b + (c1b - c0b) * u) * bright1;
      const ta = c0a + (c1a - c0a) * u;

      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa2 = load<f32>(src + o + 12);
      const br = sr * bgBright, bgg = sg * bgBright, bb = sb * bgBright;

      let vr: f32, vg: f32, vb: f32, va: f32;
      if (combine == 0) {
        vr = tr; vg = tg; vb = tb;
        va = opaque ? <f32>1.0 : (ta < sa2 ? ta : sa2);
      } else if (combine == 1) {
        vr = br * tr; vg = bgg * tg; vb = bb * tb; va = sa2;
      } else if (combine == 2) {
        vr = br + tr; vg = bgg + tg; vb = bb + tb; va = sa2;
      } else if (combine == 3) {
        vr = screen(clamp01(br), clamp01(tr));
        vg = screen(clamp01(bgg), clamp01(tg));
        vb = screen(clamp01(bb), clamp01(tb));
        va = sa2;
      } else if (combine == 4) {
        vr = Mathf.abs(br - tr); vg = Mathf.abs(bgg - tg); vb = Mathf.abs(bb - tb); va = sa2;
      } else {
        vr = overlay(clamp01(br), clamp01(tr));
        vg = overlay(clamp01(bgg), clamp01(tg));
        vb = overlay(clamp01(bb), clamp01(tb));
        va = sa2;
      }
      if (copyAlpha) va = sa2;

      store<f32>(p + o, vr);
      store<f32>(p + o + 4, vg);
      store<f32>(p + o + 8, vb);
      store<f32>(p + o + 12, va);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
