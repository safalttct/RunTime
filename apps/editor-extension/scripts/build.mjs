import * as esbuild from 'esbuild';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const repoRoot = path.resolve(root, '../..');
const trackingCore = path.resolve(repoRoot, 'packages/tracking-core/src/index.ts');
const mediaDir = path.join(root, 'media');
const brandIcon128 = path.join(repoRoot, 'assets/icons/app-dark-128.png');
const brandIcon48 = path.join(repoRoot, 'assets/icons/app-dark-48.png');

mkdirSync(mediaDir, { recursive: true });
if (existsSync(brandIcon128)) {
  copyFileSync(brandIcon128, path.join(mediaDir, 'icon.png'));
}
if (existsSync(brandIcon48)) {
  copyFileSync(brandIcon48, path.join(mediaDir, 'icon-48.png'));
}

await esbuild.build({
  entryPoints: [path.join(root, 'src/extension.ts')],
  bundle: true,
  outfile: path.join(root, 'dist/extension.js'),
  external: ['vscode'],
  platform: 'node',
  format: 'cjs',
  sourcemap: true,
  target: 'es2022',
  alias: {
    '@runtime/tracking-core': trackingCore,
  },
  logLevel: 'info',
});
