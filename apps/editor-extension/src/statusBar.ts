import * as vscode from 'vscode';
import { formatTimerLabel } from './codingTimer';
import type { EventQueue } from './queue';
import type { ResolvedProject } from './projectResolver';

function projectKey(projectId: string | null | undefined): string {
  return projectId ?? '';
}

export class StatusBarController {
  private readonly codingItem: vscode.StatusBarItem;
  private readonly projectItem: vscode.StatusBarItem;
  private readonly syncItem: vscode.StatusBarItem;
  private signedIn = false;
  /** All-projects coding total for today (tooltip). */
  private todayTotalSeconds = 0;
  /** Settled coding seconds by project id (empty string = Unassigned). */
  private byProject = new Map<string, number>();
  private currentProjectKey = '';
  private timerActive = false;
  private liveElapsed = 0;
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

  /**
   * @param totalSeconds today across all projects (for tooltip)
   * @param active whether this window has a live coding session
   * @param liveElapsed live session seconds to add onto the current project only
   */
  setTimer(totalSeconds: number, active: boolean, liveElapsed = 0): void {
    // Fold the finished live slice into this project's settled total until the next API hydrate.
    if (this.timerActive && !active && this.liveElapsed > 0) {
      const prev = this.byProject.get(this.currentProjectKey) ?? 0;
      this.byProject.set(this.currentProjectKey, prev + this.liveElapsed);
    }
    this.todayTotalSeconds = Math.max(0, totalSeconds);
    this.timerActive = active;
    this.liveElapsed = Math.max(0, liveElapsed);
    this.refresh();
  }

  /** Replace per-project settled totals from today-summary. */
  setProjectBreakdown(
    projects: readonly { projectId: string | null; codingSeconds: number }[],
  ): void {
    this.byProject = new Map();
    for (const row of projects) {
      const key = projectKey(row.projectId);
      this.byProject.set(key, Math.max(0, Math.floor(row.codingSeconds)));
    }
    this.refresh();
  }

  setProject(project: ResolvedProject): void {
    this.lastProject = project;
    this.currentProjectKey = projectKey(project.projectId);
    this.renderProject();
    this.refresh();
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

    // Always show THIS window's project today (0 if never coded here), never the all-projects total.
    const settled = this.byProject.get(this.currentProjectKey) ?? 0;
    const shown = settled + (this.timerActive ? this.liveElapsed : 0);
    const label = formatTimerLabel(shown, { active: this.timerActive });
    const allLabel = formatTimerLabel(this.todayTotalSeconds);
    const projectName = this.lastProject?.label ?? 'Unassigned';

    this.codingItem.text = `$(history) ${label}`;
    this.codingItem.tooltip = this.timerActive
      ? `${projectName} today · live · ${label}\nAll projects today · ${allLabel}\nClick to open RunTime`
      : `${projectName} today · ${label}\nAll projects today · ${allLabel}\nClick to open RunTime`;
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
