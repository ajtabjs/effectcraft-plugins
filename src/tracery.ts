import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, luma709, blurChannels } from "./core";

// Tracery. A tracking/annotation tool: it keys a colour, finds the connected
// blobs that survive, and draws a labelled overlay around each one —
// bounding boxes, centre markers, index text, and connecting lines between the
// blobs in one of four graph styles. The overlay is composited over the original
// frame, so the effect is a marker, not a grade.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.tracery","name":"Tracery","category":"Utility","version":"1.0.0","author":"EffectCraft reimplementation","description":"Keys a colour, tracks the connected blobs it finds and draws bounding boxes, centre markers, index labels and connection lines over the frame.","params":[
{"id":"key_color","name":"Key Color","type":"color","default":[1,1,1,1]},
{"id":"threshold","name":"Threshold","type":"slider","default":16.7,"min":0,"max":100,"decimals":2},
{"id":"show_mask","name":"Show Mask","type":"checkbox","default":false},
{"id":"blur_strength","name":"Blur Strength","type":"slider","default":1.2,"min":0,"max":20,"decimals":2},
{"id":"alpha_layer","name":"Alpha Layer","type":"checkbox","default":false},
{"id":"detection_quality","name":"Detection Quality","type":"popup","options":["Extreme","High","Standard","Medium","Low","Draft"],"default":2},
{"id":"enable_boxes","name":"Enable Bounding Boxes","type":"checkbox","default":true},
{"id":"border_color","name":"Border Color","type":"color","default":[1,0,0,1]},
{"id":"border_thickness","name":"Border Thickness","type":"slider","default":1.67,"min":0,"max":20,"decimals":2},
{"id":"fill_color","name":"Fill Color","type":"color","default":[1,0.388,0,1]},
{"id":"fill_opacity","name":"Fill Opacity","type":"slider","default":0.67,"min":0,"max":100,"decimals":2},
{"id":"enable_gaps","name":"Enable Gaps","type":"checkbox","default":false},
{"id":"gap_size","name":"Gap Size","type":"slider","default":0.3,"min":0,"max":100,"decimals":2},
{"id":"enable_text","name":"Enable Text","type":"checkbox","default":false},
{"id":"text_color","name":"Text Color","type":"color","default":[1,1,1,1]},
{"id":"font_scale","name":"Font Scale","type":"slider","default":7,"min":1,"max":100,"decimals":2},
{"id":"text_v_offset","name":"Text Vertical Offset","type":"slider","default":-0.032,"min":-1,"max":1,"decimals":3},
{"id":"enable_markers","name":"Enable Markers","type":"checkbox","default":false},
{"id":"marker_type","name":"Marker Type","type":"popup","options":["Dot","Plus","Cross"],"default":0},
{"id":"marker_color","name":"Marker Color","type":"color","default":[1,0.271,0,1]},
{"id":"marker_size","name":"Marker Size","type":"slider","default":7.68,"min":0.5,"max":100,"decimals":2},
{"id":"line_thickness","name":"Line Thickness","type":"slider","default":1,"min":0.1,"max":20,"decimals":2},
{"id":"enable_lines","name":"Enable Connection Lines","type":"checkbox","default":false},
{"id":"connection_type","name":"Connection Type","type":"popup","options":["Sequential","Star","Full","MST"],"default":0},
{"id":"line_color","name":"Line Color","type":"color","default":[1,1,1,1]},
{"id":"line_opacity","name":"Line Opacity","type":"slider","default":0.8,"min":0,"max":100,"decimals":2},
{"id":"curvature","name":"Curvature","type":"slider","default":0.5,"min":-2,"max":2,"decimals":3},
{"id":"enable_dashes","name":"Enable Dashed Lines","type":"checkbox","default":true},
{"id":"dash_length","name":"Dash Length","type":"slider","default":10,"min":0,"max":200,"decimals":2},
{"id":"gap_length","name":"Gap Length","type":"slider","default":10,"min":0,"max":200,"decimals":2},
{"id":"enable_arrows","name":"Enable Arrows","type":"checkbox","default":true},
{"id":"arrow_size","name":"Arrow Size","type":"slider","default":15,"min":1,"max":100,"decimals":2},
{"id":"arrow_angle","name":"Arrow Angle","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"arrow_position","name":"Arrow Position","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"filled_arrows","name":"Filled Arrows","type":"checkbox","default":false}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// 3x5 digit glyphs, five rows each, low three bits of every row. Small enough to
// fit inside a bounding box without swamping it, which is all a blob label needs.
const GLYPH: StaticArray<u8> = [
  2, 5, 7, 5, 5,   // 0
  6, 5, 6, 5, 6,   // 1 -> actually drawn as a blocky one below
  7, 1, 3, 1, 7,   // 2
  6, 1, 2, 1, 6,   // 3
  5, 5, 7, 1, 1,   // 4
  7, 4, 6, 1, 6,   // 5
  3, 4, 7, 5, 7,   // 6
  7, 1, 1, 1, 1,   // 7
  7, 5, 7, 5, 7,   // 8
  7, 5, 7, 1, 6,   // 9
];

