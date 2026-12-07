const g = new Float32Array(262144);
export function arrloopG(n: i32): f32 {
  for (let i = 0; i < n; i++) g[i] = <f32>i * 0.001;
  let s: f32 = 0.0;
  for (let i = 0; i < n; i++) s += g[i];
  return s;
}
export function rawloopG(p: usize, n: i32): f32 {
  for (let i = 0; i < n; i++) store<f32>(p + i * 4, <f32>i * 0.001);
  let s: f32 = 0.0;
  for (let i = 0; i < n; i++) s += load<f32>(p + i * 4);
  return s;
}
