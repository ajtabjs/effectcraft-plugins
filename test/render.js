// Node host for EffectCraft WebAssembly effect plug-ins.
// Usage: node test/render.js <plugin.wasm> [width] [height] [params.json] [out.ppm]
// Exercise the ABI exactly as plugins.md describes: one ec_alloc buffer holding
// nparams little-endian f64 values followed by w*h*4 little-endian f32 pixels.
const fs = require('fs');
const os = require('os');
const path = require('path');

const wasmPath = process.argv[2];
const W = parseInt(process.argv[3] || '256', 10);
const H = parseInt(process.argv[4] || '256', 10);
const overrides = process.argv[5] && fs.existsSync(process.argv[5])
  ? JSON.parse(fs.readFileSync(process.argv[5], 'utf8'))
  : {};
const outPath = process.argv[6] || path.join(os.tmpdir(), 'effectcraft-out.ppm');

const bytes = fs.readFileSync(wasmPath);
const mod = new WebAssembly.Module(bytes);
const inst = new WebAssembly.Instance(mod, {});
const ex = inst.exports;

const manifest = JSON.parse(Buffer.from(ex.memory.buffer, ex.ec_manifest_ptr(), ex.ec_manifest_len()).toString('utf8'));
const params = manifest.params || [];

function defaults() {
  const vals = [];
  for (const p of params) {
    if (Object.prototype.hasOwnProperty.call(overrides, p.id)) {
      const v = overrides[p.id];
      if (Array.isArray(v)) vals.push(...v);
      else vals.push(v);
      continue;
    }
    if (p.type === 'point') vals.push(0.5 * W, 0.5 * H);
    else if (p.type === 'color') vals.push(...p.default);
    else if (p.type === 'checkbox') vals.push(p.default ? 1 : 0);
    else if (p.type === 'popup') vals.push(p.default);
    else vals.push(p.default);
  }
  return vals;
}

const vals = defaults();
const nparams = vals.length;
const pixBytes = W * H * 4 * 4;
const base = ex.ec_alloc(nparams * 8 + pixBytes);
const pix = base + nparams * 8;

// Synthetic test frame: dark background, bright discs, a gradient and an
// antialiased edge, so glow/threshold/blur behaviour is visible.
const dv = new DataView(ex.memory.buffer);
function setPx(i, r, g, b, a) {
  dv.setFloat32(pix + i * 16, r, true);
  dv.setFloat32(pix + i * 16 + 4, g, true);
  dv.setFloat32(pix + i * 16 + 8, b, true);
  dv.setFloat32(pix + i * 16 + 12, a, true);
}
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    let r = 0.03, g = 0.035, b = 0.05, a = 1;
    // diagonal gradient band
    const gr = x / W;
    if (y > H * 0.55 && y < H * 0.75) { r += gr * 0.35; g += gr * 0.30; b += gr * 0.25; }
    // discs
    const cx = W * 0.30, cy = H * 0.34, R = W * 0.075;
    const d = Math.hypot(x - cx, y - cy);
    if (d < R) { r = 1.4; g = 1.15; b = 0.35; }
    const cx2 = W * 0.70, cy2 = H * 0.40, R2 = W * 0.045;
    if (Math.hypot(x - cx2, y - cy2) < R2) { r = 0.25; g = 1.1; b = 1.6; }
    // checker corner
    if (x > W * 0.75 && y > H * 0.78) {
      const k = ((x >> 3) + (y >> 3)) & 1 ? 0.9 : 0.0;
      r = k; g = k; b = k;
    }
    setPx(i, r, g, b, a);
  }
}
for (let i = 0; i < nparams; i++) dv.setFloat64(base + i * 8, vals[i], true);

const t0 = process.hrtime.bigint();
const rc = ex.ec_render(pix, W, H, base, nparams, 0, 1);
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
// ec_render may grow memory, detaching the earlier view.
const outView = new DataView(ex.memory.buffer);

let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
let bad = 0;
for (let i = 0; i < W * H; i++) {
  for (let c = 0; c < 3; c++) {
    const v = outView.getFloat32(pix + i * 16 + c * 4, true);
    if (!Number.isFinite(v)) bad++;
    if (v < lo[c]) lo[c] = v;
    if (v > hi[c]) hi[c] = v;
  }
}
const out = Buffer.alloc(W * H * 3);
for (let i = 0; i < W * H; i++) {
  for (let c = 0; c < 3; c++) {
    out[i * 3 + c] = Math.max(0, Math.min(255, Math.round(outView.getFloat32(pix + i * 16 + c * 4, true) * 255)));
  }
}
fs.writeFileSync(outPath, Buffer.concat([Buffer.from(`P6\n${W} ${H}\n255\n`), out]));
console.log(JSON.stringify({
  id: manifest.id, name: manifest.name, api: ex.ec_api_version(), rc,
  nparams, ms: Math.round(ms * 10) / 10, nonFinite: bad,
  range: { r: [+lo[0].toFixed(3), +hi[0].toFixed(3)], g: [+lo[1].toFixed(3), +hi[1].toFixed(3)], b: [+lo[2].toFixed(3), +hi[2].toFixed(3)] },
  out: outPath
}, null, 1));
