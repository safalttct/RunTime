/**
 * Bump patch versions, rebuild portal + Chrome extension, deploy portal to Vercel.
 * Usage: npm run deploy
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(rel) {
  return JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
}

function writeJson(rel, value) {
  writeFileSync(path.join(root, rel), `${JSON.stringify(value, null, 2)}\n`);
}

function bumpPatch(version) {
  const parts = String(version).split('.').map((n) => Number(n));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Unsupported version: ${version}`);
  }
  parts[2] += 1;
  return parts.join('.');
}

function syncWorkspaceDeps(pkg) {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[field];
    if (!deps || typeof deps !== 'object') {
      continue;
    }
    for (const name of Object.keys(deps)) {
      if (name.startsWith('@runtime/')) {
        deps[name] = '*';
      }
    }
  }
}

function run(command, args, opts = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const packagePaths = [
  'package.json',
  'apps/portal/package.json',
  'apps/chrome-extension/package.json',
  'apps/editor-extension/package.json',
  'packages/tracking-core/package.json',
  'packages/brand/package.json',
];

function versionParts(version) {
  return String(version).split('.').map((n) => Number(n));
}

function maxVersion(versions) {
  return versions.reduce((best, current) => {
    const a = versionParts(best);
    const b = versionParts(current);
    for (let i = 0; i < 3; i += 1) {
      const left = a[i] ?? 0;
      const right = b[i] ?? 0;
      if (right > left) return current;
      if (right < left) return best;
    }
    return best;
  });
}

// Bump from the highest workspace version so a ahead editor/portal build is never downgraded.
const currentVersions = packagePaths.map((rel) => readJson(rel).version);
const baselineVersion = maxVersion(currentVersions);
const nextVersion = bumpPatch(baselineVersion);

for (const rel of packagePaths) {
  const pkg = readJson(rel);
  pkg.version = nextVersion;
  syncWorkspaceDeps(pkg);
  writeJson(rel, pkg);
}

const manifestPath = 'apps/chrome-extension/manifest.json';
const manifest = readJson(manifestPath);
manifest.version = nextVersion;
writeJson(manifestPath, manifest);

console.log(`Version bumped to ${nextVersion}`);

// Refresh lockfile so Vercel resolves workspace packages locally (not npm registry).
run('npm', ['install', '--package-lock-only', '--ignore-scripts']);

run('npm', ['run', 'build', '-w', '@runtime/chrome-extension']);
run('npm', ['run', 'build', '-w', '@runtime/portal']);
run('npx', ['vercel', 'deploy', '--prod', '--yes']);

console.log(`Deployed portal version ${nextVersion}`);
