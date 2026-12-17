# X-LOC focus bridge (draft)

This is a private server-to-server adapter for StarrTree Theater/X-LOC, not a new task database. StarrLign remains the source of truth. There is no browser-side secret, CORS allowance, voice upload, Notion sync, or backfill in this change.

## Contract

- `GET /api/focus`: active projects, capped at 100. Only ID, name, color, and icon.
- `GET /api/focus?projectId=<id>`: one active project, workspace revision, and the first 100 active (non-archived) tasks assigned to or linked to it, with work in progress prioritized. Returns task ID, title, priority, due date, status, duration, and completion date only.
- `PATCH /api/focus`: send a JSON object with exactly `taskId`, `status` (`todo`, `doing`, `review`, `done`), and `revision`. Updates one non-archived task. A stale revision yields HTTP 409. Reload that project and let the user decide whether to retry; do not retry automatically.
- A user's explicit command controls whether a write occurs; no autonomous writes. Responses are not cacheable. No finance, documents, task notes, or unrelated app state are read from this route.

## Enable only after staging validation

1. Deploy the draft against a separate empty/synthetic test database first, with the dashboard's Basic authentication configured.
2. Before any connection to real records, independently verify anonymous requests to both the dashboard and its existing `/api/db` are rejected. The draft does not change legacy behavior while disabled; an unprotected legacy deployment must be secured first, including alternate/old URLs that can still reach the database.
3. Configure a distinct, randomly generated `STARRLIGN_FOCUS_TOKEN` (at least 32 characters) on the StarrLign server and in the owner-authenticated X-LOC server. Do not reuse the dashboard password, expose a token in client JavaScript, add it to Git, or let an unauthenticated proxy forward calls. The server forwards it as `Authorization: Bearer <token>`. The routes are disabled without both the scoped token and the existing dashboard credentials.
4. Verify unauthorized access, no cache, the project/task workflow, the dashboard's normal saves, and a deliberately stale save. Keep earlier deployments away from the same live database (they don't check revisions), then ask the owner to reload older open tabs before enabling the bridge. A conflicting dashboard edit stays unsaved in its tab: copy it before refreshing.
5. Leave the feature token unset to disable this bridge. Disabling it does not undo changes that were already saved.

Tests use synthetic records only: `node --test tests/focus-bridge.test.mjs` on Node 22.13+.
