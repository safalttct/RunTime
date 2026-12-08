# Runtime

Personal time tracking for coding and Google Meet  
Project brief · v0.1 · 7 December 2026

## Mission

Make project time logging automatic. Runtime records active coding in Cursor and VS Code and time spent in Google Meet, then turns that activity into daily and weekly project logs you can review, correct, and export. History lives in your Supabase Postgres database for **6 months** (not a full year, to limit storage); a daily purge removes older activity and adjustments. Within that window, a new week only changes the date filter.

Runtime takes inspiration from WakaTime’s heartbeat workflow and uses its own interface and branding. The first release serves one account and uses your own backend. It has no dependency on the WakaTime service or CLI.

## What v0.1 includes

| Component | First release |
| --- | --- |
| Cursor and VS Code | One TypeScript extension packaged as a VSIX and tested in both desktop editors. Automatically capture activity by project, editor, language, and coding, debugging, or building category. Show today’s synced coding total and whether events are queued. |
| Chrome | One Manifest V3 extension for Google Meet. Capture time from confirmed join to leave, including calls in background tabs. Show capture state and a manual start or stop fallback when detection fails. |
| Runtime dashboard | An Angular dashboard with Today, This Week, and a custom date range. Show daily totals and a project breakdown for coding, meetings, and combined time. Assign unclassified activity, add missing time, correct entries, and export CSV. |
| Supabase | Auth for the dashboard, a batch ingest Edge Function for extensions, and Postgres for event history, project mappings, and corrections. |

AI versus human line counts, reliable code review classification, calendar auto-mapping, WakaTime history import, and public extension distribution can follow after the core workflow is accurate. Treat editor or AI tooling events as activity signals rather than proof of authorship.

## Technical layout

```text
runtime/
  apps/
    dashboard/          # Angular and Supabase Auth
    editor-extension/   # Desktop Cursor and VS Code adapter
    chrome-extension/   # Google Meet content script and service worker
  packages/
    tracking-core/      # Pure TypeScript event types and normalization
  supabase/
    migrations/
    functions/
      ingest/
```

Use npm workspaces. Keep editor and browser APIs inside their adapters. Store the original events in Postgres and calculate reports from those events and saved corrections. Start with a single shared report query so the dashboard, CSV, and status bar use the same rules. Introduce cached summaries when query performance warrants them.

## Capture and sync

### Cursor and VS Code

Use supported VS Code extension events for editing, selection changes, saves, active editor changes, window focus, and task or debug state. A qualifying interaction starts or continues a coding interval. Send activity heartbeats no more than once every two minutes during normal editing, with immediate events for context changes and stop boundaries. Each IDE window keeps its own coding session so parallel Cursor windows (and background agent edits) track per project; idle timeout — not blur — ends a window’s context. A timer alone cannot keep an unattended editor active.

Resolve a project locally from the Git root or workspace folder. Map multiple folders, worktrees, or repo aliases to a stable Runtime project ID when they belong to the same work project. Keep unresolved activity under Unassigned so it can be mapped later. Collect language IDs by default and keep file-level metadata off. Verify focus changes, saves, debug and task signals, and VSIX installation in both target editors.

### Google Meet

Use a content script scoped to `meet.google.com`. Treat a verified in-call state as the start. A lobby, preview, or open meeting URL produces zero time. Record checkpoints while the call is confirmed, including in a background tab. End capture on leave, navigation away, or tab close when observable. After unexpected termination, close the entry at the last confirmed checkpoint and allow a manual correction. Use a local per-call key to deduplicate tabs within the Chrome profile.

The Chrome extension must be tested against actual Google Meet sessions, including muted calls and background tabs. Meet page controls can change, so keep detection isolated and expose its state in the extension popup. Persist active state and the outbound queue outside the Manifest V3 service worker’s memory. Newly captured meetings start as Unassigned and can be linked to a project in the dashboard.

### Event contract and storage

