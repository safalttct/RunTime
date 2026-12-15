import * as vscode from 'vscode';
import {
  DEVICE_TOKEN_KEY,
  PENDING_SIGNIN_STATE_KEY,
  applyDeviceSession,
  buildSignInUrl,
  clearDeviceSession,
  deviceLabel,
  getPortalUrl,
  getSupabaseUrl,
  parseEnrollUri,
  shouldForceResignIn,
} from './auth';
import {
  ensureProjectByName,
  fetchProjectAliases,
  fetchProjects,
  fetchTodaySummary,
  isDeviceAuthError,
  pairComplete,
} from './api';
import { ActivityCollector } from './collector';
import { CodingTimer, formatTimerLabel } from './codingTimer';
import { ensureCursorAgentHooksInstalled } from './cursorHooks';
import { GitMilestoneTracker } from './gitMilestones';
import { EventQueue } from './queue';
import { ProjectResolver } from './projectResolver';
import { StatusBarController } from './statusBar';

let queue: EventQueue | undefined;
let collector: ActivityCollector | undefined;
let statusBar: StatusBarController | undefined;
let resolver: ProjectResolver | undefined;
let codingTimer: CodingTimer | undefined;
let gitMilestones: GitMilestoneTracker | undefined;
let secrets: vscode.SecretStorage | undefined;
let globalState: vscode.Memento | undefined;
let cachedDeviceToken: string | undefined;

async function getDeviceToken(): Promise<string | undefined> {
  if (!secrets) {
    return undefined;
  }
  return secrets.get(DEVICE_TOKEN_KEY);
}

async function ensureActiveSession(): Promise<boolean> {
  if (!secrets || !globalState) {
    return false;
  }
  const token = cachedDeviceToken ?? (await getDeviceToken());
  if (!token) {
    cachedDeviceToken = undefined;
    return false;
  }

  cachedDeviceToken = token;
  statusBar?.setSignedIn(true);
  return true;
}

async function hydrateTodayFromApi(): Promise<void> {
  if (!codingTimer) {
    return;
  }
  if (!(await ensureActiveSession())) {
    return;
  }
  const supabaseUrl = getSupabaseUrl();
  const token = cachedDeviceToken;
  if (!supabaseUrl || !token) {
    return;
  }
  const result = await fetchTodaySummary(supabaseUrl, token);
  if (!result.ok) {
    return;
  }
  if (result.summary.timeZone) {
    codingTimer.setReportTimeZone(result.summary.timeZone);
  }
  codingTimer.applyServerToday(result.summary.codingSeconds, result.summary.date);
  if (result.summary.projects) {
    statusBar?.setProjectBreakdown(result.summary.projects);
  }
  statusBar?.setTimer(
    codingTimer.currentSeconds(),
    codingTimer.active,
    codingTimer.liveElapsedSeconds(),
  );
}

async function handleUnauthorizedDevice(message: string): Promise<void> {
  if (!secrets || !globalState) {
    return;
  }
  await clearDeviceSession(secrets, globalState);
  cachedDeviceToken = undefined;
  statusBar?.setSignedIn(false);
  void vscode.window.showWarningMessage(message, 'Sign in').then((choice) => {
    if (choice === 'Sign in') {
      void vscode.commands.executeCommand('runtime.signIn');
    }
  });
}

async function refreshCatalog(force = false): Promise<void> {
  if (!resolver) {
    return;
  }
  if (!(await ensureActiveSession())) {
    return;
  }
  const supabaseUrl = getSupabaseUrl();
  const token = cachedDeviceToken;
  if (!supabaseUrl || !token) {
    return;
  }
  if (!force && !resolver.needsCatalogRefresh()) {
    return;
  }
  try {
    const [aliases, projects] = await Promise.all([
      fetchProjectAliases(supabaseUrl, token),
      fetchProjects(supabaseUrl, token),
    ]);
    resolver.setAliases(aliases);
    resolver.setProjects(projects);
  } catch (err) {
    if (isDeviceAuthError(err)) {
      await handleUnauthorizedDevice(
        'Runtime device was revoked or expired. Sign in again to reconnect.',
      );
    }
  }
}

