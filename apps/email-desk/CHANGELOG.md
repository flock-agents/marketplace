# Changelog

## 3.3.0-beta.6

- Staging load test build: no changes.

## 3.3.0-beta.5

- Back to the 3.3.0-beta.3 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 3.3.0-beta.4

- Back to the 3.2.1 content: the changes since then are undone, only the version moves on.

## 3.3.0-beta.3

- Staging load test build: no changes.

## 3.3.0-beta.2

- Staging load test build: no changes.

## 3.3.0-beta.1

- Built on Flock's app kit (`"assemble": true`): Flock builds each version once and every copy shares that build, in place of each copy compiling its own. The page moves to `src/pages/` on Flock's component library, which Flock copies in at build; the copy of the library the app carried (`src/flock/`) is gone. The page's title is the copy's own name. The build type-checks the page and the backend together (one `tsconfig.json`). The backend ships as one bundled file (`.flock-out/server/index.js`) and answers the kit's `GET /api/health`; Flock serves the page from `dist/`.
- Nothing else changes: the same page, routines, operations, store (`email-desk.db`), accounts and settings. Needs Flock 0.30.0-beta.2.

## 3.2.2-beta.1

- Staging load test build: no changes from 3.2.1.
