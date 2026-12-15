import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '../..');
const require = createRequire(import.meta.url);
const tmpBundleDir = mkdtempSync(path.join(os.tmpdir(), 'runtime-git-test-'));

async function loadTs(entryRelative) {
  const outfile = path.join(
    tmpBundleDir,
    `${path.basename(entryRelative, path.extname(entryRelative))}-${Math.random().toString(36).slice(2)}.cjs`,
  );
  await esbuild.build({
    entryPoints: [path.join(repoRoot, entryRelative)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    alias: {
      '@runtime/tracking-core': path.join(repoRoot, 'packages/tracking-core/src/index.ts'),
    },
  });
  return require(outfile);
}

const {
  decideGitMilestones,
  gitMilestoneEventId,
  gitMilestoneEventType,
  gitMilestoneSessionId,
} = await loadTs('packages/tracking-core/src/git-milestones.ts');
const { GitReflogScanner, resolveGitDirs } = await loadTs(
  'apps/editor-extension/src/gitReflogScanner.ts',
);
const { parseActivityEvent } = await loadTs('supabase/functions/_shared/activity.ts');
const { buildReport } = await loadTs('supabase/functions/_shared/report-engine.ts');

function git(cwd, args, { allowFail = false } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  if (!allowFail && res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res;
}

test('acceptance: 3 commits + 1 advancing push + up-to-date push = 3 commits, 1 push', () => {
  const repo = '/tmp/runtime-git-acceptance';
  const commitIds = ['aaa', 'bbb', 'ccc'];
  const commitEvents = [];
  for (const id of commitIds) {
    const rows = decideGitMilestones({
      commitSucceeded: true,
      commitId: id,
      pushSucceeded: false,
      remoteAdvanced: false,
    });
    assert.equal(rows.length, 1);
    const sessionId = gitMilestoneSessionId('commit', repo, id);
    commitEvents.push(gitMilestoneEventId(sessionId));
  }
  assert.equal(new Set(commitEvents).size, 3);

  const pushOk = decideGitMilestones({
    commitSucceeded: false,
    pushSucceeded: true,
    remoteAdvanced: true,
    remoteTip: 'ccc',
  });
  assert.equal(pushOk.length, 1);
  assert.equal(pushOk[0].kind, 'push');

  const pushUpToDate = decideGitMilestones({
    commitSucceeded: false,
    pushSucceeded: true,
    remoteAdvanced: false,
    remoteTip: 'ccc',
  });
  assert.equal(pushUpToDate.length, 0);

  const rejected = decideGitMilestones({
    commitSucceeded: true,
    commitId: 'ddd',
    pushSucceeded: false,
    remoteAdvanced: false,
  });
  assert.deepEqual(rejected.map((r) => r.kind), ['commit']);
});

test('disposable repo + bare remote: shell commit/push, up-to-date push, fetch, branch switch, rejected push, and zero coding minutes', () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'runtime-git-e2e-'));
  try {
    const bare = path.join(sandbox, 'origin.git');
    const work = path.join(sandbox, 'Musandam');
    const peer = path.join(sandbox, 'peer');

    git(sandbox, ['init', '--bare', bare]);
    git(sandbox, ['clone', bare, work]);
    git(work, ['checkout', '-b', 'development']);

    // Historical commit before tracker starts — must NOT be backfilled.
    writeFileSync(path.join(work, 'README.md'), 'init\n');
    git(work, ['add', 'README.md']);
    git(work, ['commit', '-m', 'Initial historical commit']);
    git(work, ['push', '-u', 'origin', 'development']);

    const dirs = resolveGitDirs(work);
    assert.ok(dirs, 'resolveGitDirs should locate .git');
    const scanner = new GitReflogScanner(dirs);
    scanner.init();
    assert.deepEqual(scanner.scan(), [], 'must not backfill historical commits/pushes');

    const projectId = '2d978d16-f3eb-43ac-81b6-ef8583d09f71';
    const ownerId = '6d04a0b9-b114-454e-ae15-71560bef2476';
    const occurredAt = '2026-12-15T10:25:26.000Z';
    const storedRows = [];

    const ingestDecisions = (decisions) => {
      for (const d of decisions) {
        const sessionId = gitMilestoneSessionId(d.kind, work, d.tipOrCommitId);
        const id = gitMilestoneEventId(sessionId);
        const parsed = parseActivityEvent({
          id,
          occurredAt,
          source: 'editor',
          type: gitMilestoneEventType(d.kind),
          projectId,
          sessionId,
        });
        assert.ok(parsed, `ingest allowlist must accept ${d.kind}`);
        // Upsert dedupe by (owner_user_id, id)
        if (!storedRows.some((r) => r.owner_user_id === ownerId && r.id === parsed.id)) {
          storedRows.push({
            id: parsed.id,
            owner_user_id: ownerId,
            source: parsed.source,
            type: parsed.type,
            occurred_at: parsed.occurredAt,
            project_id: parsed.projectId ?? null,
            session_id: parsed.sessionId ?? null,
          });
        }
      }
    };

    // 1. One commit + one push via shell (same path as Musandam b0482f1)
    writeFileSync(path.join(work, 'a.txt'), 'one\n');
    git(work, ['add', 'a.txt']);
    git(work, ['commit', '-m', 'First tracked commit']);
    git(work, ['push', 'origin', 'development']);

    const first = scanner.scan();
    assert.deepEqual(
      first.map((d) => d.kind),
      ['commit', 'push'],
    );
    ingestDecisions(first);

    // 2. Push again when already up to date -> count must stay at 1 commit, 1 push
    git(work, ['push', 'origin', 'development']);
    assert.deepEqual(scanner.scan(), [], 'up-to-date push must emit nothing');

    // 3. Verify report engine: 1 commit, 1 push, correct project, ZERO added coding minutes
    const report1 = buildReport(
      storedRows,
      [],
      2026,
      undefined,
      'all',
      new Map([[projectId, 'Musandam']]),
      new Map([[ownerId, 'Safal']]),
      new Date('2026-12-14T18:30:00.000Z'),
      new Date('2026-12-15T18:29:59.999Z'),
      [],
      'Asia/Kolkata',
    );
    assert.equal(report1.codingSeconds, 0);
    assert.equal(report1.combinedSeconds, 0);
    assert.equal(report1.projects.length, 1);
    assert.equal(report1.projects[0].projectId, projectId);
    assert.equal(report1.projects[0].commitCount, 1);
    assert.equal(report1.projects[0].pushCount, 1);

    // 4. Branch switch + fetch must NOT emit commits or pushes
    git(work, ['checkout', '-b', 'tmp-branch']);
    git(work, ['checkout', 'development']);
    git(work, ['fetch', 'origin']);
    assert.deepEqual(scanner.scan(), [], 'checkout and fetch must emit nothing');

    // 5. Rejected push (peer advances remote first) -> commit counts, rejected push emits nothing
    git(sandbox, ['clone', '-b', 'development', bare, peer]);
    writeFileSync(path.join(peer, 'peer.txt'), 'peer\n');
    git(peer, ['add', 'peer.txt']);
    git(peer, ['commit', '-m', 'Peer commit']);
    git(peer, ['push', 'origin', 'development']);

    writeFileSync(path.join(work, 'b.txt'), 'local\n');
    git(work, ['add', 'b.txt']);
    git(work, ['commit', '-m', 'Local commit before rejected push']);
    const rej = git(work, ['push', 'origin', 'development'], { allowFail: true });
    assert.notEqual(rej.status, 0, 'non-fast-forward push must fail');
    const afterRejected = scanner.scan();
    assert.deepEqual(
      afterRejected.map((d) => d.kind),
      ['commit'],
      'rejected push must record commit only',
    );
    ingestDecisions(afterRejected);

    // 6. Fetch peer's advance -> still no push counted!
    git(work, ['fetch', 'origin']);
    assert.deepEqual(scanner.scan(), [], 'fetch advancing origin/development must not count as push');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test.after(() => {
  rmSync(tmpBundleDir, { recursive: true, force: true });
});