async function refreshActiveProject(): Promise<void> {
  if (!collector) {
    return;
  }
  const resolved = await collector.refreshProjectAssignment();
  statusBar?.setProject(resolved);
}

async function completeSignIn(
  token: string,
  supabaseUrl?: string,
  opts?: { sessionExpiresAt?: string; sessionTtlHours?: number },
): Promise<void> {
  if (!secrets || !globalState) {
    return;
  }
  await applyDeviceSession(secrets, globalState, {
    token,
    supabaseUrl,
    sessionExpiresAt: opts?.sessionExpiresAt,
    sessionTtlHours: opts?.sessionTtlHours,
  });
  cachedDeviceToken = token;
  statusBar?.setSignedIn(true);
  await refreshCatalog(true);
  await hydrateTodayFromApi();
  await refreshActiveProject();
  void queue?.flush();
  statusBar?.refresh();
  void vscode.window.showInformationMessage('Runtime: signed in successfully.');
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  secrets = context.secrets;
  globalState = context.globalState;
  cachedDeviceToken = await secrets.get(DEVICE_TOKEN_KEY);

  // Reinstall keeps OS keychain secrets — wipe the stale device session and require Sign In.
  if (await shouldForceResignIn(context, Boolean(cachedDeviceToken))) {
    await clearDeviceSession(secrets, globalState);
    cachedDeviceToken = undefined;
  }

  resolver = new ProjectResolver(15 * 60_000, async (name) => {
    if (!(await ensureActiveSession())) {
      return undefined;
    }
    const supabaseUrl = getSupabaseUrl();
    const token = cachedDeviceToken;
    if (!supabaseUrl || !token) {
      return undefined;
    }
    return ensureProjectByName(supabaseUrl, token, name);
  });

  queue = new EventQueue(
    context.globalState,
    () => ({
      supabaseUrl: getSupabaseUrl(),
      deviceToken: cachedDeviceToken,
    }),
    () => statusBar?.refresh(),
    async () => {
      await handleUnauthorizedDevice(
        'Runtime device was revoked or expired. Sign in again to reconnect.',
      );
    },
  );

  codingTimer = new CodingTimer(context.globalState);
  statusBar = new StatusBarController(queue);
  codingTimer.setOnChange((seconds, active) => {
    statusBar?.setTimer(seconds, active, codingTimer?.liveElapsedSeconds() ?? 0);
  });
  collector = new ActivityCollector(queue, resolver, codingTimer, (project) => {
    statusBar?.setProject(project);
  });
  gitMilestones = new GitMilestoneTracker(queue, resolver);

  await queue.load();
  statusBar.show();
  statusBar.setTimer(
    codingTimer.currentSeconds(),
    codingTimer.active,
    codingTimer.liveElapsedSeconds(),
  );
  statusBar.setProject(collector.project);
  collector.start();
  gitMilestones.start();

  let signedIn = await ensureActiveSession();

  // Stale token after revoke / server-side invalidation — force Sign In.
  if (signedIn) {
    const supabaseUrl = getSupabaseUrl();
    const token = cachedDeviceToken;
    if (supabaseUrl && token) {
      const probe = await fetchTodaySummary(supabaseUrl, token);
      if (!probe.ok && probe.unauthorized) {
        await clearDeviceSession(secrets, globalState);
        cachedDeviceToken = undefined;
        signedIn = false;
      }
    }
  }

  statusBar.setSignedIn(signedIn);
  if (vscode.env.appName.toLowerCase().includes('cursor')) {
    ensureCursorAgentHooksInstalled();
  }
  if (signedIn) {
    void refreshCatalog(true);
    queue.scheduleFlush(500);
    // Flush first so today-summary includes recent heartbeats, then hydrate the timer.
    void (async () => {
      await queue?.flush();
      await hydrateTodayFromApi();
    })();
  } else {
    void vscode.window
      .showInformationMessage(
        'Runtime needs Sign In to start tracking. Use the status bar or Runtime: Sign In.',
        'Sign in',
      )
      .then((choice) => {
        if (choice === 'Sign in') {
          void vscode.commands.executeCommand('runtime.signIn');
        }
      });
  }

  const catalogInterval = setInterval(() => {
    void refreshCatalog();
  }, 15 * 60_000);

  const todayInterval = setInterval(() => {
    void hydrateTodayFromApi();
  }, 5 * 60_000);

  const sessionInterval = setInterval(() => {
    void ensureActiveSession();
  }, 60_000);

  const signInCmd = vscode.commands.registerCommand('runtime.signIn', async () => {
    try {
      if (await ensureActiveSession()) {
        statusBar?.setSignedIn(true);
        await refreshActiveProject();
        void vscode.window.showInformationMessage('Runtime: already signed in.');
        return;
      }

      const pending = context.globalState.get<string>(PENDING_SIGNIN_STATE_KEY);
      if (pending) {
        const choice = await vscode.window.showWarningMessage(
          'A sign-in is already in progress in your browser. Open it again?',
          'Open again',
          'Cancel',
        );
        if (choice !== 'Open again') {
          return;
        }
      }

      const url = await buildSignInUrl(context.extension.id, context.globalState);
      await vscode.env.openExternal(url);
      void vscode.window.showInformationMessage(
        'Complete sign-in in your browser. This editor will connect automatically when you finish.',
      );
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Runtime sign-in failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  const signOutCmd = vscode.commands.registerCommand('runtime.signOut', async () => {
    if (!secrets || !globalState) {
      return;
    }
    await queue?.reportQueue(true);
    await clearDeviceSession(secrets, globalState);
    cachedDeviceToken = undefined;
    statusBar?.setSignedIn(false);
    void vscode.window.showInformationMessage('Runtime: signed out.');
  });

  const pairCmd = vscode.commands.registerCommand('runtime.pair', async () => {
    const supabaseUrl = getSupabaseUrl();
    if (!supabaseUrl) {
      void vscode.window.showErrorMessage(
        'Set runtime.supabaseUrl in settings, or use Runtime: Sign In instead.',
      );
      return;
    }
    const code = await vscode.window.showInputBox({
      title: 'Runtime pairing code',
      prompt: 'Enter the code from the Runtime Devices page (fallback if Sign In is unavailable)',
      ignoreFocusOut: true,
    });
    if (!code?.trim()) {
      return;
    }

    try {
      const result = await pairComplete(supabaseUrl, code, deviceLabel());
      await completeSignIn(result.deviceToken, supabaseUrl, {
        sessionExpiresAt: result.sessionExpiresAt,
        sessionTtlHours: result.sessionTtlHours,
      });
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Runtime pairing failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  const flushCmd = vscode.commands.registerCommand('runtime.flushQueue', () => {
    void queue?.flush();
  });

  const statusCmd = vscode.commands.registerCommand('runtime.showStatus', async () => {
    const active = await ensureActiveSession();
    const depth = queue?.depth ?? 0;
    const paired = active ? 'signed in' : 'not signed in';
    const today = formatTimerLabel(codingTimer?.currentSeconds() ?? 0, {
      active: codingTimer?.active,
    });
    const project = collector?.project;
    const projectBit = project?.repoName
      ? `${project.label} (${project.repoName})`
      : (project?.label ?? '—');
    void vscode.window.showInformationMessage(
      `Runtime: ${paired}; today ${today}; project ${projectBit}; queue ${depth}`,
    );
  });

  const openDashboardCmd = vscode.commands.registerCommand('runtime.openDashboard', async () => {
    const portal = getPortalUrl();
    const membershipHome = (await ensureActiveSession()) ? portal : `${portal}/login`;
    try {
      // Triggers the host "Open external website?" confirmation (same as WakaTime).
      await vscode.env.openExternal(vscode.Uri.parse(membershipHome));
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Runtime could not open the dashboard: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  const uriHandler = vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      const parsed = parseEnrollUri(uri);
      if ('error' in parsed) {
        void vscode.window.showErrorMessage(`Runtime: ${parsed.error}`);
        return;
      }

      // Duplicate / late callbacks after a successful sign-in — refresh UI, skip new token.
      if (await ensureActiveSession()) {
        statusBar?.setSignedIn(true);
        await refreshActiveProject();
        return;
      }

      // Single-use, bound to the sign-in this editor started. Replays and stale tabs are refused.
      const pending = context.globalState.get<string>(PENDING_SIGNIN_STATE_KEY);
      if (!pending) {
        void vscode.window.showWarningMessage(
          'Runtime ignored a sign-in callback that was not requested from this editor. Use Runtime: Sign In to start again.',
        );
        return;
      }
      if (pending !== parsed.state) {
        // Stale tab from an earlier Sign In click — ignore quietly.
        return;
      }

      try {
        await completeSignIn(parsed.token, parsed.supabaseUrl, {
          sessionExpiresAt: parsed.sessionExpiresAt,
          sessionTtlHours: parsed.sessionTtlHours,
        });
      } catch (err) {
        void vscode.window.showErrorMessage(
          `Runtime enroll failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  });

  const configListener = vscode.workspace.onDidChangeConfiguration((e) => {
    if (
      e.affectsConfiguration('runtime.supabaseUrl') ||
      e.affectsConfiguration('runtime.portalUrl') ||
      e.affectsConfiguration('runtime.projectMappings')
    ) {
      statusBar?.refresh();
      void queue?.flush();
    }
  });

  void checkForExtensionUpdate(context);
  const updateCheckInterval = setInterval(() => {
    void checkForExtensionUpdate(context);
  }, 6 * 60 * 60 * 1000);

  context.subscriptions.push(
    signInCmd,
    signOutCmd,
    pairCmd,
    flushCmd,
    statusCmd,
    openDashboardCmd,
    uriHandler,
    configListener,
    statusBar,
    { dispose: () => clearInterval(catalogInterval) },
    { dispose: () => clearInterval(todayInterval) },
    { dispose: () => clearInterval(sessionInterval) },
    { dispose: () => clearInterval(updateCheckInterval) },
  );
}

const DISMISSED_UPDATE_VERSION_KEY = 'runtime.dismissedUpdateVersion';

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

async function checkForExtensionUpdate(context: vscode.ExtensionContext): Promise<void> {
  try {
    const currentVersion = String((context.extension.packageJSON as { version?: string }).version ?? '');
    if (!currentVersion) return;
    const portal = getPortalUrl().replace(/\/$/, '');
    const res = await fetch(`${portal}/downloads/versions.json`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { editor?: string };
    if (typeof data.editor !== 'string' || !isNewerVersion(data.editor, currentVersion)) {
      return;
    }
    const dismissed = context.globalState.get<string>(DISMISSED_UPDATE_VERSION_KEY);
    if (dismissed === data.editor) {
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      `Runtime v${data.editor} is available. Update to get new features.`,
      'Update now',
      'Dismiss',
    );
    if (choice === 'Update now') {
      await vscode.env.openExternal(vscode.Uri.parse(`${portal}/app/setup`));
    } else if (choice === 'Dismiss') {
      await context.globalState.update(DISMISSED_UPDATE_VERSION_KEY, data.editor);
    }
  } catch {
    // Ignore offline or unreachable portal errors.
  }
}

export async function deactivate(): Promise<void> {
  gitMilestones?.dispose();
  await collector?.dispose();
  codingTimer?.dispose();
  statusBar?.hide();
}
