import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, sampleBilinear, screen, overlay
} from "./core";

// BCC Ripple Dissolve. A ring leaves the start point and travels outward. Behind
// the ring the frame has already gone; the ring itself is a body of water that
// refracts the outgoing image. The band widens as it travels so the leading edge
// stays soft and the wavefront never finishes at a constant speed.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-ripple-dissolve","name":"BCC Ripple Dissolve","category":"Transition","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Ripple Dissolve: circular ripple wavefront that refracts and wipes the image, with widening width, deceleration, water shading and brightness/contrast/saturation peaks riding the wave.","params":[
{"id":"pct_done","name":"Percent Done","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"radius_peak","name":"Radius Peak","type":"slider","default":500,"min":0,"max":3000},
{"id":"height","name":"Height","type":"slider","default":15,"min":0,"max":200,"decimals":2},
{"id":"perp_height","name":"Perpendicular Height","type":"slider","default":0,"min":-200,"max":200,"decimals":2},
{"id":"wave_width","name":"Wave Width","type":"slider","default":50,"min":0,"max":400},
{"id":"width_inc","name":"Width Percent Increase","type":"slider","default":300,"min":0,"max":800},
{"id":"decel","name":"Speed Deceleration","type":"slider","default":100,"min":0,"max":300},
{"id":"phase","name":"Phase","type":"angle","default":0},
{"id":"inside_radius","name":"Inside Radius","type":"slider","default":140,"min":0,"max":1500},
{"id":"falloff","name":"Fall Off","type":"slider","default":100,"min":0,"max":100,"decimals":2},
{"id":"light_level","name":"Light Level","type":"slider","default":125,"min":0,"max":400},
{"id":"light_on","name":"Light","type":"checkbox","default":false},
{"id":"light_width","name":"Light Width","type":"slider","default":50,"min":0,"max":100},
{"id":"light_focus","name":"Light Focus","type":"slider","default":-90,"min":-100,"max":100},
{"id":"light_angle","name":"Light Angle","type":"angle","default":55},
{"id":"light_elev","name":"Light Elevation","type":"slider","default":75,"min":0,"max":90},
{"id":"pin_width","name":"Pin Width","type":"slider","default":8,"min":0,"max":100},
{"id":"bright_peak","name":"Brightness Peak","type":"slider","default":0,"min":-100,"max":100},
{"id":"contrast_peak","name":"Contrast Peak","type":"slider","default":0,"min":-100,"max":100},
{"id":"sat_peak","name":"Saturation Peak","type":"slider","default":0,"min":-100,"max":100},
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"apply_mode","name":"Apply Mode","type":"popup","options":["Normal","Add","Screen","Multiply","Overlay"],"default":0},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function bmix(a: f32, b: f32, mode: i32): f32 {
  if (mode == 1) return a + b;
  if (mode == 2) return screen(clamp01(a), clamp01(b));
  if (mode == 3) return a * b;
  if (mode == 4) return overlay(clamp01(a), clamp01(b));
  return b;
}

