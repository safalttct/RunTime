import * as vscode from 'vscode';
import { formatTimerLabel } from './codingTimer';
import type { EventQueue } from './queue';
import type { ResolvedProject } from './projectResolver';

export class StatusBarController {
  private readonly codingItem: vscode.StatusBarItem;
  private readonly projectItem: vscode.StatusBarItem;
  private readonly syncItem: vscode.StatusBarItem;
  private signedIn = false;
  private todaySeconds = 0;
  private timerActive = false;
  private lastProject: ResolvedProject | undefined;

  constructor(private readonly queue: EventQueue) {
    this.codingItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.projectItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
    this.syncItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);

    this.codingItem.name = 'runtimeToday';
    this.projectItem.name = 'runtimeProject';
    this.syncItem.name = 'runtimeSync';

    // Blue prominent chip — closest built-in match to the product timer bar.
    this.codingItem.backgroundColor = new vscode.ThemeColor('statusBarItem.remoteBackground');
    this.codingItem.color = new vscode.ThemeColor('statusBarItem.remoteForeground');
  }

  show(): void {
    this.codingItem.show();
    this.projectItem.show();
    this.syncItem.show();
    this.refresh();
  }

  hide(): void {
    this.codingItem.hide();
    this.projectItem.hide();
    this.syncItem.hide();
  }

  setSignedIn(value: boolean): void {
    this.signedIn = value;
    this.refresh();
  }

  setTimer(seconds: number, active: boolean): void {
    this.todaySeconds = Math.max(0, seconds);
    this.timerActive = active;
    this.refresh();
  }

  setProject(project: ResolvedProject): void {
    this.lastProject = project;
    this.renderProject();
  }

  refresh(): void {
    if (!this.signedIn) {
      this.codingItem.text = '$(account) Sign in to RunTime';
      this.codingItem.tooltip = 'Sign in with your RunTime account (same login as the Chrome extension).';
      this.codingItem.command = 'runtime.signIn';

      this.projectItem.text = '$(repo) Sign in to assign';
      this.projectItem.tooltip = 'Sign in so Runtime can map this git repo to a project.';
      this.projectItem.command = 'runtime.signIn';

      this.syncItem.text = '$(circle-slash) Sign in';
      this.syncItem.tooltip = 'Click to Sign in to RunTime.';
      this.syncItem.command = 'runtime.signIn';
      return;
    }

    const label = formatTimerLabel(this.todaySeconds, { active: this.timerActive });
    this.codingItem.text = `$(history) ${label}`;
    this.codingItem.tooltip = this.timerActive
      ? `Coding today · live · ${label}\nTracks this window’s project; other Cursor windows track in parallel\nClick to open RunTime in your browser`
      : `Coding today · ${label}\nClick to open RunTime in your browser`;
    this.codingItem.command = 'runtime.openDashboard';

    this.renderProject();

    const state = this.queue.syncState;
    const icon =
      state === 'syncing'
        ? '$(sync~spin)'
        : state === 'error'
          ? '$(error)'
          : state === 'offline'
            ? '$(circle-slash)'
            : '$(check)';
    const syncLabel =
      state === 'syncing'
        ? 'Syncing'
        : state === 'error'
          ? 'Sync error'
          : state === 'offline'
            ? 'Offline'
            : 'Synced';
    this.syncItem.text = `${icon} ${syncLabel}`;
    this.syncItem.tooltip = this.queue.lastError ?? 'Runtime event sync status.';
    this.syncItem.command = 'runtime.showStatus';
  }

  private renderProject(): void {
    if (!this.signedIn) {
      this.projectItem.text = '$(repo) Sign in to assign';
      this.projectItem.tooltip = 'Sign in so Runtime can map this git repo to a project.';
      this.projectItem.command = 'runtime.signIn';
      return;
    }

    const project = this.lastProject;
    if (!project) {
      this.projectItem.text = '$(repo) Unassigned';
      this.projectItem.tooltip = 'Open a file in a git repo to assign a project.';
      this.projectItem.command = 'runtime.showStatus';
      return;
    }

    const idHint = project.projectId ? '' : ' (unassigned)';
    this.projectItem.text = `$(repo) ${project.label}${idHint}`;
    this.projectItem.tooltip = project.repoName
      ? `Git repo: ${project.repoName}`
      : (project.gitRoot ?? project.workspaceFolder ?? project.label);
    this.projectItem.command = 'runtime.showStatus';
  }

  dispose(): void {
    this.codingItem.dispose();
    this.projectItem.dispose();
    this.syncItem.dispose();
  }
}
