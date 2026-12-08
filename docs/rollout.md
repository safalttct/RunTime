# RunTime production rollout

Document only until deploy is explicitly approved. Do **not** apply these to production without a separate go-ahead.

## Prerequisites

- Hosted Supabase project configured (`SUPABASE_URL`, anon/publishable key, service role).
- Vercel project for `apps/portal` with public env only (URL + publishable key).
- Never put service-role keys or DB passwords in Git or Vercel frontend env.

## Exact Auth settings

See [`docs/auth-settings.md`](auth-settings.md). Summary:

1. Email provider **on**, confirm email **off**
2. Allow new users **on** (for OAuth) but **email Auth signup off**
3. Optional Google/GitHub only when secrets exist; add localhost + portal redirect URLs

## Steps (when approved)

1. **Apply migrations** to hosted Supabase (in order):
   - `supabase/migrations/20260321120000_phase1_teams_auth_projects.sql`
   - `supabase/migrations/20260321130000_phase2_devices_ingest.sql`
   - `supabase/migrations/20260321140000_captcha_nonces_signup.sql`
2. **Deploy Edge Functions** + secrets:
   - `captcha`, `signup` (`verify_jwt = false`; CAPTCHA + admin createUser)
   - `pair-start`, `pair-complete`, `ingest` (`verify_jwt = false` for ingest / pair-complete)
   - `report`, `report-export`
   - Set `CAPTCHA_SECRET` (recommended) or rely on service-role HMAC fallback
3. **Auth**: apply settings from `docs/auth-settings.md`
4. **Redeploy portal** on Vercel with public env only (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`; optional `OAUTH_GOOGLE` / `OAUTH_GITHUB`)
5. **Distribute clients**:
   - Editor: `npm run package -w @runtime/editor-extension` / F5
   - Chrome: load unpacked from `apps/chrome-extension/dist`
6. **Bootstrap Admin** with `supabase/docs/admin-bootstrap.sql` if needed

Do not upgrade Supabase/Vercel plans as part of this checklist.

## Verification after deploy

```bash
node scripts/verify-hosted-auth.mjs
node scripts/verify-report-engine.mjs
npm run typecheck
npm run lint
npm run build
```

Then walk `docs/verification-matrix.md`.
