import type { ActivityEvent } from '@runtime/tracking-core';
import * as vscode from 'vscode';
import type { CodingTimer } from './codingTimer';
import type { EventQueue } from './queue';
import type { ProjectResolver, ResolvedProject } from './projectResolver';
import { randomId } from './uuid';

/** No qualifying activity for this long → stop the live project timer. */
export const IDLE_MS = 5 * 60_000;
const HEARTBEAT_MS = 2 * 60_000;

export class ActivityCollector {
  private contextActive = false;
  private sessionId: string | undefined;
  private lastActivityAt = 0;
  private lastHeartbeatAt = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private focused = true;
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
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.scheme === 'file') {
        void this.recordQualifyingActivity(e.document);
      }
    });
    vscode.workspace.onDidSaveTextDocument((doc) => {
      void this.recordQualifyingActivity(doc, { forceHeartbeat: true });
    });
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void this.handleActiveEditorChange(editor);
    });
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void this.refreshProjectAssignment();
    });
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) {
        this.focused = false;
        void this.stopContext('focus_loss');
      } else {
        this.focused = true;
        void this.handleActiveEditorChange(vscode.window.activeTextEditor);
      }
    });

    void this.refreshProjectAssignment();
    void this.handleActiveEditorChange(vscode.window.activeTextEditor);
  }

  private async handleActiveEditorChange(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!this.focused) {
      return;
    }
    const doc = editor?.document;
    if (!doc || doc.uri.scheme !== 'file') {
      if (this.contextActive) {
        await this.stopContext('no_editor');
      }
      // Keep project label from workspace root even without an active file.
      void this.refreshProjectAssignment();
      return;
    }
    await this.recordQualifyingActivity(doc, { contextChange: true });
  }

  private async recordQualifyingActivity(
    doc: vscode.TextDocument,
    opts?: { contextChange?: boolean; forceHeartbeat?: boolean },
  ): Promise<void> {
    if (!this.focused) {
      return;
    }

    let resolved = this.resolver.resolveBest(doc);
    resolved = await this.resolver.assignProject(resolved);
    const language = doc.languageId;
    const projectChanged =
      resolved.projectId !== this.currentProject.projectId ||
      resolved.label !== this.currentProject.label;

    if (projectChanged && this.contextActive) {
      await this.stopContext('project_switch');
    }

    this.currentProject = resolved;
    this.currentLanguage = language;
    this.onProjectChange(resolved);

    const now = Date.now();
    this.lastActivityAt = now;
    this.resetIdleTimer();

    if (!this.contextActive) {
      await this.startContext();
    } else if (opts?.contextChange && !projectChanged) {
      // Same project: keep the live timer running; only refresh language/heartbeat.
      this.timer.startSession();
    }

    const heartbeatDue = now - this.lastHeartbeatAt >= HEARTBEAT_MS;
    if (opts?.forceHeartbeat || heartbeatDue) {
      await this.emitHeartbeat();
    }
  }

  private async startContext(): Promise<void> {
    this.contextActive = true;
    this.sessionId = randomId();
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
      language: this.currentLanguage,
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
    this.idleTimer = setTimeout(() => {
      const idleFor = Date.now() - this.lastActivityAt;
      if (idleFor >= IDLE_MS) {
        void this.stopContext('idle');
      }
    }, IDLE_MS + 50);
  }

  async dispose(): Promise<void> {
    await this.stopContext('deactivate');
  }
}