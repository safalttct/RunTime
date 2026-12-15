import { isTrustedSupabaseUrl, type ActivityEvent, type MeetingProvider } from '@runtime/tracking-core';
import {
  ensureProjectByName,
  fetchProjects,
  fetchTodaySummary,
  isDeviceAuthError,
  pairComplete,
} from './lib/api';
import {
  PENDING_ENROLL_STATE_KEY,
  type BackgroundMessage,
  type BackgroundStateResponse,
  type ExternalEnrollMessage,
} from './lib/messages';
import { enqueueEvents, flushQueue, getQueueDepth, getSyncState, reportSignedOutQueue, scheduleFlush } from './lib/queue';
import {
  clearDeviceSession,
  clearExpiredDeviceSession,
  deviceSessionTimestamps,
  pauseDeviceSession,
  patchStorage,
  readStorage,
  updateSessions,
  type CallSessionState,
} from './lib/storage';
import { randomId } from './lib/uuid';
import {
  browsingStatus,
  finalizeActiveVisit,
  observeBrowsing,
  pageOrigin,
  recoverInterruptedVisit,
  traceBrowsing,
} from './lib/browsing-tracker';
import { resolveCachedTodaySummary, type CachedTodaySummary } from './lib/today-format';
import { domainIsIgnored, eligibleDomainFromUrl, normalizeDomain } from './lib/url-sanitizer';

const CHECKPOINT_MS = 90_000;

function extensionVersion(): string {
  return chrome.runtime.getManifest().version;
}

function meetCodeFromUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const code = parts.find((p) => /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(p));
    return code?.toLowerCase();
  } catch {
    return undefined;
  }
}

function buildMeetEvent(
  type: ActivityEvent['type'],
  sessionId: string,
  projectId?: string,
  provider: MeetingProvider = 'google_meet',
): ActivityEvent {
  const event: ActivityEvent = {
    id: randomId(),
    occurredAt: new Date().toISOString(),
    source: 'meet',
    type,
    sessionId,
    provider,
  };
  if (projectId) {
    event.projectId = projectId;
  }
  return event;
}

/**
 * Sessions are keyed by Meet call key (join path / tab) for multi-tab primary
 * ownership. `session.sessionId` is an opaque RunTime UUID used in activity events
 * so reports never store Google Meet join codes.
 */
function findSessionEntry(
  sessions: Record<string, CallSessionState>,
  callKeyOrSessionId: string | undefined,
  ownerTabId?: number,
): { callKey: string; session: CallSessionState } | undefined {
  if (callKeyOrSessionId && sessions[callKeyOrSessionId]) {
    return { callKey: callKeyOrSessionId, session: sessions[callKeyOrSessionId] };
  }
  if (callKeyOrSessionId) {
    const byOpaque = Object.entries(sessions).find(
      ([, session]) => session.sessionId === callKeyOrSessionId,
    );
    if (byOpaque) {
      return { callKey: byOpaque[0], session: byOpaque[1] };
    }
  }
  if (ownerTabId) {
    const byTab = Object.entries(sessions).find(([, session]) => session.ownerTabId === ownerTabId);
    if (byTab) {
      return { callKey: byTab[0], session: byTab[1] };
    }
  }
  return undefined;
}

async function claimPrimaryTab(
  callKey: string,
  tabId: number,
  provider: MeetingProvider = 'google_meet',
  frameId?: number,
): Promise<{ primary: boolean; session?: CallSessionState; created: boolean; callKey: string }> {
  return updateSessions<{
    primary: boolean;
    session?: CallSessionState;
    created: boolean;
    callKey: string;
  }>((sessions) => {
    const existing = sessions[callKey];
    if (existing && existing.ownerTabId !== tabId) {
      return {
        sessions,
        result: { primary: false, session: existing, created: false, callKey },
      };
    }
    if (existing) {
      const updated: CallSessionState = { ...existing, ownerFrameId: frameId ?? existing.ownerFrameId, provider: existing.provider ?? provider };
      sessions[callKey] = updated;
      return {
        sessions,
        result: { primary: true, session: updated, created: false, callKey },
      };
    }
    const now = new Date().toISOString();
    const createdSession: CallSessionState = {
      sessionId: randomId(),
      ownerTabId: tabId,
      ownerFrameId: frameId,
      joinedAt: now,
      lastCheckpointAt: now,
      pickerShown: false,
      elapsedSeconds: 0,
      provider,
    };
    sessions[callKey] = createdSession;
    return {
      sessions,
      result: { primary: true, session: createdSession, created: true, callKey },
    };
  });
}

