import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blurChannels, PI } from "./core";

// S_Glint: threshold the bright parts, then stretch each of them along four axes
// at once — horizontal, vertical and the two diagonals. Every axis has its own
// length, so the same highlight can throw a long horizontal flare and a short
// diagonal one. The per-channel sizes offset the three colour copies of the
// streak, which is where the rainbow fringe comes from.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-glint","name":"S_Glint","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_Glint: four-axis anamorphic star streaks from thresholded highlights, with per-channel sizes, hue shift, blur and opacity control.","params":[
{"id":"brightness","name":"Brightness","type":"slider","default":0.05,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"hue_shift","name":"Hue Shift","type":"angle","default":0},
{"id":"scale_colors","name":"Scale Colors","type":"color","default":[1,1,1,1]},
{"id":"brightness_x","name":"Brightness X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"brightness_y","name":"Brightness Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"brightness_diag1","name":"Brightness Diag1","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"brightness_diag2","name":"Brightness Diag2","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"threshold","name":"Threshold","type":"slider","default":0.49,"min":0,"max":1,"decimals":4},
{"id":"threshold_add_color","name":"Threshold Add Color","type":"color","default":[1,0,0,1]},
{"id":"threshold_blur","name":"Threshold Blur","type":"slider","default":0,"min":0,"max":40,"sliderMax":20,"decimals":3},
{"id":"size","name":"Size","type":"slider","default":480,"min":0,"max":2000,"sliderMax":1000,"decimals":1},
{"id":"size_x","name":"Size X","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_y","name":"Size Y","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_diag1","name":"Size Diag1","type":"slider","default":0.75,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_diag2","name":"Size Diag2","type":"slider","default":0.75,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_red","name":"Size Red","type":"slider","default":0.5,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_green","name":"Size Green","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"size_blue","name":"Size Blue","type":"slider","default":1.5,"min":0,"max":4,"sliderMax":2,"decimals":4},
{"id":"blur_glint","name":"Blur Glint","type":"slider","default":0,"min":0,"max":40,"sliderMax":20,"decimals":3},
{"id":"affect_alpha","name":"Affect Alpha","type":"checkbox","default":true},
{"id":"glint_from_alpha","name":"Glint From Alpha","type":"checkbox","default":false},
{"id":"glint_under_source","name":"Glint Under Source","type":"checkbox","default":false},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"invert_matte","name":"Invert Matte","type":"checkbox","default":false},
{"id":"matte_type","name":"Matte Type","type":"popup","options":["Luma","Color","Alpha"],"default":0},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Generalised version of the above for any of the four axes. Lines are walked
// with integer steps, so the diagonals are exact rather than sampled.
@inline function tailAxis(dst: usize, src: usize, w: i32, h: i32,
                          axis: i32, decay: f32, fwd: bool): void {
  if (axis == 0) {
    for (let y = 0; y < h; y++) {
      let v: f32 = 0.0;
      const row = <usize>(y * w * 16);
      if (fwd) {
        for (let x = 0; x < w; x++) {
          const o = row + <usize>(x * 16);
          const s = load<f32>(src + o);
          v = s > v * decay ? s : v * decay;
          store<f32>(dst + o, v);
        }
      } else {
        for (let x = w - 1; x >= 0; x--) {
          const o = row + <usize>(x * 16);
          const s = load<f32>(src + o);
          v = s > v * decay ? s : v * decay;
          store<f32>(dst + o, v);
        }
      }
    }
  } else if (axis == 1) {
    for (let x = 0; x < w; x++) {
      let v: f32 = 0.0;
      if (fwd) {
        for (let y = 0; y < h; y++) {
          const o = <usize>(y * w * 16) + <usize>(x * 16);
          const s = load<f32>(src + o);
          v = s > v * decay ? s : v * decay;
          store<f32>(dst + o, v);
        }
      } else {
        for (let y = h - 1; y >= 0; y--) {
          const o = <usize>(y * w * 16) + <usize>(x * 16);
          const s = load<f32>(src + o);
          v = s > v * decay ? s : v * decay;
          store<f32>(dst + o, v);
        }
      }
    }
  }
  // Diagonal axes are handled by the caller's rotated pass; see tailDiag.
}

