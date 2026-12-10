/**
 * Bump versions selectively, rebuild, package changed extensions, deploy portal to Vercel.
 *
 * - Portal (+ root / brand / tracking-core): always patch-bump on deploy.
 * - Chrome / IDE extensions: patch-bump only when their sources (or shared tracking-core /
 *   chrome brand icons) changed since that package's last version commit. Unchanged
 *   extensions keep their version — no empty VSIX/zip republish.
 *
 * Usage: npm run deploy
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

console.log(
  [
    'REMINDER: extension versions are independent of portal hosting.',
    '  Only the portal bumps on deploy. Chrome, IDE (VS Code/Cursor), Visual Studio, and Android Studio',
    '  change ONLY when their own sources changed. Never bump them because the portal is deploying.',
  ].join('\n'),
);

const PORTAL_PACKAGE_PATHS = [
  'package.json',
  'apps/portal/package.json',
  'packages/tracking-core/package.json',
  'packages/brand/package.json',
];

const CHROME_PKG = 'apps/chrome-extension/package.json';
const EDITOR_PKG = 'apps/editor-extension/package.json';
const CHROME_MANIFEST = 'apps/chrome-extension/manifest.json';
const EXTENSION_VERSIONS_TS = 'apps/portal/src/app/pages/setup/extension-versions.ts';
const EXTENSION_VERSIONS_JSON = 'apps/portal/public/downloads/versions.json';

/** Source paths that mean a real Chrome extension change (not version-only). */
const CHROME_CHANGE_PATHS = [
  'apps/chrome-extension/src',
  'apps/chrome-extension/scripts',
  'apps/chrome-extension/popup.html',
  'apps/chrome-extension/manifest.json',
  'apps/chrome-extension/package.json',
  'packages/tracking-core/src',
  'packages/brand/assets/extensions',
];

/** Source paths that mean a real IDE / VSIX change. */
const EDITOR_CHANGE_PATHS = [
  'apps/editor-extension/src',
  'apps/editor-extension/scripts',
  'apps/editor-extension/media',
  'apps/editor-extension/tsconfig.json',
  'apps/editor-extension/package.json',
  'packages/tracking-core/src',
];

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

function git(args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    return '';
  }
  return (result.stdout || '').trim();
}

/** Commit that last changed the package version field. */
function lastVersionCommit(packageJsonRel) {
  return git(['log', '-1', '--format=%H', '-G', '"version"\\s*:', '--', packageJsonRel]);
}

/**
 * True when tracked/untracked files under `paths` differ from `sinceCommit`
 * (exclusive) through HEAD + working tree.
 */
function pathsChangedSince(sinceCommit, paths) {
  if (!sinceCommit) {
    return true;
  }
  const committed = git(['diff', '--name-only', `${sinceCommit}..HEAD`, '--', ...paths]);
  const dirty = git(['diff', '--name-only', 'HEAD', '--', ...paths]);
  const staged = git(['diff', '--name-only', '--cached', '--', ...paths]);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', ...paths]);
  return Boolean(committed || dirty || staged || untracked);
}

function setPackageVersion(rel, version) {
  const pkg = readJson(rel);
  pkg.version = version;
  syncWorkspaceDeps(pkg);
  writeJson(rel, pkg);
}

function writeExtensionVersionsTs(chromeVersion, editorVersion, chromeChanged, editorChanged) {
  const contents = `/** Synced by scripts/deploy-vercel.mjs - do not edit by hand during deploy. */
export const CHROME_EXTENSION_VERSION = '${chromeVersion}';
/** Must match a file under apps/portal/public/downloads/ */
export const EDITOR_EXTENSION_VERSION = '${editorVersion}';
export const VISUAL_STUDIO_EXTENSION_VERSION = '0.1.5';
export const ANDROID_STUDIO_PLUGIN_VERSION = '0.1.3';
/** True when this extension had source changes in the latest deploy. */
export const CHROME_EXTENSION_UPDATED_IN_RELEASE = ${Boolean(chromeChanged)};
export const EDITOR_EXTENSION_UPDATED_IN_RELEASE = ${Boolean(editorChanged)};
export const VISUAL_STUDIO_EXTENSION_UPDATED_IN_RELEASE = false;
export const ANDROID_STUDIO_PLUGIN_UPDATED_IN_RELEASE = false;
`;
  writeFileSync(path.join(root, EXTENSION_VERSIONS_TS), contents);
  writeJson(EXTENSION_VERSIONS_JSON, {
    chrome: chromeVersion,
    editor: editorVersion,
    visualStudio: '0.1.5',
    androidStudio: '0.1.3',
  });
}

