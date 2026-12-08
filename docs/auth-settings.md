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

### GitHub OAuth App (staging `zqoxnpsyylpwsxdpusuj`)

1. GitHub → **Settings → Developer settings → OAuth Apps** → your app.
2. Set **Authorization callback URL** exactly to:
   - `https://zqoxnpsyylpwsxdpusuj.supabase.co/auth/v1/callback`
3. Homepage URL can be `https://myruntime.vercel.app` (or `http://localhost:4200` for local-only).
4. Copy **Client ID** and generate a **Client secret**.
5. Supabase Dashboard → **Authentication → Providers → GitHub** → Enable, paste Client ID + secret → Save.
   - Or Management API (`PATCH /v1/projects/zqoxnpsyylpwsxdpusuj/config/auth`) with `external_github_enabled`, `external_github_client_id`, `external_github_secret`.
6. Portal: set `OAUTH_GITHUB=true` in `apps/portal/.env.local` and Vercel env (button also appears once `/auth/v1/settings` reports `external.github=true`).
7. Portal requests GitHub scopes `read:user user:email repo` so **Projects → Import from GitHub** can list repositories. Existing GitHub sessions need **Connect GitHub** once to re-consent after a scope upgrade.

Redirect / Site URL allow list (Supabase Auth → URL Configuration):

- `http://localhost:4200`
- `http://localhost:4200/**`
- `https://myruntime.vercel.app`
- `https://myruntime.vercel.app/**`

New social users: `handle_new_user` inserts **Member** on team `default` with `ON CONFLICT (user_id) DO NOTHING` (never downgrades Admin). Returning users keep membership/role. Identity linking for an existing email is handled by Supabase; role decisions use `auth.users.id`.

If provider credentials are missing: leave providers off; email/password via `/signup` remains the path.

## Session timeouts

Defaults below; team admins can change them in **Admin → Settings** (`team_settings`).

| Surface | Default | Admin control |
| --- | --- | --- |
| Portal | Sign out after **30 minutes** of inactivity | Idle timeout (minutes) |
| Editor / Chrome Meet | Device session expires after **12 hours** | Device session TTL (hours); applied on next Sign in / pair |
| Pairing codes | **10 minutes** | Pairing code TTL (minutes) |
| Device “Inactive” | No activity for **48 hours** | Inactive after (hours) |
| Work history | Keep **6 months**, then purge | Retention (months) |

## Admin bootstrap

After the first owner account exists, run `supabase/docs/admin-bootstrap.sql` with that user’s `auth.users.id`.