- Each event has a stable UUID, UTC occurrence timestamp, source, event type, and optional project, language, or opaque session ID. An editor or Meet client persists the ID before its first upload and reuses it on every retry.
- Each client keeps a durable queue. Flush small batches while online, retry transient failures with backoff, and remove rows only after acknowledgement. Surface permanently rejected rows and sync failures. Preserve editor queues across restarts and serialize writes or use separate queue files per editor instance.
- `POST /functions/v1/ingest` authenticates a revocable token per installation, derives owner and device IDs server-side, validates batch limits and event fields, and accepts retries idempotently via a unique `(device_id, event_id)` constraint. Acknowledge already-stored IDs as well as new ones.
- Start with `devices`, `projects`, `project_aliases`, `activity_events`, and `time_adjustments`. Keep token hashes out of dashboard responses. Store IDE tokens in VS Code SecretStorage and Chrome tokens in extension-local storage restricted to trusted extension contexts.
- Use owner-scoped RLS for dashboard data and enforce it on reporting queries. Keep privileged credentials server-side. If the ingest function accepts an opaque bearer token, configure gateway JWT verification for that function accordingly and require the function’s own token check on every request. Derive all totals from authorized data.
- Retain project IDs, language IDs, timestamps, source, and category. The backend receives only normalized metadata. Resolve project folders and discard meeting URLs or codes locally. Capture no source code, participant data, chats, or audio.

## How time is counted

| Case | v0.1 rule |
| --- | --- |
| Coding continuity | Connect consecutive qualifying signals within the same context when they are at most five minutes apart. Count up to an observed stop boundary when it falls within that same gap. A longer silence contributes zero for the unobserved gap. An isolated heartbeat without a usable stop contributes zero. Five minutes is an initial tuning choice. |
| Switching projects | End the old coding context at an observed project switch if it qualifies under the five-minute rule. Start the next interval from its own activity. Keep streams separate when forming intervals so another editor window or device cannot bridge an idle gap. |
| Google Meet | Count from confirmed join to observed leave, with persisted checkpoints for interrupted sessions. |
| Concurrent work | Keep captured coding and meeting durations available for review. For the combined work log, allocate each second once. Meetings take priority over overlapping coding by default. Resolve overlapping editor streams by the latest qualifying activity and overlapping meetings by the earliest confirmed join, with a stable tie-breaker. Apply manual entries to the same allocation and let corrections override attribution. |
| Reporting period | Store UTC and split intervals at local midnight using `Asia/Kolkata` initially. Weeks run Monday–Sunday. Late sync updates the original local dates, including prior weeks. |

Example. Coding from 10:00 to 10:30 with a Google Meet from 10:20 to 10:40 produces 40 minutes in the combined log. Its allocation is 20 minutes of coding and 20 minutes of meetings. The review view still shows 30 minutes of captured coding activity. Dashboard and CSV export use the same combined-time allocation.

CSV fields for work reporting are date, project, coding minutes, meeting minutes, combined minutes, and optional notes. Keep second-level precision internally and round only for display and export.

## Build order and release checks

| Step | Deliverable | Done when |
| --- | --- | --- |
| 1. Foundation | Scaffold the workspace and local Supabase. Create migrations, device enrollment, and batch ingest. Check in an example environment file. | A valid event is stored, retrying the same event leaves one row, revoked tokens fail, and one account cannot read another account’s records. |
| 2. Editor | Ship the shared VSIX with activity capture, project mapping, offline queue, and daily status. | Cursor and VS Code both track two projects, handle a focus switch and idle gap, and sync queued events after an offline restart. |
| 3. Google Meet | Load the unpacked Chrome extension. Test detection, checkpoints, deduplication, and manual fallback. | Lobby time is zero. Actual join and leave produce one entry. Muted and background calls stay tracked, while duplicate tabs and browser restarts produce no duplicate time. |
| 4. Work logs | Ship the Angular views, corrections, project assignment, and CSV export. | Coding during a meeting counts once in the combined total. Midnight splits correctly. Offline events update the correct historical date. Editing an entry or assigning a project produces matching dashboard and CSV totals. |

## Implementation references

- [WakaTime’s public API and heartbeat model](https://wakatime.com/developers) and [open-source VS Code extension](https://github.com/wakatime/vscode-wakatime). If implementation code is reused, retain the upstream BSD-3-Clause notices.
- [VS Code extension API](https://code.visualstudio.com/api/references/vscode-api).
- [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) and [Manifest V3 service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).
- [Google Meet REST API](https://developers.google.com/workspace/meet/api/guides/overview) for evaluating a future integration. The v0.1 Chrome extension detects call state in the browser.
- [Supabase Edge Function authorization headers](https://supabase.com/docs/guides/functions/auth-headers) and [Postgres row level security](https://supabase.com/docs/guides/database/postgres/row-level-security).
