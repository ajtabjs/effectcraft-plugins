import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, pathBlur, sampleBilinear, PI
} from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-blur-motion","name":"S_BlurMotion","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_BlurMotion: motion blurs along the path between an explicit From and To transform (Z Dist, Rotate, Shift) about Center.","params":[
{"id":"center","name":"Center","type":"point","default":[0.5,0.5]},
{"id":"from_z","name":"From Z Dist","type":"slider","default":1,"min":0.001,"max":10,"sliderMax":4},
{"id":"from_rotate","name":"From Rotate","type":"angle","default":0},
{"id":"from_shift_x","name":"From Shift X","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"from_shift_y","name":"From Shift Y","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"to_z","name":"To Z Dist","type":"slider","default":0.8,"min":0.001,"max":10,"sliderMax":4},
{"id":"to_rotate","name":"To Rotate","type":"angle","default":0},
{"id":"to_shift_x","name":"To Shift X","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"to_shift_y","name":"To Shift Y","type":"slider","default":0,"min":-4000,"max":4000,"sliderMax":600,"decimals":1},
{"id":"exposure_bias","name":"Exposure Bias","type":"slider","default":0.5,"min":0,"max":1,"decimals":2},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":2},
{"id":"wrap_x","name":"Wrap X","type":"popup","options":["No","Tile","Reflect"],"default":2},
{"id":"wrap_y","name":"Wrap Y","type":"popup","options":["No","Tile","Reflect"],"default":2},
{"id":"blur_res","name":"Blur Res","type":"popup","options":["Full","Half","Quarter"],"default":0},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":1}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function wrapMode(v: i32): i32 {
  if (v == 1) return 1;
  if (v == 2) return 2;
  return 0;
}

function warpImage(dst: usize, src: usize, w: i32, h: i32,
                   cx: f32, cy: f32, sc: f32, angDeg: f32,
                   shx: f32, shy: f32, mode: i32, subpixel: bool): void {
  const rad = angDeg * <f32>(PI / 180.0);
  const ca = Mathf.cos(rad), sa = Mathf.sin(rad);
  for (let y = 0; y < h; y++) {
    const dy: f32 = <f32>y - cy;
    for (let x = 0; x < w; x++) {
      const dx: f32 = <f32>x - cx;
      const qx = cx + (dx * ca + dy * sa) * sc - shx;
      const qy = cy + (dy * ca - dx * sa) * sc - shy;
      const o = <usize>((y * w + x) * 16);
      if (subpixel) {
        store<f32>(dst + o, sampleBilinear(src, w, h, qx, qy, 0, mode));
        store<f32>(dst + o + 4, sampleBilinear(src, w, h, qx, qy, 1, mode));
        store<f32>(dst + o + 8, sampleBilinear(src, w, h, qx, qy, 2, mode));
        store<f32>(dst + o + 12, sampleBilinear(src, w, h, qx, qy, 3, mode));
      } else {
        const xi = <i32>Mathf.round(qx), yi = <i32>Mathf.round(qy);
        store<f32>(dst + o, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 0, mode));
        store<f32>(dst + o + 4, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 1, mode));
        store<f32>(dst + o + 8, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 2, mode));
        store<f32>(dst + o + 12, sampleBilinear(src, w, h, <f32>xi, <f32>yi, 3, mode));
      }
    }
  }
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const work = bufp(1, n);
  const outb = bufp(2, n);
  copyN(src, p, n);

  const scale = <f32>scaleF;
  const cx = fp(params, 0), cy = fp(params, 1);
  const fromZ = Mathf.max(fp(params, 2), <f32>0.001);
  const fromRot = fp(params, 3);
  const fromShX = fp(params, 4) * scale, fromShY = fp(params, 5) * scale;
  const toZ = Mathf.max(fp(params, 6), <f32>0.001);
  const toRot = fp(params, 7);
  const toShX = fp(params, 8) * scale, toShY = fp(params, 9) * scale;
  const bias = fp(params, 10);
  const brightness = fp(params, 11);
  const wrap = <i32>fp(params, 12), wrapY = <i32>fp(params, 13);
  const subpixel = fp(params, 15) >= 0.5;

  let edge: i32;
  if (wrap == wrapY) edge = wrapMode(wrap);
  else if (wrap == 1 || wrapY == 1) edge = 1;
  else edge = 2;

  // Sapphire's From/To Z Dist are camera distances: larger is smaller.
  const sFrom: f32 = <f32>1.0 / fromZ, sTo: f32 = <f32>1.0 / toZ;
  const midScale: f32 = Mathf.sqrt(sFrom * sTo);
  const midRot = (fromRot + toRot) * 0.5;
  const midShX = (fromShX + toShX) * 0.5, midShY = (fromShY + toShY) * 0.5;

  warpImage(work, src, w, h, cx, cy, midScale, midRot, midShX, midShY, edge, subpixel);

  const totalLog = Mathf.log(sTo / sFrom);
  const totalAng = (toRot - fromRot) * <f32>(PI / 180.0);
  const totalShX = toShX - fromShX, totalShY = toShY - fromShY;

  const radius = Mathf.sqrt(<f32>w * <f32>w * 0.25 + <f32>h * <f32>h * 0.25);
  const motionPx = Mathf.abs(totalLog) * radius + Mathf.abs(totalAng) * radius
                 + Mathf.abs(totalShX) + Mathf.abs(totalShY);
  let samples = <i32>Mathf.ceil(motionPx * 0.9) + 4;
  if (samples < 4) samples = 4;
  if (samples > 64) samples = 64;

  pathBlur(outb, work, w, h, cx, cy, totalLog, totalAng, totalShX, totalShY,
           samples, bias, edge, subpixel);

  for (let o = 0; o < n * 4; o += 16) {
    store<f32>(p + <usize>o, load<f32>(outb + <usize>o) * brightness);
    store<f32>(p + <usize>o + 4, load<f32>(outb + <usize>o + 4) * brightness);
    store<f32>(p + <usize>o + 8, load<f32>(outb + <usize>o + 8) * brightness);
    store<f32>(p + <usize>o + 12, load<f32>(outb + <usize>o + 12) * brightness);
  }
  return 0;
}

ec_set_manifest(MANIFEST);
