import * as vscode from 'vscode';
import {
  DEVICE_TOKEN_KEY,
  PENDING_SIGNIN_STATE_KEY,
  SESSION_ENROLLED_AT_KEY,
  SESSION_EXPIRES_AT_KEY,
  applyDeviceSession,
  buildSignInUrl,
  clearDeviceSession,
  deviceLabel,
  getPortalUrl,
  getSupabaseUrl,
  isSessionExpired,
  parseEnrollUri,
} from './auth';
import {
  ensureProjectByName,
  fetchProjectAliases,
  fetchProjects,
  fetchTodaySummary,
  pairComplete,
} from './api';
import { ActivityCollector } from './collector';
import { CodingTimer, formatTimerLabel } from './codingTimer';
import { EventQueue } from './queue';
import { ProjectResolver } from './projectResolver';
import { StatusBarController } from './statusBar';

let queue: EventQueue | undefined;
let collector: ActivityCollector | undefined;
let statusBar: StatusBarController | undefined;
let resolver: ProjectResolver | undefined;
let codingTimer: CodingTimer | undefined;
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

  const enrolledAt = globalState.get<string>(SESSION_ENROLLED_AT_KEY);
  const expiresAt = globalState.get<string>(SESSION_EXPIRES_AT_KEY);
  if (isSessionExpired(enrolledAt, expiresAt)) {
    await clearDeviceSession(secrets, globalState);
    cachedDeviceToken = undefined;
    statusBar?.setSignedIn(false);
    void vscode.window
      .showWarningMessage('Runtime session expired. Sign in again to reconnect.', 'Sign in')
      .then((choice) => {
        if (choice === 'Sign in') {
          void vscode.commands.executeCommand('runtime.signIn');
        }
      });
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
  const summary = await fetchTodaySummary(supabaseUrl, token);
  if (!summary) {
    return;
  }
  codingTimer.applyServerToday(summary.codingSeconds, summary.date);
  statusBar?.setTimer(codingTimer.currentSeconds(), codingTimer.active);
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
  const [aliases, projects] = await Promise.all([
    fetchProjectAliases(supabaseUrl, token),
    fetchProjects(supabaseUrl, token),
  ]);
  resolver.setAliases(aliases);
  resolver.setProjects(projects);
}

async function refreshActiveProject(): Promise<void> {
  if (!collector) {
    return;
  }
  const resolved = await collector.refreshProjectAssignment();
  statusBar?.setProject(resolved);
}

async function completeSignIn(token: string, supabaseUrl?: string): Promise<void> {
  if (!secrets || !globalState) {
    return;
  }
  await applyDeviceSession(secrets, globalState, { token, supabaseUrl });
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
  );

  codingTimer = new CodingTimer(context.globalState);
  statusBar = new StatusBarController(queue);
  codingTimer.setOnChange((seconds, active) => {
    statusBar?.setTimer(seconds, active);
  });
  collector = new ActivityCollector(queue, resolver, codingTimer, (project) => {
    statusBar?.setProject(project);
  });

  await queue.load();
  statusBar.show();
  statusBar.setTimer(codingTimer.currentSeconds(), codingTimer.active);
  statusBar.setProject(collector.project);
  collector.start();

  const signedIn = await ensureActiveSession();
  statusBar.setSignedIn(signedIn);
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
        'Runtime is installed. Sign in with your RunTime account to start tracking.',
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
      await completeSignIn(result.deviceToken, supabaseUrl);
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

      const pending = context.globalState.get<string>(PENDING_SIGNIN_STATE_KEY);
      if (pending && parsed.state && pending !== parsed.state) {
        // Stale tab from an earlier Sign In click — ignore quietly.
        return;
      }

      try {
        await completeSignIn(parsed.token, parsed.supabaseUrl);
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
  );
}

export async function deactivate(): Promise<void> {
  await collector?.dispose();
  codingTimer?.dispose();
  statusBar?.hide();
}
