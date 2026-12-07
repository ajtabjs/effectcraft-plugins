import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, luma709, blurChannels, fbm2 } from "./core";

// S_EdgeRays: rays cast from the edges of the silhouette rather than from a
// point. The edge field is the gradient magnitude of a blurred luma copy; every
// pixel then marches toward its nearest bright edge and takes the strongest
// value along the way, which fans the light out perpendicular to the contour.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-edgerays","name":"S_EdgeRays","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_EdgeRays: light rays that fan out from the edges of the image's matte, with per-channel reach, edge thickness, shimmer and atmosphere.","params":[
{"id":"center_xy","name":"Center XY","type":"point","default":[0.5,0.5]},
{"id":"edge_thickness","name":"Edge Thickness","type":"slider","default":10.56,"min":0,"max":60,"sliderMax":30,"decimals":3},
{"id":"edge_brightness","name":"Edge Brightness","type":"slider","default":0.8,"min":0,"max":6,"sliderMax":3,"decimals":3},
{"id":"edge_subpixel","name":"Edge Subpixel","type":"checkbox","default":true},
{"id":"rays_length","name":"Rays Length","type":"slider","default":0.75,"min":0,"max":3,"sliderMax":1.5,"decimals":4},
{"id":"length_red","name":"Length Red","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"length_green","name":"Length Green","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"length_blue","name":"Length Blue","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"reverse_rays","name":"Reverse Rays","type":"checkbox","default":false},
{"id":"rays_brightness","name":"Rays Brightness","type":"slider","default":0.55,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"blur_rays","name":"Blur Rays","type":"slider","default":1,"min":0,"max":20,"sliderMax":8,"decimals":3},
{"id":"rays_color","name":"Rays Color","type":"color","default":[1,1,1,1]},
{"id":"shimmer","name":"Shimmer","type":"checkbox","default":false},
{"id":"shimmer_amp","name":"Shimmer Amp","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"shimmer_freq","name":"Shimmer Freq","type":"slider","default":40,"min":0,"max":400,"sliderMax":100,"decimals":2},
{"id":"shimmer_seed","name":"Shimmer Seed","type":"slider","default":0.123,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"atmosphere","name":"Atmosphere","type":"checkbox","default":false},
{"id":"atmosphere_amp","name":"Atmosphere Amp","type":"slider","default":0.5,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"atmosphere_freq","name":"Atmosphere Freq","type":"slider","default":1,"min":0.01,"max":20,"sliderMax":6,"decimals":3},
{"id":"atmosphere_speed","name":"Atmosphere Speed","type":"slider","default":1,"min":-8,"max":8,"sliderMax":4,"decimals":3},
{"id":"source_opacity","name":"Source Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"bg_brightness","name":"Bg Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"matte_type","name":"Matte Type","type":"popup","options":["Luma","Color","Alpha"],"default":2},
{"id":"invert_matte","name":"Invert Matte","type":"checkbox","default":false},
{"id":"show","name":"Show","type":"popup","options":["Result","Edges","Rays"],"default":0}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// March from this pixel toward the centre, taking the strongest edge sample,
// attenuated by how far along the walk it was found. The displacement direction
// is what makes the fan: every pixel leaves along the line to the centre, so
// the streak follows the edge's own normal. The attenuation is what keeps the
// whole frame from filling in — without it every pixel far from the shape still
// finds the edge and lights up at full strength.
@inline function marchEdge(seedF: usize, ww: i32, hh: i32, cx: f32, cy: f32,
                           x: i32, y: i32, reach: f32, steps: i32): f32 {
  const dx: f32 = <f32>x - cx, dy: f32 = <f32>y - cy;
  const dist = Mathf.sqrt(dx * dx + dy * dy);
  if (dist < <f32>0.001) return 0.0;
  const fMax: f32 = Mathf.min(<f32>1.0, reach / dist);
  const inv: f32 = <f32>1.0 / <f32>steps;
  let best: f32 = 0.0;
  for (let s = 0; s < steps; s++) {
    const f: f32 = <f32>s * inv * fMax;
    // Bilinear along the march: with a fixed integer step the ray picks up the
    // lattice and comes out as bands instead of a smooth streak.
    let fx = <f32>x - dx * f;
    let fy = <f32>y - dy * f;
    if (fx < 0.0) fx = 0.0; else if (fx > <f32>(ww - 1)) fx = <f32>(ww - 1);
    if (fy < 0.0) fy = 0.0; else if (fy > <f32>(hh - 1)) fy = <f32>(hh - 1);
    const x0 = <i32>fx, y0 = <i32>fy;
    const x1 = x0 + 1 < ww ? x0 + 1 : ww - 1;
    const y1 = y0 + 1 < hh ? y0 + 1 : hh - 1;
    const tx = fx - <f32>x0, ty = fy - <f32>y0;
    const o00 = <usize>((y0 * ww + x0) * 16);
    const o10 = <usize>((y0 * ww + x1) * 16);
    const o01 = <usize>((y1 * ww + x0) * 16);
    const o11 = <usize>((y1 * ww + x1) * 16);
    const a0 = load<f32>(seedF + o00) + (load<f32>(seedF + o10) - load<f32>(seedF + o00)) * tx;
    const b0 = load<f32>(seedF + o01) + (load<f32>(seedF + o11) - load<f32>(seedF + o01)) * tx;
    const v = a0 + (b0 - a0) * ty;
    // Square the falloff: close-to-edge pixels stay bright, distant ones drop
    // off fast enough to still read as a ray rather than a haze.
    const att: f32 = <f32>1.0 - f;
    const wv = v * att * att;
    if (wv > best) best = wv;
  }
  return best;
}

@inline function bilerp(p00: usize, p10: usize, p01: usize, p11: usize,
                        tx: f32, ty: f32, c: usize): f32 {
  const cu = <usize>(c * 4);
  const a = load<f32>(p00 + cu) + (load<f32>(p10 + cu) - load<f32>(p00 + cu)) * tx;
  const b = load<f32>(p01 + cu) + (load<f32>(p11 + cu) - load<f32>(p01 + cu)) * tx;
  return a + (b - a) * ty;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const src = bufp(0, n);
  const luma = bufp(1, n);
  const blurred = bufp(2, n);
  const edge = bufp(3, n);
  const rays = bufp(4, n);
  const tmp = bufp(5, n);
  copyN(src, p, n);

  const cx = fp(params, 0), cy = fp(params, 1);
  const thickness = Mathf.max(fp(params, 2) * sc, <f32>0.5);
  const edgeBright = fp(params, 3);
  const subpixel = fp(params, 4) >= 0.5;
  const raysLen = fp(params, 5);
  const lenR = clamp01(fp(params, 6)), lenG = clamp01(fp(params, 7)),
        lenB = clamp01(fp(params, 8));
  const reverse = fp(params, 9) >= 0.5;
  const raysBright = fp(params, 10);
  const blurRays = fp(params, 11) * sc;
  const rcR = fp(params, 12), rcG = fp(params, 13), rcB = fp(params, 14);
  const shimmer = fp(params, 15) >= 0.5;
  const shAmp = fp(params, 16);
  const shFreq = fp(params, 17);
  const shSeed = fp(params, 18);
  const atmo = fp(params, 19) >= 0.5;
  const atmoAmp = fp(params, 20);
  const atmoFreq = fp(params, 21);
  const atmoSpeed = fp(params, 22);
  const srcOpacity = clamp01(fp(params, 23));
  const bgBright = fp(params, 24);
  const matteType = <i32>fp(params, 25);
  const invert = fp(params, 26) >= 0.5;
  const show = <i32>fp(params, 27);

  // Matte: luma, a colour-distance approximation, or alpha.
  for (let o = 0; o < n * 4; o += 16) {
    const u = <usize>o;
    let m: f32;
    if (matteType == 2) m = load<f32>(src + u + 12);
    else m = luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
    if (invert) m = <f32>1.0 - m;
    store<f32>(luma + u, m);
    store<f32>(luma + u + 4, m);
    store<f32>(luma + u + 8, m);
    store<f32>(luma + u + 12, m);
  }

  // Edge magnitude from a blurred copy at the requested thickness.
  copyN(blurred, luma, n);
  blurChannels(blurred, tmp, w, h, thickness, thickness, thickness, thickness, 2);
  const step: i32 = subpixel ? 1 : 2;
  // Normalise the gradient against the frame's own strongest edge. Clamping a
  // raw gradient saturates the whole soft band and every ray comes out at full
  // brightness; scaling by the peak keeps only the crest at 1.
  let peak: f32 = <f32>1e-6;
  for (let y = 0; y < h; y += 2) {
    const ym = y - step < 0 ? 0 : y - step;
    const yp = y + step >= h ? h - 1 : y + step;
    for (let x = 0; x < w; x += 2) {
      const xm = x - step < 0 ? 0 : x - step;
      const xp = x + step >= w ? w - 1 : x + step;
      const gx = load<f32>(blurred + <usize>((y * w + xp) * 4))
               - load<f32>(blurred + <usize>((y * w + xm) * 4));
      const gy = load<f32>(blurred + <usize>((yp * w + x) * 4))
               - load<f32>(blurred + <usize>((ym * w + x) * 4));
      const m = gx * gx + gy * gy;
      if (m > peak) peak = m;
    }
  }
  const invPeak: f32 = <f32>1.0 / Mathf.sqrt(peak);

  for (let y = 0; y < h; y++) {
    const ym = y - step < 0 ? 0 : y - step;
    const yp = y + step >= h ? h - 1 : y + step;
    for (let x = 0; x < w; x++) {
      const xm = x - step < 0 ? 0 : x - step;
      const xp = x + step >= w ? w - 1 : x + step;
      const gx = load<f32>(blurred + <usize>((y * w + xp) * 4))
               - load<f32>(blurred + <usize>((y * w + xm) * 4));
      const gy = load<f32>(blurred + <usize>((yp * w + x) * 4))
               - load<f32>(blurred + <usize>((ym * w + x) * 4));
      const m = clamp01(Mathf.sqrt(gx * gx + gy * gy) * invPeak) * edgeBright;
      const o = <usize>((y * w + x) * 16);
      store<f32>(edge + o, m);
      store<f32>(edge + o + 4, m);
      store<f32>(edge + o + 8, m);
      store<f32>(edge + o + 12, m);
    }
  }

  // Cap the working grid: the march is the expensive part and a quarter-scale
  // field upsamples invisibly once the rays are blurred anyway.
  let k: i32 = 1;
  while ((w / k) * (h / k) > 1600000) k *= 2;
  const ww = w / k, hh = h / k;
  const seedS = bufp(6, ww * hh * 4);
  const rayS = bufp(7, ww * hh * 4);
  const srcS = bufp(8, ww * hh * 4);
  for (let y = 0; y < hh; y++) {
    let sy = y * k;
    if (sy > h - 1) sy = h - 1;
    for (let x = 0; x < ww; x++) {
      let sx = x * k;
      if (sx > w - 1) sx = w - 1;
      const so = <usize>((sy * w + sx) * 16);
      const dofs = <usize>((y * ww + x) * 16);
      const m = load<f32>(edge + so);
      store<f32>(seedS + dofs, m);
      store<f32>(srcS + dofs, load<f32>(src + so));
      store<f32>(srcS + dofs + 4, load<f32>(src + so + 4));
      store<f32>(srcS + dofs + 8, load<f32>(src + so + 8));
      store<f32>(srcS + dofs + 12, load<f32>(src + so + 12));
    }
  }

  const cxL: f32 = cx * (<f32>ww / <f32>w), cyL: f32 = cy * (<f32>hh / <f32>h);
  const baseLow = <f32>(ww < hh ? ww : hh);
  const reach = raysLen * baseLow * <f32>0.55;
  const revK: f32 = reverse ? <f32>-1.0 : <f32>1.0;
  const steps: i32 = <i32>Mathf.round(Mathf.max(raysLen * <f32>22.0, <f32>4.0));
  const rr = reach * lenR * revK;
  const rg = reach * lenG * revK;
  const rb = reach * lenB * revK;
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < ww; x++) {
      const o = <usize>((y * ww + x) * 16);
      store<f32>(rayS + o, marchEdge(seedS, ww, hh, cxL, cyL, x, y, rr, steps));
      store<f32>(rayS + o + 4, marchEdge(seedS, ww, hh, cxL, cyL, x, y, rg, steps));
      store<f32>(rayS + o + 8, marchEdge(seedS, ww, hh, cxL, cyL, x, y, rb, steps));
      store<f32>(rayS + o + 12, <f32>1.0);
    }
  }
  if (blurRays >= <f32>0.4) {
    const rad = Mathf.min(blurRays / <f32>k, <f32>60.0);
    blurChannels(rayS, srcS, ww, hh, rad, rad, 0.0, 0.0, 2);
  }

  const t: f32 = <f32>time;
  const invBase = <f32>1.0 / <f32>(w < h ? w : h);
  const shimmerOn = shimmer && Mathf.abs(shAmp) > <f32>0.0001;
  const atmoOn = atmo && Mathf.abs(atmoAmp) > <f32>0.0001;

  const fx = Mathf.max(<f32>k, <f32>1.0);
  for (let y = 0; y < h; y++) {
    const gy: f32 = <f32>y / fx;
    const y0 = <i32>gy;
    const y1 = y0 + 1 < hh ? y0 + 1 : hh - 1;
    const ty = gy - <f32>y0;
    for (let x = 0; x < w; x++) {
      const gx: f32 = <f32>x / fx;
      const x0 = <i32>gx;
      const x1 = x0 + 1 < ww ? x0 + 1 : ww - 1;
      const tx = gx - <f32>x0;
      const o00 = <usize>((y0 * ww + x0) * 16);
      const o10 = <usize>((y0 * ww + x1) * 16);
      const o01 = <usize>((y1 * ww + x0) * 16);
      const o11 = <usize>((y1 * ww + x1) * 16);
      const o = <usize>((y * w + x) * 16);

      // Bilinear upsample: the ray field is coarse and a nearest fetch puts
      // visible stair-steps along every streak.
      let r = bilerp(rayS + o00, rayS + o10, rayS + o01, rayS + o11, tx, ty, 0);
      let g = bilerp(rayS + o00, rayS + o10, rayS + o01, rayS + o11, tx, ty, 1);
      let b = bilerp(rayS + o00, rayS + o10, rayS + o01, rayS + o11, tx, ty, 2);

      let gain: f32 = <f32>1.0;
      if (shimmerOn) {
        const nv = fbm2(<f32>x * invBase * shFreq, <f32>y * invBase * shFreq, 3, shSeed) - <f32>0.5;
        gain *= <f32>1.0 + nv * shAmp;
      }
      if (atmoOn) {
        const nv = fbm2(<f32>x * invBase * atmoFreq + t * atmoSpeed,
                        <f32>y * invBase * atmoFreq - t * atmoSpeed, 4, shSeed + <f32>7.0);
        gain *= <f32>1.0 + (nv - <f32>0.5) * atmoAmp * <f32>2.0;
      }

      r = rcR * r * gain * raysBright;
      g = rcG * g * gain * raysBright;
      b = rcB * b * gain * raysBright;

      const sr = load<f32>(src + o) * bgBright;
      const sg = load<f32>(src + o + 4) * bgBright;
      const sb = load<f32>(src + o + 8) * bgBright;

      let orr: f32, org: f32, orb: f32;
      if (show == 1) {
        const m = load<f32>(edge + o);
        orr = m; org = m; orb = m;
      } else if (show == 2) {
        orr = r; org = g; orb = b;
      } else {
        orr = sr * srcOpacity + r;
        org = sg * srcOpacity + g;
        orb = sb * srcOpacity + b;
      }
      store<f32>(p + o, Mathf.max(orr, <f32>0.0));
      store<f32>(p + o + 4, Mathf.max(org, <f32>0.0));
      store<f32>(p + o + 8, Mathf.max(orb, <f32>0.0));
      store<f32>(p + o + 12, load<f32>(src + o + 12));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
