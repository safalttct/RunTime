# RunTime

Private team time tracker for coding (Cursor / VS Code) and Google Meet. Work history lives in your own Supabase Postgres database and is retained for **6 months** (older activity is purged to limit database size).

Production portal: **https://myruntime.vercel.app**

## Requirements

- Node.js **22.22.3+**, **24.15+**, or **26+** (see `.nvmrc`; Angular 22 does not support Node 23)
- npm 10+

## Layout

```text
.
  apps/
    portal/              # Angular signup/login, member + admin shells, reports
    editor-extension/    # Cursor / VS Code collector (VSIX)
    chrome-extension/    # Google Meet MV3 collector
  packages/
    brand/               # Cream / ink / burnt-orange kit + logos
    tracking-core/       # Shared activity / pairing / ingest types
  assets/                # Source brand kit
  supabase/
    migrations/          # Versioned SQL (teams → devices → events)
    functions/           # captcha, pair-*, ingest, report
  docs/
    rollout.md           # Production deploy checklist (apply only when approved)
    verification-matrix.md
```

## Install

```bash
npm install
npm run build
```

## Portal

1. Copy `apps/portal/.env.example` → `apps/portal/.env.local` with `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` only.
2. `npm start` → http://localhost:4200
3. Routes: `/signup`, `/login`, `/app` (member), `/admin` (admin).

Never put the service-role key in portal or Vercel frontend env.

## Auth direction

Email accounts are created only through Edge Function `signup` (CAPTCHA). Auth `POST /auth/v1/signup` for email stays disabled so CAPTCHA cannot be bypassed. Confirm-email is off. New users auto-join the `default` team as **Member**. First Admin is bootstrapped with `supabase/docs/admin-bootstrap.sql`. Optional Google/GitHub OAuth when providers are configured (buttons hidden otherwise).

Exact hosted settings: `docs/auth-settings.md`. Rollout remains manual: `docs/rollout.md`.

## Extensions

- Editor: `npm run build -w @runtime/editor-extension` then F5 / `npm run package -w @runtime/editor-extension`
- Chrome: `npm run build -w @runtime/chrome-extension` then Load unpacked → `apps/chrome-extension/dist`
- Pair from portal **Devices** using a short code

## Scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Portal dev server |
| `npm run build` | Brand, tracking-core, portal, both extensions |
| `npm run typecheck` / `npm run lint` | Workspace checks |

## Production

See `docs/rollout.md` and `docs/verification-matrix.md`. Do not deploy migrations or Edge Functions until explicitly approved.
