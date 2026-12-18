/**
 * Pure extension-update rules. No Angular or network imports so the same logic can be
 * unit-tested directly (see apps/portal/tests/extension-update-policy.test.ts).
 *
 * Rules:
 * - A notice exists only when a device reported an installed version that is numerically older
 *   than the latest published version for that same plugin.
 * - A missing or unparseable installed version is "unknown", never "outdated".
 * - Revoked devices never produce notices.
 * - A portal-only release never changes these inputs, so it never creates a notice.
 * - Dismissals are keyed by member, plugin, and target version; dismissing one plugin never
 *   dismisses another.
 */

export type ExtensionTarget = 'visual_studio' | 'android_studio' | 'editor' | 'chrome';

export interface PublishedExtension {
  target: ExtensionTarget;
  name: string;
  /** Latest published version for this plugin (from the Setup release metadata). */
  version: string;
  /** How the package is installed; drives the wording of the update steps. */
  install: 'vsix' | 'plugin-zip' | 'unpacked-zip' | 'editor-vsix';
}

export interface DeviceForUpdate {
  id: string;
  label: string | null;
  source: 'editor' | 'meet';
  clientApp: string | null;
  clientVersion: string | null;
  revokedAt: string | null;
}

export type DeviceVersionState = 'current' | 'update-available' | 'unknown' | 'revoked';

export interface DeviceUpdateStatus {
  deviceId: string;
  label: string;
  target: ExtensionTarget;
  installedVersion: string | null;
  latestVersion: string;
  state: DeviceVersionState;
}

export interface UpdateNotice {
  /** Stable key used for dismissal: target plus the published version. */
  key: string;
  target: ExtensionTarget;
  name: string;
  latestVersion: string;
  /** Distinct installed versions among outdated devices, newest first. */
  installedVersions: string[];
  deviceCount: number;
  message: string;
}

const VERSION_PATTERN = /^v?(\d+)(?:\.(\d+)){0,3}$/;

/**
 * Parses a dotted numeric version such as "0.1.5". Returns null for anything else
 * (pre-release suffixes, free text, empty strings) so those cases fall back to "unknown".
 */
export function parseVersion(raw: string | null | undefined): number[] | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!VERSION_PATTERN.test(trimmed)) {
    return null;
  }
  const parts = trimmed.replace(/^v/, '').split('.').map((part) => Number(part));
  return parts.every((part) => Number.isSafeInteger(part)) ? parts : null;
}

/** Numeric comparison: negative when a < b, 0 when equal, positive when a > b, null when either is unparseable. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    return null;
  }
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) {
      return diff < 0 ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Maps a device row to the plugin it belongs to. Devices paired before client_app existed fall back
 * to their pairing source: editor devices may be VS Code, Cursor, or Antigravity, and Meet devices are Chrome.
 */
export function targetForDevice(device: Pick<DeviceForUpdate, 'source' | 'clientApp'>): ExtensionTarget {
  switch (device.clientApp) {
    case 'visual_studio':
      return 'visual_studio';
    case 'android_studio':
      return 'android_studio';
    case 'vscode':
    case 'cursor':
    case 'antigravity':
    case 'vscode_compatible':
      return 'editor';
    case 'chrome_meet':
      return 'chrome';
    default:
      return device.source === 'meet' ? 'chrome' : 'editor';
  }
}

export function classifyDevices(
  devices: readonly DeviceForUpdate[],
  published: readonly PublishedExtension[],
): DeviceUpdateStatus[] {
  const latestByTarget = new Map(published.map((item) => [item.target, item] as const));
  const statuses: DeviceUpdateStatus[] = [];

  for (const device of devices) {
    const target = targetForDevice(device);
    const latest = latestByTarget.get(target);
    if (!latest) {
      continue;
    }
    const label = device.label?.trim() || defaultLabelFor(target);
    const installedVersion = parseVersion(device.clientVersion) ? device.clientVersion!.trim() : null;

    let state: DeviceVersionState;
    if (device.revokedAt) {
      state = 'revoked';
    } else if (installedVersion === null) {
      state = 'unknown';
    } else {
      const cmp = compareVersions(installedVersion, latest.version);
      state = cmp !== null && cmp < 0 ? 'update-available' : 'current';
    }

    statuses.push({
      deviceId: device.id,
      label,
      target,
      installedVersion,
      latestVersion: latest.version,
      state,
    });
  }
  return statuses;
}

/** One notice per plugin that has at least one non-revoked device on an older known version. */
export function buildUpdateNotices(
  statuses: readonly DeviceUpdateStatus[],
  published: readonly PublishedExtension[],
): UpdateNotice[] {
  const notices: UpdateNotice[] = [];
  for (const item of published) {
    const outdated = statuses.filter((s) => s.target === item.target && s.state === 'update-available');
    if (outdated.length === 0) {
      continue;
    }
    const installedVersions = [...new Set(outdated.map((s) => s.installedVersion!))].sort((a, b) => {
      return (compareVersions(b, a) ?? 0);
    });
    const installedText =
      installedVersions.length === 1
        ? `Your device reported ${installedVersions[0]} when paired.`
        : `Your devices reported ${installedVersions.join(', ')} when paired.`;
    notices.push({
      key: noticeKey(item.target, item.version),
      target: item.target,
      name: item.name,
      latestVersion: item.version,
      installedVersions,
      deviceCount: outdated.length,
      message: `${item.name} ${item.version} is available. ${installedText}`,
    });
  }
  return notices;
}

export function noticeKey(target: ExtensionTarget, latestVersion: string): string {
  return `${target}@${latestVersion}`;
}

/** Removes notices the member has dismissed for this exact plugin and target version. */
export function visibleNotices(notices: readonly UpdateNotice[], dismissedKeys: ReadonlySet<string>): UpdateNotice[] {
  return notices.filter((notice) => !dismissedKeys.has(notice.key));
}

/** Devices with an unknown installed version, grouped for the "Latest available" guidance. */
export function unknownVersionTargets(
  statuses: readonly DeviceUpdateStatus[],
): { target: ExtensionTarget; latestVersion: string; deviceCount: number }[] {
  const byTarget = new Map<ExtensionTarget, { latestVersion: string; deviceCount: number }>();
  for (const status of statuses) {
    if (status.state !== 'unknown') {
      continue;
    }
    const current = byTarget.get(status.target) ?? { latestVersion: status.latestVersion, deviceCount: 0 };
    current.deviceCount += 1;
    byTarget.set(status.target, current);
  }
  return [...byTarget.entries()].map(([target, value]) => ({ target, ...value }));
}

function defaultLabelFor(target: ExtensionTarget): string {
  switch (target) {
    case 'visual_studio':
      return 'Visual Studio';
    case 'android_studio':
      return 'Android Studio';
    case 'editor':
      return 'VS Code / Cursor / Antigravity';
    case 'chrome':
      return 'Meet (Chrome, Edge, Brave, Opera)';
  }
}
