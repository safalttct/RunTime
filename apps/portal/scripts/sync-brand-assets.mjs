import { cpSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(appRoot, '../..');
const assetsRoot = path.join(repoRoot, 'assets');
const brandTokens = path.resolve(appRoot, '../../packages/brand/tokens.css');
const outDir = path.join(appRoot, 'public', 'brand');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

if (existsSync(assetsRoot)) {
  for (const folder of ['logos', 'icons', 'web', 'extensions', 'social']) {
    const src = path.join(assetsRoot, folder);
    if (existsSync(src)) {
      cpSync(src, path.join(outDir, folder), { recursive: true });
    }
  }
}

if (existsSync(brandTokens)) {
  cpSync(brandTokens, path.join(outDir, 'tokens.css'));
  const stylesDir = path.join(appRoot, 'src', 'styles');
  mkdirSync(stylesDir, { recursive: true });
  cpSync(brandTokens, path.join(stylesDir, 'tokens.css'));
}

console.log(`Synced brand assets to ${outDir}`);
