# Cross-IDE Activity Tracking — Verification Status

Generated after implementing the Reliable Cross-IDE Activity Tracking plan.

## Tier 1 — Automated (completed on this machine)

- `packages/tracking-core`: queue-core + interval-engine (12 tests), including canonical 10:00–10:30 acceptance fixture (A=1080s, B=600s, summed=1680s, combined=1200s).
- `scripts/verify-report-engine.mjs`: pass (overlap unions, midnight split, idle+wake, manual overlap).
- `apps/editor-extension`: timer, queue, agent-tracker (Windows `/d:/` path match, approval pause, no timer-tick heartbeats), project-resolver — all pass; `tsc --noEmit` pass.
- `apps/visual-studio-extension`: 31 Core tests pass (includes `IsIgnoredBuildPath(null)` and human+:op: overlap).
- `apps/android-studio-plugin`: `:core:test` pass via Gradle 8.10.2.
- Follow-up parity: `antigravity` accepted by `pair-complete` / `enroll-device` / portal `targetForDevice`; Cursor hooks install before the today-summary probe; agent `context_stop` stops the live timer when no human/op/agent session remains.
- Portal browsing-options tests that call `buildReport(..., browsingEnabled)` remain pre-existing failures on `development` HEAD (browsing is attached in `report-request.ts`, not `buildReport`); the teams coding overlap case was updated for the 5m gap rule and passes.

## Tier 2 — Live IDE checks on this machine (pending manual install)

Install local beta builds (do **not** bump/release versions until explicitly requested):

1. **Cursor 3.35.4**: pack/install editor VSIX; open Musandam + GTTC-api; run agent with approval pause in Musandam while editing GTTC-api; confirm both projects accrue and combined union equals wall clock. See also `docs/verification-multi-ide-agent-tracking.md`.
2. **VS Code 1.151.0**: update from stale 0.1.10 to local beta; two-window task/shell + edit test; Copilot hooks + Codeium Tier C fallback.
3. **Visual Studio 18**: local beta VSIX; MSBuild/Test Explorer in instance A + edit/diff/debug step in instance B.

## Tier 3 — Pending host access

- **Android Studio**: not installed on this workstation — live two-project Gradle/Flutter/hot-reload/emulator-exclusion check pending.
- **Antigravity**: no VSIX installed — install beta, confirm `client_app = 'antigravity'`, editor/diff/terminal signals, loopback sign-in.
- **Grok Build / Claude Code**: pending host installs — see `docs/verification-multi-ide-agent-tracking.md`.

## Timing rule (shipped)

- Human: 60s blur grace, 5m focused idle, `context_stop` at `lastActivityAt`, 0s idle tail.
- Operations/agents: continue under originating project; 2m evidence heartbeats; pause approval waits; stop on completion/cancel/failure; timer ticks never create work.
- Aggregation: per-project union keeps concurrent effort; cross-project union for member combined total; git milestones remain zero-duration.