// Alpha-composite one pixel: src over dst, straight alpha.
@inline function paint(p: usize, o: usize, r: f32, g: f32, b: f32, a: f32): void {
  if (a <= <f32>0.0) return;
  const da = load<f32>(p + o + 12);
  const dr = load<f32>(p + o), dg = load<f32>(p + o + 4), db = load<f32>(p + o + 8);
  const na: f32 = a + da * (<f32>1.0 - a);
  if (na <= <f32>0.0001) return;
  const k: f32 = da * (<f32>1.0 - a);
  store<f32>(p + o, (r * a + dr * k) / na);
  store<f32>(p + o + 4, (g * a + dg * k) / na);
  store<f32>(p + o + 8, (b * a + db * k) / na);
  store<f32>(p + o + 12, na > <f32>1.0 ? <f32>1.0 : na);
}

// Filled axis-aligned rectangle with a soft 1px edge so thin borders do not
// stair-step at oblique positions.
function rect(t: usize, w: i32, h: i32, x0: f32, y0: f32, x1: f32, y1: f32,
              col: StaticArray<f32>, alpha: f32): void {
  const ax = <i32>Mathf.floor(x0 - <f32>1.0), bx = <i32>Mathf.ceil(x1 + <f32>1.0);
  const ay = <i32>Mathf.floor(y0 - <f32>1.0), by = <i32>Mathf.ceil(y1 + <f32>1.0);
  const cr = col[0], cg = col[1], cb = col[2];
  for (let y = ay; y <= by; y++) {
    if (y < 0 || y >= h) continue;
    const covY: f32 = Mathf.min(y1 + <f32>1.0, <f32>y + <f32>1.0) -
                      Mathf.max(y0, <f32>y);
    if (covY <= <f32>0.0) continue;
    const cy: f32 = covY > <f32>1.0 ? <f32>1.0 : covY;
    for (let x = ax; x <= bx; x++) {
      if (x < 0 || x >= w) continue;
      const covX: f32 = Mathf.min(x1 + <f32>1.0, <f32>x + <f32>1.0) - Mathf.max(x0, <f32>x);
      if (covX <= <f32>0.0) continue;
      const cx: f32 = covX > <f32>1.0 ? <f32>1.0 : covX;
      paint(t, <usize>((y * w + x) * 16), cr, cg, cb, alpha * cx * cy);
    }
  }
}

// Anti-aliased thick segment: distance from the pixel centre to the segment,
// feathered across one pixel. Distance-based coverage beats a Bresenham walk for
// dashes and arrowheads, where many short segments land on the same pixels.
function seg(t: usize, w: i32, h: i32, x0: f32, y0: f32, x1: f32, y1: f32,
             halfW: f32, col: StaticArray<f32>, alpha: f32): void {
  const minX = <i32>Mathf.floor(Mathf.min(x0, x1) - halfW - <f32>1.0);
  const maxX = <i32>Mathf.ceil(Mathf.max(x0, x1) + halfW + <f32>1.0);
  const minY = <i32>Mathf.floor(Mathf.min(y0, y1) - halfW - <f32>1.0);
  const maxY = <i32>Mathf.ceil(Mathf.max(y0, y1) + halfW + <f32>1.0);
  const dx = x1 - x0, dy = y1 - y0;
  const len2: f32 = dx * dx + dy * dy;
  const cr = col[0], cg = col[1], cb = col[2];
  for (let y = minY; y <= maxY; y++) {
    if (y < 0 || y >= h) continue;
    for (let x = minX; x <= maxX; x++) {
      if (x < 0 || x >= w) continue;
      const px: f32 = <f32>x + <f32>0.5 - x0;
      const py: f32 = <f32>y + <f32>0.5 - y0;
      let t2: f32 = len2 > <f32>0.00001 ? (px * dx + py * dy) / len2 : <f32>0.0;
      t2 = t2 < <f32>0.0 ? <f32>0.0 : (t2 > <f32>1.0 ? <f32>1.0 : t2);
      const qx: f32 = px - dx * t2, qy: f32 = py - dy * t2;
      const d: f32 = Mathf.sqrt(qx * qx + qy * qy);
      const cov: f32 = halfW + <f32>0.5 - d;
      if (cov <= <f32>0.0) continue;
      const a: f32 = cov > <f32>1.0 ? alpha : alpha * cov;
      paint(t, <usize>((y * w + x) * 16), cr, cg, cb, a);
    }
  }
}

