import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentHookSignal } from './agentTracker';

const RUNTIME_DIR = path.join(os.homedir(), '.runtime');
const HOOK_SCRIPT_PATH = path.join(RUNTIME_DIR, 'cursor-agent-hook.mjs');
const SPOOL_FILE_PATH = path.join(RUNTIME_DIR, 'agent-events.ndjson');
const CURSOR_HOOKS_JSON = path.join(os.homedir(), '.cursor', 'hooks.json');
const MAX_SPOOL_BYTES = 512 * 1024;

const HOOK_EVENTS = [
  'sessionStart',
  'sessionEnd',
  'beforeSubmitPrompt',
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
  'stop',
] as const;

const HOOK_SCRIPT_SOURCE = `// Managed by RunTime editor extension. Fail-open, metadata-only Cursor Agent hook.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const spool = path.join(os.homedir(), '.runtime', 'agent-events.ndjson');

function hash12(v) {
  if (typeof v !== 'string' || !v) return '';
  return crypto.createHash('sha256').update(v).digest('hex').slice(0, 12);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const p = raw.trim() ? JSON.parse(raw) : {};
    const entry = {
      ts: Date.now(),
      event: typeof p.hook_event_name === 'string' ? p.hook_event_name : 'unknown',
      workspaceRoots: Array.isArray(p.workspace_roots) ? p.workspace_roots.filter((x) => typeof x === 'string') : [],
      conversationHash: hash12(p.conversation_id),
      generationHash: hash12(p.generation_id) || null,
      status: typeof p.status === 'string' ? p.status : null,
      toolName: typeof p.tool_name === 'string' ? p.tool_name : null,
    };
    fs.mkdirSync(path.dirname(spool), { recursive: true });
    fs.appendFileSync(spool, JSON.stringify(entry) + '\\n', 'utf8');
  } catch {
    // fail open
  }
  process.stdout.write('{}\\n');
  process.exit(0);
});
`;

function hookCommandString(): string {
  const normalized = HOOK_SCRIPT_PATH.replace(/\\/g, '/');
  return `node "${normalized}"`;
}

/**
 * Install/refresh the local fail-open Cursor hook script and merge it into ~/.cursor/hooks.json
 * without disturbing any unrelated user hooks.
 */
export function ensureCursorAgentHooksInstalled(): void {
  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    fs.writeFileSync(HOOK_SCRIPT_PATH, HOOK_SCRIPT_SOURCE, 'utf8');

    fs.mkdirSync(path.dirname(CURSOR_HOOKS_JSON), { recursive: true });
    let config: { version?: number; hooks?: Record<string, Array<{ command?: string; timeout?: number }>> } = {
      version: 1,
      hooks: {},
    };
    if (fs.existsSync(CURSOR_HOOKS_JSON)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(CURSOR_HOOKS_JSON, 'utf8')) as typeof config;
        if (parsed && typeof parsed === 'object') {
          config = { version: parsed.version ?? 1, hooks: { ...(parsed.hooks ?? {}) } };
        }
      } catch {
        // Keep fresh config if existing file was invalid JSON.
      }
    }

    const cmd = hookCommandString();
    const hooks = config.hooks ?? {};
    for (const ev of HOOK_EVENTS) {
      const list = Array.isArray(hooks[ev]) ? hooks[ev] : [];
      // Remove any stale RunTime probe or previous RunTime hook entry before adding current one.
      const filtered = list.filter(
        (h) =>
          typeof h?.command !== 'string' ||
          (!h.command.includes('cursor-agent-hook.mjs') && !h.command.includes('runtime-hook-probe.mjs')),
      );
      filtered.push({ command: cmd, timeout: 3 });
      hooks[ev] = filtered;
    }
    config.hooks = hooks;
    fs.writeFileSync(CURSOR_HOOKS_JSON, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  } catch {
    // Non-fatal: human editing tracking still works if hooks cannot be written.
  }
}

/**
 * Tails ~/.runtime/agent-events.ndjson from the current EOF and forwards new hook signals
 * to the window's AgentTracker.
 */
export class CursorHookTailer {
  private offset = 0;
  private remainder = '';
  private watcher: fs.FSWatcher | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly onSignal: (signal: AgentHookSignal) => void) {}

  start(): void {
    try {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
      if (!fs.existsSync(SPOOL_FILE_PATH)) {
        fs.writeFileSync(SPOOL_FILE_PATH, '', 'utf8');
      }
      const stat = fs.statSync(SPOOL_FILE_PATH);
      // Truncate oversized spool on startup so it never grows unbounded.
      if (stat.size > MAX_SPOOL_BYTES) {
        fs.writeFileSync(SPOOL_FILE_PATH, '', 'utf8');
        this.offset = 0;
      } else {
        this.offset = stat.size;
      }

      this.watcher = fs.watch(SPOOL_FILE_PATH, () => {
        this.readNewLines();
      });
    } catch {
      // Fallback to polling below.
    }

    this.pollTimer = setInterval(() => {
      this.readNewLines();
    }, 3_000);
  }

  private readNewLines(): void {
    try {
      if (!fs.existsSync(SPOOL_FILE_PATH)) {
        return;
      }
      const stat = fs.statSync(SPOOL_FILE_PATH);
      if (stat.size < this.offset) {
        this.offset = 0;
        this.remainder = '';
      }
      if (stat.size === this.offset) {
        return;
      }
      const length = stat.size - this.offset;
      const fd = fs.openSync(SPOOL_FILE_PATH, 'r');
      const buf = Buffer.alloc(length);
      try {
        fs.readSync(fd, buf, 0, length, this.offset);
      } finally {
        fs.closeSync(fd);
      }
      this.offset = stat.size;

      const chunk = this.remainder + buf.toString('utf8');
      const lines = chunk.split('\n');
      this.remainder = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as AgentHookSignal;
          if (parsed && typeof parsed.event === 'string' && Array.isArray(parsed.workspaceRoots)) {
            this.onSignal(parsed);
          }
        } catch {
          // Ignore malformed line.
        }
      }
    } catch {
      // Ignore transient file read errors.
    }
  }

  dispose(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }
}
