// Shared ABI surface for EffectCraft WebAssembly effect plug-ins.
// The manifest lives in a heap allocation made at instantiation; the host-owned
// frame buffer is passed in by the host and is used directly.

let manifestPtr: i32 = 0;
let manifestLen: i32 = 0;

export function ec_set_manifest(s: string): void {
  const bytes = String.UTF8.encode(s, false);
  const n = bytes.byteLength;
  manifestPtr = <i32>heap.alloc(n);
  memory.copy(manifestPtr, changetype<usize>(bytes), n);
  manifestLen = n;
}

export function ec_manifest_ptr(): i32 { return manifestPtr; }
export function ec_manifest_len(): i32 { return manifestLen; }

let scratch: usize = 0;
let scratchLen: usize = 0;

export function ec_alloc(bytes: i32): i32 {
  const want = <usize>bytes;
  if (want > scratchLen) {
    if (scratch != 0) heap.free(scratch);
    scratch = heap.alloc(want + 64);
    scratchLen = want + 64;
  }
  return <i32>scratch;
}

export function fp(params: i32, i: i32): f32 {
  return <f32>load<f64>(params + i * 8);
}
