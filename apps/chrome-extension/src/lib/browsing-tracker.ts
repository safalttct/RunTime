import type { BrowsingVisitPayload } from '@runtime/tracking-core';
import { patchStorage, readStorage, type ActiveBrowsingVisit } from './storage';
import { domainIsIgnored, eligibleDomainFromUrl, sanitizeBrowsingPage } from './url-sanitizer';
import { randomId } from './uuid';

const CHECKPOINT_MS = 30_000;

export function traceBrowsing(hypothesisId: string, message: string, data: Record<string, unknown>): void {
  const entry = {
    sessionId: '1e1c84',
    hypothesisId,
    location: 'browsing-tracker.ts',
    message,
    data,
    timestamp: Date.now(),
  };
  // #region agent log
  fetch('http://127.0.0.1:7651/ingest/56f2d1fe-1310-4cec-86b3-4b5eea7e82ec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '1e1c84' },
    body: JSON.stringify(entry),
  }).catch(() => {});
  // #endregion
  void chrome.storage.local.get('browsingTrace').then((stored) => {
    const list = Array.isArray(stored.browsingTrace) ? stored.browsingTrace : [];
    list.push(entry);
    void chrome.storage.local.set({ browsingTrace: list.slice(-40) });
  });
}

export function pageOrigin(rawUrl: string): { host: string; port: string; path: string } {
  try {
    const url = new URL(rawUrl);
    return {
      host: url.hostname,
      port: url.port || (url.protocol === 'https:' ? '443' : '80'),
      path: url.pathname,
    };
  } catch {
    return { host: '', port: '', path: '' };
  }
}

export type BrowsingStatus = 'off' | 'tracking' | 'paused' | 'ignored' | 'in-meeting' | 'idle';

export interface BrowsingSnapshot {
  tabId: number;
  windowId: number;
  url: string;
  title: string;
  incognito: boolean;
  focused: boolean;
  idle: boolean;
  inMeeting: boolean;
}

function kolkataDate(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

async function enqueueVisit(visit: BrowsingVisitPayload): Promise<void> {
  const storage = await readStorage();
  const queue = [...(storage.browsingQueue ?? [])];
  const index = queue.findIndex((row) => row.id === visit.id);
  if (index >= 0) {
    const previous = queue[index];
    queue[index] = {
      ...visit,
      startedAt: previous.startedAt < visit.startedAt ? previous.startedAt : visit.startedAt,
      endedAt: previous.endedAt > visit.endedAt ? previous.endedAt : visit.endedAt,
      ended: previous.ended || visit.ended,
      pageTitle: visit.pageTitle || previous.pageTitle,
    };
  } else {
    queue.push(visit);
  }
  await patchStorage({ browsingQueue: queue });
}

function visitPayload(active: ActiveBrowsingVisit, endedAt: string, ended: boolean): BrowsingVisitPayload {
  return {
    id: active.visitId,
    startedAt: active.startedAt,
    endedAt,
    domain: active.domain,
    sanitizedUrl: active.sanitizedUrl,
    pageTitle: active.pageTitle,
    ended,
  };
}

function secondsOnKolkataDate(startMs: number, endMs: number, date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  const startOfDay = Date.UTC(year, month - 1, day) - (5 * 60 + 30) * 60 * 1000;
  const from = Math.max(startMs, startOfDay);
  const to = Math.min(endMs, startOfDay + 24 * 60 * 60 * 1000);
  if (to <= from) return 0;
  return Math.floor((to - from) / 1000);
}

async function addTodaySeconds(startedAt: string, endedAt: string): Promise<void> {
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return;
  }
  const date = kolkataDate(end);
  const seconds = secondsOnKolkataDate(start, end, date);
  if (seconds <= 0) return;
  const storage = await readStorage();
  const previous = storage.browsingTodayDate === date ? storage.browsingTodaySeconds ?? 0 : 0;
  await patchStorage({
    browsingTodayDate: date,
    browsingTodaySeconds: previous + seconds,
  });
}

