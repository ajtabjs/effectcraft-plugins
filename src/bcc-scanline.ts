import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, smoothstep, hash2, PI } from "./core";

// BCC Scanline: a periodic band pattern laid over the image. Size is the
// distance between lines, Thickness how much of that distance is dark, and
// Softness rounds the edge off. The bands can run at any angle, drift over
// time ("roll"), pick up a colour cast, and be broken up with grain.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bcc-scanline","name":"BCC Scanline","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Boris Continuum BCC Scanline: rotatable scanline bands with thickness, softness, rolling offset, colour tint and grain.","params":[
{"id":"size","name":"Size","type":"slider","default":4,"min":0.25,"max":200,"sliderMax":50,"decimals":2},
{"id":"thickness","name":"Thickness","type":"slider","default":50,"min":0,"max":100},
{"id":"softness","name":"Softness","type":"slider","default":5,"min":0,"max":100},
{"id":"angle","name":"Angle","type":"angle","default":0},
{"id":"roll_rgb","name":"Roll RGB","type":"slider","default":0,"min":-100,"max":100},
{"id":"roll_speed","name":"Roll RGB Speed","type":"slider","default":0,"min":-10,"max":10,"decimals":2},
{"id":"roll_r","name":"Roll R","type":"slider","default":0,"min":-100,"max":100},
{"id":"roll_g","name":"Roll G","type":"slider","default":0,"min":-100,"max":100},
{"id":"roll_b","name":"Roll B","type":"slider","default":0,"min":-100,"max":100},
{"id":"noise","name":"Noise","type":"slider","default":0,"min":0,"max":100},
{"id":"noise_size","name":"Noise Size","type":"slider","default":10,"min":0.5,"max":100,"sliderMax":40,"decimals":2},
{"id":"intensity","name":"Intensity","type":"slider","default":100,"min":0,"max":100},
{"id":"mix","name":"Mix with Original","type":"slider","default":100,"min":0,"max":100}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;

  const src = bufp(0, n);
  copyN(src, p, n);

  const size = Mathf.max(fp(params, 0) * <f32>scale, <f32>0.4);
  const thick = clamp01(fp(params, 1) * <f32>0.01);
  const soft = clamp01(fp(params, 2) * <f32>0.01);
  const ang = fp(params, 3) * <f32>(PI / 180.0);
  const rollRGB = fp(params, 4) * <f32>0.01;
  const rollSpeed = fp(params, 5);
  const rollR = fp(params, 6) * <f32>0.01;
  const rollG = fp(params, 7) * <f32>0.01;
  const rollB = fp(params, 8) * <f32>0.01;
  const noise = clamp01(fp(params, 9) * <f32>0.01);
  const noiseSize = Mathf.max(fp(params, 10) * <f32>scale, <f32>0.5);
  const intensity = clamp01(fp(params, 11) * <f32>0.01);
  const mix = clamp01(fp(params, 12) * <f32>0.01);

  // Rolling advances the pattern along its own axis by a fraction of a period
  // per second, so speed 1.0 is one full cycle.
  const t: f32 = <f32>time;
  const drift = (<f32>t * rollSpeed) % 1.0;

  const cs = <f32>Mathf.cos(ang), sn = <f32>Mathf.sin(ang);
  // Screen-space origin so rotation pivots around the centre, not a corner.
  const ox = <f32>w * 0.5, oy = <f32>h * 0.5;

  // Dark fraction: thickness 0 is a clean image, 100 is all dark.
  const dark = thick;
  const edge = Mathf.max(soft * <f32>0.5, <f32>0.002);

  const invPeriod = <f32>1.0 / size;

  for (let y = 0; y < h; y++) {
    const py = <f32>y + 0.5 - oy;
    for (let x = 0; x < w; x++) {
      const o = <usize>((y * w + x) * 16);
      const px = <f32>x + 0.5 - ox;

      // Distance along the axis perpendicular to the lines.
      const axis = px * sn - py * cs;
      // Per-channel phase; the RGB roll offsets each channel differently so
      // the pattern separates into colour fringes.
      const p0 = axis + drift + rollRGB;
      const fr = p0 * invPeriod + rollR;
      const fg = p0 * invPeriod + rollG;
      const fb = p0 * invPeriod + rollB;

      const mr = maskOf(fr, dark, edge);
      const mg = maskOf(fg, dark, edge);
      const mb = maskOf(fb, dark, edge);

      // Grain is sampled at noise_size cells so it reads as texture, not
      // per-pixel hash flicker.
      let grain: f32 = 1.0;
      if (noise > 0.0) {
        const gx = Mathf.floor(<f32>x / noiseSize);
        const gy = Mathf.floor(<f32>y / noiseSize);
        const gh = hash2(gx, gy) + hash2(gx + 37.0, gy + 91.0) - 1.0;
        grain = 1.0 + gh * noise * 2.2;
      }

      const sr = load<f32>(src + o);
      const sg = load<f32>(src + o + 4);
      const sb = load<f32>(src + o + 8);
      let rr = sr * (1.0 - mr * intensity) * grain;
      let rg = sg * (1.0 - mg * intensity) * grain;
      let rb = sb * (1.0 - mb * intensity) * grain;

      store<f32>(p + o, sr + (rr - sr) * mix);
      store<f32>(p + o + 4, sg + (rg - sg) * mix);
      store<f32>(p + o + 8, sb + (rb - sb) * mix);
      store<f32>(p + o + 12, load<f32>(src + o + 12));
    }
  }
  return 0;
}

// Fraction of the period that is dark at phase `f`, with soft edges.
@inline function maskOf(f: f32, dark: f32, edge: f32): f32 {
  let v = f - Mathf.floor(f);
  // Centre the dark band so thickness 0 has no dark at all and 1 is entirely
  // dark, instead of anchoring it to the start of the period.
  const half = dark * 0.5;
  const d = Mathf.abs(v - 0.5);
  if (dark <= 0.0) return 0.0;
  const inner = half - edge;
  const outer = half + edge;
  if (d <= inner) return 1.0;
  if (d >= outer) return 0.0;
  return 1.0 - smoothstep(inner, outer, d);
}

ec_set_manifest(MANIFEST);
