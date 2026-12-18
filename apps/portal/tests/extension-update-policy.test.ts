import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  type DeviceForUpdate,
  type PublishedExtension,
  buildUpdateNotices,
  classifyDevices,
  compareVersions,
  noticeKey,
  parseVersion,
  targetForDevice,
  unknownVersionTargets,
  visibleNotices,
} from '../src/app/core/updates/extension-update-policy.ts';

const PUBLISHED: PublishedExtension[] = [
  { target: 'visual_studio', name: 'RunTime for Visual Studio', version: '0.1.5', install: 'vsix' },
  { target: 'android_studio', name: 'RunTime for Android Studio', version: '0.1.3', install: 'plugin-zip' },
  { target: 'editor', name: 'RunTime for VS Code / Cursor / Antigravity', version: '0.1.19', install: 'editor-vsix' },
  { target: 'chrome', name: 'RunTime for Chrome (Google Meet)', version: '0.1.19', install: 'unpacked-zip' },
];

function device(overrides: Partial<DeviceForUpdate> & { id: string }): DeviceForUpdate {
  return {
    label: null,
    source: 'editor',
    clientApp: null,
    clientVersion: null,
    revokedAt: null,
    ...overrides,
  };
}

describe('parseVersion and compareVersions', () => {
  it('parses dotted numeric versions and rejects everything else', () => {
    assert.deepEqual(parseVersion('0.1.5'), [0, 1, 5]);
    assert.deepEqual(parseVersion(' v0.1.5 '), [0, 1, 5]);
    assert.equal(parseVersion('0.1.5-beta'), null);
    assert.equal(parseVersion(''), null);
    assert.equal(parseVersion(null), null);
    assert.equal(parseVersion('latest'), null);
  });

  it('compares numerically, not as strings', () => {
    assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
    assert.equal(compareVersions('0.1.4', '0.1.5'), -1);
    assert.equal(compareVersions('0.1.5', '0.1.5.0'), 0);
    assert.equal(compareVersions('0.1.5', null), null);
  });
});

describe('targetForDevice', () => {
  it('maps explicit client apps and falls back to pairing source for older devices', () => {
    assert.equal(targetForDevice({ source: 'editor', clientApp: 'visual_studio' }), 'visual_studio');
    assert.equal(targetForDevice({ source: 'editor', clientApp: 'android_studio' }), 'android_studio');
    assert.equal(targetForDevice({ source: 'editor', clientApp: 'cursor' }), 'editor');
    assert.equal(targetForDevice({ source: 'editor', clientApp: 'antigravity' }), 'editor');
    assert.equal(targetForDevice({ source: 'editor', clientApp: 'vscode_compatible' }), 'editor');
    assert.equal(targetForDevice({ source: 'meet', clientApp: null }), 'chrome');
    assert.equal(targetForDevice({ source: 'editor', clientApp: null }), 'editor');
  });
});

