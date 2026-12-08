# Runtime Chrome extension

Manifest V3 collector for **Google Meet**. Lobby/preview time stays zero; confirmed in-call time is tracked with checkpoints, offline queue, and project assignment.

## Features

- **Sign in on RunTime** (preferred) — opens the portal, logs in, enrolls this browser
- Pairing-code fallback for labs / offline enroll
- Content script on `meet.google.com` — lobby vs in-call detection
- In-call popup with searchable project list and **Assign later**
- Tab deduplication by meeting code (`sessionId`); one primary tab per call
- Checkpoints ~every 90s; `meet_join` / `meet_leave` / recovery via `chrome.storage.local`
- Toolbar popup: project, elapsed time, sync status, manual start/stop fallback

## Local setup

1. From the repo root: `npm install`
2. Build: `npm run build -w @runtime/chrome-extension`
3. Chrome → **Extensions** → **Developer mode** → **Load unpacked** → `apps/chrome-extension/dist`
4. Open the toolbar popup → **Sign in to RunTime**
   - Default portal: `https://myruntime.vercel.app`
   - Local staging portal: in DevTools for the service worker run  
     `chrome.storage.local.set({ portalUrl: 'http://localhost:4200' })` then Sign in again
5. After the portal shows **Connected**, join a Google Meet and assign a project when prompted.

## API

- `POST {SUPABASE_URL}/functions/v1/enroll-device` — user JWT; `{ source: "meet", label }` → device token
- `POST {SUPABASE_URL}/functions/v1/pair-complete` — pairing-code fallback
- `POST {SUPABASE_URL}/functions/v1/ingest` — bearer device token, `{ events: ActivityEvent[] }`
- `GET .../functions/v1/projects` — project picker cache

Icons are copied from `packages/brand/assets/extensions/`.
