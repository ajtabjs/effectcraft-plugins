import { bufp, fill, blur4, glowPyramid } from "./core";

export function blur_center(w: i32, h: i32, r: f32, passes: i32): f32 {
  const n = w * h * 4;
  const a = bufp(0, n);
  const t = bufp(1, n);
  fill(a, n, 0.0);
  const cx = w >> 1, cy = h >> 1;
  const o = (cy * w + cx) * 4;
  store<f32>(a + <usize>o, 1.0);
  blur4(a, t, w, h, r, r, passes);
  return load<f32>(a + <usize>o);
}

export function blur_at(w: i32, h: i32, r: f32, passes: i32, x: i32, y: i32): f32 {
  const n = w * h * 4;
  const a = bufp(0, n);
  const t = bufp(1, n);
  fill(a, n, 0.0);
  const cx = w >> 1, cy = h >> 1;
  store<f32>(a + <usize>((cy * w + cx) * 4), 1.0);
  blur4(a, t, w, h, r, r, passes);
  return load<f32>(a + <usize>((y * w + x) * 4));
}

export function pyr_center(w: i32, h: i32, radius: f32, iters: i32): f32 {
  const n = w * h * 4;
  const src = bufp(0, n);
  const acc = bufp(1, n);
  fill(src, n, 0.0);
  const cx = w >> 1, cy = h >> 1;
  store<f32>(src + <usize>((cy * w + cx) * 4), 1.0);
  glowPyramid(src, acc, w, h, radius, iters, 1.0, 0.7, 1.0, 1.0, 1.0);
  return load<f32>(acc + <usize>((cy * w + cx) * 4));
}

export function pyr_at(w: i32, h: i32, radius: f32, iters: i32, x: i32, y: i32): f32 {
  const n = w * h * 4;
  const src = bufp(0, n);
  const acc = bufp(1, n);
  fill(src, n, 0.0);
  const cx = w >> 1, cy = h >> 1;
  store<f32>(src + <usize>((cy * w + cx) * 4), 1.0);
  glowPyramid(src, acc, w, h, radius, iters, 1.0, 0.7, 1.0, 1.0, 1.0);
  return load<f32>(acc + <usize>((y * w + x) * 4));
}
