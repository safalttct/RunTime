/**
 * Pure Plugin Connection Check rules ("Check my setup" on Devices).
 * Every status is derived strictly from evidence the backend actually has.
 * Offline queue size comes from the last report the device sent with ingest.
 */

import { reportTimeZone } from '../analytics/dashboard-math';

const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function kolkataYmdFromMs(ms: number): string {
  const local = new Date(ms + KOLKATA_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, '0');
  const d = String(local.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isIstWeekendYmd(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 6 || day === 0;
}

function isIstWeekendAt(ms: number): boolean {
  return isIstWeekendYmd(kolkataYmdFromMs(ms));
}

function weekdayElapsedMs(startMs: number, endMs: number): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }
  let total = 0;
  let cursor = startMs;
  while (cursor < endMs) {
    const ymd = kolkataYmdFromMs(cursor);
    const [y, m, d] = ymd.split('-').map(Number);
    const dayEndMs = Date.UTC(y, m - 1, d + 1) - KOLKATA_OFFSET_MS;
    const segEnd = Math.min(endMs, dayEndMs);
    if (!isIstWeekendYmd(ymd) && segEnd > cursor) {
      total += segEnd - cursor;
    }
    cursor = segEnd;
  }
  return total;
}

export type ConnectionTarget = 'visual_studio' | 'android_studio' | 'editor' | 'chrome';

