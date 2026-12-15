import type { BackgroundMessage, BackgroundStateResponse } from './lib/messages';
import { PENDING_ENROLL_STATE_KEY } from './lib/messages';
import { formatTodayDuration } from './lib/today-format';

/** Hosted portal (latest). Override via chrome.storage.local portalUrl for local staging. */
const DEFAULT_PORTAL_URL = 'https://myruntime.vercel.app';

/** Keep the user's mid-call project choice visible even if a refresh races. */
let pendingProjectId: string | null | undefined;
let projectsSignature = '';
let lastCurrentDomain: string | undefined;
let lastQueueDepth = 0;

function send<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatBrowsing(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}:${String(seconds % 60).padStart(2, '0')}`;
}

async function portalBaseUrl(): Promise<string> {
  const { portalUrl } = await chrome.storage.local.get('portalUrl');
  const raw = typeof portalUrl === 'string' && portalUrl.trim() ? portalUrl.trim() : DEFAULT_PORTAL_URL;
  return raw.replace(/\/$/, '');
}

function setBrowsingError(message: string | null): void {
  for (const id of ['browsing-error', 'settings-error']) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = message;
    }
  }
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

function syncLabelFor(sync: BackgroundStateResponse['sync']): string {
  if (sync.state === 'error') {
    return `Error (${sync.depth})`;
  }
  if (sync.state === 'syncing') {
    return `Syncing (${sync.depth})`;
  }
  if (sync.depth > 0) {
    return `Queued: ${sync.depth}`;
  }
  return 'Synced';
}

function openSettingsView(): void {
  const mainView = document.getElementById('main-view');
  const settingsView = document.getElementById('settings-view');
  if (!mainView || !settingsView) return;
  mainView.hidden = true;
  settingsView.hidden = false;
  document.getElementById('settings-back')?.focus();
  void refresh();
}

function closeSettingsView(): void {
  const mainView = document.getElementById('main-view');
  const settingsView = document.getElementById('settings-view');
  if (!mainView || !settingsView || settingsView.hidden) return;
  settingsView.hidden = true;
  mainView.hidden = false;
  document.getElementById('settings-btn')?.focus();
}

function renderIgnoredSites(ignored: string[]): void {
  const summary = document.getElementById('ignored-domains-summary');
  if (summary) summary.textContent = `Ignored sites (${ignored.length})`;

  const list = document.getElementById('ignored-list');
  if (!list) return;
  list.innerHTML = '';
  if (ignored.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No ignored sites yet.';
    list.appendChild(empty);
    return;
  }
  for (const domain of ignored) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = domain;
    label.title = domain;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'linkish accent';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${domain}`);
    remove.addEventListener('click', () => {
      setBrowsingError(null);
      void send({ type: 'REMOVE_IGNORED_DOMAIN', domain }).then(() => refresh());
    });
    item.appendChild(label);
    item.appendChild(remove);
    list.appendChild(item);
  }
}

function renderToday(state: BackgroundStateResponse): void {
  const block = document.getElementById('today-block');
  const meetingEl = document.getElementById('today-meeting');
  const browsingEl = document.getElementById('today-browsing');
  const staleEl = document.getElementById('today-stale');
  if (!block || !meetingEl || !browsingEl) return;

  block.hidden = false;
  const summary = state.todaySummary;
  const meetingSeconds = summary?.meetingSeconds ?? null;
  const browsingSeconds = Math.max(0, Math.floor(state.browsing?.todaySeconds ?? 0));
  const liveMeetingSeconds = Math.max(0, Math.floor(state.elapsedSeconds ?? 0));
  const syncedAt = summary?.syncedAt ? Date.parse(summary.syncedAt) : NaN;
  const liveTail =
    meetingSeconds === null || !Number.isFinite(syncedAt)
      ? liveMeetingSeconds
      : Math.min(liveMeetingSeconds, Math.max(0, Math.floor((Date.now() - syncedAt) / 1000)));
  const meetingTotal =
    meetingSeconds === null && liveTail === 0 ? null : (meetingSeconds ?? 0) + liveTail;
  meetingEl.textContent = formatTodayDuration(meetingTotal);
  browsingEl.textContent = formatTodayDuration(browsingSeconds);

  if (staleEl) {
    staleEl.hidden = !(meetingTotal !== null && summary?.stale);
  }
}

