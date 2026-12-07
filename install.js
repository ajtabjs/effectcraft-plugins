// Copy the built plug-ins into EffectCraft's Plug-ins folder.
// Usage: node install.js [destination]
//
// With no destination, uses the ArtCraft flatpak's settings folder when it
// exists, then $XDG_CONFIG_HOME/effectcraft, then ~/.config/effectcraft.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = __dirname;
const built = path.join(root, 'plugins');

const home = os.userInfo().homedir;
const candidates = [
  path.join(home, '.var/app/ai.storyteller.effectcraft/config/effectcraft'),
  path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'effectcraft'),
  path.join(home, '.config/effectcraft')
];

let dest = process.argv[2];
if (!dest) {
  const settings = candidates.find((p) => fs.existsSync(p));
  if (!settings) {
    console.error('no EffectCraft settings folder found; pass one: node install.js <plug-ins folder>');
    process.exit(1);
  }
  dest = path.join(settings, 'Plug-ins');
}
fs.mkdirSync(dest, { recursive: true });

const files = fs.readdirSync(built).filter((f) => f.endsWith('.wasm') && !f.includes('probe'));
for (const name of files) {
  fs.copyFileSync(path.join(built, name), path.join(dest, name));
  console.log(`installed ${name}`);
}
console.log(`\n${files.length} plug-in(s) in ${dest}`);
console.log('Restart EffectCraft to load them.');
