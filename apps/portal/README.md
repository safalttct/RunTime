# Runtime portal

Angular standalone app for invite-only sign-in and the authenticated dashboard shell.

## Setup

```bash
# from repo root
cp apps/portal/.env.example apps/portal/.env.local
# edit SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
npm start
```

Serves at `http://localhost:4200`.

## Scripts

- `npm start -w @runtime/portal` — generate env, sync brand assets, serve
- `npm run build -w @runtime/portal` — production build
- `npm run typecheck -w @runtime/portal` — TypeScript check

## Notes

- No public signup. Provision users in Supabase Auth admin / Studio.
- Brand assets are copied from `packages/brand` into `public/brand` before serve/build.
- Missing Supabase config routes to `/config-error`.