async function renderBrowsing(state: BackgroundStateResponse): Promise<void> {
  const block = document.getElementById('browsing-block');
  if (!block) return;
  block.hidden = false;

  const browsing = state.browsing;
  lastCurrentDomain = browsing.currentDomain;

  // Current site section — always available (before AND after enabling browsing tracking).
  const hostEl = document.getElementById('current-site-host');
  const badgeEl = document.getElementById('current-site-badge');
  const noteEl = document.getElementById('current-site-note');
  const identifyBtn = document.getElementById('identify-site');
  const ignoreBtn = document.getElementById('ignore-site');
  const resumeBtn = document.getElementById('resume-site');

  if (browsing.currentSiteEligible && browsing.currentDomain) {
    if (hostEl) {
      hostEl.textContent = browsing.currentDomain;
      hostEl.title = browsing.currentDomain;
    }
    if (identifyBtn) identifyBtn.hidden = true;
    if (browsing.currentSiteIgnored) {
      if (badgeEl) {
        badgeEl.textContent = 'Ignored';
        badgeEl.className = 'badge ignored';
        badgeEl.hidden = false;
      }
      if (noteEl) noteEl.hidden = true;
      if (ignoreBtn) ignoreBtn.hidden = true;
      if (resumeBtn) resumeBtn.hidden = false;
    } else {
      if (badgeEl) badgeEl.hidden = true;
      if (noteEl) noteEl.hidden = true;
      if (ignoreBtn) ignoreBtn.hidden = false;
      if (resumeBtn) resumeBtn.hidden = true;
    }
  } else {
    if (badgeEl) badgeEl.hidden = true;
    if (ignoreBtn) ignoreBtn.hidden = true;
    if (resumeBtn) resumeBtn.hidden = true;
    if (browsing.currentSiteReason === 'incognito') {
      if (hostEl) {
        hostEl.textContent = 'Incognito';
        hostEl.title = 'Incognito';
      }
      if (noteEl) {
        noteEl.textContent = 'Not tracked';
        noteEl.hidden = false;
      }
      if (identifyBtn) identifyBtn.hidden = true;
    } else if (browsing.currentSiteReason === 'permission') {
      if (hostEl) {
        hostEl.textContent = 'Current site';
        hostEl.title = '';
      }
      if (noteEl) noteEl.hidden = true;
      if (identifyBtn) identifyBtn.hidden = false;
    } else {
      if (hostEl) {
        hostEl.textContent = 'Browser page';
        hostEl.title = 'Browser page';
      }
      if (noteEl) {
        noteEl.textContent = 'Open a website to track it';
        noteEl.hidden = false;
      }
      if (identifyBtn) identifyBtn.hidden = true;
    }
  }

  // Opt-in vs active browsing controls (main screen + settings toggle)
  const optIn = document.getElementById('browsing-opt-in');
  const controls = document.getElementById('browsing-controls');
  const enabled = browsing.enabled === true;
  if (optIn) optIn.hidden = enabled;
  if (controls) controls.hidden = !enabled;

  const settingsToggle = document.getElementById('settings-browsing-toggle') as HTMLInputElement | null;
  if (settingsToggle) {
    settingsToggle.checked = enabled;
  }
  const settingsSub = document.getElementById('settings-browsing-sub');
  if (settingsSub) {
    settingsSub.textContent = enabled
      ? browsing.paused
        ? 'Enabled (paused). Meetings track independently.'
        : 'Tracking active tabs. Meetings track independently.'
      : 'Off by default. Meetings track independently.';
  }

  const today = document.getElementById('browsing-today');
  const status = document.getElementById('browsing-status');
  if (today) today.textContent = formatBrowsing(browsing.todaySeconds ?? 0);
  const labels: Record<string, string> = {
    off: 'Off',
    tracking: 'Tracking',
    paused: 'Paused',
    ignored: 'Ignored',
    'in-meeting': 'In meeting',
    idle: 'Idle',
  };
  const effectiveStatus = enabled && browsing.currentSiteIgnored ? 'ignored' : browsing.status;
  if (status) status.textContent = labels[effectiveStatus] ?? 'Idle';

  const pause = document.getElementById('pause-browsing');
  if (pause) pause.textContent = browsing.paused ? 'Resume' : 'Pause';

  const handoff = document.getElementById('zoom-handoff');
  if (handoff) handoff.hidden = !state.zoomHandoffNotice;

  renderIgnoredSites(browsing.ignoredDomains ?? []);
  const traceList = document.getElementById('browsing-trace');
  if (traceList) {
    const stored = await chrome.storage.local.get('browsingTrace');
    const rows = Array.isArray(stored.browsingTrace) ? stored.browsingTrace.slice(-12) : [];
    traceList.innerHTML = '';
    for (const row of rows) {
      const item = document.createElement('li');
      const data = row && typeof row === 'object' ? (row as { message?: string; data?: Record<string, unknown> }) : {};
      const info = data.data ?? {};
      item.textContent = `${data.message ?? 'event'} ${String(info.host ?? '')}:${String(info.port ?? '')}${String(info.path ?? '')} ${String(info.reason ?? '')}`;
      traceList.appendChild(item);
    }
  }
}

