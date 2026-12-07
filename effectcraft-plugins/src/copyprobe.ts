export function copy(p: usize, n: i32): void {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = load<f32>(p + i * 4);
  for (let i = 0; i < n; i++) store<f32>(p + i * 4, a[i] * 2.0);
}
export function copy2(p: usize, n: i32): void {
  for (let i = 0; i < n; i++) store<f32>(p + i * 4, load<f32>(p + i * 4) * 2.0);
}
export function powloop(p: usize, n: i32): void {
  for (let i = 0; i < n; i++) store<f32>(p + i * 4, Mathf.pow(load<f32>(p + i * 4), 2.222222));
}
