/**
 * Pure, fake-clock-testable state machine for Cursor Agent lifecycle tracking.
 *
 * Design:
 * - Distinguishes a submitted prompt (`beforeSubmitPrompt`) from confirmed agent execution
 *   (`preToolUse`, `postToolUse`, `beforeShellExecution`, `afterShellExecution`,
 *   `afterFileEdit`, `afterAgentThought`, `afterAgentResponse`, `subagentStart`, `subagentStop`).
 * - Emits heartbeats every HEARTBEAT_MS while agent execution is active (including when the
 *   Cursor window is unfocused or editing unopened files).
 * - Ends immediately on `stop` (completed/aborted/error) or `sessionEnd`.
 * - Bounds approval waits and crashes/missing-stop events at `lastEvidenceAt` so waiting for
 *   user input or leaving Cursor open never inflates agent time.
 */

export const AGENT_HEARTBEAT_MS = 2 * 60_000;
/** Max wait in a pending tool/shell call (e.g., approval wait) before pausing at lastEvidenceAt. */
export const AGENT_APPROVAL_TIMEOUT_MS = 3 * 60_000;
/** Max silence during agent thinking/streaming before closing at lastEvidenceAt (missing stop/crash). */
export const AGENT_STALE_TIMEOUT_MS = 5 * 60_000;
export const AGENT_LANGUAGE = 'cursor-agent';

export type AgentHookEventName =
  | 'sessionStart'
  | 'sessionEnd'
  | 'beforeSubmitPrompt'
  | 'preToolUse'
  | 'postToolUse'
  | 'postToolUseFailure'
  | 'beforeShellExecution'
  | 'afterShellExecution'
  | 'beforeMCPExecution'
  | 'afterMCPExecution'
  | 'afterFileEdit'
  | 'afterAgentThought'
  | 'afterAgentResponse'
  | 'subagentStart'
  | 'subagentStop'
  | 'stop';

export interface AgentHookSignal {
  ts: number;
  event: AgentHookEventName | string;
  workspaceRoots: string[];
  conversationHash: string;
  generationHash?: string | null;
  status?: string | null;
  toolName?: string | null;
}

export interface AgentEmittedEvent {
  type: 'context_start' | 'heartbeat' | 'context_stop';
  occurredAt: string;
  sessionId: string;
  language: string;
  workspaceRoot: string;
}

interface ActiveRun {
  conversationHash: string;
  sessionId: string;
  workspaceRoot: string;
  startedAt: number;
  lastEvidenceAt: number;
  lastHeartbeatAt: number;
  /** True while inside preToolUse / beforeShellExecution / beforeMCPExecution (may pause for approval). */
  awaitingToolResult: boolean;
}

const EXECUTION_START_OR_CONTINUE = new Set<string>([
  'preToolUse',
  'postToolUse',
  'postToolUseFailure',
  'beforeShellExecution',
  'afterShellExecution',
  'beforeMCPExecution',
  'afterMCPExecution',
  'afterFileEdit',
  'afterAgentThought',
  'afterAgentResponse',
  'subagentStart',
  'subagentStop',
]);

const TOOL_START_EVENTS = new Set<string>([
  'preToolUse',
  'beforeShellExecution',
  'beforeMCPExecution',
]);

const TOOL_END_EVENTS = new Set<string>([
  'postToolUse',
  'postToolUseFailure',
  'afterShellExecution',
  'afterMCPExecution',
  'afterFileEdit',
]);

