# Email Desk

Your own copy of Email Desk. It reads your Gmail into your assistant's memory, drafts replies in your voice, and follows up on mail you sent that got no answer.

It never sends mail. You send a draft with Send on its card, or by replying "send" to its line.

## Shape

A companion app on Flock's app kit: its own process, its own store (`APP_DATA_DIR/email-desk.db`), talking to Flock only through `@flock/app-sdk`. Its one page (`src/pages/`) uses Flock's component library, which Flock copies into `src/flock/` when it builds the app; Flock builds each version once for every copy.

- Agent operations: `reply_context`, `create_draft`, `update_draft`, `discard_draft`.
- Routines: `memory-extraction` (builds memory from new mail) and `follow-up` (daily).
- Skills: `judge-mail`, `write-reply`.

Tests: `bun test server/__tests__/<file>` for the app, `bun test tests` for the package (its manifests and catalog entry; they stay in the package, not the app).
