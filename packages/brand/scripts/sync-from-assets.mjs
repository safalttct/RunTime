import { cpSync, mkdirSync, existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const brandRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(brandRoot, '../..');
const assetsRoot = path.join(repoRoot, 'assets');
const outAssets = path.join(brandRoot, 'assets');

if (!existsSync(assetsRoot)) {
  console.warn('assets/ missing; skipping brand sync.');
  process.exit(0);
}

mkdirSync(outAssets, { recursive: true });

const copies = [
  ['logos', 'logos'],
  ['icons', 'icons'],
  ['web', 'web'],
  ['extensions', 'extensions'],
  ['tokens/brand.css', null],
];

for (const [from, to] of copies) {
  const src = path.join(assetsRoot, from);
  if (!existsSync(src)) continue;
  if (to === null) {
    // tokens already maintained in packages/brand/tokens.css
    continue;
  }
  const dest = path.join(outAssets, to);
  rmSync(dest, { recursive: true, force: true });
  cpSync(src, dest, { recursive: true });
}

// Keep a favicon-friendly icon map for older portal references
const iconSrc = path.join(assetsRoot, 'extensions');
const legacyIcons = path.join(outAssets, 'icons-legacy');
mkdirSync(legacyIcons, { recursive: true });
if (existsSync(iconSrc)) {
  for (const name of ['icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png']) {
    const src = path.join(iconSrc, name);
    if (existsSync(src)) {
      cpSync(src, path.join(legacyIcons, name));
    }
  }
}

writeFileSync(
  path.join(brandRoot, 'assets', '.synced-from'),
  `synced from ${assetsRoot} at ${new Date().toISOString()}\n`,
);

console.log('Synced packages/brand assets from assets/');