let mutationChain: Promise<void> = Promise.resolve();

function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(fn, fn);
  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function finalizeActiveVisitInner(endedAt?: string): Promise<void> {
  const storage = await readStorage();
  const active = storage.activeBrowsingVisit;
  if (!active) {
    return;
  }
  const end = endedAt ?? active.lastCheckpointAt;
  await enqueueVisit(visitPayload(active, end, true));
  await addTodaySeconds(active.startedAt, end);
  await patchStorage({ activeBrowsingVisit: undefined });
}

export function finalizeActiveVisit(endedAt?: string): Promise<void> {
  return enqueueMutation(() => finalizeActiveVisitInner(endedAt));
}

export function checkpointActiveVisit(nowIso = new Date().toISOString()): Promise<void> {
  return enqueueMutation(() => checkpointActiveVisitInner(nowIso));
}

async function checkpointActiveVisitInner(nowIso = new Date().toISOString()): Promise<void> {
  const storage = await readStorage();
  const active = storage.activeBrowsingVisit;
  if (!active || storage.browsingPaused || !storage.browsingTrackingEnabled) {
    return;
  }
  const next = { ...active, lastCheckpointAt: nowIso };
  await patchStorage({ activeBrowsingVisit: next });
  await enqueueVisit(visitPayload(next, nowIso, false));
}

export function recoverInterruptedVisit(): Promise<void> {
  return enqueueMutation(() => recoverInterruptedVisitInner());
}

async function recoverInterruptedVisitInner(): Promise<void> {
  const storage = await readStorage();
  const active = storage.activeBrowsingVisit;
  if (!active) {
    return;
  }
  // Crash, sleep, or service-worker restart has no trustworthy end time.
  // Cap at the last observation or 30s checkpoint. Time after that is omitted.
  await finalizeActiveVisitInner(active.lastCheckpointAt);
}

export function observeBrowsing(snapshot: BrowsingSnapshot, nowIso = new Date().toISOString()): Promise<void> {
  return enqueueMutation(() => observeBrowsingInner(snapshot, nowIso));
}

async function observeBrowsingInner(snapshot: BrowsingSnapshot, nowIso = new Date().toISOString()): Promise<void> {
  const storage = await readStorage();
  if (!storage.browsingTrackingEnabled) {
    traceBrowsing('A', 'stop', { reason: 'disabled', visitId: storage.activeBrowsingVisit?.visitId ?? null });
    await finalizeActiveVisitInner(storage.activeBrowsingVisit?.lastCheckpointAt);
    return;
  }
  if (storage.browsingPaused || !snapshot.focused || snapshot.idle || snapshot.inMeeting || snapshot.incognito) {
    const reason = storage.browsingPaused
      ? 'paused'
      : !snapshot.focused
        ? 'unfocused'
        : snapshot.idle
          ? 'idle'
          : snapshot.inMeeting
            ? 'meeting'
            : 'incognito';
    traceBrowsing('A', 'stop', {
      reason,
      visitId: storage.activeBrowsingVisit?.visitId ?? null,
      tabId: snapshot.tabId,
      windowId: snapshot.windowId,
    });
    await finalizeActiveVisitInner(nowIso);
    return;
  }

  const sanitized = sanitizeBrowsingPage(snapshot.url, snapshot.title, {
    incognito: snapshot.incognito,
    ignoredDomains: storage.ignoredDomains ?? [],
  });
  const origin = pageOrigin(snapshot.url);
  if (!sanitized) {
    traceBrowsing('B', 'stop', { reason: 'ineligible-or-ignored', ...origin, tabId: snapshot.tabId, windowId: snapshot.windowId });
    await finalizeActiveVisitInner(nowIso);
    return;
  }

  const active = storage.activeBrowsingVisit;
  if (
    active &&
    active.tabId === snapshot.tabId &&
    active.windowId === snapshot.windowId &&
    active.sanitizedUrl === sanitized.sanitizedUrl
  ) {
    traceBrowsing('C', 'continue', {
      reason: 'same-page',
      visitId: active.visitId,
      tabId: snapshot.tabId,
      windowId: snapshot.windowId,
      host: origin.host,
      port: origin.port,
      path: origin.path,
      portInStoredUrl: /:\d+/.test(active.sanitizedUrl),
    });
    const next = {
      ...active,
      pageTitle: sanitized.pageTitle || active.pageTitle,
      lastCheckpointAt: nowIso,
    };
    await patchStorage({ activeBrowsingVisit: next });
    if (Date.parse(nowIso) - Date.parse(active.lastCheckpointAt) >= CHECKPOINT_MS) {
      await enqueueVisit(visitPayload(next, nowIso, false));
    }
    return;
  }

  if (active) {
    traceBrowsing('C', 'switch', {
      reason: 'page-changed',
      visitId: active.visitId,
      tabId: snapshot.tabId,
      windowId: snapshot.windowId,
      fromPath: pageOrigin(active.sanitizedUrl).path,
      fromPort: pageOrigin(active.sanitizedUrl).port,
      toPath: origin.path,
      toPort: origin.port,
      host: origin.host,
    });
    await finalizeActiveVisitInner(nowIso);
  }

  const started: ActiveBrowsingVisit = {
    visitId: randomId(),
    tabId: snapshot.tabId,
    windowId: snapshot.windowId,
    startedAt: nowIso,
    lastCheckpointAt: nowIso,
    domain: sanitized.domain,
    sanitizedUrl: sanitized.sanitizedUrl,
    pageTitle: sanitized.pageTitle,
  };
  await patchStorage({ activeBrowsingVisit: started });
  await enqueueVisit(visitPayload(started, nowIso, false));
  traceBrowsing('C', 'start', {
    reason: 'new-visit',
    visitId: started.visitId,
    tabId: snapshot.tabId,
    windowId: snapshot.windowId,
    host: origin.host,
    port: origin.port,
    path: origin.path,
  });
}