export function normalizeFsPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export class AgentTracker {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly pendingPrompts = new Map<string, { ts: number; workspaceRoot: string }>();

  constructor(
    private readonly windowInstanceId: string,
    private readonly getWorkspaceRoots: () => string[],
    private readonly onEvent: (ev: AgentEmittedEvent) => void,
    private readonly onHumanPrompt?: (workspaceRoot: string, ts: number) => void,
  ) {}

  get activeCount(): number {
    return this.runs.size;
  }

  /** Match the first signal workspaceRoot that belongs to this Cursor window. */
  private matchWindowWorkspace(signalRoots: readonly string[]): string | undefined {
    const windowRoots = this.getWorkspaceRoots();
    if (windowRoots.length === 0 || signalRoots.length === 0) {
      return undefined;
    }
    const normalizedWindow = windowRoots.map((r) => ({ raw: r, norm: normalizeFsPath(r) }));
    for (const sr of signalRoots) {
      const normSr = normalizeFsPath(sr);
      const hit = normalizedWindow.find(
        (w) => w.norm === normSr || normSr.startsWith(`${w.norm}/`) || w.norm.startsWith(`${normSr}/`),
      );
      if (hit) {
        return hit.raw;
      }
    }
    return undefined;
  }

  handleSignal(signal: AgentHookSignal): void {
    const workspaceRoot = this.matchWindowWorkspace(signal.workspaceRoots);
    if (!workspaceRoot) {
      return;
    }
    const conv = signal.conversationHash || 'default';
    const now = Number.isFinite(signal.ts) ? signal.ts : Date.now();

    if (signal.event === 'beforeSubmitPrompt') {
      // Record prompt submission as human activity; do not start agent execution until confirmed.
      this.pendingPrompts.set(conv, { ts: now, workspaceRoot });
      this.onHumanPrompt?.(workspaceRoot, now);
      return;
    }

    if (signal.event === 'stop' || signal.event === 'sessionEnd') {
      this.pendingPrompts.delete(conv);
      this.closeRun(conv, now);
      return;
    }

    if (!EXECUTION_START_OR_CONTINUE.has(signal.event)) {
      return;
    }

    let run = this.runs.get(conv);
    if (!run) {
      const prompt = this.pendingPrompts.get(conv);
      // If a prompt was submitted shortly before (< 60s), anchor start to the first confirmed execution.
      this.pendingPrompts.delete(conv);
      const startTs = prompt && now - prompt.ts >= 0 && now - prompt.ts <= 60_000 ? now : now;
      run = {
        conversationHash: conv,
        sessionId: `${this.windowInstanceId}:agent:${conv}`,
        workspaceRoot,
        startedAt: startTs,
        lastEvidenceAt: now,
        lastHeartbeatAt: now,
        awaitingToolResult: TOOL_START_EVENTS.has(signal.event),
      };
      this.runs.set(conv, run);
      this.onEvent({
        type: 'context_start',
        occurredAt: new Date(startTs).toISOString(),
        sessionId: run.sessionId,
        language: AGENT_LANGUAGE,
        workspaceRoot: run.workspaceRoot,
      });
      this.onEvent({
        type: 'heartbeat',
        occurredAt: new Date(startTs).toISOString(),
        sessionId: run.sessionId,
        language: AGENT_LANGUAGE,
        workspaceRoot: run.workspaceRoot,
      });
      return;
    }

    run.lastEvidenceAt = Math.max(run.lastEvidenceAt, now);
    if (TOOL_START_EVENTS.has(signal.event)) {
      run.awaitingToolResult = true;
    } else if (TOOL_END_EVENTS.has(signal.event)) {
      run.awaitingToolResult = false;
    }

    if (now - run.lastHeartbeatAt >= AGENT_HEARTBEAT_MS) {
      run.lastHeartbeatAt = now;
      this.onEvent({
        type: 'heartbeat',
        occurredAt: new Date(now).toISOString(),
        sessionId: run.sessionId,
        language: AGENT_LANGUAGE,
        workspaceRoot: run.workspaceRoot,
      });
    }
  }

  /** Periodic tick (e.g. every 30s) to emit background heartbeats or bound approval waits / missing stops. */
  tick(now = Date.now()): void {
    for (const [conv, run] of [...this.runs.entries()]) {
      const silenceMs = now - run.lastEvidenceAt;
      const limitMs = run.awaitingToolResult ? AGENT_APPROVAL_TIMEOUT_MS : AGENT_STALE_TIMEOUT_MS;
      if (silenceMs >= limitMs) {
        // Bound interval at last reliable evidence (never count approval waits or crash silence).
        this.closeRun(conv, run.lastEvidenceAt);
        continue;
      }
      if (!run.awaitingToolResult && now - run.lastHeartbeatAt >= AGENT_HEARTBEAT_MS) {
        run.lastHeartbeatAt = now;
        this.onEvent({
          type: 'heartbeat',
          occurredAt: new Date(now).toISOString(),
          sessionId: run.sessionId,
          language: AGENT_LANGUAGE,
          workspaceRoot: run.workspaceRoot,
        });
      }
    }
  }

  dispose(now = Date.now()): void {
    for (const conv of [...this.runs.keys()]) {
      const run = this.runs.get(conv);
      this.closeRun(conv, run ? Math.min(now, run.lastEvidenceAt) : now);
    }
    this.pendingPrompts.clear();
  }

  private closeRun(conv: string, stopAtMs: number): void {
    const run = this.runs.get(conv);
    if (!run) {
      return;
    }
    this.runs.delete(conv);
    const boundedStop = Math.max(run.startedAt, stopAtMs);
    this.onEvent({
      type: 'context_stop',
      occurredAt: new Date(boundedStop).toISOString(),
      sessionId: run.sessionId,
      language: AGENT_LANGUAGE,
      workspaceRoot: run.workspaceRoot,
    });
  }
}
