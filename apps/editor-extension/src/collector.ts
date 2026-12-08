import type { ActivityEvent } from '@runtime/tracking-core';
import * as vscode from 'vscode';
import type { CodingTimer } from './codingTimer';
import type { EventQueue } from './queue';
import type { ProjectResolver, ResolvedProject } from './projectResolver';
import { randomId } from './uuid';

/** Default WakaTime-compatible keystroke timeout (15 min). */
export const DEFAULT_IDLE_MS = 15 * 60_000;
const HEARTBEAT_MS = 2 * 60_000;

/** @deprecated use DEFAULT_IDLE_MS / getIdleMs() */
export const IDLE_MS = DEFAULT_IDLE_MS;

function getIdleMs(): number {
  const minutes = vscode.workspace.getConfiguration('runtime').get<number>('idleTimeoutMinutes', 15);
  if (!Number.isFinite(minutes) || minutes < 1) {
    return DEFAULT_IDLE_MS;
  }
  return Math.min(120, Math.max(1, Math.floor(minutes))) * 60_000;
}

type ActivityOpts = {
  forceHeartbeat?: boolean;
  /** File switch / project switch — prefer a heartbeat so intervals attribute correctly. */
  contextChange?: boolean;
};

/**
 * Collects editor activity similar to WakaTime:
 * - Each Cursor/VS Code window has its own collector + sessionId (parallel streams)
 * - Document/AI edits count even when the window is unfocused (vibe coding / agents)
 * - Blur does not stop an active session; idle timeout does
 * - Multi-project in one window: same session continues; heartbeats carry the active file's project
 */
export class ActivityCollector {
  private readonly disposables: vscode.Disposable[] = [];
  private contextActive = false;
  private sessionId: string | undefined;
  private lastActivityAt = 0;
  private lastHeartbeatAt = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** OS focus for this window — used only for editor-switch UX, not to drop file activity. */
  private focused = true;
  private isDebugging = false;
  /** Stable for this extension-host process (one per IDE window). */
  private readonly windowInstanceId = randomId();
  private currentProject: ResolvedProject = {
    projectId: undefined,
    label: 'Unassigned',
    gitRoot: undefined,
    workspaceFolder: undefined,
    repoName: undefined,
  };
  private currentLanguage: string | undefined;

  constructor(
    private readonly queue: EventQueue,
    private readonly resolver: ProjectResolver,
    private readonly timer: CodingTimer,
    private readonly onProjectChange: (project: ResolvedProject) => void,
  ) {}

  get project(): ResolvedProject {
    return this.currentProject;
  }

  /** Update status-bar project from workspace/git even when not actively typing. */
  async refreshProjectAssignment(): Promise<ResolvedProject> {
    const doc = vscode.window.activeTextEditor?.document;
    let resolved = this.resolver.resolveBest(doc);
    resolved = await this.resolver.assignProject(resolved);
    this.currentProject = resolved;
    this.onProjectChange(resolved);
    return resolved;
  }

  start(): void {
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.isTrackableUri(e.document.uri)) {
          void this.recordQualifyingActivity(e.document, {
            forceHeartbeat: this.looksLikeBulkInsert(e),
          });
        } else if (this.isAiChatUri(e.document.uri)) {
          void this.recordWorkspaceActivity({ forceHeartbeat: true });
        }
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (this.isTrackableUri(doc.uri)) {
          void this.recordQualifyingActivity(doc, { forceHeartbeat: true });
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        void this.handleActiveEditorChange(editor);
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => {
        // Match Waka: ignore programmatic/command selections.
        if (e.kind === vscode.TextEditorSelectionChangeKind.Command) {
          return;
        }
        if (this.isTrackableUri(e.textEditor.document.uri)) {
          void this.recordQualifyingActivity(e.textEditor.document);
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (this.isTrackableUri(e.textEditor.document.uri)) {
          void this.recordQualifyingActivity(e.textEditor.document);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.refreshProjectAssignment();
      }),
      vscode.window.onDidChangeWindowState((state) => {
        // Blur does not stop the session — background agent/file edits still count.
        this.focused = state.focused;
        if (state.focused) {
          void this.handleActiveEditorChange(vscode.window.activeTextEditor);
        }
      }),
      vscode.window.onDidChangeActiveTerminal(() => {
        void this.recordWorkspaceActivity();
      }),
      vscode.window.onDidOpenTerminal(() => {
        void this.recordWorkspaceActivity();
      }),
      vscode.debug.onDidStartDebugSession(() => {
        this.isDebugging = true;
        void this.recordWorkspaceActivity({ forceHeartbeat: true });
      }),
      vscode.debug.onDidTerminateDebugSession(() => {
        this.isDebugging = false;
        void this.recordWorkspaceActivity({ forceHeartbeat: true });
      }),
      vscode.debug.onDidChangeActiveDebugSession(() => {
        if (vscode.debug.activeDebugSession) {
          this.isDebugging = true;
        }
        void this.recordWorkspaceActivity();
      }),
      vscode.tasks.onDidStartTask((e) => {
        // Waka skips long-running watch tasks.
        if (e.execution.task.detail?.toLowerCase().includes('watch')) {
          return;
        }
        void this.recordWorkspaceActivity({ forceHeartbeat: true });
      }),
      vscode.tasks.onDidEndTask(() => {
        void this.recordWorkspaceActivity();
      }),
    );

    void this.refreshProjectAssignment();
    void this.handleActiveEditorChange(vscode.window.activeTextEditor);
  }

