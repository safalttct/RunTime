# Live verification (requires a real browser)

Automated tests cover sanitizer, Zoom page classification, browsing state machine, and report math. The following still need a live check and are not claimed as passed by the automated suite.

## Google Meet

- Lobby / pre-join is ignored.
- Confirmed join opens the shared project picker.
- A background Meet tab continues checkpointing.
- Hang-up stops the call cleanly.

## Zoom Web Client

- Invite, home, preview, and waiting room are ignored.
- A confirmed in-browser call on `app.zoom.us/wc` opens the same picker.
- Refresh or reconnect does not double-count.
- "Open Zoom Workplace" shows the native-app limitation notice. Native desktop Zoom is not tracked.

## Upgrade from published Chrome 0.1.19

- An already-paired device stays signed in after update.
- Prior Meet history remains readable.
- Browsing stays off until Enable browsing tracking is clicked and tab/idle permission is granted.

Extension versions stay at 0.1.19 until a later "release version". This checklist is not a production deploy.