// Diagonal tails. `down` walks (x+1, y+1); the other walks (x+1, y-1). Each
// diagonal is started from the top/left and bottom/left borders so every pixel is
// visited exactly once per pass.
@inline function tailDiagFwd(dst: usize, src: usize, w: i32, h: i32,
                             down: bool, decay: f32): void {
  // Starts: whole left column, then the remaining top row (down) or bottom row.
  for (let s = 0; s < h + w - 1; s++) {
    let x0: i32, y0: i32;
    if (s < h) {
      x0 = 0;
      y0 = down ? s : (h - 1 - s);
    } else {
      x0 = s - h + 1;
      y0 = down ? 0 : (h - 1);
    }
    let v: f32 = 0.0;
    let x = x0, y = y0;
    while (x < w && y >= 0 && y < h) {
      const o = <usize>(y * w + x) * 16;
      const sv = load<f32>(src + o);
      v = sv > v * decay ? sv : v * decay;
      store<f32>(dst + o, v);
      x++; if (down) y++; else y--;
    }
  }
}

@inline function tailDiagBack(dst: usize, src: usize, w: i32, h: i32,
                              down: bool, decay: f32): void {
  // Walk the same lines from the far end instead.
  for (let s = 0; s < h + w - 1; s++) {
    let x0: i32, y0: i32;
    if (s < h) {
      x0 = 0;
      y0 = down ? s : (h - 1 - s);
    } else {
      x0 = s - h + 1;
      y0 = down ? 0 : (h - 1);
    }
    // Find the last pixel on this line first.
    let x = x0, y = y0, lx = x0, ly = y0;
    while (x < w && y >= 0 && y < h) { lx = x; ly = y; x++; if (down) y++; else y--; }
    let v: f32 = 0.0;
    x = lx; y = ly;
    while (x >= 0 && y >= 0 && y < h) {
      const o = <usize>(y * w + x) * 16;
      const sv = load<f32>(src + o);
      v = sv > v * decay ? sv : v * decay;
      store<f32>(dst + o, v);
      x--; if (down) y--; else y++;
    }
  }
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const seed = bufp(1, n);
  const tmp = bufp(2, n);
  const glint = bufp(3, n);
  copyN(src, p, n);

  const bright = fp(params, 0);
  const hue = fp(params, 1) * <f32>(PI / 180.0);
  const sR = fp(params, 2), sG = fp(params, 3), sB = fp(params, 4);
  const bX = fp(params, 6), bY = fp(params, 7), bD1 = fp(params, 8), bD2 = fp(params, 9);
  const threshold = clamp01(fp(params, 10));
  const addR = fp(params, 11), addG = fp(params, 12), addB = fp(params, 13);
  const thrBlur = fp(params, 15) * sc;
  const size = Mathf.max(fp(params, 16), <f32>0.0);
  const zX = fp(params, 17), zY = fp(params, 18), zD1 = fp(params, 19), zD2 = fp(params, 20);
  const zR = fp(params, 21), zG = fp(params, 22), zB = fp(params, 23);
  const blurGlint = fp(params, 24) * sc;
  const affectAlpha = fp(params, 25) >= 0.5;
  const fromAlpha = fp(params, 26) >= 0.5;
  const underSource = fp(params, 27) >= 0.5;
  const srcOpacity = clamp01(fp(params, 28));
  const bgBright = fp(params, 29);
  const invert = fp(params, 30) >= 0.5;
  const matteType = <i32>fp(params, 31);
  const opacity = <i32>(fp(params, 32));

  // Seed: threshold the highlights so only the specular cores are left.
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let l: f32;
    if (fromAlpha || matteType == 2) l = load<f32>(src + u + 12);
    else l = luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
    if (invert) l = <f32>1.0 - l;
    const v: f32 = l > threshold ? (l - threshold) : <f32>0.0;
    store<f32>(seed + u, v);
    store<f32>(seed + u + 4, v);
    store<f32>(seed + u + 8, v);
    store<f32>(seed + u + 12, v);
  }
  if (thrBlur >= <f32>0.3) blurChannels(seed, tmp, w, h, thrBlur, thrBlur, 0.0, 0.0, 2);

  // The four arms. `size` is in pixels at 1:1; the per-axis sizes scale each one.
  const reachBase = size * <f32>0.5 * sc;
  const rX = reachBase * zX, rY = reachBase * zY;
  const rD1 = reachBase * zD1, rD2 = reachBase * zD2;

  // Exponential tail. The decay is set so the arm is down to about 4% at its
  // stated reach: exp(-3) is close enough and keeps the fade smooth.
  const dec = (r: f32): f32 => r <= <f32>1.0 ? <f32>0.0 : <f32>1.0 - <f32>3.0 / r;

  const axA = bufp(4, n);
  const axB = bufp(5, n);
  const axC = bufp(6, n);
  for (let i = 0; i < n * 4; i++) store<f32>(glint + <usize>i, 0.0);

  // Four axes, each produced as the max of the two tail directions.
  for (let axis = 0; axis < 4; axis++) {
    let r: f32, gain: f32;
    if (axis == 0) { r = rX; gain = bX; }
    else if (axis == 1) { r = rY; gain = bY; }
    else if (axis == 2) { r = rD1; gain = bD1; }
    else { r = rD2; gain = bD2; }
    if (r < <f32>1.5 || gain <= <f32>0.0) continue;
    // One decay per pixel of reach on every axis. The diagonals walk integer
    // steps, so their arms come out at the same apparent length as the straight
    // ones instead of stretching to sqrt(2) times it.
    const d = dec(r);

    if (axis < 2) {
      tailAxis(axA, seed, w, h, axis, d, true);
      tailAxis(axB, seed, w, h, axis, d, false);
    } else {
      const down = axis == 2;
      tailDiagFwd(axA, seed, w, h, down, d);
      tailDiagBack(axB, seed, w, h, down, d);
    }
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      const a = load<f32>(axA + u), b = load<f32>(axB + u);
      const v = (a > b ? a : b) * gain;
      if (v > load<f32>(glint + u)) {
        store<f32>(glint + u, v);
        store<f32>(glint + u + 4, v);
        store<f32>(glint + u + 8, v);
        store<f32>(glint + u + 12, v);
      }
    }
  }

  // The core itself: the seed always shows even with every arm at zero reach.
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    const s0 = load<f32>(seed + u);
    if (s0 > load<f32>(glint + u)) {
      store<f32>(glint + u, s0);
      store<f32>(glint + u + 4, s0);
      store<f32>(glint + u + 8, s0);
      store<f32>(glint + u + 12, s0);
    }
  }

  if (blurGlint >= <f32>0.4) {
    copyN(axC, glint, n);
    blurChannels(axC, axA, w, h, blurGlint, blurGlint, 0.0, 0.0, 2);
    copyN(glint, axC, n);
  }

  // Per-channel size: reading the three channels at different radii from the
  // frame centre is the cheap version of three separate stars, and it is what
  // fringes the arms red/blue.
  const hueC = <f32>Mathf.cos(hue), hueS = <f32>Mathf.sin(hue);
  const opaqueAll = opacity == 0;
  const asPremult = opacity == 2;
  const cx = <f32>w * <f32>0.5, cy = <f32>h * <f32>0.5;
  const tintK = <f32>0.12;

  for (let y = 0; y < h; y++) {
    const dyc: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const dxc: f32 = <f32>x - cx;
      const o = <usize>((y * w + x) * 16);

      // The Size R/G/B sliders are ratios around 1, so the channel separation is
      // kept proportional to the frame rather than the raw slider value; a raw
      // factor of 1.5 would push blue half a frame away and paint the screen.
      const vR = sampleAt(glint, w, h, cx + dxc * (<f32>1.0 + (zR - <f32>1.0) * <f32>0.12),
                                       cy + dyc * (<f32>1.0 + (zR - <f32>1.0) * <f32>0.12));
      const vG = sampleAt(glint, w, h, cx + dxc * (<f32>1.0 + (zG - <f32>1.0) * <f32>0.12),
                                       cy + dyc * (<f32>1.0 + (zG - <f32>1.0) * <f32>0.12));
      const vB = sampleAt(glint, w, h, cx + dxc * (<f32>1.0 + (zB - <f32>1.0) * <f32>0.12),
                                       cy + dyc * (<f32>1.0 + (zB - <f32>1.0) * <f32>0.12));

      let gr = vR * sR, gg = vG * sG, gb = vB * sB;

      if (Mathf.abs(hue) > <f32>0.0001) {
        const nr = gr * hueC - gg * hueS;
        const ng = gr * hueS + gg * hueC;
        gr = nr; gg = ng;
      }
      gr *= bright; gg *= bright; gb *= bright;

      // Threshold Add Color tints only the hottest part of the streak; applying
      // it across the whole tail floods the frame with the tint colour.
      if (vR > <f32>0.35 || vG > <f32>0.35 || vB > <f32>0.35) {
        const core = vR > vG ? vR : vG;
        const c2 = core > vB ? core : vB;
        const tw = clamp01((c2 - <f32>0.35) * <f32>3.0) * tintK;
        gr += addR * tw;
        gg += addG * tw;
        gb += addB * tw;
      }

      const sr = load<f32>(src + o) * bgBright;
      const sg = load<f32>(src + o + 4) * bgBright;
      const sb = load<f32>(src + o + 8) * bgBright;
      const sa = load<f32>(src + o + 12);

      let orr: f32, org: f32, orb: f32;
      if (underSource) {
        orr = gr + sr * srcOpacity * (<f32>1.0 - clamp01(gr));
        org = gg + sg * srcOpacity * (<f32>1.0 - clamp01(gg));
        orb = gb + sb * srcOpacity * (<f32>1.0 - clamp01(gb));
      } else {
        orr = sr * srcOpacity + gr;
        org = sg * srcOpacity + gg;
        orb = sb * srcOpacity + gb;
      }

      const aMul: f32 = asPremult ? sa : <f32>1.0;
      let outA: f32 = opaqueAll ? <f32>1.0 : sa;
      if (affectAlpha) {
        const gA = clamp01(vG * bright);
        outA = clampf(outA + gA, <f32>0.0, <f32>1.0);
      }
      store<f32>(p + o, Mathf.max(orr * aMul, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max(org * aMul, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max(orb * aMul, <f32>0.0));
      store<f32>(p + o + 12, outA);
    }
  }
  return 0;
}

@inline function sampleAt(ptr: usize, w: i32, h: i32, fx: f32, fy: f32): f32 {
  let x0 = <i32>fx, y0 = <i32>fy;
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return 0.0;
  const tx = fx - <f32>x0, ty = fy - <f32>y0;
  const o00 = <usize>((y0 * w + x0) * 16);
  const o10 = <usize>((y0 * w + x0 + 1) * 16);
  const o01 = <usize>(((y0 + 1) * w + x0) * 16);
  const o11 = <usize>(((y0 + 1) * w + x0 + 1) * 16);
  const a0 = load<f32>(ptr + o00) + (load<f32>(ptr + o10) - load<f32>(ptr + o00)) * tx;
  const b0 = load<f32>(ptr + o01) + (load<f32>(ptr + o11) - load<f32>(ptr + o01)) * tx;
  return a0 + (b0 - a0) * ty;
}

ec_set_manifest(MANIFEST);
