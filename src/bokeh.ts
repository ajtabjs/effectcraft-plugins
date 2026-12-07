import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, sampleBilinear } from "./core";

// Bokeh. A lens blur whose aperture is a real shape: the point spread function is
// a polygon of N vertices softened toward a circle by Roundness, then gathered
// over the frame. Highlight clipping is what makes bokeh read as bokeh — bright
// points burn into the aperture shape instead of just dimming — so the threshold
// pass scales each tap by how far above threshold it sits.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.bokeh","name":"Bokeh","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Polygonal-aperture lens blur with adjustable vertex count, roundness, concentration and deform, highlight threshold and a depth-driven focus falloff.","params":[
{"id":"blur_radius","name":"Blur Radius","type":"slider","default":18,"min":0,"max":200,"decimals":2},
{"id":"vertices","name":"Vertices","type":"slider","default":6,"min":3,"max":12},
{"id":"roundness","name":"Roundness","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"concentration","name":"Concentration","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"deform","name":"Deform","type":"slider","default":0,"min":-100,"max":100,"decimals":2},
{"id":"rotation","name":"Rotation","type":"angle","default":90},
{"id":"exposure","name":"Highlight Exposure","type":"slider","default":10,"min":0,"max":200,"decimals":2},
{"id":"threshold","name":"Highlight Threshold","type":"slider","default":0,"min":0,"max":100,"decimals":2},
{"id":"samples","name":"Resolution","type":"slider","default":6,"min":1,"max":10},
{"id":"depth_source","name":"Depth Source","type":"popup","options":["None","Luma","Radial"],"default":0},
{"id":"focal_distance","name":"Focal Distance","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"dof","name":"Depth of Field","type":"slider","default":50,"min":0,"max":100,"decimals":2},
{"id":"invert_depth","name":"Invert Depth Map","type":"checkbox","default":false},
{"id":"edge_mode","name":"Edge Behavior","type":"popup","options":["Transparent","Repeat","Reflect"],"default":2},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// Normalised aperture weight for a point inside the unit disc. `verts` corners,
// `round` blends the polygon outline toward a circle, `concen` boosts the centre
// the way an over-corrected lens does, `deform` squashes one axis.
@inline function aperture(u: f32, v: f32, verts: i32, round: f32, concen: f32, deform: f32): f32 {
  const r = Mathf.sqrt(u * u + v * v);
  if (r > <f32>1.0) return <f32>0.0;
  // Polygon boundary radius at this angle. A regular polygon inscribed in the
  // unit circle has edge distance cos(pi/n); the ratio below gives the radius of
  // the boundary along any direction.
  let a: f32 = Mathf.atan2(v, u);
  if (a < <f32>0.0) a += <f32>6.283185307;
  const sector: f32 = <f32>6.283185307 / <f32>verts;
  let t: f32 = a - Mathf.floor(a / sector) * sector;
  t = Mathf.abs(t - sector * <f32>0.5);
  const half: f32 = sector * <f32>0.5;
  // Radius of the polygon edge at offset t from the vertex direction.
  const polyR: f32 = Mathf.cos(half) / Mathf.max(Mathf.cos(t), <f32>0.02);
  const boundary: f32 = polyR + (<f32>1.0 - polyR) * round;
  if (r > boundary) return <f32>0.0;
  // Deform stretches the aperture into a cat's-eye by biasing the radius.
  let d: f32 = r;
  if (deform != <f32>0.0) {
    const skew: f32 = <f32>1.0 + deform * u;
    if (skew > <f32>0.05) d = r / skew;
  }
  // Concentration darkens the rim (negative) or brightens the middle (positive).
  let wgt: f32 = <f32>1.0;
  if (concen != <f32>0.0) {
    const t2: f32 = d / Mathf.max(boundary, <f32>0.02);
    wgt = <f32>1.0 + concen * (<f32>1.0 - t2 * t2);
    if (wgt < <f32>0.0) wgt = <f32>0.0;
  }
  return wgt;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const radius = Mathf.max(fp(params, 0) * sc, <f32>0.0);
  const verts = <i32>clampf(Mathf.round(fp(params, 1)), <f32>3.0, <f32>12.0);
  const round = clamp01(fp(params, 2) * <f32>0.01);
  const concen = fp(params, 3) * <f32>0.01;
  const deform = fp(params, 4) * <f32>0.01;
  const rot = fp(params, 5) * <f32>(3.141592653589793 / 180.0);
  const exposure = fp(params, 6) * <f32>0.01;
  const thresh = clamp01(fp(params, 7) * <f32>0.01);
  const resv = <i32>clampf(Mathf.round(fp(params, 8)), <f32>1.0, <f32>10.0);
  const depthSrc = <i32>fp(params, 9);
  const focal = clamp01(fp(params, 10) * <f32>0.01);
  const dof = clamp01(fp(params, 11) * <f32>0.01);
  const invert = fp(params, 12) >= <f32>0.5;
  const edgeSel = <i32>fp(params, 13);
  const edge = edgeSel == 0 ? 0 : (edgeSel == 1 ? 1 : 2);
  const mixOrig = clamp01(fp(params, 14) * <f32>0.01);

  if (radius < <f32>0.5) return 0;

  // Aperture table. The kernel is a disc sampled on a rectangular lattice; the
  // lattice size follows Resolution, so a draft render samples the shape coarsely
  // and an extreme one resolves every corner.
  const grid: i32 = 9 + resv * 5;
  const half = <f32>(grid - 1) * <f32>0.5;
  const kernLen: i32 = grid * grid;
  const kx = bufp(3, kernLen);
  const ky = bufp(4, kernLen);
  const kw = bufp(5, kernLen);
  let kn: i32 = 0;
  let wsum: f32 = <f32>0.0;
  const cr = Mathf.cos(rot), srot = Mathf.sin(rot);
  for (let j = 0; j < grid; j++) {
    for (let i = 0; i < grid; i++) {
      const u0: f32 = (<f32>i - half) / half;
      const v0: f32 = (<f32>j - half) / half;
      // Rotate the lookup so the polygon turns as a rigid shape.
      const uu: f32 = u0 * cr - v0 * srot;
      const vv: f32 = u0 * srot + v0 * cr;
      const wt = aperture(uu, vv, verts, round, concen, deform);
      if (wt <= <f32>0.0) continue;
      store<f32>(kx + <usize>(kn * 4), u0);
      store<f32>(ky + <usize>(kn * 4), v0);
      store<f32>(kw + <usize>(kn * 4), wt);
      wsum += wt;
      kn++;
    }
  }
  if (kn == 0) return 0;
  const kInv: f32 = <f32>1.0 / wsum;

  const src = bufp(0, n);
  const out = bufp(1, n);
  const depth = bufp(6, w * h);
  copyN(src, p, n);

  // Highlight pass. Bright pixels get a gain above 1 so their bokeh circles are
  // brighter than the background they land on; threshold 0 disables the effect.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const r0 = load<f32>(src + u), g0 = load<f32>(src + u + 4), b0 = load<f32>(src + u + 8);
      const l = luma709(r0, g0, b0);
      let gain: f32 = <f32>1.0;
      if (thresh > <f32>0.0 && l > thresh) {
        const over: f32 = (l - thresh) / Mathf.max(<f32>1.0 - thresh, <f32>0.05);
        // A point source blurred over a wide aperture loses almost all of its
        // surface brightness, so the highlight gain has to scale with the kernel
        // area to stay visible: without it a bright dot becomes an invisible
        // disc and the bokeh shape never shows.
        gain = <f32>1.0 + over * exposure * (<f32>1.0 + <f32>(kn) * <f32>0.012);
      }
      store<f32>(out + u, r0 * gain);
      store<f32>(out + u + 4, g0 * gain);
      store<f32>(out + u + 8, b0 * gain);
      store<f32>(out + u + 12, load<f32>(src + u + 12));
    }
  }

  // Depth map stand-in. A real bokeh plugs into a Z layer; without layers the two
  // useful procedural depths are the frame's own luma (a bright subject stays
  // sharp) and a radial falloff from the focus point.
  if (depthSrc != 0) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = <usize>((y * w + x) * 16);
        let d: f32 = <f32>0.0;
        if (depthSrc == 1) {
          d = luma709(load<f32>(src + u), load<f32>(src + u + 4), load<f32>(src + u + 8));
        } else {
          const dx: f32 = (<f32>x + <f32>0.5) / <f32>w * <f32>2.0 - <f32>1.0;
          const dy: f32 = (<f32>y + <f32>0.5) / <f32>h * <f32>2.0 - <f32>1.0;
          d = clamp01(Mathf.sqrt(dx * dx + dy * dy) * <f32>0.7);
        }
        if (invert) d = <f32>1.0 - d;
        store<f32>(depth + <usize>(y * w + x), d);
      }
    }
  }

  // Gather. Kernel offsets are stored normalised to the unit disc, so the
  // per-pixel scale is the radius itself, shrunk by the focus term when a depth
  // map is in play.
  const dofK: f32 = dof * <f32>2.0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      let rw: f32 = radius;
      if (depthSrc != 0) {
        const d: f32 = load<f32>(depth + <usize>(y * w + x));
        const coc: f32 = Mathf.abs(d - focal);
        // Circle of confusion: at focus the radius collapses to nothing, so the
        // subject plane stays crisp and everything else blurs by distance.
        rw = radius * clamp01(coc * dofK + <f32>0.02);
        if (rw < <f32>0.5) {
          store<f32>(p + u, load<f32>(src + u));
          store<f32>(p + u + 4, load<f32>(src + u + 4));
          store<f32>(p + u + 8, load<f32>(src + u + 8));
          store<f32>(p + u + 12, load<f32>(src + u + 12));
          continue;
        }
      }
      const st: f32 = rw;
      let ar: f32 = <f32>0.0, ag: f32 = <f32>0.0, ab: f32 = <f32>0.0, aa: f32 = <f32>0.0;
      for (let k = 0; k < kn; k++) {
        const wt: f32 = load<f32>(kw + <usize>(k * 4)) * kInv;
        const fx: f32 = <f32>x + load<f32>(kx + <usize>(k * 4)) * st;
        const fy: f32 = <f32>y + load<f32>(ky + <usize>(k * 4)) * st;
        ar += sampleBilinear(out, w, h, fx, fy, 0, edge) * wt;
        ag += sampleBilinear(out, w, h, fx, fy, 1, edge) * wt;
        ab += sampleBilinear(out, w, h, fx, fy, 2, edge) * wt;
        aa += sampleBilinear(out, w, h, fx, fy, 3, edge) * wt;
      }
      const keep: f32 = <f32>1.0 - mixOrig;
      store<f32>(p + u, load<f32>(src + u) + (ar - load<f32>(src + u)) * keep);
      store<f32>(p + u + 4, load<f32>(src + u + 4) + (ag - load<f32>(src + u + 4)) * keep);
      store<f32>(p + u + 8, load<f32>(src + u + 8) + (ab - load<f32>(src + u + 8)) * keep);
      store<f32>(p + u + 12, load<f32>(src + u + 12) + (aa - load<f32>(src + u + 12)) * keep);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
