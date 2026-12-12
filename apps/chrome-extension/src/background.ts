import { isTrustedSupabaseUrl, type ActivityEvent } from '@runtime/tracking-core';
import {
  ensureProjectByName,
  fetchProjects,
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
): ActivityEvent {
  const event: ActivityEvent = {
    id: randomId(),
    occurredAt: new Date().toISOString(),
    source: 'meet',
    type,
    sessionId,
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
      return {
        sessions,
        result: { primary: true, session: existing, created: false, callKey },
      };
    }
    const now = new Date().toISOString();
    const createdSession: CallSessionState = {
      sessionId: randomId(),
      ownerTabId: tabId,
      joinedAt: now,
      lastCheckpointAt: now,
      pickerShown: false,
      elapsedSeconds: 0,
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

async function resolveMeetTabId(preferredTabId?: number): Promise<number | undefined> {
  if (preferredTabId) {
    return preferredTabId;
  }
  try {
    const tabs = await chrome.tabs.query({ url: ['https://meet.google.com/*'] });
    const active = tabs.find((tab) => tab.active && typeof tab.id === 'number');
    if (active?.id) {
      return active.id;
    }
    return tabs.find((tab) => typeof tab.id === 'number')?.id;
  } catch {
    return undefined;
  }
}

/** True when the focused tab in the current window is a Google Meet page. */
async function isActiveTabOnMeet(): Promise<boolean> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return isMeetUrl(tab?.url);
  } catch {
    return false;
  }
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
  opts?: { refreshProjects?: boolean },
): Promise<BackgroundStateResponse> {
  let { storage, expired } = await clearExpiredDeviceSession();
  if (opts?.refreshProjects && storage.deviceToken && storage.supabaseUrl && !expired) {
    await refreshProjectsCache();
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

  return {
    paired: Boolean(storage.deviceToken),
    sessionExpired: expired || undefined,
    onMeetTab,
    supabaseUrl: storage.supabaseUrl,
    sessionExpiresAt: storage.sessionExpiresAt,
    projects,
    sessions: onMeetTab ? sessions : {},
    sync: { state: sync.state, depth: sync.depth, error: sync.error },
    activeSessionId,
    elapsedSeconds,
    projectLabel,
    version: extensionVersion(),
  };
}

async function handleMeetState(
  tabId: number,
  sessionId: string,
  inCall: boolean,
  tabUrl?: string,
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
      const copy = { ...existing };
      delete sessions[callKey];
      return { sessions, result: copy };
    });
    if (left) {
      await enqueueEvents([buildMeetEvent('meet_leave', left.sessionId, left.projectId)]);
      scheduleFlush(0);
    }
    return { primary: false, showPicker: false, sessionId: callKey };
  }

  const claim = await claimPrimaryTab(callKey, tabId);
  if (!claim.primary || !claim.session) {
    return { primary: false, showPicker: false, sessionId: callKey };
  }

  if (claim.created && !claim.session.manual) {
    await enqueueEvents([
      buildMeetEvent('meet_join', claim.session.sessionId, claim.session.projectId),
    ]);
    scheduleFlush(0);
  }

  const showPicker = await updateSessions((sessions) => {
    const current = sessions[callKey] ?? { ...claim.session! };
    const shouldShow = !current.pickerShown;
    sessions[callKey] = {
      ...current,
      ownerTabId: tabId,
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
  const checkpoint = buildMeetEvent('meet_checkpoint', session.sessionId, projectId);
  // Keep checkpoint timestamp aligned with what we persisted.
  checkpoint.occurredAt = session.lastCheckpointAt;
  await enqueueEvents([checkpoint]);
  scheduleFlush(0);
}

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
        removed.map((session) => buildMeetEvent('meet_leave', session.sessionId, session.projectId)),
      );
      scheduleFlush(0);
    }
  })();
});

chrome.runtime.onMessage.addListener((message: BackgroundMessage, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  void (async () => {
    switch (message.type) {
      case 'GET_STATE': {
        sendResponse(
          await getStateForTab(tabId, { refreshProjects: Boolean(message.refreshProjects) }),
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
          ...deviceSessionTimestamps(Date.now(), {
            sessionExpiresAt: result.sessionExpiresAt,
            sessionTtlHours: result.sessionTtlHours,
          }),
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
        const result = await handleMeetState(tabId, message.sessionId, message.inCall, tabUrl);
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
        await enqueueEvents([buildMeetEvent('meet_join', opaqueId)]);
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
            buildMeetEvent('meet_leave', stopped.sessionId, stopped.projectId),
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
        ...deviceSessionTimestamps(Date.now(), {
          sessionExpiresAt: enroll.sessionExpiresAt,
          sessionTtlHours: enroll.sessionTtlHours,
        }),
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