async function enableBrowsingWithPermission(): Promise<boolean> {
  setBrowsingError(null);
  let granted = false;
  try {
    granted = await chrome.permissions.request({ permissions: ['tabs', 'idle'] });
  } catch {
    granted = false;
  }
  if (!granted) {
    setBrowsingError('Permission denied. Browsing tracking remains off.');
    return false;
  }
  const result = await send<{ ok?: boolean; error?: string }>({ type: 'ENABLE_BROWSING' });
  if (!result?.ok) {
    setBrowsingError(result?.error ?? 'Could not enable browsing tracking.');
    return false;
  }
  return true;
}

async function focusedPage(): Promise<{ url?: string; id?: number }> {
  const found: chrome.tabs.Tab[] = [];
  for (const query of [
    { active: true, lastFocusedWindow: true },
    { active: true, windowType: 'normal' as const },
  ]) {
    try {
      found.push(...(await chrome.tabs.query(query)));
    } catch {
      // Without tab permission the URL stays hidden.
    }
  }
  const web = found.find((tab) => {
    const url = tab.pendingUrl || tab.url;
    return Boolean(url && /^https?:\/\//i.test(url));
  });
  const tab = web ?? found.find((tab) => {
    const url = tab.pendingUrl || tab.url;
    return Boolean(url && !url.startsWith('chrome-extension://'));
  });
  return { url: tab?.pendingUrl || tab?.url, id: tab?.id };
}

async function refresh(opts?: { refreshToday?: boolean }): Promise<void> {
  let state: BackgroundStateResponse;
  const page = await focusedPage();
  try {
    state = await send<BackgroundStateResponse>({
      type: 'GET_STATE',
      refreshToday: opts?.refreshToday,
      tabUrl: page.url,
      focusedTabId: page.id,
    });
  } catch (e) {
    const err = document.getElementById('sign-in-error');
    if (err) {
      err.hidden = false;
      err.textContent = e instanceof Error ? e.message : 'Could not read extension state.';
    }
    return;
  }
  if (!state) {
    return;
  }

  // If background sync just drained queued items, refresh Today's total from server.
  const justDrained = lastQueueDepth > 0 && state.sync.depth === 0 && state.sync.state !== 'error';
  lastQueueDepth = state.sync.depth;
  if (justDrained && !opts?.refreshToday) {
    void refresh({ refreshToday: true });
    return;
  }

  const projectEl = document.getElementById('project')!;
  const elapsedEl = document.getElementById('elapsed')!;
  const syncEl = document.getElementById('sync')!;
  const settingsBtn = document.getElementById('settings-btn');
  const signInBlock = document.getElementById('sign-in-block')!;
  const todayBlock = document.getElementById('today-block');
  const mainBlock = document.getElementById('main-block')!;
  const browsingBlock = document.getElementById('browsing-block');
  const pairedFooter = document.getElementById('paired-footer');

  const versionEl = document.getElementById('ext-version');
  if (versionEl) {
    versionEl.textContent = `v${state.version || chrome.runtime.getManifest().version}`;
  }

  if (!state.paired) {
    closeSettingsView();
    signInBlock.hidden = false;
    mainBlock.hidden = true;
    syncEl.hidden = true;
    if (settingsBtn) settingsBtn.hidden = true;
    if (todayBlock) todayBlock.hidden = true;
    if (browsingBlock) browsingBlock.hidden = true;
    if (pairedFooter) pairedFooter.hidden = true;
    const err = document.getElementById('sign-in-error');
    if (err && state.sessionExpired) {
      err.hidden = false;
      err.textContent = 'Session expired. Sign in again to reconnect.';
    }
    return;
  }

  signInBlock.hidden = true;
  syncEl.hidden = false;
  if (settingsBtn) settingsBtn.hidden = false;
  if (pairedFooter) pairedFooter.hidden = false;
  renderToday(state);
  await renderBrowsing(state);

  const label = syncLabelFor(state.sync);
  syncEl.textContent = label;
  syncEl.className = state.sync.state === 'error' ? 'sync-pill error' : 'sync-pill';
  if (state.sync.error) syncEl.title = state.sync.error;
  const syncDetail = document.getElementById('sync-detail');
  if (syncDetail) {
    if (state.sync.state === 'error' && state.sync.error) {
      syncDetail.hidden = false;
      syncDetail.textContent = state.sync.error;
    } else {
      syncDetail.hidden = true;
      syncDetail.textContent = '';
    }
  }

  const onMeeting = state.onMeetingTab || state.onMeetTab;
  if (!onMeeting) {
    mainBlock.hidden = true;
    return;
  }

  mainBlock.hidden = false;

  const activeSession = state.activeSessionId
    ? (state.sessions[state.activeSessionId] ??
      Object.values(state.sessions).find((s) => s.sessionId === state.activeSessionId))
    : undefined;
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

  const meetEl = document.getElementById('meet-code');
  if (meetEl) {
    const provider =
      activeSession?.provider === 'zoom' || state.meetingProvider === 'zoom'
        ? 'Zoom'
        : activeSession?.provider === 'microsoft_teams' || state.meetingProvider === 'microsoft_teams'
          ? 'Teams'
          : 'Meet';
    meetEl.textContent = state.activeSessionId ? `${provider}: Active` : `${provider}: —`;
  }

  const urlInput = document.getElementById('supabase-url') as HTMLInputElement | null;
  if (urlInput && state.supabaseUrl && !urlInput.value) {
    urlInput.value = state.supabaseUrl;
  }

  const select = document.getElementById('project-select') as HTMLSelectElement;
  ensureProjectOptions(select, state.projects);
  select.value = effectiveProjectId;
  select.disabled = !state.activeSessionId;

  const openPickerBtn = document.getElementById('open-picker');
  if (openPickerBtn) {
    openPickerBtn.hidden = !state.activeSessionId;
  }
}

document.getElementById('settings-btn')?.addEventListener('click', () => {
  openSettingsView();
});

document.getElementById('settings-back')?.addEventListener('click', () => {
  closeSettingsView();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const settingsView = document.getElementById('settings-view');
    if (settingsView && !settingsView.hidden) {
      e.preventDefault();
      closeSettingsView();
    }
  }
});

