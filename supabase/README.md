# Supabase

Local Supabase configuration and Edge Functions for RunTime.

## Access model

- **Email signup** is not open on Auth `POST /auth/v1/signup`. The portal calls Edge Function `signup`, which verifies CAPTCHA and creates the user with the service role (`email_confirm: true`).
- **OAuth** (Google/GitHub) is optional. When enabled, first-time social users still get Member on the `default` team via `handle_new_user`.
- **Confirm email** stays off so accounts can sign in immediately after Edge Function signup.

See `docs/auth-settings.md` for the hosted dashboard checklist.

### Local first run

1. Start the stack: `npx supabase start` (requires Docker).
2. Config in `config.jsonc`: `auth.enable_signup = true`, `auth.email.enable_signup = false`, `auth.email.enable_confirmations = false`.
3. Serve functions: `npx supabase functions serve`.
4. Copy API URL + anon key into `apps/portal/.env.local`.

### Hosted project

1. Apply migrations (including `captcha_nonces` + `hook_block_email_auth_signup`).
2. Deploy functions (`captcha`, `signup`, pairing, ingest, report*).
3. Apply Auth settings from `docs/auth-settings.md` (Allow new users on, confirm email off, Before-user-created hook for email Auth signup off).
4. Grant `service_role` DML on public tables used by Edge Functions (included in migrations).
5. Never put the service-role key in the portal or Git.

## Edge Functions

| Function | Auth | Purpose |
| --- | --- | --- |
| `captcha` | Public | Issues CAPTCHA challenge |
| `signup` | Public + CAPTCHA | Creates email user; consumes captcha nonce |
| `enroll-device` | User JWT | Chrome/editor login enroll → device token once |
| `pair-start` | User JWT | Pairing code (fallback) |
| `pair-complete` | Pairing code (`verify_jwt: false`) | Device token once |
| `projects` | Device bearer | Project list for Meet picker |
| `ingest` | Device bearer (`verify_jwt: false`) | Idempotent activity batch |
| `report` / `report-export` | User JWT | Totals + Excel/PDF |

Never expose the service-role key to browsers or extensions.
