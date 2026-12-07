import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709 } from "./core";

// omino diffusion. The frame is posterised into a small palette of bands and the
// bands are then smeared along one axis, so colours run out of the shapes that
// held them and bleed into everything around. The band count gives the flat
// multi-tone look; the smear length is what makes it diffusion.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.omino-diffusion","name":"omino diffusion","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Posterised colour-band diffusion: the frame is quantised into a small palette and the bands smear along one axis, giving flat multi-tone bleeds.","params":[
{"id":"error_across","name":"Diffusion Across","type":"slider","default":40,"min":0,"max":300,"decimals":2},
{"id":"error_aside","name":"Diffusion Along","type":"slider","default":0,"min":0,"max":300,"decimals":2},
{"id":"direction","name":"Direction","type":"popup","options":["right","left","down","up"],"default":0},
{"id":"color_count","name":"Color Count","type":"slider","default":3,"min":1,"max":6},
{"id":"color_1","name":"Color 1","type":"color","default":[0,0,0,1]},
{"id":"color_2","name":"Color 2","type":"color","default":[0.5,0.52,0.58,1]},
{"id":"color_3","name":"Color 3","type":"color","default":[1,1,1,1]},
{"id":"color_4","name":"Color 4","type":"color","default":[1,0.55,0.1,1]},
{"id":"color_5","name":"Color 5","type":"color","default":[0.9,0.1,0.5,1]},
{"id":"color_6","name":"Color 6","type":"color","default":[0.1,0.8,0.9,1]},
{"id":"width_1","name":"Width 1","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"width_2","name":"Width 2","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"width_3","name":"Width 3","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"width_4","name":"Width 4","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"width_5","name":"Width 5","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"width_6","name":"Width 6","type":"slider","default":1,"min":0.05,"max":8,"decimals":3},
{"id":"grain","name":"Grain","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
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

  const across = Mathf.round(Mathf.max(fp(params, 0) * sc, <f32>0.0));
  const aside = <i32>Mathf.round(Mathf.max(fp(params, 1) * sc, <f32>0.0));
  const dir = <i32>fp(params, 2);
  const count = <i32>clampf(Mathf.round(fp(params, 3)), <f32>1.0, <f32>6.0);
  const acrossI = <i32>across;

  // Palette: six RGBA slots flattened, one per band.
  const pal = bufp(7, 24);
  const p1 = 4;
  for (let i = 0; i < 6; i++) {
    const src = p1 + i * 4;
    const o = <usize>(i * 16);
    store<f32>(pal + o, fp(params, src));
    store<f32>(pal + o + 4, fp(params, src + 1));
    store<f32>(pal + o + 8, fp(params, src + 2));
    store<f32>(pal + o + 12, fp(params, src + 3));
  }

  // Widths scale the band boundaries: a wide band claims a larger slice of the
  // luma range, which shifts every colour boundary below it.
  const bound = bufp(9, 24);
  const w1 = 28;
  let total: f32 = <f32>0.0;
  for (let i = 0; i < 6; i++) {
    const wv: f32 = i < count ? Mathf.max(fp(params, w1 + i), <f32>0.05) : <f32>0.0;
    total += wv;
  }
  if (total <= <f32>0.0) total = <f32>1.0;
  const inv = <f32>1.0 / total;
  let acc: f32 = <f32>0.0;
  for (let i = 0; i < 6; i++) {
    if (i < count) acc += Mathf.max(fp(params, w1 + i), <f32>0.05) * inv;
    store<f32>(bound + <usize>(i * 4), acc);
  }

  const grain = fp(params, 34) * <f32>0.01;
  const mixOrig = clamp01(fp(params, 35) * <f32>0.01);

  const src = bufp(0, n);
  const flat = bufp(1, n);
  const out = bufp(2, n);
  copyN(src, p, n);

  // 1. Posterise. Each pixel snaps to the palette entry whose band its luma falls
  // into, so the frame becomes a set of flat colour fields.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const l = luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
      let band: i32 = count - 1;
      for (let i = 0; i < 6; i++) {
        if (i >= count) break;
        if (l <= load<f32>(bound + <usize>(i * 4))) { band = i; break; }
      }
      const po = <usize>(band * 16);
      const a0 = load<f32>(src + u + 12);
      store<f32>(flat + u, load<f32>(pal + po));
      store<f32>(flat + u + 4, load<f32>(pal + po + 4));
      store<f32>(flat + u + 8, load<f32>(pal + po + 8));
      store<f32>(flat + u + 12, a0);
    }
  }

  // 2. Diffusion across. The band field is walked along the diffusion direction
  // and brighter bands reach further, which turns each boundary into a running
  // gradient rather than a hard edge.
  const sx = dir == 0 ? 1 : (dir == 1 ? -1 : 0);
  const sy = dir == 2 ? 1 : (dir == 3 ? -1 : 0);

  // The bleed is a one-pole smear along the diffusion axis: each pixel keeps the
  // strongest colour that has drifted into it from upstream, decaying with
  // distance. Bright bands therefore trail a soft tail into the darker ones,
  // which is the whole look — a blur would just mush the boundaries.
  copyN(out, flat, n);
  if (acrossI > 0) {
    // The trail is tracked as one colour and its luma, not per channel: a
    // per-channel maximum lets each channel grab a different upstream colour and
    // the tail splits into single-channel stripes.
    const decay: f32 = Mathf.exp(-<f32>2.0 / <f32>acrossI);
    if (sx != 0) {
      for (let y = 0; y < h; y++) {
        let cr: f32 = <f32>0.0, cg: f32 = <f32>0.0, cb: f32 = <f32>0.0;
        let cl: f32 = <f32>-1.0;
        for (let i = 0; i < w; i++) {
          const x = sx > 0 ? i : w - 1 - i;
          const u = <usize>((y * w + x) * 16);
          const fr = load<f32>(flat + u), fg = load<f32>(flat + u + 4), fb = load<f32>(flat + u + 8);
          cr = fr + (cr - fr) * decay;
          cg = fg + (cg - fg) * decay;
          cb = fb + (cb - fb) * decay;
          cl = cl * decay + luma709(fr, fg, fb) * (<f32>1.0 - decay);
          const fl = luma709(fr, fg, fb);
          // Above the local luma the trail contributes; below it the pixel keeps
          // its own colour and the trail fades.
          if (cl > fl) {
            const k: f32 = (cl - fl) / Mathf.max(cl, <f32>0.02);
            store<f32>(out + u, fr + (cr - fr) * k);
            store<f32>(out + u + 4, fg + (cg - fg) * k);
            store<f32>(out + u + 8, fb + (cb - fb) * k);
          }
          store<f32>(out + u + 12, load<f32>(flat + u + 12));
        }
      }
    } else {
      for (let x = 0; x < w; x++) {
        let cr: f32 = <f32>0.0, cg: f32 = <f32>0.0, cb: f32 = <f32>0.0;
        let cl: f32 = <f32>-1.0;
        for (let i = 0; i < h; i++) {
          const y = sy > 0 ? i : h - 1 - i;
          const u = <usize>((y * w + x) * 16);
          const fr = load<f32>(flat + u), fg = load<f32>(flat + u + 4), fb = load<f32>(flat + u + 8);
          cr = fr + (cr - fr) * decay;
          cg = fg + (cg - fg) * decay;
          cb = fb + (cb - fb) * decay;
          cl = cl * decay + luma709(fr, fg, fb) * (<f32>1.0 - decay);
          const fl = luma709(fr, fg, fb);
          if (cl > fl) {
            const k: f32 = (cl - fl) / Mathf.max(cl, <f32>0.02);
            store<f32>(out + u, fr + (cr - fr) * k);
            store<f32>(out + u + 4, fg + (cg - fg) * k);
            store<f32>(out + u + 8, fb + (cb - fb) * k);
          }
          store<f32>(out + u + 12, load<f32>(flat + u + 12));
        }
      }
    }
  }

  // 3. Diffusion along is a perpendicular average of the already diffuse field,
  // which is what makes the colours wrap around the shapes.
  if (aside > 0) {
    const px = dir == 2 || dir == 3 ? 1 : 0;
    const py = 1 - px;
    copyN(flat, out, n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = <usize>((y * w + x) * 16);
        let r: f32 = <f32>0.0, g: f32 = <f32>0.0, b: f32 = <f32>0.0;
        let ws: f32 = <f32>0.0;
        for (let k = -aside; k <= aside; k++) {
          const nx = x + px * k;
          const ny = y + py * k;
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const v = <usize>((ny * w + nx) * 16);
          const wt: f32 = <f32>1.0 - Mathf.abs(<f32>k) / <f32>(aside + 1);
          r += load<f32>(flat + v) * wt;
          g += load<f32>(flat + v + 4) * wt;
          b += load<f32>(flat + v + 8) * wt;
          ws += wt;
        }
        const iv: f32 = ws > <f32>0.0 ? <f32>1.0 / ws : <f32>0.0;
        store<f32>(out + u, r * iv);
        store<f32>(out + u + 4, g * iv);
        store<f32>(out + u + 8, b * iv);
      }
    }
  }

  const keep: f32 = <f32>1.0 - mixOrig;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      let r = load<f32>(out + u);
      let g = load<f32>(out + u + 4);
      let b = load<f32>(out + u + 8);
      if (grain > <f32>0.0) {
        // Ordered grain keeps the flat fields from banding on a gradient.
        let hsh: i32 = (x * 7919 + y * 104729) ^ (x * 31 + y * 17);
        hsh = (hsh ^ (hsh >> 11)) * 2654435761;
        const nz: f32 = <f32>((hsh >> 8) & 0xffff) / <f32>65535.0 - <f32>0.5;
        const amt: f32 = nz * grain * <f32>0.25;
        r += amt; g += amt; b += amt;
      }
      const sr = load<f32>(src + u), sg = load<f32>(src + u + 4), sb = load<f32>(src + u + 8);
      store<f32>(p + u, sr + (r - sr) * keep);
      store<f32>(p + u + 4, sg + (g - sg) * keep);
      store<f32>(p + u + 8, sb + (b - sb) * keep);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
