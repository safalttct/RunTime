# Host- and Agent-Agnostic Editor Tracking — Verification Status

Generated after implementing the Host- and Agent-Agnostic Editor Tracking plan.

## Tier 1 — Automated fake-clock & contract tests (completed)

- `apps/editor-extension` `tsc --noEmit` pass.
- `npm test -w @runtime/editor-extension`: timer, queue, agent-tracker, **operation-tracker**, **host-identity**, project-resolver — all pass.
- Concurrent agents + human review: Musandam `600s` with `humanCodingSeconds = 180s`, GTTC-api `360s`, combined `600s` (interval-engine + report-engine).
- Same-provider concurrent runs: independent `sessionId`s, immutable workspace attribution, per-project + combined unions.
- Approval wait with and without `durationMs`: pause closes at `lastEvidenceAt`; resume at approval time so wait is never billed; human review during wait stays separate.
- Overlap dedupe across adapters; emitted events never carry prompt/command/code.
- Loopback sign-in: connect URL binds `callback` + `state` + `clientApp`/`clientVersion`; mismatched state rejected (cross-editor isolation).
- Shared `~/.runtime/agent-hook.mjs` strips prompts/responses/commands/code from spool entries.
- Empty adapter set surfaces **`Agent duration unavailable`**.
- `packages/tracking-core`: queue-core + interval-engine (including human/agent session kinds).
- `scripts/verify-report-engine.mjs`: pass (`sessionKind` preserved through year/midnight clip).

## Tier 2 — Live IDE checks on this workstation (pending)

Install local beta builds only (do **not** bump/release versions until explicitly requested):

1. **Cursor `3.35.4` (Musandam + GTTC-api):** loopback sign-in (`client_app = 'cursor'`, `client_version` set, no jump to VS Code); Cursor Agent with approval wait while reviewing Musandam and editing GTTC-api; compare status bar / `today-summary` / portal to wall clock. Also `GitHub.copilot-chat` in Cursor → honest **Agent duration unavailable** for Copilot while Cursor hooks stay active.
2. **VS Code `1.151.0`:** upgrade local beta from stale `0.1.10`; loopback sign-in must not hijack Cursor; live Copilot Agent via `~/.copilot/hooks/runtime-tracker.json` with tool calls + approval wait; Codeium (unadapted) keeps core tracking and shows **Agent duration unavailable**.

## Tier 3 — Pending host-specific access

- **Antigravity IDE:** pending local binary; verify `client_app = 'antigravity'`, loopback (bypass broken `antigravity://`), core signals, agent hooks or Tier C fallback.
- **Grok Build / rebranded Cursor:** pending host launch; verify `appName`, hook dirs, paired session/queue retention across rename.
- **Claude Code CLI/Extension:** pending `~/.claude`; verify `ClaudeHooksAdapter` + cross-hook dedupe with VS Code.

## Timing & privacy (shipped)

- Human: 60s blur, 5m idle, 0s tail; operations/agents: 2m evidence heartbeats, 60s approval pause, 5m stale close; timer ticks never create work.
- Confirmed lifecycle evidence only for agent duration; unknown agents never infer duration from chat focus, bulk writes, or extension presence.
- Aggregation: per-project union keeps concurrent effort; cross-project union for combined; additive `humanCodingSeconds` / `operationCodingSeconds`.