function isMeetUrl(url: string | undefined): boolean {
  return Boolean(url && /^https:\/\/meet\.google\.com\//i.test(url));
}

function isZoomUrl(url: string | undefined): boolean {
  return Boolean(url && /^https:\/\/([a-z0-9-]+\.)?zoom\.us\//i.test(url));
}

function isTeamsUrl(url: string | undefined): boolean {
  return Boolean(
    url &&
      /^https:\/\/([a-z0-9-]+\.)?(teams\.microsoft\.com|teams\.live\.com|teams\.microsoft\.us|gov\.teams\.microsoft\.us)\//i.test(url),
  );
}

function isMeetingUrl(url: string | undefined): boolean {
  return isMeetUrl(url) || isZoomUrl(url) || isTeamsUrl(url);
}

function providerForUrl(url: string | undefined): MeetingProvider {
  if (isZoomUrl(url)) return 'zoom';
  if (isTeamsUrl(url)) return 'microsoft_teams';
  return 'google_meet';
}

async function resolveMeetTabId(preferredTabId?: number): Promise<number | undefined> {
  if (preferredTabId) {
    return preferredTabId;
  }
  try {
    const tabs = await chrome.tabs.query({
      url: [
        'https://meet.google.com/*',
        'https://*.zoom.us/*',
        'https://teams.microsoft.com/*',
        'https://*.teams.microsoft.com/*',
        'https://teams.live.com/*',
        'https://*.teams.live.com/*',
        'https://teams.microsoft.us/*',
        'https://gov.teams.microsoft.us/*',
      ],
    });
    const active = tabs.find((tab) => tab.active && typeof tab.id === 'number');
    if (active?.id) {
      return active.id;
    }
    return tabs.find((tab) => typeof tab.id === 'number')?.id;
  } catch {
    return undefined;
  }
}

function usableTabUrl(tab?: chrome.tabs.Tab): string | undefined {
  const url = tab?.pendingUrl || tab?.url;
  if (!url || url.startsWith('chrome-extension://')) return undefined;
  return url;
}

function isTrackableWebUrl(url: string | undefined): boolean {
  return Boolean(url && eligibleDomainFromUrl(url, false));
}

async function focusedBrowserTab(hint?: { tabUrl?: string; focusedTabId?: number }): Promise<chrome.tabs.Tab | undefined> {
  const candidates: chrome.tabs.Tab[] = [];
  if (hint?.tabUrl && !hint.tabUrl.startsWith('chrome-extension://')) {
    candidates.push({ id: hint.focusedTabId, url: hint.tabUrl, active: true } as chrome.tabs.Tab);
  }
  try {
    if (typeof hint?.focusedTabId === 'number') {
      const hinted = await chrome.tabs.get(hint.focusedTabId);
      const hintedUrl = usableTabUrl(hinted);
      if (hinted && hintedUrl) candidates.push({ ...hinted, url: hintedUrl });
    }
  } catch {
    // The hinted tab may have closed.
  }
  try {
    const focused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const normal = await chrome.tabs.query({ active: true, windowType: 'normal' });
    candidates.push(...focused, ...normal);
  } catch {
    // Tab URLs are hidden until browsing permission is granted.
  }
  const withUrl: chrome.tabs.Tab[] = [];
  for (const tab of candidates) {
    const url = usableTabUrl(tab);
    if (!url) continue;
    withUrl.push({ ...tab, url });
  }
  return withUrl.find((tab) => isTrackableWebUrl(tab.url)) ?? withUrl[0];
}

async function captureBrowsing(preferredTabId?: number, reason = 'unspecified'): Promise<void> {
  const storage = await readStorage();
  if (!storage.browsingTrackingEnabled || storage.browsingPaused) {
    if (storage.activeBrowsingVisit) await finalizeActiveVisit();
    return;
  }
  let permitted = false;
  try {
    permitted = await chrome.permissions.contains({ permissions: ['tabs'] });
  } catch {
    permitted = false;
  }
  if (!permitted) return;

  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await focusedBrowserTab(
      typeof preferredTabId === 'number' ? { focusedTabId: preferredTabId } : undefined,
    );
  } catch {
    tab = undefined;
  }
  if (!tab?.id || !tab.url || typeof tab.windowId !== 'number') {
    await finalizeActiveVisit();
    return;
  }
  let idle = false;
  try {
    idle = (await chrome.idle.queryState(60)) !== 'active';
  } catch {
    idle = false;
  }
  let windowFocused = false;
  try {
    windowFocused = (await chrome.windows.get(tab.windowId)).focused === true;
  } catch {
    windowFocused = false;
  }
  const origin = pageOrigin(tab?.url ?? '');
  traceBrowsing('D', 'capture', {
    reason,
    preferredTabId: preferredTabId ?? null,
    chosenTabId: tab?.id ?? null,
    chosenWindowId: tab?.windowId ?? null,
    host: origin.host,
    port: origin.port,
    path: origin.path,
    idle,
    focusedAssumed: true,
    windowFocused,
    mismatchedTab: typeof preferredTabId === 'number' && tab?.id !== preferredTabId,
  });
  if (!windowFocused) {
    const active = (await readStorage()).activeBrowsingVisit;
    await finalizeActiveVisit(active?.lastCheckpointAt);
    return;
  }
  const sessions = (await readStorage()).sessions ?? {};
  await observeBrowsing({
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: tab.title ?? '',
    incognito: Boolean(tab.incognito),
    focused: windowFocused,
    idle,
    inMeeting: Object.keys(sessions).length > 0 && isMeetingUrl(tab.url),
  });
}

async function rememberIgnoredDomain(domain: string, add: boolean): Promise<{ ok: boolean; error?: string }> {
  const host = normalizeDomain(domain);
  if (!host) {
    return { ok: false, error: 'Enter a hostname like example.com.' };
  }
  const storage = await readStorage();
  const current = storage.ignoredDomains ?? [];
  const next = add
    ? [...new Set([...current, host])]
    : current.filter((item) => normalizeDomain(item) !== host);
  await patchStorage({ ignoredDomains: next });
  await captureBrowsing();
  return { ok: true };
}
async function isActiveTabOnMeet(): Promise<boolean> {
  const tab = await focusedBrowserTab();
  return isMeetingUrl(tab?.url);
}

function pickActiveSession(
  sessions: Record<string, CallSessionState>,
  tabId?: number,
): CallSessionState | undefined {
  const values = Object.values(sessions);
  if (values.length === 0) {
    return undefined;
  }
  if (tabId) {
    const owned = values.find((session) => session.ownerTabId === tabId);
    if (owned) {
      return owned;
    }
  }
  // Popup has no tab id — show the newest live call so elapsed/project aren't stuck at defaults.
  return [...values].sort((a, b) => Date.parse(b.joinedAt) - Date.parse(a.joinedAt))[0];
}

function liveElapsedSeconds(session: CallSessionState): number {
  const joined = Date.parse(session.joinedAt);
  if (!Number.isFinite(joined)) {
    return session.elapsedSeconds;
  }
  return Math.max(0, Math.floor((Date.now() - joined) / 1000));
}

async function getStateForTab(
  tabId?: number,
  opts?: { refreshProjects?: boolean; refreshToday?: boolean; tabUrl?: string; focusedTabId?: number },
): Promise<BackgroundStateResponse> {
  let { storage, expired } = await clearExpiredDeviceSession();
  if (opts?.refreshProjects && storage.deviceToken && storage.supabaseUrl && !expired) {
    await refreshProjectsCache();
    ({ storage, expired } = await clearExpiredDeviceSession());
  }
  if (opts?.refreshToday && storage.deviceToken && storage.supabaseUrl && !expired) {
    await refreshTodaySummaryCache();
    ({ storage, expired } = await clearExpiredDeviceSession());
  }
  const sync = await getSyncState();
  const projects = storage.projects ?? [];
  const sessions = storage.sessions ?? {};
  const onMeetTab = await isActiveTabOnMeet();
  // Only expose live call state when the user is actually on a Meet tab.
  const resolvedTabId = onMeetTab ? await resolveMeetTabId(tabId) : undefined;
  const active = onMeetTab ? pickActiveSession(sessions, resolvedTabId) : undefined;

  let activeSessionId: string | undefined;
  let elapsedSeconds = 0;
  let projectLabel = 'Unassigned';

  if (active) {
    activeSessionId = active.sessionId;
    elapsedSeconds = liveElapsedSeconds(active);
    if (active.projectId) {
      projectLabel = projects.find((p) => p.id === active.projectId)?.name ?? active.projectId;
    }
  }

  if (storage.browsingTrackingEnabled && !storage.browsingPaused && !expired) {
    await captureBrowsing(opts?.focusedTabId, 'popup-open');
    storage = await readStorage();
  }

  const browsing = await browsingStatus();
  const todaySummary = resolveCachedTodaySummary(storage.todaySummary, sync.state === 'error');
  let currentDomain: string | undefined;
  let currentSiteReason: 'internal' | 'incognito' | 'permission' | undefined;
  let meetingProvider: 'google_meet' | 'zoom' | 'microsoft_teams' | undefined;
  const tab = await focusedBrowserTab({ tabUrl: opts?.tabUrl, focusedTabId: opts?.focusedTabId });
  if (!tab?.url) currentSiteReason = 'permission';
  else if (tab.incognito) currentSiteReason = 'incognito';
  else {
    currentDomain = eligibleDomainFromUrl(tab.url, false) ?? undefined;
    if (!currentDomain) currentSiteReason = 'internal';
    if (isTeamsUrl(tab.url)) meetingProvider = 'microsoft_teams';
    else if (isZoomUrl(tab.url)) meetingProvider = 'zoom';
    else if (isMeetUrl(tab.url)) meetingProvider = 'google_meet';
  }
  const ignoredDomains = storage.ignoredDomains ?? [];

  return {
    paired: Boolean(storage.deviceToken),
    sessionExpired: expired || undefined,
    onMeetTab,
    onMeetingTab: onMeetTab,
    supabaseUrl: storage.supabaseUrl,
    sessionExpiresAt: storage.sessionExpiresAt,
    projects,
    sessions: onMeetTab ? sessions : {},
    sync: { state: sync.state, depth: sync.depth, error: sync.error },
    activeSessionId,
    elapsedSeconds,
    projectLabel,
    version: extensionVersion(),
    browsing: {
      enabled: storage.browsingTrackingEnabled === true,
      paused: storage.browsingPaused === true,
      status: browsing.status,
      todaySeconds: browsing.todaySeconds,
      currentDomain: currentDomain ?? browsing.currentDomain,
      currentSiteEligible: Boolean(currentDomain),
      currentSiteIgnored: Boolean(currentDomain && domainIsIgnored(currentDomain, ignoredDomains)),
      currentSiteReason,
      ignoredDomains,
    },
    todaySummary,
    zoomHandoffNotice: storage.zoomHandoffNotice === true,
    teamsHandoffNotice: storage.teamsHandoffNotice === true,
    meetingProvider,
  };
}

async function handleMeetState(
  tabId: number,
  sessionId: string,
  inCall: boolean,
  tabUrl?: string,
  provider: MeetingProvider = 'google_meet',
  frameId?: number,
): Promise<{ primary: boolean; showPicker: boolean; sessionId: string }> {
  // Call key coordinates tabs for the same Meet; never used as the reported Meet ID.
  const callKey =
    sessionId || meetCodeFromUrl(tabUrl ?? '') || `meet-${tabId}-${Date.now()}`;

  if (!inCall) {
    const left = await updateSessions((sessions) => {
      const existing = sessions[callKey];
      if (!existing || existing.ownerTabId !== tabId) {
        return { sessions, result: null as CallSessionState | null };
      }
      if (
        existing.ownerFrameId !== undefined &&
        frameId !== undefined &&
        existing.ownerFrameId !== frameId
      ) {
        return { sessions, result: null as CallSessionState | null };
      }
      const copy = { ...existing };
      delete sessions[callKey];
      return { sessions, result: copy };
    });
    if (left) {
      await enqueueEvents([
        buildMeetEvent('meet_leave', left.sessionId, left.projectId, left.provider ?? 'google_meet'),
      ]);
      scheduleFlush(0);
    }
    return { primary: false, showPicker: false, sessionId: callKey };
  }

  const claim = await claimPrimaryTab(callKey, tabId, provider, frameId);
  if (!claim.primary || !claim.session) {
    return { primary: false, showPicker: false, sessionId: callKey };
  }

  if (claim.created && !claim.session.manual) {
    await enqueueEvents([
      buildMeetEvent('meet_join', claim.session.sessionId, claim.session.projectId, claim.session.provider ?? provider),
    ]);
    scheduleFlush(0);
  }

  const showPicker = await updateSessions((sessions) => {
    const current = sessions[callKey] ?? { ...claim.session! };
    const shouldShow = !current.pickerShown;
    sessions[callKey] = {
      ...current,
      ownerTabId: tabId,
      ownerFrameId: frameId ?? current.ownerFrameId,
      pickerShown: true,
    };
    return { sessions, result: shouldShow };
  });

  return { primary: true, showPicker, sessionId: callKey };
}

async function emitCheckpoint(callKey: string): Promise<void> {
  const projectId = await updateSessions((sessions) => {
    const session = sessions[callKey];
    if (!session) {
      return { sessions, result: undefined as string | undefined };
    }
    const occurredAt = new Date().toISOString();
    sessions[callKey] = {
      ...session,
      lastCheckpointAt: occurredAt,
    };
    return { sessions, result: session.projectId };
  });

  const storage = await readStorage();
  const session = storage.sessions?.[callKey];
  if (!session) {
    return;
  }
  const checkpoint = buildMeetEvent(
    'meet_checkpoint',
    session.sessionId,
    projectId,
    session.provider ?? 'google_meet',
  );
  // Keep checkpoint timestamp aligned with what we persisted.
  checkpoint.occurredAt = session.lastCheckpointAt;
  await enqueueEvents([checkpoint]);
  scheduleFlush(0);
}

chrome.runtime.onStartup.addListener(() => {
  void recoverInterruptedVisit();
});

chrome.runtime.onInstalled.addListener((details) => {
  // Fresh install / reinstall after uninstall — never keep a leftover device session.
  if (details.reason === 'install') {
    void clearDeviceSession();
  }
  scheduleFlush(2_000);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'runtime-flush') {
    void flushQueue();
    void captureBrowsing(undefined, 'heartbeat');
  }
  if (alarm.name === 'runtime-checkpoints') {
    void runCheckpoints();
  }
  if (alarm.name === 'runtime-projects') {
    void refreshProjectsCache();
  }
});

