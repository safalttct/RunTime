import type { BackgroundMessage, BackgroundStateResponse } from './messages';
import type { ProjectRow } from './api';

const ROOT_ID = 'runtime-meet-root';

function sendMessage<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

async function fetchPickerProjects(): Promise<{ projects: ProjectRow[]; error?: string }> {
  try {
    const state = await sendMessage<BackgroundStateResponse>({
      type: 'GET_STATE',
      refreshProjects: true,
    });
    return {
      projects: state?.projects ?? [],
      error: state?.projectsError,
    };
  } catch (err) {
    return {
      projects: [],
      error: err instanceof Error ? err.message : 'Could not load projects.',
    };
  }
}

export async function showProjectPicker(sessionId: string): Promise<void> {
  if (document.getElementById(ROOT_ID)) {
    return;
  }

  let { projects, error: loadError } = await fetchPickerProjects();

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
      .retry { background: #262626; color: #f3eee3; border: 1px solid #525252 !important; }
      .create { background: #d9541e; color: #fff; }
      .create:disabled, .retry:disabled { opacity: 0.45; cursor: not-allowed; }
      .create-row button { color: #d9541e; font-weight: 600; }
      .hint { margin: 0; font-size: 12px; color: #9a958c; }
      .error { margin: 0; font-size: 12px; color: #f07178; }
      .brand { color: #d9541e; }
      [hidden] { display: none !important; }
    </style>
    <div class="panel" role="dialog" aria-label="Runtime project">
      <h2><span class="brand">Runtime</span> — assign project</h2>
      <input type="search" placeholder="Search or type a new name…" />
      <ul></ul>
      <p class="hint">Type a name, then Create project if it is not listed.</p>
      <p class="error" hidden></p>
      <div class="actions">
        <button type="button" class="later">Assign later</button>
        <button type="button" class="retry" hidden>Retry</button>
        <button type="button" class="create">Create project</button>
      </div>
    </div>
  `;

  const list = shadow.querySelector('ul')!;
  const search = shadow.querySelector('input')! as HTMLInputElement;
  const later = shadow.querySelector('.later')! as HTMLButtonElement;
  const retryBtn = shadow.querySelector('.retry')! as HTMLButtonElement;
  const createBtn = shadow.querySelector('.create')! as HTMLButtonElement;
  const errorEl = shadow.querySelector('.error')! as HTMLParagraphElement;
  let creating = false;
  let retrying = false;

  function exactMatch(name: string): ProjectRow | undefined {
    const key = name.trim().toLowerCase();
    return projects.find((p) => p.name.toLowerCase() === key);
  }

  function setError(message: string | null, showRetry = false): void {
    if (!message) {
      errorEl.hidden = true;
      errorEl.textContent = '';
      retryBtn.hidden = true;
      return;
    }
    errorEl.hidden = false;
    errorEl.textContent = message;
    retryBtn.hidden = !showRetry;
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
      li.textContent = loadError
        ? 'Could not load projects. Retry or assign later.'
        : projects.length === 0
          ? 'No projects yet — type a name and Create project.'
          : 'No matches — Create project uses the name above.';
      list.appendChild(li);
    }

    createBtn.disabled = creating || !q;
  }

  async function retryLoad(): Promise<void> {
    if (retrying) return;
    retrying = true;
    retryBtn.disabled = true;
    retryBtn.textContent = 'Retrying…';
    try {
      const next = await fetchPickerProjects();
      projects = next.projects;
      loadError = next.error;
      setError(loadError ?? null, Boolean(loadError));
      render(search.value);
    } finally {
      retrying = false;
      retryBtn.disabled = false;
      retryBtn.textContent = 'Retry';
    }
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
    removeProjectPicker();
    void sendMessage({ type: 'PICKER_DISMISSED', sessionId });
  }

  search.addEventListener('input', () => {
    if (!loadError) {
      setError(null);
    }
    render(search.value);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss();
      return;
    }
    if (e.key === 'Enter' && search.value.trim() && !exactMatch(search.value)) {
      e.preventDefault();
      void createAndAssign(search.value);
    }
  });
  later.addEventListener('click', () => dismiss());
  retryBtn.addEventListener('click', () => {
    void retryLoad();
  });
  createBtn.addEventListener('click', () => {
    void createAndAssign(search.value);
  });

  if (loadError) {
    setError(loadError, true);
  }
  render('');
  document.documentElement.appendChild(host);
  search.focus();
}

export function removeProjectPicker(): void {
  document.getElementById(ROOT_ID)?.remove();
}
