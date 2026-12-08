# Hosted Auth settings (exact)

Apply these in the Supabase Dashboard for the RunTime project. Do **not** treat this as an automatic production deploy.

## Email / password (primary)

| Setting | Value | Why |
| --- | --- | --- |
| Authentication → Providers → Email → **Enable Email provider** | On | Existing users can sign in |
| Authentication → Providers → Email → **Confirm email** | **Off** | Immediate sign-in after Edge Function signup (`email_confirm: true` on create) |
| Authentication → **Allow new users to sign up** | **On** | Required for first-time Google/GitHub when those providers are enabled |
| Email provider **new signups** (local: `auth.email.enable_signup`) | **Off** | Local CLI. Hosted: enable Auth Hook `hook_block_email_auth_signup` (see migration `20260321150000_…`) — dashboard has no separate email-signup toggle |

Email account creation is only via Edge Function `signup` (CAPTCHA + service-role `admin.createUser`). On hosted, `before_user_created` rejects Auth email/password signup; `admin.createUser` skips that hook.

## CAPTCHA

- `GET /functions/v1/captcha` issues a short-lived signed challenge.
- `POST /functions/v1/signup` verifies the answer, consumes the nonce once (`captcha_nonces`), then creates the user.
- Direct Auth email signup must remain disabled (see table above).
- Hosted Auth Hooks: enable **Before user created** → Postgres `public.hook_block_email_auth_signup` (`pg-functions://postgres/public/hook_block_email_auth_signup`). Migration `20260321150000_block_email_auth_signup_hook.sql`.

## OAuth (optional)

| Provider | Dashboard | Portal |
| --- | --- | --- |
| Google | Enable only when Client ID/Secret exist | Shown when `/auth/v1/settings` reports `external.google=true` or `OAUTH_GOOGLE=true` |
| GitHub | Enable only when Client ID/Secret exist | Shown when `external.github=true` or `OAUTH_GITHUB=true` |

Redirect / Site URL allow list:

- `http://localhost:4200/**`
- Staging/production portal origin (e.g. `https://myruntime.vercel.app/**`)

Callback URL from Supabase provider docs (Google/GitHub console):

- `https://<project-ref>.supabase.co/auth/v1/callback`

New social users: `handle_new_user` inserts **Member** on team `default` with `ON CONFLICT (user_id) DO NOTHING` (never downgrades Admin). Returning users keep membership/role. Identity linking for an existing email is handled by Supabase; role decisions use `auth.users.id`.

If provider credentials are missing: leave providers off; email/password via `/signup` remains the path.

## Session timeouts

| Surface | Policy |
| --- | --- |
| Portal | Sign out after **30 minutes** of inactivity (pointer/keyboard). |
| Chrome Meet extension | Device enroll/pair token expires after **12 hours**; popup prompts Sign in again. |

## Admin bootstrap

After the first owner account exists, run `supabase/docs/admin-bootstrap.sql` with that user’s `auth.users.id`.
