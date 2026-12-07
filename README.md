# effectcraft-reimpl-plugins

Boris FX Sapphire, Boris Continuum Complete and Deep Glow, reimplemented as
AssemblyScript WebAssembly effect plug-ins for [EffectCraft](https://storyteller.ai),
plus a converter that turns After Effects `.ffx` animation presets into
EffectCraft `.ecpreset` files.

Twenty-one effects, no C++ SDK, no shared libraries, one `.wasm` per effect that
drops into EffectCraft's `Plug-ins` folder and appears in the Effects panel.

```
src/       AssemblyScript sources (one file per effect, plus src/core.ts)
plugins/   built .wasm output (checked in, ready to install)
tools/     .ffx -> .ecpreset converter and its per-effect templates
test/      a Node host that runs a plug-in outside EffectCraft
```

## Effects

| Effect | id | Category | Params |
| --- | --- | --- | --- |
| `Deep Glow` | `deep-glow` | Stylize | 30 |
| `Sapphire Glow` | `sapphire-glow` | Lighting | 25 |
| `Sapphire UltraGlow` | `sapphire-ultra-glow` | Lighting | 35 |
| `Sapphire Glow Darks` | `sapphire-glow-darks` | Lighting | 12 |
| `S_GlowEdges` | `sapphire-glow-edges` | Lighting | 20 |
| `Sapphire Blur` | `sapphire-blur` | Blur & Sharpen | 16 |
| `Sapphire BlurChannels` | `sapphire-blur-channels` | Blur & Sharpen | 20 |
| `Sapphire BlurDirectional` | `sapphire-blur-directional` | Blur & Sharpen | 16 |
| `S_BlurMotion` | `sapphire-blur-motion` | Blur & Sharpen | 16 |
| `S_BlurMoCurves` | `sapphire-blur-mo-curves` | Blur & Sharpen | 19 |
| `S_Sharpen` | `sapphire-sharpen` | Blur & Sharpen | 14 |
| `S_SoftFocus` | `sapphire-soft-focus` | Blur & Sharpen | 9 |
| `S_HueSatBright` | `sapphire-hue-sat-bright` | Color Correction | 6 |
| `S_Vignette` | `sapphire-vignette` | Stylize | 14 |
| `BCC Glow` | `bcc-glow` | Stylize | 14 |
| `BCC Film Glow` | `bcc-film-glow` | Stylize | 26 |
| `BCC Fast Film Glow` | `bcc-fast-film-glow` | Stylize | 26 |
| `BCC Colorize Glow` | `bcc-colorize-glow` | Stylize | 36 |
| `BCC Drop Shadow` | `bcc-drop-shadow` | Stylize | 9 |
| `BCC Directional Blur` | `bcc-directional-blur` | Blur & Sharpen | 12 |
| `BCC Gaussian Blur` | `bcc-gaussian-blur` | Blur & Sharpen | 14 |

Parameter ids and ranges follow the originals, so presets and muscle memory
carry over. Enum values, distances and angles are in EffectCraft's units.

## Build

```sh
npm install
node build.js                  # all of them
node build.js deep-glow        # just one
```

`build.js` maps a name to a source file and calls the AssemblyScript compiler
with the flags the ABI needs:

```
asc <src> -o plugins/<name>.wasm --optimize --runtime stub --noAssert \
    --exportRuntime --use abort=
```

`--runtime stub` and `--exportRuntime` are not optional: the host allocates
through `ec_alloc` and the plug-in must not bring its own garbage collector
into the module.

## Install

```sh
node install.js                          # finds EffectCraft's settings folder
node install.js ~/.config/effectcraft/Plug-ins
```

It copies the built plug-ins into EffectCraft's `Plug-ins` folder and skips the
diagnostic ones. EffectCraft reads that folder at start-up, so restart the app.

The settings folder is `~/Library/Application Support/EffectCraft` on macOS,
`%APPDATA%\EffectCraft` on Windows and `$XDG_CONFIG_HOME/effectcraft` (or
`~/.config/effectcraft`) on Linux. For the Flatpak build it is under
`~/.var/app/ai.storyteller.effectcraft/config/effectcraft/`.

## The plug-in ABI

An effect exports four things and, per frame, receives one buffer of
**premultiplied RGBA float32** pixels — sixteen bytes per pixel, no padding, no
row stride, straight row-major. Every effect implements:

```ts
export function ec_api_version(): i32 { return 1; }
export function ec_render(
  pixels: i32, width: i32, height: i32,
  params: i32, nparams: i32,
  time: f64, scale: f64
): i32;
```

`params` is a `f64` array of the manifest's parameters in declaration order,
flattened — a color contributes four values, a point two, a checkbox one. The
pixel buffer and the parameter array share one allocation made by the host
through `ec_alloc`. Return `0` for success.

`plugins.md` in this repo is EffectCraft's own ABI documentation; read it before
changing `src/abi.ts`.

Two things about the runtime that cost real time to find:

* **A pixel is 16 bytes.** Any offset written as `index * 4` inside a pixel loop
  is a factor-of-four bug that only shows up as a smear, not a crash.
* **AssemblyScript widens float literals to `f64`.** Every local in a hot loop
  needs an explicit `: f32` or a `<f32>` cast, or the loop silently runs in
  double precision and the effect is an order of magnitude slower than it looks.

### The glow pyramid

All the glow effects share `glowPyramid` in `src/core.ts`, and the shape of that
function is the difference between a glow and a grey wash. Two properties matter:

* **Each octave is blurred by only about two of its own pixels.** Blurring a
  level harder averages the entire level to a single number, and upsampling that
  number paints a flat plate across the frame. That plate is the classic broken
  glow: every pixel gets the same small alpha, so a transparent layer turns
  uniformly faint white.
* **Depth is set by the radius, not by a fixed octave count.** A fixed count caps
  how far the glow can reach, so every radius past the cap renders identically —
  a slider that stops responding halfway along its range.

With equal octave weights the far field falls off as `1/d²`, which is the halo
Deep Glow is named for.

## Presets from After Effects

`tools/ffx2ec.py` converts `.ffx` animation presets. It reads the RIFX container,
pulls values, keyframes and expressions out of each effect instance, and writes
them into an EffectCraft preset shaped by a template that EffectCraft itself
saved.

```sh
python3 tools/ffx2ec.py \
    --presets "/path/to/Adobe After Effects 2022/Support Files/Presets" \
    --out presets
```

Options: `--templates` (default `tools/templates`) and `--effects`
(default `tools/effects.json`). Category folders under `--presets` are preserved
as subfolders of `--out`.

Then copy the result into EffectCraft's user preset folder, keeping the folder
structure — each subfolder becomes a category in the Effects panel:

```sh
cp -r presets/. ~/.config/effectcraft/presets/User/
```

How the conversion maps across:

* **Effect identity** comes from the display name (`fnam` in the `.ffx` matched
  against EffectCraft's effect list), not from the binary's internal id table.
* **Widget layout** is never invented. Each effect's sliders, popup options and
  group nesting come from `tools/templates/`, saved by EffectCraft from the real
  effect, so a preset cannot disagree with the controls it lands on.
* **Popups are 1-based in After Effects and 0-based in EffectCraft.** They are
  matched by label, not by index, so a reordered popup still selects the right
  entry. Without labels it falls back to `n - 1`.
* **Time is stored as `frame << 10`**, never seconds — both keyframe times and
  the frame rate in the `beso` block. EffectCraft wants ticks
  (254016000000 per second).
* **`Layer` and `String` parameters are opaque.** Their template value is kept,
  because an `.ffx` stores no usable value for them.
* **After Effects-only chrome** (mocha hooks, load/save/help buttons, license
  UI) has no EffectCraft equivalent and is reported as unmatched rather than
  silently dropped.

Effects with no port here are counted and listed at the end of a run, so the gap
is always visible: a preset containing only unmapped effects is not written.

To regenerate the templates, apply each effect to a layer in EffectCraft, select
the effect, and use `anim.savePreset` with the effect node selected — the
template must contain the effect's own parameters, which is what the converter
indexes by.

## Testing

`test/render.js` runs a plug-in outside EffectCraft with the same ABI: one
allocation, `nparams` f64 values then `w*h*4` f32 pixels, a synthetic frame with
discs, a gradient, an antialiased edge and a checkerboard, so thresholds, blurs
and glows all have something to bite on.

```sh
node test/render.js plugins/sapphire-glow.wasm 512 512 params.json out.ppm
```

It reports the output range per channel, any non-finite pixels, and the render
time. A glow that returns a suspiciously flat range on a frame with bright
features is the wash described above.

Frames out of the real app are the only trustworthy check for anything the host
does differently, and `effectcraft-cli render` does not load plug-ins — it will
render happily with your effect missing. Load them in a session first:

```sh
effectcraft-cli run \
  file.open  '{"path":"comp.ecproj"}' \
  effect.plugins.load '{"folder":"~/.config/effectcraft/Plug-ins"}' \
  comp.saveFrameAs '{"comp":"Main","time":1,"path":"out.png","transparent":true}'
```

## Notes

* Effects are resolved by display name at load time, so a plug-in has to be
  loaded in the session before a preset that names it will apply.
* Sharpening overshoots below zero at high amplitudes. A premultiplied buffer
  cannot carry a negative colour, so `sapphire-sharpen` clamps the result
  itself — an unclamped overshoot, like a glow's negative far field, would.
* A single wide blur does not make a glow. Once the blur radius approaches the
  frame size the kernel averages the whole image and the result is one flat
  lift — no core, no falloff. Every glow here builds a pyramid instead, so the
  radius can grow past the frame and still read as light coming off the source.