describe('classifyDevices and notices', () => {
  it('flags an older known Visual Studio install with the published version', () => {
    const statuses = classifyDevices(
      [device({ id: 'vs1', label: 'Work PC', clientApp: 'visual_studio', clientVersion: '0.1.4' })],
      PUBLISHED,
    );
    assert.equal(statuses[0].state, 'update-available');
    const notices = buildUpdateNotices(statuses, PUBLISHED);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].key, 'visual_studio@0.1.5');
    assert.equal(
      notices[0].message,
      'RunTime for Visual Studio 0.1.5 is available. Your device reported 0.1.4 when paired.',
    );
  });

  it('treats a numerically newer or equal install as current', () => {
    const statuses = classifyDevices(
      [
        device({ id: 'a', clientApp: 'visual_studio', clientVersion: '0.1.5' }),
        device({ id: 'b', clientApp: 'visual_studio', clientVersion: '0.1.6' }),
        device({ id: 'c', clientApp: 'android_studio', clientVersion: '0.1.10' }),
      ],
      PUBLISHED.map((p) => (p.target === 'android_studio' ? { ...p, version: '0.1.9' } : p)),
    );
    assert.deepEqual(
      statuses.map((s) => s.state),
      ['current', 'current', 'current'],
    );
    assert.deepEqual(buildUpdateNotices(statuses, PUBLISHED), []);
  });

  it('never marks a device outdated when its version is unknown; reports latest instead', () => {
    const statuses = classifyDevices(
      [
        device({ id: 'e1', source: 'editor', clientApp: null, clientVersion: null }),
        device({ id: 'c1', source: 'meet', clientApp: null, clientVersion: null }),
      ],
      PUBLISHED,
    );
    assert.deepEqual(
      statuses.map((s) => s.state),
      ['unknown', 'unknown'],
    );
    assert.deepEqual(buildUpdateNotices(statuses, PUBLISHED), []);
    assert.deepEqual(unknownVersionTargets(statuses), [
      { target: 'editor', latestVersion: '0.1.19', deviceCount: 1 },
      { target: 'chrome', latestVersion: '0.1.19', deviceCount: 1 },
    ]);
  });

  it('treats an unparseable reported version as unknown, not as the published version', () => {
    const statuses = classifyDevices(
      [device({ id: 'x', clientApp: 'visual_studio', clientVersion: '0.1.4-dev' })],
      PUBLISHED,
    );
    assert.equal(statuses[0].state, 'unknown');
    assert.equal(statuses[0].installedVersion, null);
  });

  it('excludes revoked devices from notices', () => {
    const statuses = classifyDevices(
      [
        device({
          id: 'old',
          clientApp: 'visual_studio',
          clientVersion: '0.1.3',
          revokedAt: '2026-12-01T00:00:00Z',
        }),
      ],
      PUBLISHED,
    );
    assert.equal(statuses[0].state, 'revoked');
    assert.deepEqual(buildUpdateNotices(statuses, PUBLISHED), []);
  });

  it('groups several outdated devices of one plugin into a single notice', () => {
    const statuses = classifyDevices(
      [
        device({ id: 'a', clientApp: 'visual_studio', clientVersion: '0.1.3' }),
        device({ id: 'b', clientApp: 'visual_studio', clientVersion: '0.1.4' }),
      ],
      PUBLISHED,
    );
    const [notice] = buildUpdateNotices(statuses, PUBLISHED);
    assert.equal(notices(statuses).length, 1);
    assert.deepEqual(notice.installedVersions, ['0.1.4', '0.1.3']);
    assert.equal(notice.deviceCount, 2);
  });

  it('keeps portal-only releases silent: notices depend only on device data and extension versions', () => {
    const devices = [device({ id: 'a', clientApp: 'visual_studio', clientVersion: '0.1.5' })];
    const before = buildUpdateNotices(classifyDevices(devices, PUBLISHED), PUBLISHED);
    // A portal deploy changes no extension version, so the same inputs must yield the same output.
    const after = buildUpdateNotices(classifyDevices(devices, PUBLISHED), PUBLISHED);
    assert.deepEqual(before, []);
    assert.deepEqual(after, []);
  });
});

describe('dismissal', () => {
  const statuses = classifyDevices(
    [
      device({ id: 'vs', clientApp: 'visual_studio', clientVersion: '0.1.4' }),
      device({ id: 'as', clientApp: 'android_studio', clientVersion: '0.1.2' }),
    ],
    PUBLISHED,
  );
  const all = buildUpdateNotices(statuses, PUBLISHED);

  it('dismissing one plugin does not dismiss another', () => {
    const remaining = visibleNotices(all, new Set([noticeKey('visual_studio', '0.1.5')]));
    assert.deepEqual(
      remaining.map((n) => n.target),
      ['android_studio'],
    );
  });

  it('a dismissal applies only to the target version it was made for', () => {
    const dismissed = new Set([noticeKey('visual_studio', '0.1.5')]);
    const nextRelease = buildUpdateNotices(
      statuses,
      PUBLISHED.map((p) => (p.target === 'visual_studio' ? { ...p, version: '0.1.6' } : p)),
    );
    const visible = visibleNotices(nextRelease, dismissed);
    assert.equal(
      visible.some((n) => n.target === 'visual_studio'),
      true,
    );
  });
});

function notices(statuses: ReturnType<typeof classifyDevices>) {
  return buildUpdateNotices(statuses, PUBLISHED);
}