document.getElementById('settings-browsing-toggle')?.addEventListener('change', (ev) => {
  void (async () => {
    const input = ev.target as HTMLInputElement;
    if (input.checked) {
      const ok = await enableBrowsingWithPermission();
      if (!ok) {
        input.checked = false;
      }
    } else {
      setBrowsingError(null);
      await send({ type: 'DISABLE_BROWSING' });
    }
    await refresh();
  })();
});

document.getElementById('sign-in-btn')?.addEventListener('click', () => {
  void (async () => {
    const err = document.getElementById('sign-in-error')!;
    err.textContent = '';
    err.hidden = true;
    try {
      const portal = await portalBaseUrl();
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
      err.hidden = false;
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
      await refresh({ refreshToday: true });
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  })();
});

document.getElementById('open-picker')?.addEventListener('click', () => {
  void (async () => {
    const errEl = document.getElementById('meeting-error');
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
    const state = await send<BackgroundStateResponse>({ type: 'GET_STATE' });
    const result = await send<{ ok?: boolean; error?: string }>({
      type: 'OPEN_PICKER',
      sessionId: state.activeSessionId,
    });
    if (result?.ok) {
      window.close();
      return;
    }
    if (errEl) {
      errEl.hidden = false;
      errEl.textContent = result?.error ?? 'Could not open project picker.';
    }
  })();
});

document.getElementById('manual-start')?.addEventListener('click', () => {
  void send({ type: 'MANUAL_START' }).then(() => refresh());
});

document.getElementById('manual-stop')?.addEventListener('click', () => {
  void send({ type: 'MANUAL_STOP' }).then(() => refresh({ refreshToday: true }));
});

document.getElementById('open-portal')?.addEventListener('click', () => {
  void chrome.tabs.create({ url: `${DEFAULT_PORTAL_URL}/` });
});

document.getElementById('flush')?.addEventListener('click', () => {
  void send({ type: 'FLUSH' }).then(() => refresh());
});

document.getElementById('identify-site')?.addEventListener('click', () => {
  void (async () => {
    setBrowsingError(null);
    try {
      const granted = await chrome.permissions.request({ permissions: ['tabs'] });
      if (!granted) {
        setBrowsingError('Tab permission was denied. You can still add a hostname in Settings.');
        return;
      }
      await refresh();
    } catch {
      setBrowsingError('Could not request tab permission.');
    }
  })();
});

document.getElementById('enable-browsing')?.addEventListener('click', () => {
  void enableBrowsingWithPermission().then(() => refresh());
});

document.getElementById('pause-browsing')?.addEventListener('click', () => {
  void (async () => {
    setBrowsingError(null);
    const state = await send<BackgroundStateResponse>({ type: 'GET_STATE' });
    await send({ type: state.browsing?.paused ? 'RESUME_BROWSING' : 'PAUSE_BROWSING' });
    await refresh();
  })();
});

document.getElementById('ignore-site')?.addEventListener('click', () => {
  void (async () => {
    setBrowsingError(null);
    const result = await send<{ ok?: boolean; error?: string }>({
      type: 'IGNORE_SITE',
      domain: lastCurrentDomain,
    });
    if (!result?.ok) {
      setBrowsingError(result?.error ?? 'Could not ignore this site.');
    }
    await refresh();
  })();
});

document.getElementById('resume-site')?.addEventListener('click', () => {
  void (async () => {
    setBrowsingError(null);
    const result = await send<{ ok?: boolean; error?: string }>({
      type: 'RESUME_SITE',
      domain: lastCurrentDomain,
    });
    if (!result?.ok) {
      setBrowsingError(result?.error ?? 'Could not unignore this site.');
    }
    await refresh();
  })();
});

async function submitIgnoredDomain(): Promise<void> {
  setBrowsingError(null);
  const input = document.getElementById('ignored-domain') as HTMLInputElement | null;
  const domain = input?.value.trim() ?? '';
  if (!domain) return;
  const result = await send<{ ok?: boolean; error?: string }>({
    type: 'ADD_IGNORED_DOMAIN',
    domain,
  });
  if (!result?.ok) {
    setBrowsingError(result?.error ?? 'Enter a valid domain like example.com.');
    return;
  }
  if (input) input.value = '';
  await refresh();
}

document.getElementById('add-ignored')?.addEventListener('click', () => {
  void submitIgnoredDomain();
});

document.getElementById('ignored-domain')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void submitIgnoredDomain();
  }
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
      title.textContent = `Update v${data.chrome}`;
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
void refresh({ refreshToday: true });
setInterval(() => {
  void refresh();
}, 3_000);