// Betweenness-free minimum spanning tree by repeated nearest-neighbour extension
// (Prim). The blob counts are small, so the quadratic form is fine and it keeps
// the connection lines tidy instead of tangled.
function primEdges(pts: usize, count: i32, out: usize): i32 {
  if (count < 2) return 0;
  const inTree = bufp(14, count);
  let n = 0;
  let ne = 0;
  inTree[0] = 1;
  n = 1;
  while (n < count) {
    let best = <f32>1e18;
    let bi = -1, bj = -1;
    for (let i = 0; i < count; i++) {
      if (inTree[i] == 0) continue;
      for (let j = 0; j < count; j++) {
        if (inTree[j] != 0) continue;
        const ax = load<f32>(pts + <usize>(i * 4));
        const ay = load<f32>(pts + <usize>(i * 4 + 1));
        const bx = load<f32>(pts + <usize>(j * 4));
        const by = load<f32>(pts + <usize>(j * 4 + 1));
        const dx = ax - bx, dy = ay - by;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) { best = d2; bi = i; bj = j; }
      }
    }
    if (bj < 0) break;
    inTree[bj] = 1;
    n++;
    store<f32>(out + <usize>(ne * 8), <f32>bi);
    store<f32>(out + <usize>(ne * 8 + 1), <f32>bj);
    ne++;
  }
  return ne;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;

  const kr = fp(params, FP("key_color"));
  const kg = fp(params, FP("key_color") + 1);
  const kb = fp(params, FP("key_color") + 2);
  const thr = clamp01(fp(params, FP("threshold")) * <f32>0.01);
  const showMask = <i32>fp(params, FP("show_mask")) != 0;
  const blurS = fp(params, FP("blur_strength")) * sc;
  const alphaOut = <i32>fp(params, FP("alpha_layer")) != 0;
  const quality = <i32>fp(params, FP("detection_quality"));
  const doBoxes = <i32>fp(params, FP("enable_boxes")) != 0;
  const doFill = fp(params, FP("fill_opacity")) > <f32>0.001;
  const doGaps = <i32>fp(params, FP("enable_gaps")) != 0;
  const gapAmt = clamp01(fp(params, FP("gap_size")) * <f32>0.01);
  const doText = <i32>fp(params, FP("enable_text")) != 0;
  const doMarkers = <i32>fp(params, FP("enable_markers")) != 0;
  const markerType = <i32>fp(params, FP("marker_type"));
  const doLines = <i32>fp(params, FP("enable_lines")) != 0;
  const connType = <i32>fp(params, FP("connection_type"));
  const curvature = fp(params, FP("curvature"));
  const doDashes = <i32>fp(params, FP("enable_dashes")) != 0;
  const dashLen = Mathf.max(fp(params, FP("dash_length")), <f32>1.0);
  const gapLen = Mathf.max(fp(params, FP("gap_length")), <f32>0.0);
  const doArrows = <i32>fp(params, FP("enable_arrows")) != 0;
  const arrowSize = fp(params, FP("arrow_size")) * sc;
  const arrowAngle = clamp01(fp(params, FP("arrow_angle")));
  const arrowPos = clamp01(fp(params, FP("arrow_position")));
  const filledArrows = <i32>fp(params, FP("filled_arrows")) != 0;

  const src = bufp(0, n);
  copyN(src, p, n);

  // Key: distance in RGB from the key colour, so a wide threshold takes a whole
  // family of similar colours and a narrow one takes a single flat shade.
  // Detection Quality trades blob fidelity for speed by downsample factor.
  const step: i32 = quality == 0 ? 1 : (quality == 1 ? 1 : (quality == 2 ? 1 : 2));
  const qw: i32 = (w + step - 1) / step;
  const qh: i32 = (h + step - 1) / step;
  const mask = bufp(1, qw * qh * 4);
  const thr2: f32 = thr * <f32>1.7320508;
  for (let y = 0; y < qh; y++) {
    for (let x = 0; x < qw; x++) {
      let sr = <f32>0.0, sg = <f32>0.0, sb = <f32>0.0;
      let cnt: f32 = <f32>0.0;
      for (let sy = 0; sy < step; sy++) {
        for (let sx = 0; sx < step; sx++) {
          const px = x * step + sx, py = y * step + sy;
          if (px >= w || py >= h) continue;
          const so = <usize>((py * w + px) * 16);
          sr += load<f32>(src + so);
          sg += load<f32>(src + so + 4);
          sb += load<f32>(src + so + 8);
          cnt += <f32>1.0;
        }
      }
      const invc: f32 = cnt > <f32>0.0 ? <f32>1.0 / cnt : <f32>0.0;
      const dr = sr * invc - kr, dg = sg * invc - kg, db = sb * invc - kb;
      const d: f32 = Mathf.sqrt(dr * dr + dg * dg + db * db);
      const v: f32 = clamp01(<f32>1.0 - d / (thr2 > <f32>0.0001 ? thr2 : <f32>0.0001));
      const mo = <usize>((y * qw + x) * 16);
      store<f32>(mask + mo, v);
      store<f32>(mask + mo + 4, v);
      store<f32>(mask + mo + 8, v);
      store<f32>(mask + mo + 12, <f32>1.0);
    }
  }
  // Blur Strength smooths the matte before it is cut, which merges blobs that
  // are only separated by a thin seam of edge pixels.
  if (blurS > <f32>0.4) {
    const mt = bufp(2, qw * qh * 4);
    blurChannels(mask, mt, qw, qh, blurS, blurS, blurS, <f32>0.0, 1);
  }
  const bin = bufp(3, qw * qh * 4);
  for (let i = 0; i < qw * qh; i++) {
    const o = <usize>(i * 16);
    const v = load<f32>(mask + o) > <f32>0.5 ? <f32>1.0 : <f32>0.0;
    store<f32>(bin + o, v);
    store<f32>(bin + o + 4, v);
    store<f32>(bin + o + 8, v);
    store<f32>(bin + o + 12, <f32>1.0);
  }

  if (showMask) {
    for (let y = 0; y < h; y++) {
      const qy = y / step;
      for (let x = 0; x < w; x++) {
        const qx = x / step;
        const o = <usize>((y * w + x) * 16);
        const v = load<f32>(bin + <usize>((qy * qw + qx) * 16));
        store<f32>(p + o, v);
        store<f32>(p + o + 4, v);
        store<f32>(p + o + 8, v);
        store<f32>(p + o + 12, <f32>1.0);
      }
    }
    return 0;
  }

  // Connected components, 4-connected, iterative flood fill over a label plane.
  const label = bufp(4, qw * qh * 4);
  for (let i = 0; i < qw * qh; i++) store<f32>(label + <usize>(i * 16), <f32>0.0);
  const stack = bufp(5, qw * qh * 2);
  const maxBlobs: i32 = 512;
  const boxes = bufp(6, maxBlobs * 8);    // x0, y0, x1, y1, cx, cy, area, filled
  const pts = bufp(7, maxBlobs * 4);      // cx, cy, radius, index
  let blobs = 0;
  let nextLabel = 1;
  // A blob has to be a real feature, not a stray pixel: the minimum area scales
  // with the detection step so downsampled runs do not invent specks.
  const minArea: i32 = 8 * step;

  for (let sy = 0; sy < qh && blobs < maxBlobs; sy++) {
    for (let sx = 0; sx < qw && blobs < maxBlobs; sx++) {
      const si = <usize>((sy * qw + sx) * 16);
      if (load<f32>(bin + si) < <f32>0.5) continue;
      if (load<f32>(label + si) > <f32>0.0) continue;

      let sp = 0;
      stack[sp] = <f32>sx; stack[sp + 1] = <f32>sy;
      sp += 2;
      store<f32>(label + si, <f32>nextLabel);
      let x0 = sx, y0 = sy, x1 = sx, y1 = sy, area = 0;
      let sumX: f32 = <f32>0.0, sumY: f32 = <f32>0.0;
      while (sp > 0) {
        sp -= 2;
        const cxp = <i32>stack[sp], cyp = <i32>stack[sp + 1];
        area++;
        sumX += <f32>cxp + <f32>0.5;
        sumY += <f32>cyp + <f32>0.5;
        if (cxp < x0) x0 = cxp;
        if (cyp < y0) y0 = cyp;
        if (cxp > x1) x1 = cxp;
        if (cyp > y1) y1 = cyp;
        for (let dy = -1; dy <= 1; dy += 2) {
          const ny = cyp + dy;
          if (ny < 0 || ny >= qh) continue;
          const ni = <usize>((ny * qw + cxp) * 16);
          if (load<f32>(bin + ni) < <f32>0.5) continue;
          if (load<f32>(label + ni) > <f32>0.0) continue;
          store<f32>(label + ni, <f32>nextLabel);
          stack[sp] = <f32>cxp; stack[sp + 1] = <f32>ny;
          sp += 2;
        }
        for (let dx = -1; dx <= 1; dx += 2) {
          const nx = cxp + dx;
          if (nx < 0 || nx >= qw) continue;
          const ni = <usize>((cyp * qw + nx) * 16);
          if (load<f32>(bin + ni) < <f32>0.5) continue;
          if (load<f32>(label + ni) > <f32>0.0) continue;
          store<f32>(label + ni, <f32>nextLabel);
          stack[sp] = <f32>nx; stack[sp + 1] = <f32>cyp;
          sp += 2;
        }
      }
      nextLabel++;
      if (area < minArea) continue;

      const bo = <usize>(blobs * 8);
      // Back out of the detection grid into frame pixels. Box edges get the full
      // step added so the outline encloses the last pixel of the blob.
      const fx0: f32 = <f32>x0 * <f32>step;
      const fy0: f32 = <f32>y0 * <f32>step;
      const fx1: f32 = <f32>(x1 + 1) * <f32>step;
      const fy1: f32 = <f32>(y1 + 1) * <f32>step;
      const ic: f32 = area > 0 ? <f32>1.0 / <f32>area : <f32>0.0;
      store<f32>(boxes + bo, fx0);
      store<f32>(boxes + bo + 1, fy0);
      store<f32>(boxes + bo + 2, fx1);
      store<f32>(boxes + bo + 3, fy1);
      store<f32>(boxes + bo + 4, sumX * ic * <f32>step);
      store<f32>(boxes + bo + 5, sumY * ic * <f32>step);
      store<f32>(boxes + bo + 6, <f32>area);
      const po = <usize>(blobs * 4);
      store<f32>(pts + po, sumX * ic * <f32>step);
      store<f32>(pts + po + 1, sumY * ic * <f32>step);
      const rad: f32 = Mathf.sqrt(<f32>area) * <f32>0.5 * <f32>step;
      store<f32>(pts + po + 2, rad);
      store<f32>(pts + po + 3, <f32>blobs);
      blobs++;
    }
  }

  // Connection lines are drawn first so boxes and markers sit on top of them.
  if (doLines && blobs >= 2) {
    const edges = bufp(8, maxBlobs * 8);
    let ne = 0;
    if (connType == 3) {
      ne = primEdges(pts, blobs, edges);
    } else if (connType == 2) {
      for (let i = 0; i < blobs; i++) {
        for (let j = i + 1; j < blobs && ne < maxBlobs * 8; j++) {
          store<f32>(edges + <usize>(ne * 8), <f32>i);
          store<f32>(edges + <usize>(ne * 8 + 1), <f32>j);
          ne++;
        }
      }
    } else if (connType == 1) {
      // Star: the first blob found is the hub.
      for (let j = 1; j < blobs; j++) {
        store<f32>(edges + <usize>(ne * 8), <f32>0);
        store<f32>(edges + <usize>(ne * 8 + 1), <f32>j);
        ne++;
      }
    } else {
      for (let i = 0; i + 1 < blobs; i++) {
        store<f32>(edges + <usize>(ne * 8), <f32>i);
        store<f32>(edges + <usize>(ne * 8 + 1), <f32>(i + 1));
        ne++;
      }
    }

    const lineCol: StaticArray<f32> = new StaticArray<f32>(3);
    lineCol[0] = fp(params, FP("line_color"));
    lineCol[1] = fp(params, FP("line_color") + 1);
    lineCol[2] = fp(params, FP("line_color") + 2);
    const lAlpha = clamp01(fp(params, FP("line_opacity")) * <f32>0.01);
    const half = Mathf.max(fp(params, FP("line_thickness")) * sc * <f32>0.5, <f32>0.35);
    const period = dashLen + gapLen;

    for (let e = 0; e < ne; e++) {
      const ia = <i32>load<f32>(edges + <usize>(e * 8));
      const ib = <i32>load<f32>(edges + <usize>(e * 8 + 1));
      const ax = load<f32>(pts + <usize>(ia * 4));
      const ay = load<f32>(pts + <usize>(ia * 4 + 1));
      const bx = load<f32>(pts + <usize>(ib * 4));
      const by = load<f32>(pts + <usize>(ib * 4 + 1));
      const dx = bx - ax, dy = by - ay;
      const len = Mathf.sqrt(dx * dx + dy * dy);
      if (len < <f32>1.0) continue;
      // Curvature bends the line perpendicular to itself. 1.0 is a half-circle
      // bow; above 1 it loops round, which is how the control reads on the
      // original.
      const nx: f32 = -dy / len, ny: f32 = dx / len;
      const bow: f32 = curvature * len * <f32>0.25;
      // Flatten the quadratic Bezier into short segments; the dash pattern is
      // measured along the arc length so it stays even through the bend.
      const steps: i32 = <i32>clampf(Mathf.ceil(len * <f32>0.5), <f32>4.0, <f32>160.0);
      let travelled: f32 = <f32>0.0;
      let prevX = ax, prevY = ay;
      for (let i = 1; i <= steps; i++) {
        const t: f32 = <f32>i / <f32>steps;
        const it: f32 = <f32>1.0 - t;
        const cx0: f32 = ax + nx * bow * <f32>2.0;
        const cy0: f32 = ay + ny * bow * <f32>2.0;
        const px: f32 = it * it * ax + <f32>2.0 * it * t * cx0 + t * t * bx;
        const py: f32 = it * it * ay + <f32>2.0 * it * t * cy0 + t * t * by;
        const sdx = px - prevX, sdy = py - prevY;
        const segLen = Mathf.sqrt(sdx * sdx + sdy * sdy);
        travelled += segLen;
        let draw = true;
        if (doDashes && period > <f32>0.5) {
          const ph = travelled % period;
          draw = ph < dashLen;
        }
        if (draw) seg(p, w, h, prevX, prevY, px, py, half, lineCol, lAlpha);
        prevX = px; prevY = py;
      }

      // Arrowhead at Arrow Position along the curve, pointing along it.
      if (doArrows && arrowSize > <f32>0.5) {
        const t: f32 = arrowPos;
        const it: f32 = <f32>1.0 - t;
        const cx0: f32 = ax + nx * bow * <f32>2.0;
        const cy0: f32 = ay + ny * bow * <f32>2.0;
        const px: f32 = it * it * ax + <f32>2.0 * it * t * cx0 + t * t * bx;
        const py: f32 = it * it * ay + <f32>2.0 * it * t * cy0 + t * t * by;
        // Tangent of the quadratic.
        const tx0: f32 = <f32>2.0 * it * (cx0 - ax) + <f32>2.0 * t * (bx - cx0);
        const ty0: f32 = <f32>2.0 * it * (cy0 - ay) + <f32>2.0 * t * (by - cy0);
        const tl: f32 = Mathf.sqrt(tx0 * tx0 + ty0 * ty0);
        if (tl > <f32>0.0001) {
          const ux: f32 = tx0 / tl, uy: f32 = ty0 / tl;
          const spread: f32 = (<f32>0.3 + arrowAngle * <f32>0.9);
          const cs = Mathf.cos(spread), sn = Mathf.sin(spread);
          const lx: f32 = -(ux * cs - uy * sn), ly: f32 = -(ux * sn + uy * cs);
          const rx: f32 = -(ux * cs + uy * sn), ry: f32 = -(-ux * sn + uy * cs);
          const w1x: f32 = px + lx * arrowSize, w1y: f32 = py + ly * arrowSize;
          const w2x: f32 = px + rx * arrowSize, w2y: f32 = py + ry * arrowSize;
          if (filledArrows) {
            // Scan-convert the triangle by barycentric sign tests inside its box.
            const minX = <i32>Mathf.floor(Mathf.min(px, Mathf.min(w1x, w2x)));
            const maxX = <i32>Mathf.ceil(Mathf.max(px, Mathf.max(w1x, w2x)));
            const minY = <i32>Mathf.floor(Mathf.min(py, Mathf.min(w1y, w2y)));
            const maxY = <i32>Mathf.ceil(Mathf.max(py, Mathf.max(w1y, w2y)));
            for (let yy = minY; yy <= maxY; yy++) {
              if (yy < 0 || yy >= h) continue;
              for (let xx = minX; xx <= maxX; xx++) {
                if (xx < 0 || xx >= w) continue;
                const fx: f32 = <f32>xx + <f32>0.5, fy: f32 = <f32>yy + <f32>0.5;
                const d1: f32 = (fx - w1x) * (py - w1y) - (fy - w1y) * (px - w1x);
                const d2: f32 = (fx - w2x) * (w1y - w2y) - (fy - w2y) * (w1x - w2x);
                const d3: f32 = (fx - px) * (w2y - py) - (fy - py) * (w2x - px);
                const neg = (d1 < <f32>0.0) || (d2 < <f32>0.0) || (d3 < <f32>0.0);
                const pos = (d1 > <f32>0.0) || (d2 > <f32>0.0) || (d3 > <f32>0.0);
                if (neg && pos) continue;
                paint(p, <usize>((yy * w + xx) * 16), lineCol[0], lineCol[1], lineCol[2], lAlpha);
              }
            }
          } else {
            seg(p, w, h, w1x, w1y, px, py, half, lineCol, lAlpha);
            seg(p, w, h, w2x, w2y, px, py, half, lineCol, lAlpha);
          }
        }
      }
    }
  }

  // Bounding boxes, fill, markers and labels.
  if (doBoxes) {
    const fillCol: StaticArray<f32> = new StaticArray<f32>(3);
    fillCol[0] = fp(params, FP("fill_color"));
    fillCol[1] = fp(params, FP("fill_color") + 1);
    fillCol[2] = fp(params, FP("fill_color") + 2);
    const fAlpha = clamp01(fp(params, FP("fill_opacity")) * <f32>0.01);
    const bCol: StaticArray<f32> = new StaticArray<f32>(3);
    bCol[0] = fp(params, FP("border_color"));
    bCol[1] = fp(params, FP("border_color") + 1);
    bCol[2] = fp(params, FP("border_color") + 2);
    const tCol: StaticArray<f32> = new StaticArray<f32>(3);
    tCol[0] = fp(params, FP("text_color"));
    tCol[1] = fp(params, FP("text_color") + 1);
    tCol[2] = fp(params, FP("text_color") + 2);
    const mCol: StaticArray<f32> = new StaticArray<f32>(3);
    mCol[0] = fp(params, FP("marker_color"));
    mCol[1] = fp(params, FP("marker_color") + 1);
    mCol[2] = fp(params, FP("marker_color") + 2);
    const bHalf = Mathf.max(fp(params, FP("border_thickness")) * sc * <f32>0.5, <f32>0.35);
    const mSize = Mathf.max(fp(params, FP("marker_size")) * sc * <f32>0.5, <f32>0.5);
    const fontScale = Mathf.max(fp(params, FP("font_scale")) * sc, <f32>1.0);
    const textOff = fp(params, FP("text_v_offset"));

    for (let b = 0; b < blobs; b++) {
      const bo = <usize>(b * 8);
      const x0 = load<f32>(boxes + bo), y0 = load<f32>(boxes + bo + 1);
      const x1 = load<f32>(boxes + bo + 2), y1 = load<f32>(boxes + bo + 3);
      const cxp = load<f32>(boxes + bo + 4), cyp = load<f32>(boxes + bo + 5);

      if (doFill && fAlpha > <f32>0.001) {
        rect(p, w, h, x0, y0, x1, y1, fillCol, fAlpha);
      }

      // Gaps shorten each edge from both ends toward its middle, leaving four
      // corner brackets instead of a closed box.
      const gap: f32 = doGaps ? gapAmt * Mathf.min(x1 - x0, y1 - y0) * <f32>0.5 : <f32>0.0;
      const gx: f32 = Mathf.min(gap, (x1 - x0) * <f32>0.5 - <f32>0.5);
      const gy: f32 = Mathf.min(gap, (y1 - y0) * <f32>0.5 - <f32>0.5);
      const gx0: f32 = gx > <f32>0.0 ? gx : <f32>0.0;
      const gy0: f32 = gy > <f32>0.0 ? gy : <f32>0.0;

      // Top and bottom (split when gaps are on), then left and right.
      if (gx0 > <f32>0.0) {
        seg(p, w, h, x0, y0, x0 + gx0, y0, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x1 - gx0, y0, x1, y0, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x0, y1, x0 + gx0, y1, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x1 - gx0, y1, x1, y1, bHalf, bCol, <f32>1.0);
      } else {
        seg(p, w, h, x0, y0, x1, y0, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x0, y1, x1, y1, bHalf, bCol, <f32>1.0);
      }
      if (gy0 > <f32>0.0) {
        seg(p, w, h, x0, y0, x0, y0 + gy0, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x0, y1 - gy0, x0, y1, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x1, y0, x1, y0 + gy0, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x1, y1 - gy0, x1, y1, bHalf, bCol, <f32>1.0);
      } else {
        seg(p, w, h, x0, y0, x0, y1, bHalf, bCol, <f32>1.0);
        seg(p, w, h, x1, y0, x1, y1, bHalf, bCol, <f32>1.0);
      }

      if (doMarkers) {
        if (markerType == 0) {
          // Dot: concentric rings filled by coverage, simplest as a filled disc.
          const minY = <i32>Mathf.floor(cyp - mSize - <f32>1.0);
          const maxY = <i32>Mathf.ceil(cyp + mSize + <f32>1.0);
          const minX = <i32>Mathf.floor(cxp - mSize - <f32>1.0);
          const maxX = <i32>Mathf.ceil(cxp + mSize + <f32>1.0);
          for (let yy = minY; yy <= maxY; yy++) {
            if (yy < 0 || yy >= h) continue;
            for (let xx = minX; xx <= maxX; xx++) {
              if (xx < 0 || xx >= w) continue;
              const dx = <f32>xx + <f32>0.5 - cxp, dy = <f32>yy + <f32>0.5 - cyp;
              const d = Mathf.sqrt(dx * dx + dy * dy);
              const cov: f32 = mSize + <f32>0.5 - d;
              if (cov <= <f32>0.0) continue;
              paint(p, <usize>((yy * w + xx) * 16), mCol[0], mCol[1], mCol[2],
                    cov > <f32>1.0 ? <f32>1.0 : cov);
            }
          }
        } else if (markerType == 1) {
          seg(p, w, h, cxp - mSize, cyp, cxp + mSize, cyp, <f32>0.7, mCol, <f32>1.0);
          seg(p, w, h, cxp, cyp - mSize, cxp, cyp + mSize, <f32>0.7, mCol, <f32>1.0);
        } else {
          const k: f32 = mSize * <f32>0.7071;
          seg(p, w, h, cxp - k, cyp - k, cxp + k, cyp + k, <f32>0.7, mCol, <f32>1.0);
          seg(p, w, h, cxp - k, cyp + k, cxp + k, cyp - k, <f32>0.7, mCol, <f32>1.0);
        }
      }

      if (doText) {
        // Index label centred in the box. Digits only: a blob index is the label
        // the original puts there.
        let val = b + 1;
        let digits = 1;
        let probe = val;
        while (probe >= 10) { probe /= 10; digits++; }
        const gw: f32 = fontScale * <f32>0.6;
        const gh: f32 = fontScale;
        const totalW: f32 = <f32>digits * gw * <f32>2.0;
        const startX: f32 = cxp - totalW * <f32>0.5;
        const startY: f32 = cyp + textOff * gh * <f32>4.0 - gh * <f32>0.5;
        for (let d = 0; d < digits; d++) {
          const div: i32 = <i32>Mathf.pow(<f32>10.0, <f32>(digits - 1 - d));
          const dg: i32 = (val / div) % 10;
          const base: i32 = dg * 5;
          for (let row = 0; row < 5; row++) {
            const bits: i32 = GLYPH[base + row];
            for (let col = 0; col < 3; col++) {
              if (((bits >> (2 - col)) & 1) == 0) continue;
              const px0: f32 = startX + (<f32>d * gw * <f32>2.0) + <f32>col * gw;
              const py0: f32 = startY + <f32>row * gh;
              rect(p, w, h, px0, py0, px0 + gw * <f32>0.9, py0 + gh * <f32>0.9, tCol, <f32>1.0);
            }
          }
        }
      }
    }
  }

  // Alpha output: the tracked blobs become the alpha channel instead of being
  // drawn over the frame, which is what "Alpha Layer" means on the original.
  if (alphaOut) {
    for (let y = 0; y < h; y++) {
      const qy = y / step;
      for (let x = 0; x < w; x++) {
        const qx = x / step;
        const o = <usize>((y * w + x) * 16);
        const v = load<f32>(bin + <usize>((qy * qw + qx) * 16));
        store<f32>(p + o + 12, v);
      }
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST);