  private isTrackableUri(uri: vscode.Uri): boolean {
    return uri.scheme === 'file' || uri.scheme === 'vscode-notebook-cell';
  }

  private isAiChatUri(uri: vscode.Uri): boolean {
    const s = uri.scheme.toLowerCase();
    const path = uri.path.toLowerCase();
    return (
      s.includes('chat') ||
      s.includes('copilot') ||
      s.includes('claude') ||
      s.includes('cursor') ||
      path.includes('chat') ||
      path.includes('composer')
    );
  }

  private looksLikeBulkInsert(e: vscode.TextDocumentChangeEvent): boolean {
    return e.contentChanges.some((change) => {
      const lines = change.text.split('\n').length;
      return lines > 3 || change.text.length > 120;
    });
  }

  private async handleActiveEditorChange(editor: vscode.TextEditor | undefined): Promise<void> {
    // Editor-tab switches only matter while this window is focused; file edits
    // in background windows still flow through onDidChangeTextDocument.
    if (!this.focused) {
      return;
    }
    const doc = editor?.document;
    if (!doc || !this.isTrackableUri(doc.uri)) {
      // Keep session alive (terminal / settings / empty); idle timeout owns stop.
      void this.refreshProjectAssignment();
      return;
    }
    await this.recordQualifyingActivity(doc, { contextChange: true });
  }

  /** Activity without a file (terminal, debug, tasks, AI chat) — attribute to workspace project. */
  private async recordWorkspaceActivity(opts?: ActivityOpts): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
    if (doc && this.isTrackableUri(doc.uri)) {
      await this.recordQualifyingActivity(doc, opts);
      return;
    }

    let resolved = this.resolver.resolveBest();
    resolved = await this.resolver.assignProject(resolved);
    await this.applyResolvedActivity(resolved, undefined, opts);
  }

  private async recordQualifyingActivity(doc: vscode.TextDocument, opts?: ActivityOpts): Promise<void> {
    // Always record — including unfocused windows where agents edit in parallel.
    let resolved = this.resolver.resolveBest(doc);
    resolved = await this.resolver.assignProject(resolved);
    await this.applyResolvedActivity(resolved, doc.languageId, opts);
  }

  /**
   * Core path: never tear down the session on project switch so multi-root /
   * multi-repo / multi-window work is tracked in parallel (separate sessionIds
   * per window; interleaved heartbeats per project within a window).
   */
  private async applyResolvedActivity(
    resolved: ResolvedProject,
    language: string | undefined,
    opts?: ActivityOpts,
  ): Promise<void> {
    const projectChanged =
      resolved.projectId !== this.currentProject.projectId ||
      resolved.label !== this.currentProject.label;

    this.currentProject = resolved;
    if (language) {
      this.currentLanguage = language;
    }
    this.onProjectChange(resolved);

    const now = Date.now();
    this.lastActivityAt = now;
    this.resetIdleTimer();

    if (!this.contextActive) {
      await this.startContext();
      return;
    }

    this.timer.startSession();

    const heartbeatDue = now - this.lastHeartbeatAt >= HEARTBEAT_MS;
    if (opts?.forceHeartbeat || opts?.contextChange || projectChanged || heartbeatDue) {
      await this.emitHeartbeat(Boolean(opts?.forceHeartbeat || projectChanged || opts?.contextChange));
    }
  }

  private async startContext(): Promise<void> {
    this.contextActive = true;
    // Window-scoped session so parallel IDE windows never bridge each other's gaps.
    this.sessionId = `${this.windowInstanceId}:${randomId()}`;
    this.lastHeartbeatAt = 0;
    this.timer.startSession();
    const event = this.buildEvent('context_start');
    await this.queue.enqueue(event);
    await this.emitHeartbeat(true);
  }

  private async stopContext(_reason: string): Promise<void> {
    if (!this.contextActive) {
      return;
    }
    const event = this.buildEvent('context_stop');
    await this.queue.enqueue(event);
    this.contextActive = false;
    this.sessionId = undefined;
    this.timer.stopSession();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private async emitHeartbeat(force = false): Promise<void> {
    if (!this.contextActive) {
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastHeartbeatAt < HEARTBEAT_MS) {
      return;
    }
    this.lastHeartbeatAt = now;
    await this.queue.enqueue(this.buildEvent('heartbeat'));
  }

  private buildEvent(type: ActivityEvent['type']): ActivityEvent {
    const event: ActivityEvent = {
      id: randomId(),
      occurredAt: new Date().toISOString(),
      source: 'editor',
      type,
      sessionId: this.sessionId,
      language: this.currentLanguage ?? (this.isDebugging ? 'debugging' : undefined),
    };
    if (this.currentProject.projectId) {
      event.projectId = this.currentProject.projectId;
    }
    return event;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    const idleMs = getIdleMs();
    this.idleTimer = setTimeout(() => {
      const idleFor = Date.now() - this.lastActivityAt;
      if (idleFor >= idleMs) {
        void this.stopContext('idle');
      }
    }, idleMs + 50);
  }

  async dispose(): Promise<void> {
    await this.stopContext('deactivate');
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
