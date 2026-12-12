import type { ActivityEvent } from '@runtime/tracking-core';
import * as vscode from 'vscode';
import { AgentTracker, type AgentEmittedEvent } from './agentTracker';
import type { CodingTimer } from './codingTimer';
import { CursorHookTailer } from './cursorHooks';
import type { EventQueue } from './queue';
import type { ProjectResolver, ResolvedProject } from './projectResolver';
import { randomId } from './uuid';

/** Default WakaTime-compatible keystroke timeout (15 min). */
export const DEFAULT_IDLE_MS = 15 * 60_000;
const HEARTBEAT_MS = 2 * 60_000;
/** Tail credit applied when a human session stops due to idle (matches report-engine). */
const IDLE_TAIL_MS = 2 * 60_000;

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
  /** Original wall-clock timestamp captured when the signal fired (before async project lookup). */
  occurredAtMs?: number;
};

/**
 * Collects editor activity similar to WakaTime + Cursor Agent lifecycle via hooks:
 * - Each Cursor/VS Code window has its own collector + sessionId (parallel streams)
 * - Document/AI edits and Cursor Agent hook runs count even when the window is unfocused
 * - Human and Agent sessions use distinct sessionIds (`:human:` vs `:agent:`) so reports
 *   can distinguish them while unioning overlaps per owner
 * - Activity transitions are serialized so `context_start` never lands after `heartbeat`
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
  /** Serializes async project resolution + session state transitions to preserve timestamp ordering. */
  private transitionChain: Promise<void> = Promise.resolve();
  private agentTracker: AgentTracker | undefined;
  private hookTailer: CursorHookTailer | undefined;
  private agentTickTimer: ReturnType<typeof setInterval> | undefined;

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
        const occurredAtMs = Date.now();
        if (this.isTrackableUri(e.document.uri)) {
          void this.recordQualifyingActivity(e.document, {
            forceHeartbeat: this.looksLikeBulkInsert(e),
            occurredAtMs,
          });
        } else if (this.isAiChatUri(e.document.uri)) {
          void this.recordWorkspaceActivity({ forceHeartbeat: true, occurredAtMs });
        }
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (this.isTrackableUri(doc.uri)) {
          void this.recordQualifyingActivity(doc, { forceHeartbeat: true, occurredAtMs: Date.now() });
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
          void this.recordQualifyingActivity(e.textEditor.document, { occurredAtMs: Date.now() });
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (this.isTrackableUri(e.textEditor.document.uri)) {
          void this.recordQualifyingActivity(e.textEditor.document, { occurredAtMs: Date.now() });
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
        void this.recordWorkspaceActivity({ occurredAtMs: Date.now() });
      }),
      vscode.window.onDidOpenTerminal(() => {
        void this.recordWorkspaceActivity({ occurredAtMs: Date.now() });
      }),
      vscode.debug.onDidStartDebugSession(() => {
        this.isDebugging = true;
        void this.recordWorkspaceActivity({ forceHeartbeat: true, occurredAtMs: Date.now() });
      }),
      vscode.debug.onDidTerminateDebugSession(() => {
        this.isDebugging = false;
        void this.recordWorkspaceActivity({ forceHeartbeat: true, occurredAtMs: Date.now() });
      }),
      vscode.debug.onDidChangeActiveDebugSession(() => {
        if (vscode.debug.activeDebugSession) {
          this.isDebugging = true;
        }
        void this.recordWorkspaceActivity({ occurredAtMs: Date.now() });
      }),
      vscode.tasks.onDidStartTask((e) => {
        // Waka skips long-running watch tasks.
        if (e.execution.task.detail?.toLowerCase().includes('watch')) {
          return;
        }
        void this.recordWorkspaceActivity({ forceHeartbeat: true, occurredAtMs: Date.now() });
      }),
      vscode.tasks.onDidEndTask(() => {
        void this.recordWorkspaceActivity({ occurredAtMs: Date.now() });
      }),
    );

    if (vscode.env.appName.toLowerCase().includes('cursor')) {
      this.startCursorAgentTracking();
    }

    void this.refreshProjectAssignment();
    void this.handleActiveEditorChange(vscode.window.activeTextEditor);
  }

  private startCursorAgentTracking(): void {
    this.agentTracker = new AgentTracker(
      this.windowInstanceId,
      () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      (agentEv) => {
        void this.enqueueAgentEvent(agentEv);
      },
      (_workspaceRoot, ts) => {
        void this.recordWorkspaceActivity({ forceHeartbeat: true, occurredAtMs: ts });
      },
    );
    this.hookTailer = new CursorHookTailer((signal) => {
      this.agentTracker?.handleSignal(signal);
    });
    this.hookTailer.start();
    this.agentTickTimer = setInterval(() => {
      this.agentTracker?.tick(Date.now());
    }, 30_000);
  }

  private async enqueueAgentEvent(agentEv: AgentEmittedEvent): Promise<void> {
    let resolved = this.resolver.resolveForPath(agentEv.workspaceRoot);
    resolved = await this.resolver.assignProject(resolved);
    const event: ActivityEvent = {
      id: randomId(),
      occurredAt: agentEv.occurredAt,
      source: 'editor',
      type: agentEv.type,
      sessionId: agentEv.sessionId,
      language: agentEv.language,
    };
    if (resolved.projectId) {
      event.projectId = resolved.projectId;
    }
    if (agentEv.type === 'context_start' || agentEv.type === 'heartbeat') {
      this.timer.startSession();
    }
    await this.queue.enqueue(event);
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
    await this.recordQualifyingActivity(doc, { contextChange: true, occurredAtMs: Date.now() });
  }

  /** Activity without a file (terminal, debug, tasks, AI chat) — attribute to workspace project. */
  private async recordWorkspaceActivity(opts?: ActivityOpts): Promise<void> {
    const occurredAtMs = opts?.occurredAtMs ?? Date.now();
    const doc = vscode.window.activeTextEditor?.document;
    if (doc && this.isTrackableUri(doc.uri)) {
      await this.recordQualifyingActivity(doc, { ...opts, occurredAtMs });
      return;
    }

    let resolved = this.resolver.resolveBest();
    resolved = await this.resolver.assignProject(resolved);
    await this.enqueueTransition(() =>
      this.applyResolvedActivity(resolved, undefined, { ...opts, occurredAtMs }),
    );
  }

  private async recordQualifyingActivity(doc: vscode.TextDocument, opts?: ActivityOpts): Promise<void> {
    // Always record — including unfocused windows where agents edit in parallel.
    const occurredAtMs = opts?.occurredAtMs ?? Date.now();
    let resolved = this.resolver.resolveBest(doc);
    resolved = await this.resolver.assignProject(resolved);
    await this.enqueueTransition(() =>
      this.applyResolvedActivity(resolved, doc.languageId, { ...opts, occurredAtMs }),
    );
  }

  private enqueueTransition(fn: () => Promise<void>): Promise<void> {
    this.transitionChain = this.transitionChain.catch(() => undefined).then(fn);
    return this.transitionChain;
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

    const now = opts?.occurredAtMs ?? Date.now();
    this.lastActivityAt = Math.max(this.lastActivityAt, now);
    this.resetIdleTimer();

    if (!this.contextActive) {
      await this.startContext(now);
      return;
    }

    this.timer.startSession();

    const heartbeatDue = now - this.lastHeartbeatAt >= HEARTBEAT_MS;
    if (opts?.forceHeartbeat || opts?.contextChange || projectChanged || heartbeatDue) {
      await this.emitHeartbeat(
        Boolean(opts?.forceHeartbeat || projectChanged || opts?.contextChange),
        now,
      );
    }
  }

  private async startContext(nowMs: number): Promise<void> {
    this.contextActive = true;
    // Window-scoped human session so parallel IDE windows & agent sessions stay distinct.
    this.sessionId = `${this.windowInstanceId}:human:${randomId()}`;
    this.lastHeartbeatAt = 0;
    this.timer.startSession();
    const event = this.buildEvent('context_start', nowMs);
    await this.queue.enqueue(event);
    await this.emitHeartbeat(true, nowMs);
  }

  private async stopContext(reason: string): Promise<void> {
    if (!this.contextActive) {
      return;
    }
    // On idle, bound context_stop to lastActivityAt + 2min tail (never credit 15m of idle time).
    const stopAtMs =
      reason === 'idle' && this.lastActivityAt > 0
        ? Math.min(Date.now(), this.lastActivityAt + IDLE_TAIL_MS)
        : Date.now();
    const event = this.buildEvent('context_stop', stopAtMs);
    await this.queue.enqueue(event);
    this.contextActive = false;
    this.sessionId = undefined;
    this.timer.stopSession();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private async emitHeartbeat(force = false, nowMs = Date.now()): Promise<void> {
    if (!this.contextActive) {
      return;
    }
    if (!force && nowMs - this.lastHeartbeatAt < HEARTBEAT_MS) {
      return;
    }
    this.lastHeartbeatAt = Math.max(this.lastHeartbeatAt, nowMs);
    await this.queue.enqueue(this.buildEvent('heartbeat', nowMs));
  }

  private buildEvent(type: ActivityEvent['type'], occurredAtMs = Date.now()): ActivityEvent {
    const event: ActivityEvent = {
      id: randomId(),
      occurredAt: new Date(occurredAtMs).toISOString(),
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
        void this.enqueueTransition(() => this.stopContext('idle'));
      }
    }, idleMs + 50);
  }

  async dispose(): Promise<void> {
    if (this.agentTickTimer) {
      clearInterval(this.agentTickTimer);
      this.agentTickTimer = undefined;
    }
    this.hookTailer?.dispose();
    this.hookTailer = undefined;
    this.agentTracker?.dispose(Date.now());
    this.agentTracker = undefined;

    await this.enqueueTransition(() => this.stopContext('deactivate'));
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
