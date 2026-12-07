// Build all effect modules with AssemblyScript.
// Usage: node build.js [name ...]
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const asc = path.join(root, 'node_modules', '.bin', 'asc');
const outDir = path.join(root, 'plugins');

const effects = {
  'deep-glow': 'src/deepglow.ts',
  'sapphire-glow': 'src/sapphire-glow.ts',
  'sapphire-glow-darks': 'src/sapphire-glow-darks.ts',
  'sapphire-ultra-glow': 'src/sapphire-ultra-glow.ts',
  'sapphire-blur': 'src/sapphire-blur.ts',
  'sapphire-blur-channels': 'src/sapphire-blur-channels.ts',
  'sapphire-blur-directional': 'src/sapphire-blur-directional.ts',
  'sapphire-blur-motion': 'src/sapphire-blur-motion.ts',
  'sapphire-blur-mo-curves': 'src/sapphire-blur-mo-curves.ts',
  'sapphire-glow-edges': 'src/sapphire-glow-edges.ts',
  'sapphire-hue-sat-bright': 'src/sapphire-hue-sat-bright.ts',
  'sapphire-sharpen': 'src/sapphire-sharpen.ts',
  'sapphire-soft-focus': 'src/sapphire-soft-focus.ts',
  'sapphire-vignette': 'src/sapphire-vignette.ts',
  'bcc-glow': 'src/bcc-glow.ts',
  'bcc-film-glow': 'src/bcc-film-glow.ts',
  'bcc-fast-film-glow': 'src/bcc-fast-film-glow.ts',
  'bcc-colorize-glow': 'src/bcc-colorize-glow.ts',
  'bcc-drop-shadow': 'src/bcc-drop-shadow.ts',
  'bcc-directional-blur': 'src/bcc-directional-blur.ts',
  'bcc-gaussian-blur': 'src/bcc-gaussian-blur.ts',
  'sapphire-flicker': 'src/sapphire-flicker.ts',
  'sapphire-gradient': 'src/sapphire-gradient.ts',
  'sapphire-shake': 'src/sapphire-shake.ts',
  'twitch': 'src/twitch.ts',
  'probe-frame': 'src/probe-frame.ts',
  'sapphire-texture-loops': 'src/sapphire-texture-loops.ts',
  'sapphire-texture-cells': 'src/sapphire-texture-cells.ts',
  'sapphire-texture-weave': 'src/sapphire-texture-weave.ts',
  'sapphire-texture-folded': 'src/sapphire-texture-folded.ts',
  'sapphire-texture-moire': 'src/sapphire-texture-moire.ts',
  'sapphire-texture-plasma': 'src/sapphire-texture-plasma.ts',
  'sapphire-texture-flux': 'src/sapphire-texture-flux.ts',
  'sapphire-texture-micro': 'src/sapphire-texture-micro.ts',
  'sapphire-mathops': 'src/sapphire-mathops.ts',
  'sapphire-filmdamage': 'src/sapphire-filmdamage.ts',
  'sapphire-rays': 'src/sapphire-rays.ts',
  'sapphire-warpchroma': 'src/sapphire-warpchroma.ts',
  'sapphire-distortchroma': 'src/sapphire-distortchroma.ts',
  'looks': 'src/looks.ts',
  'rsmb': 'src/rsmb.ts',
  'twixtor': 'src/twixtor.ts'
};

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(effects);

fs.mkdirSync(outDir, { recursive: true });
let failed = 0;
for (const name of names) {
  const input = effects[name];
  if (!input) {
    console.error(`unknown effect: ${name}`);
    failed++;
    continue;
  }
  const output = path.join(outDir, `${name}.wasm`);
  try {
    execFileSync(asc, [
      path.join(root, input),
      '-o', output,
      '--optimize', '--runtime', 'stub', '--noAssert', '--exportRuntime',
      '--use', 'abort='
    ], { stdio: 'inherit', cwd: root });
    const size = fs.statSync(output).size;
    console.log(`${name}: ${size} bytes`);
  } catch (err) {
    failed++;
    console.error(`${name}: build failed`);
  }
}
process.exit(failed ? 1 : 0);
