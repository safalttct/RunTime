import type { BackgroundMessage, BackgroundStateResponse } from './lib/messages';
import { PENDING_ENROLL_STATE_KEY } from './lib/messages';

/** Hosted portal (latest). Override via chrome.storage.local portalUrl for local staging. */
const DEFAULT_PORTAL_URL = 'https://myruntime.vercel.app';

/** Keep the user's mid-call project choice visible even if a refresh races. */
let pendingProjectId: string | null | undefined;
let projectsSignature = '';

function send<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

async function portalBaseUrl(): Promise<string> {
  const { portalUrl } = await chrome.storage.local.get('portalUrl');
  const raw = typeof portalUrl === 'string' && portalUrl.trim() ? portalUrl.trim() : DEFAULT_PORTAL_URL;
  return raw.replace(/\/$/, '');
}

function ensureProjectOptions(
  select: HTMLSelectElement,
  projects: BackgroundStateResponse['projects'],
): void {
  const signature = projects.map((p) => `${p.id}:${p.name}`).join('|');
  if (signature === projectsSignature && select.options.length > 0) {
    return;
  }
  projectsSignature = signature;
  const selected = select.value;
  select.innerHTML = '';
  const unassigned = document.createElement('option');
  unassigned.value = '';
  unassigned.textContent = 'Unassigned';
  select.appendChild(unassigned);
  for (const project of projects) {
    const opt = document.createElement('option');
    opt.value = project.id;
    opt.textContent = project.name;
    select.appendChild(opt);
  }
  if (selected) {
    select.value = selected;
  }
}

async function refresh(): Promise<void> {
  let state: BackgroundStateResponse;
  try {
    state = await send<BackgroundStateResponse>({ type: 'GET_STATE' });
  } catch (e) {
    const err = document.getElementById('sign-in-error');
    if (err) {
      err.textContent = e instanceof Error ? e.message : 'Could not read extension state.';
    }
    return;
  }
  if (!state) {
    return;
  }

  const projectEl = document.getElementById('project')!;
  const elapsedEl = document.getElementById('elapsed')!;
  const syncEl = document.getElementById('sync')!;
  const signInBlock = document.getElementById('sign-in-block')!;
  const meetGateBlock = document.getElementById('meet-gate-block')!;
  const mainBlock = document.getElementById('main-block')!;

  const versionEl = document.getElementById('ext-version');
  if (versionEl) {
    versionEl.textContent = `v${state.version || chrome.runtime.getManifest().version}`;
  }

  if (!state.paired) {
    signInBlock.hidden = false;
    meetGateBlock.hidden = true;
    mainBlock.hidden = true;
    const err = document.getElementById('sign-in-error');
    if (err && state.sessionExpired) {
      err.textContent = 'Session expired. Sign in again to reconnect.';
    }
    return;
  }

  signInBlock.hidden = true;

  // Tracking controls are Meet-only validation.
  if (!state.onMeetTab) {
    meetGateBlock.hidden = false;
    mainBlock.hidden = true;
    return;
  }

  meetGateBlock.hidden = true;
  mainBlock.hidden = false;

  const activeSession = state.activeSessionId ? state.sessions[state.activeSessionId] : undefined;
  const storedProjectId = activeSession?.projectId ?? '';
  if (pendingProjectId !== undefined) {
    if ((pendingProjectId || '') === storedProjectId) {
      pendingProjectId = undefined;
    }
  }
  const effectiveProjectId =
    pendingProjectId !== undefined ? pendingProjectId || '' : storedProjectId;
  const projectLabel = effectiveProjectId
    ? (state.projects.find((p) => p.id === effectiveProjectId)?.name ?? effectiveProjectId)
    : 'Unassigned';

  projectEl.textContent = projectLabel;
  elapsedEl.textContent = formatElapsed(state.elapsedSeconds);
  const syncLabel =
    state.sync.state === 'error'
      ? `Error (${state.sync.depth} queued)`
      : state.sync.state === 'syncing'
        ? `Syncing (${state.sync.depth})`
        : state.sync.depth > 0
          ? `Queued: ${state.sync.depth}`
          : 'Synced';
  syncEl.textContent = syncLabel;
  if (state.sync.error) {
    syncEl.title = state.sync.error;
  }

  const meetEl = document.getElementById('meet-code');
  if (meetEl) {
    meetEl.textContent = state.activeSessionId ? `Meet: ${state.activeSessionId}` : 'Meet: —';
  }

  const urlInput = document.getElementById('supabase-url') as HTMLInputElement | null;
  if (urlInput && state.supabaseUrl && !urlInput.value) {
    urlInput.value = state.supabaseUrl;
  }

  const select = document.getElementById('project-select') as HTMLSelectElement;
  ensureProjectOptions(select, state.projects);
  select.value = effectiveProjectId;
  select.disabled = !state.activeSessionId;
}

