import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, unlinkSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');
const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'runtime-vsce-'));
const backupPath = path.join(tmpDir, 'package.json');

const original = readFileSync(pkgPath, 'utf8');
copyFileSync(pkgPath, backupPath);
const pkg = JSON.parse(original);
pkg.name = 'runtime';
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

try {
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['@vscode/vsce', 'package', '--no-dependencies', '--allow-missing-repository'],
    { cwd: root, stdio: 'inherit', shell: true },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
} finally {
  writeFileSync(pkgPath, original);
  rmSync(tmpDir, { recursive: true, force: true });
  try {
    unlinkSync(path.join(root, 'package.json.vsce-backup'));
  } catch {
    /* ignore leftover from earlier runs */
  }
}
