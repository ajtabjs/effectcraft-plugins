import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, sampleBilinear } from "./core";

// Cracked Tiles. The frame is split into a grid of tiles and each tile is pushed
// a little way off its own centre, so the picture comes apart along the seams and
// the gaps between the pieces read as cracks.
const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.cracked-tiles","name":"Cracked Tiles","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Splits the image into a grid of tiles and displaces each one, opening bright seams between the pieces like a cracked surface.","params":[
{"id":"tile_cracking","name":"Tile Cracking","type":"slider","default":33,"min":0,"max":100,"decimals":2},
{"id":"tiles_across","name":"Tiles Across","type":"slider","default":50,"min":1,"max":200},
{"id":"seed","name":"Seed","type":"slider","default":1,"min":1,"max":100},
{"id":"edge_mode","name":"Edge Behavior","type":"popup","options":["Transparent","Repeat","Reflect","Clamp"],"default":0},
{"id":"mix_orig","name":"Mix with Original","type":"slider","default":0,"min":0,"max":100,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

function hash2(x: i32, y: i32, s: i32): i32 {
  let h: i32 = x * 374761393 + y * 668265263 + s * 2246822519;
  h = (h ^ (h >> 13)) * 1274126177;
  return h ^ (h >> 16);
}

function rnd(h: i32): f32 {
  return <f32>((h >>> 8) & 0xffff) / <f32>65535.0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const crack = clamp01(fp(params, 0) * <f32>0.01);
  const acrossP = Mathf.round(fp(params, 1) * sc);
  const across: i32 = <i32>clampf(acrossP, <f32>1.0, <f32>400.0);
  const seed = <i32>fp(params, 2);
  const edgeSel = <i32>fp(params, 3);
  const edge = edgeSel == 0 ? 0 : (edgeSel == 1 ? 1 : (edgeSel == 2 ? 2 : 3));
  const mixOrig = clamp01(fp(params, 4) * <f32>0.01);

  const src = bufp(0, n);
  copyN(src, p, n);
  if (crack <= <f32>0.0) return 0;

  const cellW: f32 = <f32>w / <f32>across;
  const cellH: f32 = cellW;

  // Maximum push is a fraction of the tile so a tile can never reach its
  // neighbour's source and the seam stays a gap rather than a fold.
  const push: f32 = crack * <f32>0.45;
  const lipW: f32 = Mathf.max(cellW * <f32>0.035, <f32>1.0);
  const keep: f32 = <f32>1.0 - mixOrig;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = <usize>((y * w + x) * 16);
      const tx: i32 = <i32>Mathf.floor(<f32>x / cellW);
      const ty: i32 = <i32>Mathf.floor(<f32>y / cellH);
      const hh = hash2(tx, ty, seed);
      const ox: f32 = (rnd(hh) - <f32>0.5) * <f32>2.0;
      const oy: f32 = (rnd(hh ^ 0x5f3a) - <f32>0.5) * <f32>2.0;
      const rot: f32 = (rnd(hh ^ 0x9e17) - <f32>0.5) * <f32>0.35 * crack;
      const cx: f32 = (<f32>tx + <f32>0.5) * cellW;
      const cy: f32 = (<f32>ty + <f32>0.5) * cellH;
      const dx: f32 = (<f32>x + <f32>0.5) - cx;
      const dy: f32 = (<f32>y + <f32>0.5) - cy;
      const cs: f32 = Mathf.cos(rot), sn: f32 = Mathf.sin(rot);
      const lx: f32 = dx * cs - dy * sn;
      const ly: f32 = dx * sn + dy * cs;
      const sx: f32 = cx + lx + ox * push * cellW;
      const sy: f32 = cy + ly + oy * push * cellH;
      // Distance to the tile border in the tile's own frame; negative means the
      // pixel has rotated out past the piece edge and becomes a gap.
      const b: f32 = Mathf.min(cellW * <f32>0.5 - Mathf.abs(lx),
                               cellH * <f32>0.5 - Mathf.abs(ly));
      const inside: f32 = b < <f32>0.0 ? <f32>0.0 : <f32>1.0;
      const gl: f32 = b >= <f32>0.0 && b < lipW ? (<f32>1.0 - b / lipW) * crack : <f32>0.0;
      const sr = sampleBilinear(src, w, h, sx, sy, 0, edge);
      const sg = sampleBilinear(src, w, h, sx, sy, 1, edge);
      const sb = sampleBilinear(src, w, h, sx, sy, 2, edge);
      const sa = sampleBilinear(src, w, h, sx, sy, 3, edge);
      let r = sr + gl * <f32>0.85;
      let g = sg + gl * <f32>0.85;
      let bl = sb + gl * <f32>0.85;
      const fa: f32 = sa * inside;
      store<f32>(p + u, load<f32>(src + u) + (r - load<f32>(src + u)) * keep);
      store<f32>(p + u + 4, load<f32>(src + u + 4) + (g - load<f32>(src + u + 4)) * keep);
      store<f32>(p + u + 8, load<f32>(src + u + 8) + (bl - load<f32>(src + u + 8)) * keep);
      store<f32>(p + u + 12, load<f32>(src + u + 12) + (fa - load<f32>(src + u + 12)) * keep);
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
