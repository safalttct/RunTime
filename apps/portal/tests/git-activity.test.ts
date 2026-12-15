import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  groupGitByMember,
  groupGitByProject,
  parseGitMilestoneType,
  summarizeGitMilestones,
  type GitMilestoneRow,
} from '../src/app/core/reports/git-activity.ts';

const rows: GitMilestoneRow[] = [
  {
    key: '1',
    ownerUserId: 'u1',
    kind: 'commit',
    occurredAt: '2026-12-15T04:00:00.000Z',
    projectId: 'p1',
  },
  {
    key: '2',
    ownerUserId: 'u1',
    kind: 'commit',
    occurredAt: '2026-12-15T05:00:00.000Z',
    projectId: 'p1',
  },
  {
    key: '3',
    ownerUserId: 'u1',
    kind: 'push',
    occurredAt: '2026-12-15T05:01:00.000Z',
    projectId: 'p1',
  },
  {
    key: '4',
    ownerUserId: 'u2',
    kind: 'commit',
    occurredAt: '2026-12-15T06:00:00.000Z',
    projectId: null,
  },
];

describe('git-activity aggregators', () => {
  it('parses git event types', () => {
    assert.equal(parseGitMilestoneType('git_commit'), 'commit');
    assert.equal(parseGitMilestoneType('git_push'), 'push');
    assert.equal(parseGitMilestoneType('heartbeat'), null);
  });

  it('summarizes commits and pushes', () => {
    assert.deepEqual(summarizeGitMilestones(rows), { commitCount: 3, pushCount: 1 });
  });

  it('groups by project with Unassigned for null projectId', () => {
    const grouped = groupGitByProject(rows, new Map([['p1', 'Musandam']]));
    assert.equal(grouped.length, 2);
    assert.deepEqual(grouped[0], {
      projectId: 'p1',
      projectName: 'Musandam',
      commits: 2,
      pushes: 1,
    });
    assert.deepEqual(grouped[1], {
      projectId: null,
      projectName: 'Unassigned',
      commits: 1,
      pushes: 0,
    });
  });

  it('groups by member', () => {
    const grouped = groupGitByMember(
      rows,
      new Map([
        ['u1', 'Ada'],
        ['u2', 'Bob'],
      ]),
    );
    assert.deepEqual(grouped[0], {
      userId: 'u1',
      displayName: 'Ada',
      commits: 2,
      pushes: 1,
    });
    assert.deepEqual(grouped[1], {
      userId: 'u2',
      displayName: 'Bob',
      commits: 1,
      pushes: 0,
    });
  });
});