chrome.alarms.create('runtime-flush', { periodInMinutes: 1 });
chrome.alarms.create('runtime-checkpoints', { periodInMinutes: 1.5 });
chrome.alarms.create('runtime-projects', { periodInMinutes: 15 });

async function refreshTodaySummaryCache(): Promise<void> {
  const { storage, expired } = await clearExpiredDeviceSession();
  if (expired || !storage.deviceToken || !storage.supabaseUrl) {
    return;
  }
  try {
    const summary = await fetchTodaySummary(storage.supabaseUrl, storage.deviceToken);
    if (!summary) {
      return;
    }
    const cached: CachedTodaySummary = {
      ownerUserId: summary.ownerUserId,
      date: summary.date,
      timeZone: summary.timeZone,
      meetingSeconds: summary.meetingSeconds,
      syncedAt: new Date().toISOString(),
    };
    await patchStorage({ todaySummary: cached });
  } catch (err) {
    if (isDeviceAuthError(err)) {
      await pauseDeviceSession();
    }
  }
}

async function refreshProjectsCache(): Promise<void> {
  const { storage, expired } = await clearExpiredDeviceSession();
  if (expired || !storage.deviceToken || !storage.supabaseUrl) {
    return;
  }
  try {
    // Always replace — otherwise deleted projects (e.g. Alpha/Beta) linger in storage.local.
    const projects = await fetchProjects(storage.supabaseUrl, storage.deviceToken);
    await patchStorage({ projects });
  } catch (err) {
    if (isDeviceAuthError(err)) {
      await pauseDeviceSession();
      return;
    }
    // Keep cached list if refresh fails for other reasons.
  }
}

