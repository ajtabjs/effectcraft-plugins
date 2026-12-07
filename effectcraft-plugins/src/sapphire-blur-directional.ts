import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01, clampf, offsetDarks, dirBlur } from "./core";

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-blur-directional","name":"Sapphire BlurDirectional","category":"Blur & Sharpen","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_BlurDirectional: directional blur with per-channel widths and shifts, directional bias, box/triangle/gauss filters.","params":[
{"id":"blur_amount","name":"Blur Amount","type":"slider","default":0.4,"min":0,"max":2,"sliderMax":1},
{"id":"angle","name":"Angle","type":"angle","default":45},
{"id":"shift","name":"Shift","type":"slider","default":0,"min":-2,"max":2,"sliderMax":1},
{"id":"bias","name":"Bias","type":"slider","default":0.5,"min":0,"max":1},
{"id":"blur_r","name":"Blur Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"blur_g","name":"Blur Green","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"blur_b","name":"Blur Blue","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"shift_r","name":"Shift Red","type":"slider","default":0,"min":-2,"max":2,"sliderMax":1},
{"id":"shift_g","name":"Shift Green","type":"slider","default":0,"min":-2,"max":2,"sliderMax":1},
{"id":"shift_b","name":"Shift Blue","type":"slider","default":0,"min":-2,"max":2,"sliderMax":1},
{"id":"brightness","name":"Brightness","type":"slider","default":1,"min":0,"max":4,"sliderMax":2},
{"id":"offset_darks","name":"Offset Darks","type":"slider","default":0,"min":-8,"max":2},
{"id":"mix_source","name":"Mix With Source","type":"slider","default":0,"min":0,"max":1},
{"id":"edge_mode","name":"Edge Mode","type":"popup","options":["Transparent","Repeat","Reflect","Clamp to Edge"],"default":2},
{"id":"filter","name":"Filter","type":"popup","options":["Box","Triangle","Gauss"],"default":0},
{"id":"subpixel","name":"Subpixel","type":"checkbox","default":true}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

@inline function edgeModeFrom(v: i32): i32 {
  if (v == 0) return 0;
  if (v == 1) return 1;
  if (v == 2) return 2;
  return 3;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scale: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  const dst = bufp(1, n);
  const chan = bufp(2, n);
  const outb = bufp(3, n);
  copyN(src, p, n);

  const amount = fp(params, 0);
  const angle = fp(params, 1) * <f32>(core_PI() / 180.0);
  const shift = fp(params, 2);
  const bias = clamp01(fp(params, 3));
  const br = fp(params, 4), bg = fp(params, 5), bb = fp(params, 6);
  const sr = fp(params, 7), sg = fp(params, 8), sb = fp(params, 9);
  const brightness = fp(params, 10);
  const darks = fp(params, 11);
  const mixSource = clamp01(fp(params, 12));
  const edge = edgeModeFrom(<i32>(fp(params, 13)));
  const filter = <i32>fp(params, 14);
  const subpixel = fp(params, 15) >= 0.5;

  const base = amount * <f32>Mathf.max(<f32>w, <f32>h) * <f32>scale;
  const dx = Mathf.cos(angle), dy = Mathf.sin(angle);
  const passes = filter == 0 ? 1 : (filter == 1 ? 2 : 3);
  // A directional blur applied more than once approximates the wider kernels.
  dirBlur(dst, src, w, h, dx, dy, base, shift, bias, edge, subpixel);
  for (let i = 1; i < passes; i++) {
    copyN(chan, dst, n);
    dirBlur(dst, chan, w, h, dx, dy, base, 0.0, 0.5, edge, subpixel);
  }

  const needR = br != 1.0 || sr != 0.0;
  const needG = bg != 1.0 || sg != 0.0;
  const needB = bb != 1.0 || sb != 0.0;
  if (needR) {
    copyN(chan, src, n);
    dirBlur(outb, chan, w, h, dx, dy, base * br, shift + sr, bias, edge, subpixel);
    for (let o = 0; o < n * 4; o += 16) store<f32>(dst + <usize>o, load<f32>(outb + <usize>o));
  }
  if (needG) {
    copyN(chan, src, n);
    dirBlur(outb, chan, w, h, dx, dy, base * bg, shift + sg, bias, edge, subpixel);
    for (let o = 0; o < n * 4; o += 16) store<f32>(dst + <usize>o + 4, load<f32>(outb + <usize>o + 4));
  }
  if (needB) {
    copyN(chan, src, n);
    dirBlur(outb, chan, w, h, dx, dy, base * bb, shift + sb, bias, edge, subpixel);
    for (let o = 0; o < n * 4; o += 16) store<f32>(dst + <usize>o + 8, load<f32>(outb + <usize>o + 8));
  }

  for (let o = 0; o < n * 4; o += 16) {
    let rr = load<f32>(dst + <usize>o);
    let gg = load<f32>(dst + <usize>o + 4);
    let bl = load<f32>(dst + <usize>o + 8);
    let aa = load<f32>(dst + <usize>o + 12);
    rr = offsetDarks(rr * brightness, darks);
    gg = offsetDarks(gg * brightness, darks);
    bl = offsetDarks(bl * brightness, darks);
    aa = aa * brightness;
    if (mixSource > 0.0) {
      rr = rr + (load<f32>(src + <usize>o) - rr) * mixSource;
      gg = gg + (load<f32>(src + <usize>o + 4) - gg) * mixSource;
      bl = bl + (load<f32>(src + <usize>o + 8) - bl) * mixSource;
      aa = aa + (load<f32>(src + <usize>o + 12) - aa) * mixSource;
    }
    store<f32>(p + <usize>o, rr);
    store<f32>(p + <usize>o + 4, gg);
    store<f32>(p + <usize>o + 8, bl);
    store<f32>(p + <usize>o + 12, aa);
  }
  return 0;
}

@inline function core_PI(): f32 { return <f32>3.141592653589793; }

ec_set_manifest(MANIFEST);
