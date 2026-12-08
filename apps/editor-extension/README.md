# Runtime editor extension

One TypeScript workspace packages a single VSIX for **Cursor** and **VS Code**. It captures coding activity, queues events offline, and syncs to Supabase ingest.

## Features

- Pairing via **Runtime: Pair Device** (stores device token in SecretStorage)
- Collects text edits (including unfocused windows / agent edits), saves, active editor changes, and window focus
- Each Cursor/VS Code window keeps its own coding session so parallel projects track independently
- `context_start` / `context_stop` with 5-minute idle stop; heartbeats at most every 2 minutes while active
- Project resolution from Git root / workspace folder via settings and optional aliases API
- Durable queue in extension global state; flush with exponential backoff; ack-only removal
- Status bar: today placeholder, current project, queue depth, sync state

## Local setup

1. From the repo root: `npm install`
2. Build: `npm run build -w @runtime/editor-extension`
3. Set `runtime.supabaseUrl` in user or workspace settings.
4. Open `apps/editor-extension` in VS Code or Cursor.

### F5 — VS Code

1. Open the **Run and Debug** view.
2. Choose **Run Extension** (default `launch.json` from **yo code** if present, or add a config with `"type": "extensionHost"`).
3. Press **F5**. A new Extension Development Host window opens.
4. In that window: Command Palette → **Runtime: Pair Device**, then edit a file to generate events.

### F5 — Cursor

Same flow as VS Code: open this folder, run **Run Extension** / F5, configure `runtime.supabaseUrl`, pair, and edit files in the Extension Development Host.

## Packaging

```bash
npm run package -w @runtime/editor-extension
```

Produces a `.vsix` in this directory. Install via **Extensions: Install from VSIX…** in either editor.

## Configuration

| Setting | Purpose |
| --- | --- |
| `runtime.supabaseUrl` | Supabase URL for `pair-complete` and `ingest` |
| `runtime.deviceLabel` | Optional label sent when pairing |
| `runtime.projectMappings` | Object mapping folder/git names or paths → project UUID |

## API

- `POST {SUPABASE_URL}/functions/v1/pair-complete` — `{ code, source: "editor", label }`
- `POST {SUPABASE_URL}/functions/v1/ingest` — `Authorization: Bearer {deviceToken}`, `{ events: ActivityEvent[] }`
- Optional: `GET .../functions/v1/project-aliases` with bearer token