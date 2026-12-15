/**
 * Regression tests for ProjectResolver — Cursor plans, external documents,
 * multi-root workspaces, separate windows, and legitimate dot-named projects.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'scripts', '.projectResolver.test.cjs');

// Mutable vscode mock controlled per test.
const vscodeState = {
  workspaceFolders: [],
  projectMappings: {},
};

const vscodeMockPlugin = {
  name: 'vscode-resolver-mock',
  setup(build) {
    build.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode-mock', namespace: 'mock' }));
    build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
      loader: 'js',
      contents: `
        const state = globalThis.__runtimeVscodeMock;
        module.exports = {
          Uri: {
            file: (fsPath) => ({ scheme: 'file', fsPath }),
          },
          extensions: {
            getExtension: () => undefined,
          },
          workspace: {
            get workspaceFolders() { return state.workspaceFolders; },
            getWorkspaceFolder: (uri) => state.workspaceFolders.find(
              (f) => uri.fsPath === f.uri.fsPath || uri.fsPath.startsWith(f.uri.fsPath + require('node:path').sep)
            ),
            getConfiguration: () => ({
              get: (key, fallback) => key === 'projectMappings' ? state.projectMappings : fallback,
            }),
          },
        };
      `,
    }));
  },
};

globalThis.__runtimeVscodeMock = vscodeState;

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'projectResolver.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
  plugins: [vscodeMockPlugin],
});

const require = createRequire(import.meta.url);
const { ProjectResolver, isStandaloneDocumentBasename } = require(outfile);
rmSync(outfile, { force: true });

// Set up temporary repos & external Cursor plan file.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'runtime-resolver-'));
const repoRunTime = path.join(tmp, 'RunTime');
const repoOther = path.join(tmp, 'Billing.Api');
const plansDir = path.join(tmp, '.cursor', 'plans');
mkdirSync(path.join(repoRunTime, '.git'), { recursive: true });
mkdirSync(path.join(repoRunTime, 'apps', 'portal'), { recursive: true });
mkdirSync(path.join(repoOther, '.git'), { recursive: true });
mkdirSync(path.join(repoOther, 'src'), { recursive: true });
mkdirSync(plansDir, { recursive: true });

const repoFile = path.join(repoRunTime, 'apps', 'portal', 'app.ts');
const otherFile = path.join(repoOther, 'src', 'index.ts');
const planFile = path.join(plansDir, 'chrome_browsing_&_zoom_plan_d2773436.plan.md');
const unsavedPlanFile = path.join(plansDir, 'unsaved_draft_1234.plan.md');

writeFileSync(repoFile, '// portal');
writeFileSync(otherFile, '// billing');
writeFileSync(planFile, '# Chrome Browsing Plan for RunTime\n');

const makeDoc = (fsPath, text = '') => ({
  uri: { scheme: 'file', fsPath },
  getText: () => text,
});

const run = async (name, fn) => {
  await fn();
  console.log(`  ok  ${name}`);
};

console.log('editor projectResolver');

try {
  await run('switching repeatedly between repo file and Cursor plan keeps the same project ID', async () => {
    vscodeState.workspaceFolders = [{ uri: { fsPath: repoRunTime } }];
    vscodeState.projectMappings = {};
    const created = [];
    const resolver = new ProjectResolver(60_000, async (name) => {
      created.push(name);
      return { id: `proj-${name}`, name };
    });
    resolver.setProjects([{ id: 'uuid-runtime', name: 'RunTime' }]);

    const a1 = await resolver.assignProject(resolver.resolveBest(makeDoc(repoFile)));
    const p1 = await resolver.assignProject(resolver.resolveBest(makeDoc(planFile)));
    const a2 = await resolver.assignProject(resolver.resolveBest(makeDoc(repoFile)));
    const p2 = await resolver.assignProject(resolver.resolveBest(makeDoc(unsavedPlanFile)));

    assert.equal(a1.projectId, 'uuid-runtime');
    assert.equal(p1.projectId, 'uuid-runtime');
    assert.equal(a2.projectId, 'uuid-runtime');
    assert.equal(p2.projectId, 'uuid-runtime');
    assert.deepEqual(created, []);
  });

  await run('standalone plan without workspace context resolves to Unassigned and never creates a project', async () => {
    vscodeState.workspaceFolders = [];
    vscodeState.projectMappings = {};
    const created = [];
    const resolver = new ProjectResolver(60_000, async (name) => {
      created.push(name);
      return { id: `proj-${name}`, name };
    });

    const r1 = await resolver.assignProject(resolver.resolveBest(makeDoc(planFile)));
    const r2 = await resolver.assignProject(resolver.resolveBest(makeDoc(unsavedPlanFile)));

    assert.equal(r1.projectId, undefined);
    assert.equal(r1.label, 'Unassigned');
    assert.equal(r2.projectId, undefined);
    assert.equal(r2.label, 'Unassigned');
    assert.deepEqual(created, []);
  });

  await run('multi-root workspace requires evidence of originating workspace or stays Unassigned', async () => {
    vscodeState.workspaceFolders = [
      { uri: { fsPath: repoRunTime } },
      { uri: { fsPath: repoOther } },
    ];
    vscodeState.projectMappings = {};
    const resolver = new ProjectResolver();
    resolver.setProjects([
      { id: 'uuid-runtime', name: 'RunTime' },
      { id: 'uuid-billing', name: 'Billing.Api' },
    ]);

    // No prior workspace context and generic plan text -> Unassigned (ambiguous)
    const ambiguous = resolver.resolveBest(makeDoc(planFile, '# Generic notes without repo name'));
    assert.equal(ambiguous.projectId, undefined);
    assert.equal(ambiguous.label, 'Unassigned');

    // Plan uniquely mentions RunTime -> attributes to RunTime
    const byMention = resolver.resolveBest(makeDoc(planFile, '# Plan for RunTime portal'));
    assert.equal(byMention.projectId, 'uuid-runtime');

    // After editing Billing.Api, switching to a generic plan attributes to Billing.Api
    const edited = resolver.resolveBest(makeDoc(otherFile));
    assert.equal(edited.projectId, 'uuid-billing');
    const afterSwitch = resolver.resolveBest(makeDoc(planFile, '# Follow-up checklist'));
    assert.equal(afterSwitch.projectId, 'uuid-billing');
  });

  await run('two repos in separate windows attribute independently', async () => {
    const windowA = new ProjectResolver();
    const windowB = new ProjectResolver();
    const catalog = [
      { id: 'uuid-runtime', name: 'RunTime' },
      { id: 'uuid-billing', name: 'Billing.Api' },
    ];
    windowA.setProjects(catalog);
    windowB.setProjects(catalog);

    vscodeState.workspaceFolders = [{ uri: { fsPath: repoRunTime } }];
    const resA = windowA.resolveBest(makeDoc(planFile));
    assert.equal(resA.projectId, 'uuid-runtime');

    vscodeState.workspaceFolders = [{ uri: { fsPath: repoOther } }];
    const resB = windowB.resolveBest(makeDoc(planFile));
    assert.equal(resB.projectId, 'uuid-billing');
  });

  await run('legitimate dot-named projects and explicit aliases are preserved', async () => {
    vscodeState.workspaceFolders = [{ uri: { fsPath: repoOther } }];
    const created = [];
    const resolver = new ProjectResolver(60_000, async (name) => {
      created.push(name);
      return { id: `proj-${name}`, name };
    });

    assert.equal(isStandaloneDocumentBasename('Billing.Api'), false);
    assert.equal(isStandaloneDocumentBasename('Next.js'), false);
    assert.equal(isStandaloneDocumentBasename('chrome_browsing_&_zoom_plan_d2773436.plan.md'), true);

    const assigned = await resolver.assignProject(resolver.resolveBest(makeDoc(otherFile)));
    assert.equal(assigned.projectId, 'proj-Billing.Api');
    assert.deepEqual(created, ['Billing.Api']);
  });

  console.log('\n5 passed');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