export async function browsingStatus(snapshot?: BrowsingSnapshot): Promise<{
  status: BrowsingStatus;
  todaySeconds: number;
  currentDomain?: string;
}> {
  const storage = await readStorage();
  const today = kolkataDate(Date.now());
  let todaySeconds = storage.browsingTodayDate === today ? storage.browsingTodaySeconds ?? 0 : 0;
  const active = storage.activeBrowsingVisit;
  if (active) {
    const start = Date.parse(active.startedAt);
    const openSeconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
    const checkpointAge = Math.max(0, Math.floor((Date.now() - Date.parse(active.lastCheckpointAt)) / 1000));
    todaySeconds += openSeconds;
    traceBrowsing('E', 'popup-total', {
      visitId: active.visitId,
      openSeconds,
      checkpointAge,
      storedTodaySeconds: storage.browsingTodaySeconds ?? 0,
      creditedTodaySeconds: todaySeconds,
    });
  }
  if (!storage.browsingTrackingEnabled) {
    return { status: 'off', todaySeconds };
  }
  if (storage.browsingPaused) {
    return { status: 'paused', todaySeconds };
  }
  if (snapshot?.inMeeting) {
    return { status: 'in-meeting', todaySeconds };
  }
  if (snapshot && !snapshot.focused) {
    return { status: 'idle', todaySeconds };
  }
  if (snapshot?.idle) {
    return { status: 'idle', todaySeconds };
  }
  const snapshotDomain = snapshot ? eligibleDomainFromUrl(snapshot.url, snapshot.incognito) : null;
  if (snapshotDomain && domainIsIgnored(snapshotDomain, storage.ignoredDomains ?? [])) {
    return { status: 'ignored', todaySeconds, currentDomain: snapshotDomain };
  }
  if (active) {
    return { status: 'tracking', todaySeconds, currentDomain: active.domain };
  }
  return { status: 'idle', todaySeconds, currentDomain: snapshotDomain ?? undefined };
}

export async function currentMeetingActive(): Promise<boolean> {
  const storage = await readStorage();
  return Object.keys(storage.sessions ?? {}).length > 0;
}