async function runCheckpoints(): Promise<void> {
  const { storage, expired } = await clearExpiredDeviceSession();
  if (expired || !storage.deviceToken) {
    return;
  }
  const sessions = storage.sessions ?? {};
  const now = Date.now();
  for (const [callKey, session] of Object.entries(sessions)) {
    const last = new Date(session.lastCheckpointAt).getTime();
    if (now - last >= CHECKPOINT_MS - 5_000) {
      await emitCheckpoint(callKey);
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const removed = await updateSessions((sessions) => {
      const leaving: CallSessionState[] = [];
      for (const [id, session] of Object.entries(sessions)) {
        if (session.ownerTabId === tabId) {
          leaving.push(session);
          delete sessions[id];
        }
      }
      return { sessions, result: leaving };
    });
    if (removed.length > 0) {
      await enqueueEvents(
        removed.map((session) =>
          buildMeetEvent('meet_leave', session.sessionId, session.projectId, session.provider ?? 'google_meet'),
        ),
      );
      scheduleFlush(0);
    }
  })();
});

chrome.tabs.onActivated.addListener((info) => {
  void captureBrowsing(info.tabId, 'tab-activated');
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!tab.active) return;
  if (change.url || change.title || change.status === 'complete') {
    void captureBrowsing(tabId, change.url ? 'url-updated' : change.title ? 'title-updated' : 'load-complete');
  }
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    traceBrowsing('A', 'focus-none-ignored', { windowId });
    traceBrowsing('A', 'focus-none-stop', { windowId, runId: 'post-fix' });
    void finalizeActiveVisit(new Date().toISOString());
    return;
  }
  void captureBrowsing(undefined, 'window-focused');
});
try {
  chrome.idle.onStateChanged.addListener((state) => {
    void captureBrowsing(undefined, `idle-${state}`);
  });
} catch {
  // Idle permission is optional until browsing is enabled.
}

