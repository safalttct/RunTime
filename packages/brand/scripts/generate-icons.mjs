import { mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'assets', 'runtime-logo-tile.png');
const outDir = path.join(root, 'assets', 'icons');

const sizes = [
  { name: 'favicon-16.png', size: 16 },
  { name: 'favicon-32.png', size: 32 },
  { name: 'icon-48.png', size: 48 },
  { name: 'icon-128.png', size: 128 },
  { name: 'apple-touch-icon.png', size: 180 },
  { name: 'icon-16.png', size: 16 },
  { name: 'icon-32.png', size: 32 },
  { name: 'icon-48-editor.png', size: 48 },
  { name: 'icon-128-editor.png', size: 128 },
];

async function main() {
  try {
    await access(source);
  } catch {
    console.warn('runtime-logo-tile.png missing; skipping icon generation.');
    return;
  }

  await mkdir(outDir, { recursive: true });

  await Promise.all(
    sizes.map(({ name, size }) =>
      sharp(source)
        .resize(size, size, { fit: 'cover' })
        .png()
        .toFile(path.join(outDir, name)),
    ),
  );

  await sharp(source)
    .resize(32, 32, { fit: 'cover' })
    .png()
    .toFile(path.join(outDir, 'favicon.png'));

  console.log(`Generated ${sizes.length + 1} icons in ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
