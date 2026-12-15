import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const brandIcons = path.resolve(root, '../../packages/brand/assets/extensions');
const trackingCore = path.resolve(root, '../../packages/tracking-core/src/index.ts');

mkdirSync(dist, { recursive: true });

const alias = { '@runtime/tracking-core': trackingCore };
const shared = {
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  alias,
  logLevel: 'info',
};

await esbuild.build({
  ...shared,
  entryPoints: [path.join(root, 'src/background.ts')],
  outfile: path.join(dist, 'background.js'),
});

await esbuild.build({
  ...shared,
  entryPoints: [path.join(root, 'src/content.ts')],
  outfile: path.join(dist, 'content.js'),
});

await esbuild.build({
  ...shared,
  entryPoints: [path.join(root, 'src/zoom-content.ts')],
  outfile: path.join(dist, 'zoom-content.js'),
});

await esbuild.build({
  ...shared,
  entryPoints: [path.join(root, 'src/teams-content.ts')],
  outfile: path.join(dist, 'teams-content.js'),
});

await esbuild.build({
  ...shared,
  entryPoints: [path.join(root, 'src/popup.ts')],
  outfile: path.join(dist, 'popup.js'),
});

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
manifest.version = pkg.version;
writeFileSync(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(path.join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
cpSync(path.join(root, 'popup.html'), path.join(dist, 'popup.html'));

const iconsOut = path.join(dist, 'icons');
mkdirSync(iconsOut, { recursive: true });

for (const name of ['icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png']) {
  const source = path.join(brandIcons, name);
  const target = path.join(iconsOut, name);
  if (existsSync(source)) {
    cpSync(source, target);
  } else {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    writeFileSync(target, png);
  }
}

console.log('Chrome extension built to dist/');