function targetForConnection(device: { source: 'editor' | 'meet'; clientApp: string | null }): ConnectionTarget {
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

function compareSemver(a: string, b: string): number | null {
  const parse = (raw: string) => {
    const trimmed = raw.trim().replace(/^v/, '');
    if (!/^\d+(?:\.\d+){0,3}$/.test(trimmed)) return null;
    return trimmed.split('.').map(Number);
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export type ConnectionState = 'waiting' | 'unassigned' | 'tracking' | 'stale' | 'revoked';

export interface DeviceConnectionInput {
  id: string;
  label: string | null;
  source: 'editor' | 'meet';
  clientApp: string | null;
  clientVersion: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastActivityAt: string | null;
  lastProjectId: string | null;
  lastProjectName: string | null;
  queueDepth?: number | null;
  oldestQueuedAt?: string | null;
  queueAuthBlocked?: boolean;
  queueReportedAt?: string | null;
}

function formatOldestQueuedAt(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat(undefined, {
    timeZone: reportTimeZone(),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function formatQueueStatus(device: {
  queueDepth?: number | null;
  oldestQueuedAt?: string | null;
  queueAuthBlocked?: boolean;
  queueReportedAt?: string | null;
}): string {
  if (!device.queueReportedAt || device.queueDepth == null) {
    return 'Offline queue not reported yet.';
  }
  if (device.queueDepth === 0) {
    return 'Offline queue empty.';
  }
  const oldest = device.oldestQueuedAt ? formatOldestQueuedAt(device.oldestQueuedAt) : null;
  const waiting = `${device.queueDepth} ${device.queueDepth === 1 ? 'event' : 'events'} waiting`;
  const oldestText = oldest ? `, oldest ${oldest}` : '';
  if (device.queueAuthBlocked) {
    return `Signed out — ${waiting}${oldestText}.`;
  }
  return `${device.queueDepth} ${device.queueDepth === 1 ? 'event' : 'events'} queued${oldestText}.`;
}

export interface DeviceConnectionCheck {
  deviceId: string;
  label: string;
  target: ConnectionTarget;
  pluginName: string;
  reportedVersion: string | null;
  latestVersion: string;
  isOutdated: boolean;
  lastContactAt: string;
  lastAcceptedActivityAt: string | null;
  lastDetectedProject: string | null;
  state: ConnectionState;
  statusHeadline: string;
  nextAction: string;
  nextActionRoute: '/app/setup' | '/app/reports' | '/app/devices' | null;
  nextActionFragment: string | null;
  queueNote: string;
}

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

const PLUGIN_NAMES: Record<ConnectionTarget, string> = {
  visual_studio: 'RunTime for Visual Studio',
  android_studio: 'RunTime for Android Studio',
  editor: 'RunTime for VS Code / Cursor / Antigravity',
  chrome: 'RunTime Meet (Chrome, Edge, Brave, Opera)',
};

const GUIDE_FRAGMENTS: Record<ConnectionTarget, string> = {
  visual_studio: 'setup-visual-studio',
  android_studio: 'setup-android-studio',
  editor: 'setup-editor',
  chrome: 'setup-chrome',
};

export function evaluateDeviceConnection(
  device: DeviceConnectionInput,
  latestVersionByTarget: ReadonlyMap<ConnectionTarget, string>,
  nowMs: number,
): DeviceConnectionCheck {
  const target = targetForConnection({ source: device.source, clientApp: device.clientApp });
  const pluginName = PLUGIN_NAMES[target];
  const latestVersion = latestVersionByTarget.get(target) ?? '—';
  const reportedVersion = device.clientVersion?.trim() || null;
  const cmp = reportedVersion ? compareSemver(reportedVersion, latestVersion) : null;
  const isOutdated = cmp !== null && cmp < 0;

  const lastAcceptedActivityAt = device.lastActivityAt;
  const lastContactAt = lastAcceptedActivityAt ?? device.createdAt;
  const lastDetectedProject = device.lastProjectId
    ? (device.lastProjectName ?? 'Project')
    : null;
  const queueNote = formatQueueStatus(device);

  if (device.revokedAt) {
    return {
      deviceId: device.id,
      label: device.label?.trim() || pluginName,
      target,
      pluginName,
      reportedVersion,
      latestVersion,
      isOutdated: false,
      lastContactAt,
      lastAcceptedActivityAt,
      lastDetectedProject,
      state: 'revoked',
      statusHeadline: 'Revoked',
      nextAction: 'Pair a new device if you want to resume tracking on this machine.',
      nextActionRoute: '/app/devices',
      nextActionFragment: null,
      queueNote,
    };
  }

  if (!lastAcceptedActivityAt) {
    return {
      deviceId: device.id,
      label: device.label?.trim() || pluginName,
      target,
      pluginName,
      reportedVersion,
      latestVersion,
      isOutdated,
      lastContactAt,
      lastAcceptedActivityAt: null,
      lastDetectedProject: null,
      state: 'waiting',
      statusHeadline: 'Paired, waiting for first activity',
      nextAction:
        target === 'chrome'
          ? 'Join a Google Meet call in Chrome, Edge, Brave, or Opera to verify the first event arrives.'
          : 'Open a file in your IDE and make an edit or save to send the first heartbeat.',
      nextActionRoute: '/app/setup',
      nextActionFragment: GUIDE_FRAGMENTS[target],
      queueNote,
    };
  }

  const lastActivityMs = Date.parse(lastAcceptedActivityAt);
  // Weekend silence (Sat 00:00 – Mon 00:00 IST) is never flagged as missing-activity stale.
  // Revoked, waiting, unassigned, and outdated-version warnings remain active on weekends.
  const isStale =
    Number.isFinite(lastActivityMs) &&
    !isIstWeekendAt(nowMs) &&
    weekdayElapsedMs(lastActivityMs, nowMs) > STALE_THRESHOLD_MS;

  if (!device.lastProjectId) {
    return {
      deviceId: device.id,
      label: device.label?.trim() || pluginName,
      target,
      pluginName,
      reportedVersion,
      latestVersion,
      isOutdated,
      lastContactAt,
      lastAcceptedActivityAt,
      lastDetectedProject: null,
      state: 'unassigned',
      statusHeadline: 'Activity received, project unassigned',
      nextAction:
        target === 'chrome'
          ? 'Pick a project in the Meet overlay or assign recent meetings in Reports → Needs review.'
          : 'Open a folder with a Git repo or assign recent sessions in Reports → Needs review.',
      nextActionRoute: '/app/reports',
      nextActionFragment: 'needs-review',
      queueNote,
    };
  }

  const projectLabel = lastDetectedProject ?? 'Project';
  if (isStale) {
    return {
      deviceId: device.id,
      label: device.label?.trim() || pluginName,
      target,
      pluginName,
      reportedVersion,
      latestVersion,
      isOutdated,
      lastContactAt,
      lastAcceptedActivityAt,
      lastDetectedProject: projectLabel,
      state: 'stale',
      statusHeadline: `Tracking ${projectLabel} (no recent activity)`,
      nextAction: isOutdated
        ? `Update to ${latestVersion} and confirm the extension is still signed in.`
        : 'Open the extension and confirm you are signed in if you worked recently.',
      nextActionRoute: isOutdated ? '/app/setup' : null,
      nextActionFragment: isOutdated ? GUIDE_FRAGMENTS[target] : null,
      queueNote,
    };
  }

  return {
    deviceId: device.id,
    label: device.label?.trim() || pluginName,
    target,
    pluginName,
    reportedVersion,
    latestVersion,
    isOutdated,
    lastContactAt,
    lastAcceptedActivityAt,
    lastDetectedProject: projectLabel,
    state: 'tracking',
    statusHeadline: `Tracking ${projectLabel}`,
    nextAction: isOutdated
      ? `Version ${latestVersion} is available — view update steps when convenient.`
      : 'Connected and receiving activity.',
    nextActionRoute: isOutdated ? '/app/setup' : null,
    nextActionFragment: isOutdated ? GUIDE_FRAGMENTS[target] : null,
    queueNote,
  };
}
