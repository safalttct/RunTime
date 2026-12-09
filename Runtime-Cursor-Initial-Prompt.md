# Runtime · Cursor initialization prompt

Extract the starter pack and open the `runtime` folder in Cursor. Paste the prompt below into Cursor Plan mode, then run the resulting plan in Agent mode to implement the first milestone.

---

## Prompt

Build the initial foundation for **Runtime**, my private project time tracker. Runtime will automatically track coding time in Cursor and VS Code and meeting time in Google Meet through Chrome. It will show how much time I spent on each project and preserve my full history in my own Supabase Postgres database. Use WakaTime as a functional reference for activity tracking. Give Runtime an original visual identity and interface.

Read `Runtime-Initialization.md` if present. This prompt defines the implementation scope for the first milestone. Inspect the existing workspace before making changes and preserve anything already in use.

### One repository

Use npm workspaces and one lockfile. Build the portal with Angular standalone components, strict TypeScript, reactive forms, Angular Router, and Supabase Auth through `@supabase/supabase-js`. Use CSS custom properties for the design tokens. Use compatible stable package versions, document the Node version, and serve the local portal on port `4200`.

```text
runtime/
  apps/
    portal/                 # Angular login and authenticated dashboard shell
    editor-extension/       # One TypeScript workspace for Cursor and VS Code
    chrome-extension/       # TypeScript workspace for Google Meet (Manifest V3)
  packages/
    brand/                  # Source artwork, palette and usage notes
    tracking-core/          # Shared platform-independent activity contracts
  supabase/                 # Local Supabase configuration and future migrations
  README.md
  package.json
  package-lock.json
```

The first milestone delivers a working login portal, brand assets, and a dashboard shell. Give both extension workspaces a minimal scaffold with clear setup notes. Keep Meet detection, editor heartbeats, device enrollment, activity ingestion, time aggregation, project editing, and CSV export in the next milestones. Define only the shared source and event types needed to establish the extension boundary. Use one eventual VSIX for both editors and scope the eventual Chrome collector to `meet.google.com`.

### Brand and typography

| Token | Value | Use |
| --- | --- | --- |
| Charcoal | `#1E1E1C` | Main background and icon tile |
| Sand | `#D8CBB3` | Body copy, labels, and warm highlights |
| Blue | `#2F6BFF` | Accent, focus rings, and selected states |
| White | `#FFFFFF` | Logo artwork and Runtime wordmark |
| Deep blue | `#2558D6` | Supporting tone for filled buttons with white text |

Use **Space Grotesk** at 600–700 for the wordmark and headings and **Inter** at 400–600 for body text, forms, and dashboard labels. Enable tabular numbers for time values where supported. Self-host the variable fonts with Fontsource packages and system fallbacks. Keep normal-size text at WCAG AA contrast. Validate the combinations you actually render.

Use the supplied white R on a charcoal tile at `packages/brand/assets/runtime-logo-tile.png`. Pair it with the white **Runtime** wordmark as live text, using Space Grotesk at 700. Keep the mark white across sizes and surfaces. If the artwork is missing, use a simple white R wordmark treatment as a temporary fallback. Derive favicon and extension icons from the tile. Include the browser and editor icon sizes required by their manifests. Wire portal assets into the Angular build from the shared brand workspace. Import the supplied `packages/brand/tokens.css` into the portal’s global styles and reuse it for future extension UI. Use a short brand README to record color roles, font weights, and logo usage.

Use a quiet dark theme with modest corner radii, subtle borders, and clear keyboard focus. Keep layout responsive and accessible. Avoid gradients, stock imagery, decorative badges, and filler text.

### Login portal

- `/login` shows the Runtime logo and a compact, centered sign-in form. Use the heading “Sign in to Runtime” and a short supporting line, “Track coding and meeting time by project.”
- Include labeled email and password fields, a show-password control, visible validation, a loading state, and neutral sign-in errors. Support keyboard submission and announce errors to assistive technology. Make autofill work with appropriate autocomplete values.
- Implement real Supabase email/password sign-in and sign-out. This is an invite-only personal portal. Omit public signup and document how to provision the first user and disable public registrations for local and hosted setups.
- Restore the auth session on page load and guard the dashboard. Send signed-out visitors to `/login` and signed-in visitors to `/dashboard`. Avoid flashing protected content before session restoration. Make the root route resolve to the appropriate page.
- Read only the Supabase project URL and browser-safe publishable key in the frontend. Document the local configuration values and keep credentials out of Git. Display an actionable configuration error if required values are missing. Angular route guards control navigation. Any future user-data access must also enforce owner isolation through Supabase RLS.

### Dashboard shell

Show a small branded header with sign-out, a Today or This Week view, and a clear empty state for coding, meetings, and projects. Use `Asia/Kolkata` and Monday–Sunday weeks as the starting reporting defaults. Explain in the empty state that activity appears once the extensions are connected. Keep authenticated screens free of fake activity, fake connection indicators, and actions that do nothing. Leave space for a future project breakdown and work-log export.

### Verify the milestone

1. Include an example configuration and document workspace install, portal start, and local Supabase setup in the root README.
2. Run the root build and the configured type or lint checks. Use the actual application routes to verify invalid sign-in, successful sign-in, refresh with a session, direct navigation while signed out, and sign-out.
3. Check the login layout on desktop and mobile, keyboard navigation, visible focus, and local font and logo loading.
4. Report what was built, the commands to run it, and any checks that required unavailable services or credentials. Never claim that the extensions are collecting data until their collectors are implemented and verified.
