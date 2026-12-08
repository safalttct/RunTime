import type { BackgroundMessage } from './lib/messages';
import type { ProjectRow } from './lib/api';

const POLL_MS = 2_000;
const ROOT_ID = 'runtime-meet-root';

let sessionId = '';
let inCall = false;
let primary = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let observer: MutationObserver | undefined;

function meetCodeFromLocation(): string {
  const parts = location.pathname.split('/').filter(Boolean);
  const code = parts.find((p) => /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(p));
  return (code ?? parts[parts.length - 1] ?? 'meet').toLowerCase();
}

function detectInCall(): boolean {
  const bodyText = document.body?.innerText ?? '';
  if (/you left the meeting|return to home screen|getting ready/i.test(bodyText)) {
    return false;
  }

  const leaveBtn = document.querySelector(
    '[aria-label*="Leave call" i], [data-tooltip*="Leave call" i], button[aria-label*="Leave" i]',
  );
  if (leaveBtn) {
    return true;
  }

  const joinish = Array.from(document.querySelectorAll('button, [role="button"]')).some((el) => {
    const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`;
    return /join now|ask to join|ready to join|return to home/i.test(label);
  });
  if (joinish) {
    return false;
  }

  const participants = document.querySelectorAll(
    '[data-self-name], [data-participant-id], [data-requested-participant-id]',
  );
  return participants.length > 0;
}

function sendMessage<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

async function syncState(detectedInCall: boolean): Promise<void> {
  sessionId = meetCodeFromLocation();
  const response = await sendMessage<{
    primary: boolean;
    showPicker: boolean;
    sessionId: string;
  }>({
    type: 'MEET_STATE',
    sessionId,
    inCall: detectedInCall,
  });

  primary = response.primary;
  sessionId = response.sessionId || sessionId;

  if (detectedInCall && primary && response.showPicker) {
    await showProjectPicker();
  }
  if (!detectedInCall) {
    removePicker();
  }
}

async function showProjectPicker(): Promise<void> {
  if (document.getElementById(ROOT_ID)) {
    return;
  }

  // Refresh from server so deleted projects (cached at Sign in) are not shown.
  const state = await sendMessage<{ projects: ProjectRow[] }>({
    type: 'GET_STATE',
    refreshProjects: true,
  });
  const projects = state.projects ?? [];

  const host = document.createElement('div');
  host.id = ROOT_ID;
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      .panel {
        position: fixed;
        top: 16px;
        right: 16px;
        z-index: 2147483646;
        width: 280px;
        max-height: 360px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border-radius: 10px;
        background: #111111;
        color: #f3eee3;
        font: 14px/1.4 Inter, system-ui, sans-serif;
        box-shadow: 0 8px 28px rgba(0,0,0,0.35);
        border: 1px solid #383838;
      }
      h2 {
        margin: 0;
        font: 700 15px/1.2 system-ui, sans-serif;
        color: #fff;
      }
      input {
        width: 100%;
        box-sizing: border-box;
        border-radius: 8px;
        border: 1px solid #383838;
        background: #1c1c1c;
        color: #f3eee3;
        padding: 8px 10px;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        overflow: auto;
        max-height: 200px;
      }
      li button {
        width: 100%;
        text-align: left;
        border: 0;
        background: transparent;
        color: #f3eee3;
        padding: 8px 6px;
        border-radius: 6px;
        cursor: pointer;
      }
      li button:hover { background: #2a2a2a; }
      .actions { display: flex; gap: 8px; }
      .actions button {
        flex: 1;
        border: 0;
        border-radius: 8px;
        padding: 8px 10px;
        cursor: pointer;
        font-weight: 600;
      }
      .later { background: #383838; color: #f3eee3; }
      .create { background: #d9541e; color: #fff; }
      .create:disabled { opacity: 0.45; cursor: not-allowed; }
      .create-row button { color: #d9541e; font-weight: 600; }
      .hint { margin: 0; font-size: 12px; color: #9a958c; }
      .error { margin: 0; font-size: 12px; color: #f07178; }
      .brand { color: #d9541e; }
    </style>
    <div class="panel" role="dialog" aria-label="Runtime project">
      <h2><span class="brand">Runtime</span> — assign project</h2>
      <input type="search" placeholder="Search or type a new name…" />
      <ul></ul>
      <p class="hint">Type a name, then Create project if it is not listed.</p>
      <p class="error" hidden></p>
      <div class="actions">
        <button type="button" class="later">Assign later</button>
        <button type="button" class="create">Create project</button>
      </div>
    </div>
  `;

  const list = shadow.querySelector('ul')!;
  const search = shadow.querySelector('input')! as HTMLInputElement;
  const later = shadow.querySelector('.later')! as HTMLButtonElement;
  const createBtn = shadow.querySelector('.create')! as HTMLButtonElement;
  const errorEl = shadow.querySelector('.error')! as HTMLParagraphElement;
  let creating = false;

  function exactMatch(name: string): ProjectRow | undefined {
    const key = name.trim().toLowerCase();
    return projects.find((p) => p.name.toLowerCase() === key);
  }

  function setError(message: string | null): void {
    if (!message) {
      errorEl.hidden = true;
      errorEl.textContent = '';
      return;
    }
    errorEl.hidden = false;
    errorEl.textContent = message;
  }

  function render(filter: string): void {
    list.innerHTML = '';
    const q = filter.trim();
    const qLower = q.toLowerCase();
    for (const project of projects) {
      if (qLower && !project.name.toLowerCase().includes(qLower)) {
        continue;
      }
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = project.name;
      btn.addEventListener('click', () => {
        void sendMessage({
          type: 'SET_CALL_PROJECT',
          sessionId,
          projectId: project.id,
        });
        dismiss();
      });
      li.appendChild(btn);
      list.appendChild(li);
    }

    if (q && !exactMatch(q)) {
      const li = document.createElement('li');
      li.className = 'create-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `Create “${q}”`;
      btn.addEventListener('click', () => {
        void createAndAssign(q);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }

    if (!list.childElementCount) {
      const li = document.createElement('li');
      li.textContent =
        projects.length === 0
          ? 'No projects yet — type a name and Create project.'
          : 'No matches — Create project uses the name above.';
      list.appendChild(li);
    }

    createBtn.disabled = creating || !q;
  }

  async function createAndAssign(rawName: string): Promise<void> {
    const name = rawName.trim();
    if (!name || creating) {
      if (!name) {
        setError('Enter a project name first.');
        search.focus();
      }
      return;
    }
    creating = true;
    createBtn.disabled = true;
    createBtn.textContent = 'Creating…';
    setError(null);
    try {
      const result = await sendMessage<{
        ok: boolean;
        error?: string;
        project?: ProjectRow;
      }>({
        type: 'CREATE_PROJECT',
        sessionId,
        name,
      });
      if (!result.ok || !result.project) {
        setError(result.error ?? 'Could not create project.');
        return;
      }
      dismiss();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create project.');
    } finally {
      creating = false;
      createBtn.textContent = 'Create project';
      createBtn.disabled = !search.value.trim();
    }
  }

  function dismiss(): void {
    removePicker();
    void sendMessage({ type: 'PICKER_DISMISSED', sessionId });
  }

  search.addEventListener('input', () => {
    setError(null);
    render(search.value);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && search.value.trim() && !exactMatch(search.value)) {
      e.preventDefault();
      void createAndAssign(search.value);
    }
  });
  later.addEventListener('click', () => dismiss());
  createBtn.addEventListener('click', () => {
    void createAndAssign(search.value);
  });

  render('');
  document.documentElement.appendChild(host);
  search.focus();
}

function removePicker(): void {
  document.getElementById(ROOT_ID)?.remove();
}

function tick(): void {
  const next = detectInCall();
  // Only notify on join/leave transitions. Spamming MEET_STATE while in-call
  // raced with project assignment and reset the popup back to Unassigned.
  if (next === inCall) {
    return;
  }
  inCall = next;
  void syncState(inCall);
}

function start(): void {
  sessionId = meetCodeFromLocation();
  inCall = detectInCall();
  void syncState(inCall);

  pollTimer = setInterval(tick, POLL_MS);
  let scheduled = false;
  observer = new MutationObserver(() => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      tick();
    }, 250);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}