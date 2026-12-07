import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blurChannels, PI } from "./core";

// S_EmbossShiny: the matte's luminance becomes a height field. The surface
// normal is its gradient, a light is dropped in from Light Dir, and the result is
// diffuse shading plus a specular lobe. The specular is the "shiny" half — it is
// what turns a dull emboss into a lacquered, wet-looking relief.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-embossshiny","name":"S_EmbossShiny","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_EmbossShiny: bump-maps the matte and lights it with a diffuse plus specular term, with bump scale, threshold, smoothing and highlight size.","params":[
{"id":"light_dir_xy","name":"Light Dir XY","type":"point","default":[0.25,0.25]},
{"id":"brightness","name":"Brightness","type":"slider","default":1.4,"min":0,"max":6,"sliderMax":3,"decimals":3},
{"id":"light_color","name":"Light Color","type":"color","default":[1,1,1,1]},
{"id":"bumps_scale","name":"Bumps Scale","type":"slider","default":1,"min":0,"max":20,"sliderMax":10,"decimals":3},
{"id":"bumps_threshold","name":"Bumps Threshold","type":"slider","default":0,"min":0,"max":1,"decimals":4},
{"id":"bumps_smooth","name":"Bumps Smooth","type":"slider","default":0.5,"min":0,"max":20,"sliderMax":10,"decimals":3},
{"id":"subpixel_smooth","name":"Subpixel Smooth","type":"checkbox","default":true},
{"id":"hilight_brightness","name":"Hilight Brightness","type":"slider","default":0.8,"min":0,"max":8,"sliderMax":4,"decimals":4},
{"id":"hilight_size","name":"Hilight Size","type":"slider","default":0.5,"min":0,"max":1,"decimals":4},
{"id":"blur_matte","name":"Blur Matte","type":"slider","default":0,"min":0,"max":50,"sliderMax":25,"decimals":3},
{"id":"invert_matte","name":"Invert Matte","type":"checkbox","default":false},
{"id":"matte_use","name":"Matte Use","type":"popup","options":["Luma","Alpha"],"default":0},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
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
  const height2 = bufp(1, n);
  const tmp = bufp(2, n);
  const matte = bufp(3, n);
  copyN(src, p, n);

  // Light Dir XY is a direction, but the host hands points over in pixels. Each
  // axis is divided back out so the stored normalised direction survives an
  // anamorphic frame.
  const dirX = fp(params, 0) / <f32>w, dirY = fp(params, 1) / <f32>h;
  const bright = fp(params, 2);
  const lr = fp(params, 3), lg = fp(params, 4), lb = fp(params, 5);
  const bumpScale = fp(params, 6);
  const bumpThresh = clamp01(fp(params, 7));
  const bumpSmooth = fp(params, 8) * sc;
  const subpixel = fp(params, 9) >= 0.5;
  const hilightBright = fp(params, 10);
  const hilightSize = clamp01(fp(params, 11));
  const blurMatte = fp(params, 12) * sc;
  const invert = fp(params, 13) >= 0.5;
  const matteUse = <i32>fp(params, 14);
  const opacity = <i32>fp(params, 15);

  // Build the height field: luminance or alpha, optionally inverted and blurred.
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let v: f32;
    if (matteUse == 1) v = load<f32>(src + u + 12);
    else v = luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
    if (invert) v = <f32>1.0 - v;
    store<f32>(matte + u, v);
    store<f32>(matte + u + 4, v);
    store<f32>(matte + u + 8, v);
    store<f32>(matte + u + 12, v);
  }
  copyN(height2, matte, n);
  if (blurMatte >= <f32>0.3) blurChannels(height2, tmp, w, h, blurMatte, blurMatte, 0.0, 0.0, 2);
  // Bumps Smooth softens the height field itself, so the gradient comes out as
  // round shoulder rather than a hard crease.
  if (bumpSmooth >= <f32>0.3) blurChannels(height2, tmp, w, h, bumpSmooth, bumpSmooth, 0.0, 0.0, 2);

  // Threshold picks up only the matte's brighter parts as raised surface.
  const thrK = Mathf.max(<f32>1.0 - bumpThresh, <f32>0.001);
  if (bumpThresh > <f32>0.0001) {
    for (let o = 0; o < n * 4; o++) {
      const u = <usize>o;
      const v = load<f32>(height2 + u);
      const q = clamp01((v - bumpThresh) / thrK);
      store<f32>(height2 + u, q);
    }
  }

  // The light vector: the point gives a direction in XY, and the Z component is
  // fixed so the surface is lit from slightly above the viewer.
  let lx = dirX, ly = dirY;
  let ll = Mathf.sqrt(lx * lx + ly * ly);
  if (ll < <f32>0.0001) { lx = <f32>0.0; ly = <f32>-<f32>1.0; ll = <f32>1.0; }
  lx /= ll; ly /= ll;
  const lz: f32 = <f32>0.55;
  const lnorm = Mathf.sqrt(lx * lx + ly * ly + lz * lz);
  lx /= lnorm; ly /= lnorm;
  const lzN = lz / lnorm;

  // Specular exponent: small Highlight Size gives a tight, hot glint; large
  // spreads the lobe over the whole bump.
  const shininess = <f32>2.0 + (<f32>1.0 - hilightSize) * <f32>120.0;
  const step: i32 = subpixel ? 1 : 2;
  const bumpK = bumpScale * <f32>0.06;

  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;

  for (let y = 0; y < h; y++) {
    const ym = y - step < 0 ? 0 : y - step;
    const yp = y + step >= h ? h - 1 : y + step;
    for (let x = 0; x < w; x++) {
      const xm = x - step < 0 ? 0 : x - step;
      const xp = x + step >= w ? w - 1 : x + step;
      const hxm = load<f32>(height2 + <usize>((y * w + xm) * 16));
      const hxp = load<f32>(height2 + <usize>((y * w + xp) * 16));
      const hym = load<f32>(height2 + <usize>((ym * w + x) * 16));
      const hyp = load<f32>(height2 + <usize>((yp * w + x) * 16));

      // Surface normal from the height gradient (straight central differences).
      const gx = (hxp - hxm) * bumpK;
      const gy = (hyp - hym) * bumpK;
      let nx = -gx, ny = -gy, nz: f32 = <f32>1.0;
      const nl = Mathf.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= nl; ny /= nl; nz /= nl;

      // Diffuse.
      let ndl = nx * lx + ny * ly + nz * lzN;
      if (ndl < <f32>0.0) ndl = <f32>0.0;

      // Specular: half-vector between the light and the view direction (0,0,1).
      let hx = lx + <f32>0.0, hy = ly + <f32>0.0, hz = lzN + <f32>1.0;
      const hl = Mathf.sqrt(hx * hx + hy * hy + hz * hz);
      hx /= hl; hy /= hl; hz /= hl;
      let ndh = nx * hx + ny * hy + nz * hz;
      if (ndh < <f32>0.0) ndh = <f32>0.0;
      let spec: f32 = <f32>0.0;
      if (ndl > <f32>0.0) {
        // The lobe is gated by the local slope: a perfectly flat area has no
        // facet to catch the light, and without the gate the whole background
        // glints just as hard as the relief does.
        const slope = clamp01(Mathf.sqrt(gx * gx + gy * gy) * <f32>6.0);
        spec = <f32>Mathf.pow(ndh, shininess) * hilightBright * slope;
      }

      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4),
            sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);

      // The relief itself is the diffuse term modulating the source colour.
      const dR = sr * (ndl * <f32>0.85 + <f32>0.15) * bright;
      const dG = sg * (ndl * <f32>0.85 + <f32>0.15) * bright;
      const dB = sb * (ndl * <f32>0.85 + <f32>0.15) * bright;

      const aMul: f32 = asPremult ? sa : <f32>1.0;
      const outA: f32 = opaqueAll ? <f32>1.0 : sa;
      store<f32>(p + o, Mathf.max((dR + lr * spec) * aMul, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max((dG + lg * spec) * aMul, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max((dB + lb * spec) * aMul, <f32>0.0));
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