document.getElementById('sign-in-btn')?.addEventListener('click', () => {
  void (async () => {
    const err = document.getElementById('sign-in-error')!;
    err.textContent = '';
    try {
      const portal = await portalBaseUrl();
      // Single-use sign-in nonce: the background accepts only the enrollment that echoes it back.
      const state = crypto.randomUUID();
      await chrome.storage.local.set({ [PENDING_ENROLL_STATE_KEY]: state });
      const url =
        `${portal}/extension/connect` +
        `?ext=${encodeURIComponent(chrome.runtime.id)}` +
        `&source=meet` +
        `&label=${encodeURIComponent('Chrome Meet')}` +
        `&state=${encodeURIComponent(state)}`;
      window.open(url, '_blank');
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : 'Could not open RunTime.';
    }
  })();
});

async function disconnectBrowser(): Promise<void> {
  await send({ type: 'DISCONNECT' });
  pendingProjectId = undefined;
  await refresh();
}

document.getElementById('disconnect-btn')?.addEventListener('click', () => {
  void disconnectBrowser();
});

document.getElementById('disconnect-btn-gate')?.addEventListener('click', () => {
  void disconnectBrowser();
});

document.getElementById('project-select')?.addEventListener('change', (ev) => {
  void (async () => {
    const select = ev.target as HTMLSelectElement;
    const projectId = select.value || null;
    pendingProjectId = projectId;
    const projectEl = document.getElementById('project');
    if (projectEl) {
      projectEl.textContent = projectId
        ? select.options[select.selectedIndex]?.textContent || projectId
        : 'Unassigned';
    }

    const state = await send<BackgroundStateResponse>({ type: 'GET_STATE' });
    if (!state.activeSessionId) {
      pendingProjectId = undefined;
      return;
    }
    const result = await send<{ ok: boolean; error?: string }>({
      type: 'SET_CALL_PROJECT',
      sessionId: state.activeSessionId,
      projectId,
    });
    if (!result?.ok) {
      pendingProjectId = undefined;
      const syncEl = document.getElementById('sync');
      if (syncEl) {
        syncEl.textContent = result?.error || 'Could not save project';
      }
    }
    await refresh();
  })();
});

document.getElementById('pair-btn')?.addEventListener('click', () => {
  void (async () => {
    const url = (document.getElementById('supabase-url') as HTMLInputElement).value.trim();
    const code = (document.getElementById('pair-code') as HTMLInputElement).value.trim();
    const label =
      (document.getElementById('device-label') as HTMLInputElement).value.trim() || 'Chrome Meet';
    const err = document.getElementById('pair-error')!;
    err.textContent = '';
    if (!url || !code) {
      err.textContent = 'Supabase URL and pairing code are required.';
      return;
    }
    try {
      await send({ type: 'PAIR', supabaseUrl: url, code, label });
      await refresh();
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  })();
});

document.getElementById('manual-start')?.addEventListener('click', () => {
  void send({ type: 'MANUAL_START' }).then(() => refresh());
});

document.getElementById('manual-stop')?.addEventListener('click', () => {
  void send({ type: 'MANUAL_STOP' }).then(() => refresh());
});

document.getElementById('flush')?.addEventListener('click', () => {
  void send({ type: 'FLUSH' }).then(() => refresh());
});

const versionEl = document.getElementById('ext-version');
const currentVersion = chrome.runtime.getManifest().version;
if (versionEl) {
  versionEl.textContent = `v${currentVersion}`;
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = latest.split('.').map(Number);
  const b = current.split('.').map(Number);
  if (a.length !== 3 || b.length !== 3 || a.some(Number.isNaN) || b.some(Number.isNaN)) {
    return false;
  }
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

async function checkForUpdate(): Promise<void> {
  try {
    const base = await portalBaseUrl();
    const res = await fetch(`${base}/downloads/versions.json`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { chrome?: string };
    if (typeof data.chrome !== 'string' || !isNewerVersion(data.chrome, currentVersion)) {
      return;
    }
    const banner = document.getElementById('update-banner');
    const title = document.getElementById('update-title');
    const btn = document.getElementById('update-btn');
    if (title) {
      title.textContent = `New version v${data.chrome} available`;
    }
    if (banner) {
      banner.hidden = false;
    }
    btn?.addEventListener('click', () => {
      void chrome.tabs.create({ url: `${base}/app/setup` });
    });
  } catch {
    // Ignore offline or unreachable portal errors.
  }
}

void checkForUpdate();
void refresh();
setInterval(() => {
  void refresh();
}, 3_000);
