import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideGitMilestones,
  gitMilestoneEventId,
  gitMilestoneEventType,
  gitMilestoneSessionId,
  isGitMilestoneType,
} from '../dist/git-milestones.js';

test('decideGitMilestones counts one commit and one push for commit-and-push', () => {
  const rows = decideGitMilestones({
    commitSucceeded: true,
    commitId: 'abc123',
    pushSucceeded: true,
    remoteAdvanced: true,
    remoteTip: 'abc123',
  });
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['commit', 'push'],
  );
});

test('failed or up-to-date push records commit only', () => {
  assert.deepEqual(
    decideGitMilestones({
      commitSucceeded: true,
      commitId: 'abc',
      pushSucceeded: false,
      remoteAdvanced: false,
      remoteTip: null,
    }),
    [{ kind: 'commit', tipOrCommitId: 'abc' }],
  );
  assert.equal(
    decideGitMilestones({
      commitSucceeded: false,
      pushSucceeded: true,
      remoteAdvanced: false,
      remoteTip: 'old',
    }).length,
    0,
  );
});

test('three commits and one advancing push are distinct identities; up-to-date push is empty', () => {
  const repo = '/work/musandam';
  const commits = ['c1', 'c2', 'c3'].map((id) => {
    const sessionId = gitMilestoneSessionId('commit', repo, id);
    return { sessionId, id: gitMilestoneEventId(sessionId), type: gitMilestoneEventType('commit') };
  });
  assert.equal(new Set(commits.map((row) => row.id)).size, 3);

  const pushSession = gitMilestoneSessionId('push', repo, 'c3');
  const pushId = gitMilestoneEventId(pushSession);
  assert.notEqual(pushId, commits[2].id);
  assert.match(pushId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

  assert.equal(
    decideGitMilestones({
      commitSucceeded: false,
      pushSucceeded: true,
      remoteAdvanced: false,
      remoteTip: 'c3',
    }).length,
    0,
  );
  assert.equal(isGitMilestoneType('git_commit'), true);
  assert.equal(isGitMilestoneType('heartbeat'), false);
});

test('same commit observed twice yields the same event id', () => {
  const a = gitMilestoneEventId(gitMilestoneSessionId('commit', 'D:\\GitHub\\RunTime', 'deadbeef'));
  const b = gitMilestoneEventId(gitMilestoneSessionId('commit', 'd:/github/runtime', 'DEADBEEF'));
  assert.equal(a, b);
});
