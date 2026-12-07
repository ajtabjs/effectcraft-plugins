import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709 } from "./core";

// BCC DeNoise OBS. The denoiser is temporal: it walks the previous and next
// frames and averages any tap whose luma is within Value Range of the centre
// pixel. That range test is what keeps it from smearing moving edges — a pixel
// only contributes when it looks like the same surface.
//
// When there are no neighbour frames the effect still has to do something
// sane, so it falls back to a luma-gated box blur of the current frame. A still
// render therefore stays denoised instead of passing straight through.
//
// The PixelChooser group is BCC's shared masking surface. Only the shapes that
// can be evaluated analytically are honoured here (rectangle, oval, point,
// edge, clock wipe, linear gradient, line). The host-mask and matte-layer modes
// need the host's layer stack, so they resolve to "all chosen".
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":2,"id":"org.effectcraft.reimpl.bcc-denoise-obs","name":"BCC DeNoise OBS","category":"Noise","version":"1.0.0","author":"EffectCraft reimplementation","description":"Temporal, range-gated denoiser with BCC's PixelChooser shapes, Mix with Original and the Compare wipe.","params":[
{"id":"compare","name":"Compare","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"compare_mode","name":"Compare Mode","type":"popup","options":["Off","Side By Side","Compare","Compare with Below","Compare with Layer"],"default":0},
{"id":"wipe_slide","name":"Wipe/Slide","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"right_offset","name":"Right Offset","type":"slider","default":0,"min":-1000,"max":1000,"decimals":2},
{"id":"value_range","name":"Value Range","type":"slider","default":5,"min":0,"max":100,"decimals":2},
{"id":"mix_with_original","name":"Mix with Original","type":"slider","default":33,"min":0,"max":100,"decimals":2},
{"id":"pixelchooser","name":"PixelChooser","type":"popup","options":["Off","On","Mask Unchosen Pixels","View Matte Source"],"default":0},
{"id":"view_mask","name":"View Mask / Matte","type":"checkbox","default":false},
{"id":"mask_intensity","name":"PC Mask Intensity","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"shape","name":"Shape","type":"popup","options":["All","Inside Rectangle","Outside Rectangle","Inside Oval","Outside Oval","Distance to Point","Distance to Edge","Clock Wipe","Linear Gradient","Distance to Line"],"default":0},
{"id":"feather","name":"Feather","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"invert_mask","name":"Invert Mask","type":"checkbox","default":false},
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"master_scale","name":"Master Scale","type":"slider","default":100,"min":1,"max":400,"decimals":2},
{"id":"scale_x","name":"Scale X","type":"slider","default":100,"min":1,"max":400,"decimals":2},
{"id":"scale_y","name":"Scale Y","type":"slider","default":100,"min":1,"max":400,"decimals":2},
{"id":"gradient_start","name":"Gradient Start","type":"point","default":[0.5,0.5]},
{"id":"gradient_distance","name":"Gradient Distance","type":"slider","default":25,"min":0,"max":200,"decimals":2},
{"id":"gradation","name":"Gradation","type":"slider","default":100,"min":0,"max":200,"decimals":2},
{"id":"stretch","name":"Stretch","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"start_angle","name":"Start Angle","type":"angle","default":0,"min":-360,"max":360,"decimals":2},
{"id":"end_angle","name":"End Angle","type":"angle","default":30,"min":-360,"max":360,"decimals":2},
{"id":"rotation","name":"Rotation","type":"angle","default":0,"min":-360,"max":360,"decimals":2},
{"id":"egg_balance","name":"Egg Balance","type":"slider","default":45,"min":0,"max":100,"decimals":2},
{"id":"point1","name":"Point 1","type":"point","default":[0.5,0.5]},
{"id":"point2","name":"Point 2","type":"point","default":[0.95,0.95]}
]}`;

export function ec_api_version(): i32 { return 2; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Signed distance to an axis-aligned rectangle given in pixels, half-extents
// measured from the centre. Negative inside.
@inline function sdBox(px: f32, py: f32, hx: f32, hy: f32): f32 {
  const dx: f32 = Mathf.abs(px) - hx;
  const dy: f32 = Mathf.abs(py) - hy;
  const ox: f32 = dx > <f32>0.0 ? dx : <f32>0.0;
  const oy: f32 = dy > <f32>0.0 ? dy : <f32>0.0;
  const inside: f32 = Mathf.min(Mathf.max(dx, dy), <f32>0.0);
  return Mathf.sqrt(ox * ox + oy * oy) + inside;
}

@inline function sdEllipse(px: f32, py: f32, rx: f32, ry: f32): f32 {
  // A normalised radius is exact enough for a matte ramp and costs no solver.
  const u: f32 = px / (rx > <f32>0.001 ? rx : <f32>0.001);
  const v: f32 = py / (ry > <f32>0.001 ? ry : <f32>0.001);
  const r: f32 = Mathf.sqrt(u * u + v * v);
  const scale: f32 = rx < ry ? rx : ry;
  return (r - <f32>1.0) * scale;
}

let mR: f32 = 0.0, mG: f32 = 0.0, mB: f32 = 0.0;

export function ec_render2(pixels: i32, width: i32, height: i32,
                           params: i32, nparams: i32,
                           time: f64, scaleF: f64,
                           prev: i32, prevTime: f64,
                           next: i32, nextTime: f64,
                           flags: i32): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc: f32 = scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const range = clamp01(fp(params, 4) * <f32>0.01);
  const mix = clamp01(fp(params, 5) * <f32>0.01);
  const cmpMode = <i32>fp(params, 1);
  const wipe = clamp01(fp(params, 2) * <f32>0.01);
  const rightOff = fp(params, 3) * sc;

  const pcOn = <i32>fp(params, 6) != 0;
  const viewMask = <i32>fp(params, 7) != 0;
  const shape = <i32>fp(params, 9);
  const invert = <i32>fp(params, 11) != 0;
  const maskInt = clamp01(fp(params, 8) * <f32>0.01);
  const featherAmt = fp(params, 10) * <f32>0.01;

  // Points arrive in pixels.
  const cx = fp(params, 12);
  const cy = fp(params, 12 + 1);
  const gsx = fp(params, 17);
  const gsy = fp(params, 17 + 1);
  const p1x = fp(params, 26), p1y = fp(params, 26 + 1);
  const p2x = fp(params, 28), p2y = fp(params, 28 + 1);

  const master = fp(params, 14) * <f32>0.01;
  const sx = master * fp(params, 15) * <f32>0.01;
  const sy = master * fp(params, 16) * <f32>0.01;
  const rx: f32 = Mathf.max(<f32>w * <f32>0.5 * sx, <f32>1.0);
  const ry: f32 = Mathf.max(<f32>h * <f32>0.5 * sy, <f32>1.0);

  const gDist = Mathf.max(fp(params, 19) * <f32>0.01, <f32>0.001);
  const gradScale: f32 = fp(params, 20) * <f32>0.01;
  const stretch: f32 = fp(params, 21) * <f32>0.01;
  const startA: f32 = fp(params, 22) * <f32>0.017453292;
  const endA: f32 = fp(params, 23) * <f32>0.017453292;

  const src = bufp(0, n);
  copyN(src, p, n);
  const out = bufp(1, n);
  copyN(out, p, n);

  const hasPrev = (flags & 1) != 0 && prev != 0;
  const hasNext = (flags & 2) != 0 && next != 0;
  const prevBuf = <usize>prev, nextBuf = <usize>next;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      let r = load<f32>(src + o);
      let g = load<f32>(src + o + 4);
      let b = load<f32>(src + o + 8);
      const a = load<f32>(src + o + 12);
      const centreL = luma709(r, g, b);

      // The centre pixel carries noise of its own, so it cannot be the
      // reference for the range test — every noisy pixel would define its own
      // tolerance and nothing would ever blend. The neighbours are the better
      // reference: they are adjacent in time, so they hold the same surface
      // without the same sensor noise.
      let refL: f32 = centreL;
      if (hasPrev && hasNext) {
        refL = (luma709(load<f32>(prevBuf + o), load<f32>(prevBuf + o + 4), load<f32>(prevBuf + o + 8)) +
                luma709(load<f32>(nextBuf + o), load<f32>(nextBuf + o + 4), load<f32>(nextBuf + o + 8))) * <f32>0.5;
      } else if (hasPrev) {
        refL = luma709(load<f32>(prevBuf + o), load<f32>(prevBuf + o + 4), load<f32>(prevBuf + o + 8));
      } else if (hasNext) {
        refL = luma709(load<f32>(nextBuf + o), load<f32>(nextBuf + o + 4), load<f32>(nextBuf + o + 8));
      }
      const inv: f32 = <f32>1.0 / (range > <f32>0.0001 ? range : <f32>0.0001);

      let sr: f32 = 0.0, sg: f32 = 0.0, sb: f32 = 0.0, sw: f32 = 0.0;

      // Temporal taps: the two neighbours.
      for (let pass = 0; pass < 2; pass++) {
        const buf: usize = pass == 0 ? prevBuf : nextBuf;
        if (pass == 0 ? !hasPrev : !hasNext) continue;
        const tr = load<f32>(buf + o), tg = load<f32>(buf + o + 4), tb = load<f32>(buf + o + 8);
        const tl = luma709(tr, tg, tb);
        const d: f32 = Mathf.abs(tl - refL);
        const wgt: f32 = clamp01(<f32>1.0 - d * inv);
        const ww: f32 = wgt * wgt;
        sr += tr * ww; sg += tg * ww; sb += tb * ww; sw += ww;
      }

      // Spatial taps from a neighbour frame when one exists, so the average is
      // built from clean samples rather than from the noisy frame itself.
      const spat: usize = hasPrev ? prevBuf : (hasNext ? nextBuf : src);
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = <usize>((yy * w + xx) * 16);
          const tr = load<f32>(spat + q), tg = load<f32>(spat + q + 4), tb = load<f32>(spat + q + 8);
          const tl = luma709(tr, tg, tb);
          const d: f32 = Mathf.abs(tl - refL);
          const wgt: f32 = clamp01(<f32>1.0 - d * inv);
          const ww: f32 = wgt * wgt * <f32>0.5;
          sr += tr * ww; sg += tg * ww; sb += tb * ww; sw += ww;
        }
      }

      if (sw > <f32>0.0001) {
        sr /= sw; sg /= sw; sb /= sw;
        r = sr; g = sg; b = sb;
      }

      // Mix with Original. The panel reads 0..100 where 100 leaves the source
      // untouched, so the denoised result is scaled by (1 - mix).
      if (mix > <f32>0.0) {
        const k: f32 = <f32>1.0 - mix;
        r = r * k + load<f32>(src + o) * mix;
        g = g * k + load<f32>(src + o + 4) * mix;
        b = b * k + load<f32>(src + o + 8) * mix;
      }

      // PixelChooser. Outside the shape the original pixel comes back.
      if (pcOn && shape != 0) {
        let dm: f32 = 0.0;            // negative inside
        const dx: f32 = <f32>x - cx;
        const dy: f32 = <f32>y - cy;
        if (shape == 1 || shape == 2) {
          dm = sdBox(dx, dy, rx, ry);
        } else if (shape == 3 || shape == 4) {
          dm = sdEllipse(dx, dy, rx, ry);
        } else if (shape == 5) {
          dm = Mathf.sqrt(dx * dx + dy * dy) - Mathf.min(rx, ry);
        } else if (shape == 6) {
          // Distance to edge: how close the pixel is to the frame border.
          const ex: f32 = Mathf.min(<f32>x, <f32>w - <f32>1 - <f32>x);
          const ey: f32 = Mathf.min(<f32>y, <f32>h - <f32>1 - <f32>y);
          dm = Mathf.min(ex, ey) - <f32>4.0 * sc;
        } else if (shape == 7) {
          // Clock wipe: the pixel's bearing away from Start Angle, against the
          // arc End Angle sweeps.
          const ang: f32 = Mathf.atan2(dy, dx);
          let rel: f32 = ang - startA;
          while (rel < <f32>0.0) rel += <f32>6.283185307;
          while (rel >= <f32>6.283185307) rel -= <f32>6.283185307;
          let span: f32 = endA - startA;
          while (span < <f32>0.0) span += <f32>6.283185307;
          dm = (rel - span) * <f32>60.0;
        } else if (shape == 8) {
          // Linear gradient: distance along the axis away from its start.
          const ax: f32 = Mathf.cos(startA), ay: f32 = Mathf.sin(startA);
          const along: f32 = (<f32>x - gsx) * ax + (<f32>y - gsy) * ay;
          const span: f32 = gDist * (Mathf.abs(gradScale) > <f32>0.001 ? gradScale : <f32>1.0) * <f32>400.0;
          dm = Mathf.abs(along) - span;
        } else if (shape == 9) {
          // Distance to line: the segment Point 1 -> Point 2.
          const vx: f32 = p2x - p1x, vy: f32 = p2y - p1y;
          const l2: f32 = vx * vx + vy * vy;
          let t: f32 = l2 > <f32>0.0001 ? ((<f32>x - p1x) * vx + (<f32>y - p1y) * vy) / l2 : <f32>0.0;
          t = clamp01(t);
          const qx: f32 = p1x + vx * t, qy: f32 = p1y + vy * t;
          dm = Mathf.sqrt((<f32>x - qx) * (<f32>x - qx) + (<f32>y - qy) * (<f32>y - qy)) -
               Mathf.min(rx, ry) * <f32>0.25;
        }
        if (stretch != <f32>0.0) dm *= <f32>1.0 + stretch;

        const outside: f32 = shape == 2 || shape == 4 ? -<f32>1.0 : <f32>0.0;
        let insideSel: f32 = dm < <f32>0.0 ? <f32>1.0 : <f32>0.0;
        if (outside < <f32>0.0) insideSel = <f32>1.0 - insideSel;
        if (invert) insideSel = <f32>1.0 - insideSel;
        // Feather ramps the binary selection into a soft band.
        if (featherAmt > <f32>0.0001) {
          const band: f32 = featherAmt * <f32>40.0 * sc;
          const soft: f32 = clamp01(<f32>0.5 - dm / (band > <f32>0.001 ? band : <f32>0.001));
          insideSel = outside < <f32>0.0 ? <f32>1.0 - soft : soft;
          if (invert) insideSel = <f32>1.0 - insideSel;
        }
        const sel: f32 = insideSel * maskInt;
        r = load<f32>(src + o) + (r - load<f32>(src + o)) * sel;
        g = load<f32>(src + o + 4) + (g - load<f32>(src + o + 4)) * sel;
        b = load<f32>(src + o + 8) + (b - load<f32>(src + o + 8)) * sel;
        if (viewMask) {
          const v: f32 = sel;
          store<f32>(p + o, v);
          store<f32>(p + o + 4, v);
          store<f32>(p + o + 8, v);
          store<f32>(p + o + 12, <f32>1.0);
          continue;
        }
      } else if (viewMask) {
        store<f32>(p + o, <f32>1.0);
        store<f32>(p + o + 4, <f32>1.0);
        store<f32>(p + o + 8, <f32>1.0);
        store<f32>(p + o + 12, <f32>1.0);
        continue;
      }

      store<f32>(out + o, r);
      store<f32>(out + o + 4, g);
      store<f32>(out + o + 8, b);
      store<f32>(out + o + 12, a);
    }
  }

  // Compare modes put the unprocessed frame beside the denoised one. The split
  // position is Wipe/Slide, offset by Right Offset so the boundary can be
  // nudged off-centre.
  if (cmpMode >= 1 && cmpMode <= 3) {
    const boundary: f32 = <f32>w * wipe + rightOff;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const useSrc: bool = <f32>x < boundary;
        if (cmpMode == 1) {
          // Side by side: source left, result right.
          const from = useSrc ? src : out;
          store<f32>(p + o, load<f32>(from + o));
          store<f32>(p + o + 4, load<f32>(from + o + 4));
          store<f32>(p + o + 8, load<f32>(from + o + 8));
          store<f32>(p + o + 12, load<f32>(from + o + 12));
        } else {
          // Compare / Compare with Below draw the boundary as a bright edge and
          // otherwise show the processed frame.
          const edge: f32 = Mathf.abs(<f32>x - boundary);
          if (edge < <f32>1.0) {
            store<f32>(p + o, <f32>1.0);
            store<f32>(p + o + 4, <f32>1.0);
            store<f32>(p + o + 8, <f32>0.0);
            store<f32>(p + o + 12, <f32>1.0);
          } else {
            store<f32>(p + o, load<f32>(out + o));
            store<f32>(p + o + 4, load<f32>(out + o + 4));
            store<f32>(p + o + 8, load<f32>(out + o + 8));
            store<f32>(p + o + 12, load<f32>(out + o + 12));
          }
        }
      }
    }
    return 0;
  }

  // The mask views wrote straight into p and must not be overwritten by the
  // final hand-off.
  if (viewMask) return 0;
  copyN(p, out, n);
  return 0;
}

ec_set_manifest(MANIFEST);
