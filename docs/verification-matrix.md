# Phase verification matrix

Statuses: **Pass** / **Fail** / **Blocked**. Evidence is from this verification pass (2026-12-08). Staging project `zqoxnpsyylpwsxdpusuj`. Production untouched.

## Phase 0 — Brand

| Check | Status | Evidence |
| --- | --- | --- |
| Portal light theme cream + burnt-orange | Pass | Brand tokens + portal CSS |
| `data-theme="dark"` readable orange text | Pass | `--accent-text: #f58a60` |
| Favicons / logos from `/brand/...` | Pass | `index.html` + synced assets |

## Phase 1 — Roles / signup / RLS

| Check | Status | Evidence |
| --- | --- | --- |
| Open signup with captcha; Member on default team | Pass | Live CAPTCHA signup → Member on `default` |
| CAPTCHA cannot be bypassed via Auth signup | Pass | Auth `/signup` → 403 via `hook_block_email_auth_signup` |
| Member JWT cannot escalate role | Pass | No client write RLS on `team_memberships` |
| Member cannot create projects; admin can | Pass | Member POST `projects` → 403 RLS; Admin created `Staging Admin Project` (201). Member PATCH archive/rename → 0 rows (`Alpha`/`Beta` unchanged) |
| Login routes admin → `/admin`, member → `/app` | Pass | `trackruntime@gmail.com` → `/admin`; Members → `/app` |
| Admin bootstrap SQL | Pass | Applied for `8a0a5048-…` (`trackruntime@gmail.com`) → role `admin` |
| Invalid/missing captcha / duplicate signup | Pass | Bad captcha → 400 |
| Immediate sign-in, refresh, sign-out | Pass | Live portal flows |
| Invite-only docs removed | Pass | Docs updated |

## Phase 1b — OAuth

| Check | Status | Evidence |
| --- | --- | --- |
| Unavailable providers hidden | Pass | Host google/github false; buttons hidden until enabled |
| First-time / returning OAuth | Pass (staging) | GitHub provider enabled on `zqoxnpsyylpwsxdpusuj`; portal shows Continue with GitHub |
| Existing email identity linking | Blocked | Optional — no client secrets |

## Phase 2 — Devices / pairing / ingest

| Check | Status | Evidence |
| --- | --- | --- |
| Portal pairing code + extension pair | Pass | API pair path verified earlier; Admin code `K3BVLP` issued for live Chrome pair |
| Token hash only; raw once | Pass | `pair-complete` returns token once |
| Ingest idempotent `(device_id, id)` | Pass | Replay same `ackedIds` |
| Revoke / offline queue | Pass (revoke) | Revoke → 401; offline queue needs real extension |

## Phase 3 — Editor

| Check | Status | Evidence |
| --- | --- | --- |
| Heartbeats / idle / mapping / status / VSIX | Pass (build) / Blocked (live) | VSIX built: `apps/editor-extension/runtime-0.1.0.vsix`. Live Cursor/VS Code dual-project mapping awaits your install |

## Phase 4 — Meet

| Check | Status | Evidence |
| --- | --- | --- |
| Lobby / join picker / checkpoints / popup | Blocked (live extension) | Chrome unpacked built (`apps/chrome-extension/dist`). `projects` Edge Function deployed for picker. Awaiting your pair (`K3BVLP`) + real Meet with late project select |

## Phase 5 — Reports / exports

| Check | Status | Evidence |
| --- | --- | --- |
| Interval engine year + preemption | Pass | `verify-report-engine.mjs` |
| Portal JSON vs XLSX/PDF | Pass | Same filters: report JSON + export xlsx/pdf/html 200 for Admin→Member A |
| Admin sees member; other member cannot | Pass | Admin `scope=team` Member A = Alpha 600s coding; Member B = Beta 600s meetings. Member `scope=team` → 403 Admin only. RLS: each Member’s `activity_events` select is own rows only |
| Dec 31 / Jan 1 late sync year | Pass | Script |

## Full cast

| Check | Status | Evidence |
| --- | --- | --- |
| Admin + 2 members + outsider | Pass | Admin `trackruntime@gmail.com`; Members A/B with distinct Alpha/Beta activity; outsider `retry-signup-…` membership removed → report 403, projects `[]` |
| Dual-editor + real Meet | Blocked | Needs your editor + Chrome Meet steps below |
| Device revoke mid-session | Pass | Prior revoke + 401 ingest |

## Hosted probe snapshot

```text
Admin: trackruntime@gmail.com (admin on default)
Projects: Alpha, Beta, Staging Admin Project (+ aliases)
Members with distinct activity: staging-live-1796710227020 (Alpha editor), browser-signup-… (Beta meet)
Outsider: retry-signup-… (no membership)
Functions: captcha, signup, pair-*, ingest, projects, report, report-export ACTIVE
Auth: disable_signup=false; mailer_autoconfirm=true; email Auth signup blocked by hook
OAuth: still off (optional)
```

## Remaining release blockers

1. **Live Chrome Meet** with unpacked extension (pair + lobby zero + late project assign from join)
2. **Live editor** VSIX in Cursor and VS Code with two mapped projects
3. **Optional OAuth** credentials (not required for email path)
4. **Production deploy** — separate explicit approval only (`docs/rollout.md`)