chrome.runtime.onMessage.addListener((message: BackgroundMessage, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  void (async () => {
    switch (message.type) {
      case 'GET_STATE': {
        sendResponse(
          await getStateForTab(tabId, {
            refreshProjects: Boolean(message.refreshProjects),
            refreshToday: Boolean(message.refreshToday),
            tabUrl: message.tabUrl,
            focusedTabId: message.focusedTabId,
          }),
        );
        break;
      }
      case 'PAIR': {
        const result = await pairComplete(message.supabaseUrl, message.code, message.label);
        const projects = await fetchProjects(message.supabaseUrl, result.deviceToken);
        await patchStorage({
          supabaseUrl: message.supabaseUrl,
          deviceToken: result.deviceToken,
          projects,
          ...deviceSessionTimestamps(Date.now()),
          syncError: undefined,
        });
        scheduleFlush(0);
        sendResponse({ ok: true });
        break;
      }
      case 'DISCONNECT': {
        await reportSignedOutQueue();
        await clearDeviceSession();
        sendResponse({ ok: true });
        break;
      }
      case 'MEET_STATE': {
        if (!tabId) {
          sendResponse({ primary: false, showPicker: false });
          break;
        }
        const tabUrl = sender.tab?.url;
        const result = await handleMeetState(
          tabId,
          message.sessionId,
          message.inCall,
          tabUrl,
          message.provider ?? providerForUrl(tabUrl),
          typeof sender.frameId === 'number' ? sender.frameId : undefined,
        );
        sendResponse(result);
        break;
      }
      case 'SET_CALL_PROJECT': {
        const ownerTabId = await resolveMeetTabId(tabId);
        const assigned = await updateSessions((sessions) => {
          const found =
            findSessionEntry(sessions, message.sessionId, ownerTabId) ??
            (() => {
              const active = pickActiveSession(sessions, ownerTabId);
              if (!active) {
                return undefined;
              }
              const entry = Object.entries(sessions).find(([, s]) => s === active);
              return entry ? { callKey: entry[0], session: active } : undefined;
            })();
          if (!found) {
            return { sessions, result: null as { callKey: string; session: CallSessionState } | null };
          }
          const next: CallSessionState = {
            ...found.session,
            projectId: message.projectId || undefined,
          };
          sessions[found.callKey] = next;
          return { sessions, result: { callKey: found.callKey, session: next } };
        });
        if (!assigned) {
          sendResponse({ ok: false, error: 'No active meeting session.' });
          break;
        }
        if (assigned.session.projectId) {
          await emitCheckpoint(assigned.callKey);
        }
        sendResponse({
          ok: true,
          sessionId: assigned.callKey,
          projectId: assigned.session.projectId ?? null,
        });
        break;
      }
      case 'CREATE_PROJECT': {
        const { storage, expired } = await clearExpiredDeviceSession();
        if (expired || !storage.deviceToken || !storage.supabaseUrl) {
          sendResponse({ ok: false, error: 'Sign in to Runtime first.' });
          break;
        }
        const name = message.name.trim();
        if (!name) {
          sendResponse({ ok: false, error: 'Enter a project name.' });
          break;
        }
        let created;
        try {
          created = await ensureProjectByName(storage.supabaseUrl, storage.deviceToken, name);
        } catch (err) {
          if (isDeviceAuthError(err)) {
            await pauseDeviceSession();
            sendResponse({ ok: false, error: 'Session expired. Sign in again.' });
            break;
          }
          created = undefined;
        }
        if (!created) {
          sendResponse({ ok: false, error: 'Could not create project.' });
          break;
        }
        const projects = storage.projects ?? [];
        const without = projects.filter(
          (p) => p.id !== created.id && p.name.localeCompare(created.name, undefined, { sensitivity: 'base' }) !== 0,
        );
        await patchStorage({ projects: [...without, created] });

        const ownerTabId = await resolveMeetTabId(tabId);
        const assigned = await updateSessions((sessions) => {
          const found =
            findSessionEntry(sessions, message.sessionId, ownerTabId) ??
            (() => {
              const active = pickActiveSession(sessions, ownerTabId);
              if (!active) {
                return undefined;
              }
              const entry = Object.entries(sessions).find(([, s]) => s === active);
              return entry ? { callKey: entry[0], session: active } : undefined;
            })();
          if (!found) {
            return { sessions, result: null as { callKey: string; session: CallSessionState } | null };
          }
          const next: CallSessionState = {
            ...found.session,
            projectId: created.id,
          };
          sessions[found.callKey] = next;
          return { sessions, result: { callKey: found.callKey, session: next } };
        });
        if (assigned?.session.projectId) {
          await emitCheckpoint(assigned.callKey);
        }
        sendResponse({
          ok: true,
          project: created,
          sessionId: assigned?.callKey ?? message.sessionId,
          projectId: created.id,
        });
        break;
      }
      case 'PICKER_DISMISSED': {
        await updateSessions((sessions) => {
          const found = findSessionEntry(sessions, message.sessionId);
          if (found) {
            sessions[found.callKey] = { ...found.session, pickerShown: true };
          }
          return { sessions, result: true };
        });
        sendResponse({ ok: true });
        break;
      }
      case 'MANUAL_START': {
        const ownerTabId = await resolveMeetTabId(tabId);
        if (!ownerTabId) {
          sendResponse({ ok: false, error: 'Open a Google Meet tab first.' });
          break;
        }
        const callKey = message.sessionId ?? `manual-${ownerTabId}-${Date.now()}`;
        const opaqueId = randomId();
        const now = new Date().toISOString();
        await updateSessions((sessions) => {
          sessions[callKey] = {
            sessionId: opaqueId,
            ownerTabId,
            joinedAt: now,
            lastCheckpointAt: now,
            pickerShown: true,
            manual: true,
            elapsedSeconds: 0,
          };
          return { sessions, result: true };
        });
        await enqueueEvents([buildMeetEvent('meet_join', opaqueId, undefined, providerForUrl(undefined))]);
        scheduleFlush(0);
        sendResponse({ ok: true, sessionId: callKey });
        break;
      }
      case 'MANUAL_STOP': {
        const ownerTabId = await resolveMeetTabId(tabId);
        const stopped = await updateSessions((sessions) => {
          const found = message.sessionId
            ? findSessionEntry(sessions, message.sessionId, ownerTabId)
            : (() => {
                const active = pickActiveSession(sessions, ownerTabId);
                if (!active) {
                  return undefined;
                }
                const entry = Object.entries(sessions).find(([, s]) => s === active);
                return entry ? { callKey: entry[0], session: active } : undefined;
              })();
          if (!found) {
            return { sessions, result: null as CallSessionState | null };
          }
          delete sessions[found.callKey];
          return { sessions, result: found.session };
        });
        if (stopped) {
          await enqueueEvents([
            buildMeetEvent('meet_leave', stopped.sessionId, stopped.projectId, stopped.provider ?? 'google_meet'),
          ]);
          scheduleFlush(0);
        }
        sendResponse({ ok: true });
        break;
      }
      case 'FLUSH': {
        await flushQueue();
        sendResponse({ depth: await getQueueDepth() });
        break;
      }
      case 'ZOOM_HANDOFF': {
        await patchStorage({ zoomHandoffNotice: true });
        sendResponse({ ok: true });
        break;
      }
      case 'TEAMS_HANDOFF': {
        await patchStorage({ teamsHandoffNotice: true });
        sendResponse({ ok: true });
        break;
      }
      case 'ENABLE_BROWSING': {
        let granted = false;
        try {
          granted = await chrome.permissions.contains({ permissions: ['tabs', 'idle'] });
        } catch {
          granted = false;
        }
        if (!granted) {
          sendResponse({ ok: false, error: 'Allow tab access to track browsing.' });
          break;
        }
        await patchStorage({ browsingTrackingEnabled: true, browsingPaused: false });
        await captureBrowsing();
        scheduleFlush(0);
        sendResponse({ ok: true });
        break;
      }
      case 'DISABLE_BROWSING': {
        await finalizeActiveVisit();
        await patchStorage({ browsingTrackingEnabled: false, browsingPaused: false });
        scheduleFlush(0);
        sendResponse({ ok: true });
        break;
      }
      case 'PAUSE_BROWSING': {
        await finalizeActiveVisit();
        await patchStorage({ browsingPaused: true });
        scheduleFlush(0);
        sendResponse({ ok: true });
        break;
      }
      case 'RESUME_BROWSING': {
        await patchStorage({ browsingPaused: false, browsingTrackingEnabled: true });
        await captureBrowsing();
        sendResponse({ ok: true });
        break;
      }
      case 'IGNORE_SITE':
      case 'ADD_IGNORED_DOMAIN': {
        const domain = 'domain' in message ? message.domain : undefined;
        sendResponse(await rememberIgnoredDomain(domain ?? '', true));
        break;
      }
      case 'RESUME_SITE':
      case 'REMOVE_IGNORED_DOMAIN': {
        const domain = 'domain' in message ? message.domain : undefined;
        sendResponse(await rememberIgnoredDomain(domain ?? '', false));
        break;
      }
      case 'OPEN_PICKER': {
        const storage = await readStorage();
        const sessions = storage.sessions ?? {};
        const ownerTabId = await resolveMeetTabId(tabId);
        const found = message.sessionId
          ? findSessionEntry(sessions, message.sessionId, ownerTabId)
          : (() => {
              const active = pickActiveSession(sessions, ownerTabId);
              if (!active) return undefined;
              const entry = Object.entries(sessions).find(([, s]) => s === active);
              return entry ? { callKey: entry[0], session: active } : undefined;
            })();
        if (!found) {
          sendResponse({ ok: false, error: 'No active meeting session.' });
          break;
        }
        const payload = { type: 'OPEN_PROJECT_PICKER', sessionId: found.callKey };
        let opened = false;
        try {
          const options = found.session.ownerFrameId !== undefined ? { frameId: found.session.ownerFrameId } : {};
          const res = (await chrome.tabs.sendMessage(found.session.ownerTabId, payload, options)) as { ok?: boolean } | undefined;
          opened = Boolean(res?.ok);
        } catch {
          opened = false;
        }
        sendResponse(opened ? { ok: true } : { ok: false, error: 'Reload the meeting tab and try again.' });
        break;
      }
      default:
        sendResponse({ ok: false });
    }
  })();

  return true;
});

chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  const enroll = message as ExternalEnrollMessage;
  if (!enroll || enroll.type !== 'RUNTIME_ENROLL') {
    sendResponse({ ok: false, error: 'Unknown message.' });
    return false;
  }
  if (!enroll.supabaseUrl || !enroll.deviceToken) {
    sendResponse({ ok: false, error: 'Missing enroll payload.' });
    return false;
  }
  if (!isTrustedSupabaseUrl(enroll.supabaseUrl)) {
    sendResponse({ ok: false, error: 'Refused: untrusted Supabase host.' });
    return false;
  }

  void (async () => {
    try {
      // Single-use: accept only the sign-in this extension started, and consume it.
      const { [PENDING_ENROLL_STATE_KEY]: pending } = await chrome.storage.local.get(PENDING_ENROLL_STATE_KEY);
      if (!pending || !enroll.state || enroll.state !== pending) {
        sendResponse({
          ok: false,
          error: 'Sign-in was not started from this browser. Click Sign in on the Meet popup again.',
        });
        return;
      }
      await chrome.storage.local.remove(PENDING_ENROLL_STATE_KEY);

      let projects = enroll.projects ?? [];
      try {
        projects = await fetchProjects(enroll.supabaseUrl, enroll.deviceToken);
      } catch {
        // Fall back to the portal-provided list if the projects API is briefly unavailable.
      }
      await patchStorage({
        supabaseUrl: enroll.supabaseUrl,
        deviceToken: enroll.deviceToken,
        projects,
        ...deviceSessionTimestamps(Date.now()),
        syncError: undefined,
      });
      scheduleFlush(0);
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Enroll failed.',
      });
    }
  })();

  return true;
});