@inline function smooth01(t: f32): f32 {
  const c = clamp01(t);
  return c * c * (<f32>3.0 - <f32>2.0 * c);
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const done = clamp01(fp(params, 0) * <f32>0.01);
  // Radius Peak is a pixel radius floored at the half-diagonal, which is exactly
  // the distance from the centre to a corner: at 100% a small authored value
  // still covers the frame instead of stranding the corners.
  const halfDiag = Mathf.sqrt(<f32>w * <f32>w + <f32>h * <f32>h) * <f32>0.5;
  const peak = Mathf.max(fp(params, 1) * sc, halfDiag * <f32>1.02);
  const waveH = fp(params, 2) * sc;
  const perp = fp(params, 3) * sc;
  const waveWidth0 = Mathf.max(fp(params, 4) * sc, <f32>0.5);
  const widthInc = fp(params, 5) * <f32>0.01;
  const decel = clamp01(fp(params, 6) * <f32>0.01);
  const phase = fp(params, 7) * <f32>(3.141592653589793 / 180.0);
  const insideR = fp(params, 8) * sc;
  const falloff = clamp01(fp(params, 9) * <f32>0.01);
  const lightLevel = fp(params, 10) * <f32>0.01;
  const lightOn = fp(params, 11) >= <f32>0.5;
  const lightWidth = clamp01(fp(params, 12) * <f32>0.01);
  const lightFocus = fp(params, 13) * <f32>0.01;
  const lightAngle = fp(params, 14) * <f32>(3.141592653589793 / 180.0);
  const lightElev = clamp01(fp(params, 15) * <f32>(1.0 / 90.0));
  const pinWidth = Mathf.max(fp(params, 16) * sc, <f32>0.0);
  const brightPeak = fp(params, 17) * <f32>0.01;
  const contrastPeak = fp(params, 18) * <f32>0.01;
  const satPeak = fp(params, 19) * <f32>0.01;
  const cxp = fp(params, 20);
  const cyp = fp(params, 21);
  const mode = <i32>fp(params, 22);
  const mixOrig = clamp01(fp(params, 23) * <f32>0.01);

  const src = bufp(0, n);
  const out = bufp(1, n);
  copyN(src, p, n);
  copyN(out, src, n);

  // Deceleration is a percentage around a neutral 100: below it the front
  // accelerates out of the gate, above it lingers and then snaps across.
  const decelAmt = (fp(params, 6) - <f32>100.0) * <f32>0.01;
  let travel: f32 = done;
  if (decelAmt != <f32>0.0) {
    let ex: f32 = <f32>1.0 + decelAmt * <f32>2.5;
    ex = clampf(ex, <f32>0.25, <f32>6.0);
    travel = clamp01(<f32>1.0 - Mathf.pow(<f32>1.0 - done, ex));
  }
  const waveR = travel * peak;
  const band = Mathf.max(waveWidth0 * (<f32>1.0 + widthInc * travel) + pinWidth, <f32>0.5);
  // The front leaves the centre and sweeps out to Radius Peak. Everything inside
  // it is cleared, the band is the ramp back up to the intact image, and beyond
  // the band nothing has happened yet. Inside Radius widens the ramp inward so
  // the dissolve spreads over a longer distance behind the front.
  const innerEdge = waveR - band * <f32>0.5;
  const outerEdge = waveR + band * <f32>0.5;
  // Inside Radius keeps the water ripple itself out of the middle, so the wave
  // reads as a ring travelling outward instead of a bowl sinking from the centre.
  const coreR = Mathf.max(insideR, <f32>0.0);

  const elev = lightElev * <f32>1.5707963;
  const lx: f32 = Mathf.cos(lightAngle) * Mathf.cos(elev);
  const ly: f32 = Mathf.sin(lightAngle) * Mathf.cos(elev);
  const lz: f32 = Mathf.max(Mathf.sin(elev), <f32>0.12);
  const shininess: f32 = Mathf.max(<f32>1.5, <f32>4.0 + lightFocus * <f32>3.0);

  for (let y = 0; y < h; y++) {
    const dy = <f32>y + <f32>0.5 - cyp;
    for (let x = 0; x < w; x++) {
      const dx = <f32>x + <f32>0.5 - cxp;
      const r = Mathf.sqrt(dx * dx + dy * dy);
      const o = <usize>((y * w + x) * 16);
      const sr = load<f32>(src + o), sg = load<f32>(src + o + 4);
      const sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);

      // `keep` is how much of the original frame survives. Everything inside the
      // band is already cleared, everything outside it is untouched, and the
      // band itself is the ramp between them.
      let keep: f32 = <f32>1.0;
      if (r < innerEdge) {
        keep = <f32>0.0;
      } else if (r < outerEdge) {
        const u: f32 = clamp01((r - innerEdge) / Mathf.max(band, <f32>1e-4));
        // Fall Off bends the ramp: heavier falloff holds the image longer and then
        // drops it faster, which reads as a thin bright lip on the water.
        keep = Mathf.pow(u, <f32>1.0 + falloff * <f32>2.0);
      }

      if (keep >= <f32>0.99999 && r >= outerEdge) {
        store<f32>(out + o, sr);
        store<f32>(out + o + 4, sg);
        store<f32>(out + o + 8, sb);
        store<f32>(out + o + 12, sa);
        continue;
      }

      // Refraction across the band, a raised cosine so both edges rejoin the
      // untouched image with zero slope.
      const u2: f32 = clamp01((r - innerEdge) / band);
      let env: f32 = Mathf.sin(u2 * <f32>3.14159265);
      if (r < coreR) env = <f32>0.0;
      const env2: f32 = env * env;
      const rlen = Mathf.max(r, <f32>1e-4);
      const nx = dx / rlen, ny = dy / rlen;
      const gr = waveH * env2;
      const gp = perp * env2;
      let rr = sr, rg = sg, rb = sb;
      if (Mathf.abs(gr) + Mathf.abs(gp) > <f32>0.01) {
        const tx = nx * gr - ny * gp;
        const ty = ny * gr + nx * gp;
        rr = sampleBilinear(src, w, h, <f32>x + tx, <f32>y + ty, 0, 3);
        rg = sampleBilinear(src, w, h, <f32>x + tx, <f32>y + ty, 1, 3);
        rb = sampleBilinear(src, w, h, <f32>x + tx, <f32>y + ty, 2, 3);
      }

      if (lightOn && lightLevel > <f32>0.0) {
        // The steepest point of the band is where the surface turns away, so the
        // slope of the displacement stands in for the water normal.
        const slope: f32 = env2 * (Mathf.abs(waveH) + Mathf.abs(perp)) / Mathf.max(band, <f32>1.0);
        const ndh: f32 = clamp01(slope * <f32>0.6 + <f32>0.15);
        const spec: f32 = Mathf.pow(ndh, shininess);
        const rim: f32 = env * (<f32>0.35 + lightWidth * <f32>1.3);
        const sp: f32 = spec * rim * lightLevel;
        const lit: f32 = sp * (<f32>0.55 + <f32>0.45 * (lx + ly + lz) * <f32>0.3333);
        rr += lit; rg += lit; rb += lit;
      }

      if (brightPeak != <f32>0.0 || contrastPeak != <f32>0.0 || satPeak != <f32>0.0) {
        const peakEnv: f32 = env2;
        if (contrastPeak != <f32>0.0) {
          const l0: f32 = luma709(rr, rg, rb);
          const k: f32 = <f32>1.0 + contrastPeak * peakEnv;
          rr = l0 + (rr - l0) * k;
          rg = l0 + (rg - l0) * k;
          rb = l0 + (rb - l0) * k;
        }
        if (satPeak != <f32>0.0) {
          const l1: f32 = luma709(rr, rg, rb);
          const k2: f32 = <f32>1.0 + satPeak * peakEnv;
          rr = l1 + (rr - l1) * k2;
          rg = l1 + (rg - l1) * k2;
          rb = l1 + (rb - l1) * k2;
        }
        if (brightPeak != <f32>0.0) {
          const b: f32 = brightPeak * peakEnv;
          rr += b; rg += b; rb += b;
        }
      }

      // Fade the outgoing image by the same mask; phase gives the ripple a slow
      // rotation of its own so it does not read as a scaled copy.
      const ph: f32 = <f32>0.92 + <f32>0.08 * Mathf.cos(phase + u2 * <f32>6.2831853);
      const k3 = keep * ph;
      store<f32>(out + o, rr * k3);
      store<f32>(out + o + 4, rg * k3);
      store<f32>(out + o + 8, rb * k3);
      store<f32>(out + o + 12, sa * k3);
    }
  }

  for (let o2 = 0; o2 < n * 4; o2 += 16) {
    const o = <usize>o2;
    const sr = load<f32>(src + o), sg = load<f32>(src + o + 4);
    const sb = load<f32>(src + o + 8), sa = load<f32>(src + o + 12);
    const vr = load<f32>(out + o), vg = load<f32>(out + o + 4);
    const vb = load<f32>(out + o + 8), va = load<f32>(out + o + 12);
    let rr = bmix(sr, vr, mode);
    let rg = bmix(sg, vg, mode);
    let rb = bmix(sb, vb, mode);
    rr = sr + (rr - sr) * (<f32>1.0 - mixOrig);
    rg = sg + (rg - sg) * (<f32>1.0 - mixOrig);
    rb = sb + (rb - sb) * (<f32>1.0 - mixOrig);
    store<f32>(p + o, rr);
    store<f32>(p + o + 4, rg);
    store<f32>(p + o + 8, rb);
    store<f32>(p + o + 12, sa + (va - sa) * (<f32>1.0 - mixOrig));
  }
  return 0;
}

ec_set_manifest(MANIFEST);
