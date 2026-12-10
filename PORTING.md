# Porting an effect

This is the contract for adding an effect to the library, or extending the
`Looks` chain interpreter. Read it before touching `src/`. The ABI itself is
`plugins.md`; this file is the workflow and the rules that are easy to get
wrong.

## What the host gives you

One buffer of **premultiplied RGBA float32**, sixteen bytes per pixel, no row
stride, and a flat `f64` array of parameters in manifest declaration order.
A colour contributes four values, a point two, a checkbox one.

```ts
export function ec_api_version(): i32 { return 1; }
export function ec_render(
  pixels: i32, width: i32, height: i32,
  params: i32, nparams: i32,
  time: f64, scale: f64
): i32;
```

Return `0`. Temporal effects also export `ec_render2` with the previous and next
frame pointers, and report `ec_api_version() == 2`.

Two facts that account for most broken ports:

* A pixel is **16 bytes**. Any offset written as `index * 4` inside a pixel loop
  is a factor-of-four bug that shows as a smear, not a crash.
* AssemblyScript widens float literals to `f64`. Every local in a hot loop needs
  an explicit `: f32` (or a `<f32>` cast) or the loop runs in double precision.

## Repo map

```
src/core.ts          shared sampling, blur, glow pyramid, colour helpers
src/abi.ts           manifest and allocation exports
src/<effect>.ts      one effect: MANIFEST + FP() placeholders + run()
plugins/<effect>.wasm  built output, checked in
tools/templates/     one .ecpreset per effect, saved by the engine
tools/effects.json   display name -> effect id (the converter's lookup)
tools/ffx2ec.py      .ffx -> .ecpreset; prints the effects with no port
tools/paramindex.py  resolves FP("name") to real parameter offsets
tools/mktemplate.py  manifest -> .ecpreset template
```

## One effect, in order

1. **Pick the row.** `tools/port-queue.json` ranks the backlog by how many
   presets reference each effect. Work top down, one row at a time.
2. **Get the parameter surface.** The effect's template in `tools/templates/`
   already carries every control, its type, range and default. Copy the shape
   from there; do not invent controls.
3. **Write the MANIFEST.** Keep the original ids, ranges, popup order and
   separators. Popups are stored as indices in presets, so reordering is a
   silent data break. Category comes from the engine's list.
4. **Write placeholders, not offsets.** Use `FP("param_id")` for every float
   access and let the tool resolve them:

   ```sh
   python3 tools/paramindex.py src/<effect>.ts          # rewrite
   python3 tools/paramindex.py --check src/<effect>.ts  # verify
   ```

5. **Implement `run()`.** Use the existing helpers in `core.ts` first. If a new
   shared helper is genuinely needed, add it to `core.ts` with a comment that
   says what it guarantees, and prove it with a render before using it in more
   than one effect.
6. **Build and render.**

   ```sh
   node build.js <name>
   node test/render.js plugins/<name>.wasm 512 512
   ```

   The host prints per-channel range, non-finite pixels and render time. The
   frame has discs, a gradient, an antialiased edge and a checkerboard, so every
   effect has something to bite on.
7. **Emit the template and map the name.**

   ```sh
   python3 tools/mktemplate.py src/<effect>.ts --out tools/templates
   ```

   If `.ffx` files call the effect by a different display name, add an alias to
   `EFFECT_ALIASES` in `tools/ffx2ec.py`. An alias is only allowed when the
   parameter ranges have been checked against each other, not just the labels.

## Gates

A port is done only when all of these pass; paste the output into the task, do
not summarise it from memory:

* `node build.js <name>` exits 0.
* `python3 tools/paramindex.py --check src/<effect>.ts` reports no placeholders.
* `node test/render.js plugins/<name>.wasm 512 512` reports no non-finite
  pixels, a range that is plausible for the effect, and no runaway render time.
* `mktemplate.py` writes a template that the converter accepts.
* The diff touches only the effect's own source, `build.js`, and the generated
  template.

## Extending Looks

`Looks` is a chain interpreter, not a per-pixel effect. Its tools are data-driven:

* `tools/mklooks.py` has the `TOOLS` list; the index in that list is the tool
  code stored in `src/looks-data.ts`.
* `T_<tool>` constants come from the generated data, never hand-written.
* Per-pixel tools live in `src/looks-grade.ts`; tools that need a blur, a
  resample or a scratch buffer live in `src/looks-spatial.ts`.
* Register the handler in `gradeTool` or `spatialTool`. An unregistered tool is
  a silent no-op in every look that contains it.

The parameter slots are positional and the meaning is documented per handler.
Do not guess a slot's range: dump the values that real looks use from
`tools/looks.json` for that tool id, and keep the handler inside those bounds.

## Queue format

`tools/port-queue.json` is one row per task:

```json
{
  "name": "Effect display name",
  "presets": 42,
  "id": "org.effectcraft.reimpl.effect-name",
  "status": "todo"
}
```

`presets` is the number of `.ffx` files that reference it, so it is also the
priority. Regenerate with `tools/queue.py`; `--merge` keeps the `status` of
rows that already exist, so a run can be resumed without losing progress.