/** Zip `srcDir` into `outZip` with plain relative file entries (forward slashes, no "./"). */
function buildZipWithDotNet(srcDir, outZip) {
  const script = `
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$src = (Resolve-Path -LiteralPath $env:ZIP_SRC).Path.TrimEnd('\\')
$out = $env:ZIP_OUT
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Force }
$fs = [System.IO.File]::Open($out, [System.IO.FileMode]::CreateNew)
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length + 1).Replace('\\', '/')
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)
  }
} finally {
  $zip.Dispose()
  $fs.Dispose()
}
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  run('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    env: { ...process.env, ZIP_SRC: srcDir, ZIP_OUT: outZip },
  });
}

function packageChromeZip(version) {
  run('npm', ['run', 'build', '-w', '@runtime/chrome-extension']);
  const dist = path.join(root, 'apps/chrome-extension/dist');
  const zipName = `runtime-chrome-extension-${version}.zip`;
  const outZip = path.join(root, 'apps/portal/public/downloads', zipName);
  if (existsSync(outZip)) {
    try {
      writeFileSync(outZip, ''); // truncate so tar replace works on Windows
    } catch {
      /* ignore */
    }
  }
  // Build the zip with .NET, not `tar -a`: bsdtar adds "./" root and directory entries
  // that Windows Explorer rejects as an invalid compressed folder.
  buildZipWithDotNet(dist, outZip);
  console.log(`Packaged Chrome ${zipName}`);
  return zipName;
}

function packageEditorVsix(version) {
  run('npm', ['run', 'package', '-w', '@runtime/editor-extension']);
  const built = path.join(root, 'apps/editor-extension', `runtime-${version}.vsix`);
  const destName = `runtime-editor-${version}.vsix`;
  const dest = path.join(root, 'apps/portal/public/downloads', destName);
  if (!existsSync(built)) {
    throw new Error(`Expected VSIX at ${built}`);
  }
  copyFileSync(built, dest);
  console.log(`Packaged IDE ${destName}`);
  return destName;
}

// --- Portal always bumps ---
const portalCurrent = readJson('apps/portal/package.json').version;
const portalNext = bumpPatch(portalCurrent);
for (const rel of PORTAL_PACKAGE_PATHS) {
  setPackageVersion(rel, portalNext);
}
console.log(`Portal version bumped ${portalCurrent} → ${portalNext}`);

// --- Extensions: bump only when sources changed ---
const chromeCurrent = readJson(CHROME_PKG).version;
const editorCurrent = readJson(EDITOR_PKG).version;

const chromeSince = lastVersionCommit(CHROME_PKG);
const editorSince = lastVersionCommit(EDITOR_PKG);

// DEPLOY_BUMP_ALL=1 forces a patch bump of both extensions; DEPLOY_SKIP_EXTENSIONS=1 keeps both unchanged.
const forceBumpAll = process.env.DEPLOY_BUMP_ALL === '1';
const skipExtensions = process.env.DEPLOY_SKIP_EXTENSIONS === '1';
const chromeChanged = !skipExtensions && (forceBumpAll || pathsChangedSince(chromeSince, CHROME_CHANGE_PATHS));
const editorChanged = !skipExtensions && (forceBumpAll || pathsChangedSince(editorSince, EDITOR_CHANGE_PATHS));

/**
 * Guard: an extension whose sources did not change must keep the version committed at HEAD.
 * Aborts the deploy instead of silently publishing a version the extension never shipped with.
 */
function assertUnchangedKeepsVersion(label, pkgRel, changed) {
  if (changed) return;
  const headRaw = git(['show', `HEAD:${pkgRel}`]);
  if (!headRaw) return;
  const headVersion = JSON.parse(headRaw).version;
  const current = readJson(pkgRel).version;
  if (headVersion !== current) {
    throw new Error(
      `${label} version is ${current} but HEAD has ${headVersion} and its sources did not change. ` +
        'Restore the committed version before deploying (extension versions are independent of the portal).',
    );
  }
}
assertUnchangedKeepsVersion('Chrome extension', CHROME_PKG, chromeChanged);
assertUnchangedKeepsVersion('IDE extension', EDITOR_PKG, editorChanged);

/**
 * True when the artifact for exactly `version` exists in apps/portal/public/downloads.
 * Unchanged extensions keep their package.json version (which matches the committed source);
 * they are only repackaged when that exact artifact is missing. Never pick the "highest"
 * artifact on disk: stray builds would silently change what Setup advertises.
 */
function publishedArtifactExists(prefix, version, ext) {
  return existsSync(path.join(root, 'apps/portal/public/downloads', `${prefix}-${version}.${ext}`));
}

let chromeNext = chromeCurrent;
let editorNext = editorCurrent;

if (chromeChanged) {
  chromeNext = bumpPatch(chromeCurrent);
  setPackageVersion(CHROME_PKG, chromeNext);
  const manifest = readJson(CHROME_MANIFEST);
  manifest.version = chromeNext;
  writeJson(CHROME_MANIFEST, manifest);
  console.log(`Chrome extension changed — bump ${chromeCurrent} → ${chromeNext}`);
} else {
  console.log(`Chrome extension unchanged — keep ${chromeCurrent}`);
}

if (editorChanged) {
  editorNext = bumpPatch(editorCurrent);
  setPackageVersion(EDITOR_PKG, editorNext);
  console.log(`IDE extension changed — bump ${editorCurrent} → ${editorNext}`);
} else {
  console.log(`IDE extension unchanged — keep ${editorCurrent}`);
}

writeExtensionVersionsTs(chromeNext, editorNext, chromeChanged, editorChanged);

// Refresh lockfile so Vercel resolves workspace packages locally (not npm registry).
run('npm', ['install', '--package-lock-only', '--ignore-scripts']);

// Package only when the source changed, or when this exact version was never published.
if (chromeChanged || !publishedArtifactExists('runtime-chrome-extension', chromeNext, 'zip')) {
  packageChromeZip(chromeNext);
} else {
  console.log(`Skipping Chrome zip packaging (no source changes; Setup stays on ${chromeNext}).`);
}

if (editorChanged || !publishedArtifactExists('runtime-editor', editorNext, 'vsix')) {
  packageEditorVsix(editorNext);
} else {
  console.log(`Skipping IDE VSIX packaging (no source changes; Setup stays on ${editorNext}).`);
}

run('npm', ['run', 'build', '-w', '@runtime/portal']);
run('npx', ['vercel', 'deploy', '--prod', '--yes']);

console.log(
  [
    `Deployed portal ${portalNext}`,
    `Chrome ${chromeNext}${chromeChanged ? ' (bumped)' : ' (unchanged)'}`,
    `IDE ${editorNext}${editorChanged ? ' (bumped)' : ' (unchanged)'}`,
  ].join(' · '),
);
