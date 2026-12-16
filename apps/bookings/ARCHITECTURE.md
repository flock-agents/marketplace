# Bookings: architecture

<!-- The part above "This app" is shared by every kit app and kept identical: its source is flock-agents/marketplace docs/marketplace-guide/kit-app-architecture.md. -->

## What a kit app is

A private `fullstack` app: a React page built with Vite (`src/`), a Hono backend run by bun (`server/`), one SQLite database per app, and a copy of Flock's component library in `src/flock/`. The backend mounts the Flock app kit (`@flock/app-kit`), which gives every kit app the same data routes, settings, samples, change log and chat hooks, so an agent that knows one kit app knows them all.

## Request lifecycle

1. The browser opens `/a/<app-id>/` on Flock. Flock serves the built page from `dist/` and adds the viewer's identity to every request; the page never sees a cookie or token.
2. The page calls its backend with relative paths (`./api/...`). Flock proxies `/a/<app-id>/api/*` to the app's own port; the backend is `server/index.ts`, bundled to `server/index.js` at build time, started as `bun server/index.js` and watched at `/api/health`.
3. `createFlockApp()` (`@flock/app-sdk`) gives the backend its Hono router and environment; `mountKit(flock, { schema, seed, ... })` opens `$APP_DATA_DIR/app.db`, syncs the Drizzle schema, runs the boot import or the seed on a first start, and mounts the kit routes:
   - `/api/_data/<table>` (GET with `?field=value&sort=-created_at&limit=&cursor=&q=`, POST, PATCH `/:id`, DELETE `/:id`), `/api/_data/_schema` (tables, columns, allowed values, route hints for private tables), `/api/_data/_events` (server-sent change events), `/api/_data/_changes/...` (undo), `/api/_data/_samples/clear`;
   - `/api/_app` (name, icon, `display`, `settings`) and `PATCH /api/_app/settings`;
   - `/api/health`, `/api/_me`, and the chat and approval relays the paired agent uses.
   The app's own routes (`server/*-routes.ts`) are mounted on the same router beside them.
4. Every write is stamped `updated_by` (`user:<id>` or `agent:<id>`), recorded in the kit's `_changes` table so the page can offer Undo, and announced on `_events` so open pages update live.

Agents write through the same routes with `curl` and an `X-Flock-Agent` header; the per-app section says which routes and values each app expects.

## Where things live

| Layer | Where | Notes |
|---|---|---|
| Page shell | `src/App.tsx` | `AppShell` with the page list, nav, the side `AgentChat` and its starter prompts; reads name, object, accent, starters and labels with `useApp()` |
| Pages | `src/pages/*.tsx` | One file per page; shared helpers and tone maps in `src/pages/shared.ts` |
| App CSS | `src/App.css` | The app's own styles and accent override, with theme tokens only (no raw colours) |
| Component library | `src/flock/` | `ui/`, `theme/`, `objects/`, `COMPONENTS.md`, `CHANGELOG.md`, `VERSION`: written by the assemble step, never by hand |
| Backend entry | `server/index.ts` | `createFlockApp()` + `mountKit()` + the app's own routes |
| Tables | `server/db/schema.ts` | Drizzle tables, each spreading `kitColumns()` (`id`, `created_at`, `updated_at`, `updated_by`) |
| Allowed values, settings, people | `server/db/constants.ts` | Statuses, stages, slots, categories; `SETTINGS` declarations with their checks |
| Sample rows | `server/db/seed.ts` | Runs once on a first boot with empty tables and no import |
| Own routes | `server/*-routes.ts` | Totals, derived values and rules `/api/_data` cannot enforce; tested in `server/*.test.ts` |
| Manifest | `flock.app.json` | Name, icon, description, version; the platform fields; the kit fields (`pages`, `tables`, `objects`, `nav`, `chat`, `labels`, `settings`, `privateTables`, `titleFromName`); `useCases` |
| Generated catalogue | `catalog.json`, `row-schema.json`, `settings.json` | Written by Flock's `gen-schemas` from `schema.ts`, `constants.ts` and the manifest: the planner's view of the app (tables, columns, allowed values, settings and their rules), the JSON Schema an import is checked against, and each setting's declarative rule. Regenerate, never edit |
| Fixtures and tests | `e2e-rows.json`, `tests/`, `server/*.test.ts` | The end-to-end import fixture; pure tests runnable from the package; server tests run inside the built app |
| Build | `package.json` `app:build` | `bun install && tsc --noEmit && vite build && bun scripts/bundle-server.ts` |

## Build and deploy

Flock builds an installed copy, never the package in place:

1. **Assemble** (`"assemble": true`): copy the package to the app's source dir, copy the component library and the manifest's `objects` into `src/flock/`, add `scripts/bundle-server.ts`, and write the platform fields of `flock.app.json`. `@flock/app-kit` and `@flock/app-sdk` are supplied into `node_modules` by Flock, at the version this Flock speaks.
2. **Build** with `buildCommand` (`bun run app:build`): type-check, build the page to `dist/`, bundle the backend into one file. The result is `.flock-out/` (`dist/`, `server/index.js`, `flock.app.json`, `row-schema.json`), the only thing deployed (`deployDir`).
3. **Start** `bun server/index.js` in the deploy dir, wait for `/api/health`, pair the app with its agent (`config.requires.agent`), and commit the source into the paired agent's workspace as `hosted-apps/<app-id>`.

The app's id and name are not baked into the build: a kit runtime is built once per package version and shared by every copy of it. The page reads them at run time from the installed copy's `flock.app.json` through `GET /api/_app` (`useApp().name`), and Flock fills the `__APP_NAME__` token in `index.html`'s `<title>` each time it serves the page (`AppShell` never sets `document.title`; the title is the page's fallback name). A package with its own build command gets `FLOCK_APP_ID` / `FLOCK_APP_NAME` in the build's environment; the `__APP_ID__` placeholder in `package.json` is a legacy fallback for prebuilt packages that still carry it. A kit app names its package by its slug.

A bundled backend cannot load native modules or read files next to itself at run time (`import.meta.dir`); use neither.

An installed copy that nobody edited follows its package and the component library: a new package version, or a Flock upgrade with a newer library, rebuilds it. Once the owner or their agent has changed the copy, nothing moves until the owner asks for the update from the app's settings.

## How to add things

**A page.** Add `src/pages/<Name>Page.tsx`, list it in the `pages` array in `src/App.tsx` (id, `label("nav.<id>", fallback)`, icon) and render it on its hash route. Give it `label("title.<id>", fallback)` for its heading. Add the id to `pages` and the two labels to `labels` in `flock.app.json`. `nav: "auto"` shows no nav for one page, top tabs for two to four and a side nav for five or more.

**A table.** Add a `sqliteTable` in `server/db/schema.ts` spreading `kitColumns()`, export it, and add its name to `tables` in `flock.app.json`. It appears in `/api/_data` and `_schema` at the next start; the app's own schema decides, and the sync applies it as the code says at every start. Removing or renaming a table or column drops its rows at the next start, so settle the shape before real rows exist. Put its sample rows in `seed.ts`, keep an allowed-value list in `constants.ts`, and regenerate `row-schema.json` and `catalog.json`. A table only the server may write goes in `mountKit`'s `privateTables` (hidden from `/api/_data`, with a route hint); a column the server derives goes in `serverColumns`.

**A setting.** Declare it in `SETTINGS` in `server/db/constants.ts` (`key`, `type`, `default`, `label`, `scope: "owner"`, and a `check` for anything beyond the type), passed to `mountKit` as `settings`. Repeat the declaration without the check in `flock.app.json` `settings`, then regenerate `settings.json` and `catalog.json`. Pages read it from `useApp().settings`, server code from `kit.settings.get(key)`; the owner or an agent changes it with `PATCH /api/_app/settings`. A bad value answers 400 naming the field; the default must pass its own check.

**A routine.** The paired agent does the recurring work and writes the result through `/api/_data` (a dashboard reading, a reminder drafted from overdue invoices): set the routine up on the agent, and point it at the routes and values the per-app section names. An app that needs its own scheduled work can declare `routines` in `flock.app.json` (see `apps/slack-desk`); pairing installs them on the agent.

**An object** (the sticker in the header or on a card). Pick one from the library with `find-object.sh`, add it to `objects` in `flock.app.json` so the assemble step copies it, and use it by name.

## Samples and import

- **Samples.** On the first start with empty tables the kit runs `seed.ts` and marks every row it wrote: `/api/_data` returns them with `"_sample": true`, pages show them lighter with a Sample chip and a banner offers **Clear samples** (`POST /api/_data/_samples/clear`). Editing a sample makes it the owner's; clearing keeps a sample that a real row points at. Keep the seed as it is and never put an owner's data in it.
- **Import.** When Flock installs the app with the owner's details already known, it writes `data/.flock/import.json` (`{ importId, by, settings?, rows, samples?, noSeed? }`) before the first start. `mountKit` applies it in one transaction after the schema sync and before any route answers: every row (parents first, `$ref` following the links `schema.ts` declares with `.references()`), the settings, and `samples` marked as samples instead of the seed. A failed import leaves the tables empty and is reported on `/api/health`. `row-schema.json` is what the request is checked against, and `e2e-rows.json` is the fixture the end-to-end flow imports.

## What must not be edited

- `src/flock/` is the component library's: the assemble step and every library update overwrite `ui/`, `theme/`, `COMPONENTS.md`, `CHANGELOG.md` and `VERSION`. App-only objects added to `src/flock/objects/` are kept. Put the app's own CSS in `src/App.css` with theme tokens.
- The platform fields of `flock.app.json`: `type`, `access`, `spa`, `apiPrefix`, `buildCommand`, `buildDir`, `deployDir`, `processConfig`, `config.requires`, `assemble`. The deploy is a bundle; do not add a prune step or a `--watch`.
- `scripts/bundle-server.ts`, the generated `catalog.json`, `row-schema.json` and `settings.json`, and the kit's own `_` tables in the database.
- The name, object, accent, starters and labels are read at run time from `display` in the installed copy's `flock.app.json` (`GET /api/_app`); what `App.tsx` passes after `??` and the second argument of each `label(key, fallback)` are only fallbacks. When `display` sets a value, change it there, or the change in code never shows.

## This app: Bookings

For appointments in time slots: a clinic, a salon, a tutor, a studio.
Start here when the owner says "appointments", "bookings", "slots", "who is coming today" or "let people book a time".

### Data

Two tables (server/db/schema.ts), each with the kit's `id`, `created_at`, `updated_at`, `updated_by`.
- `services`: `name`, `minutes` (how long it takes), `price` (whole rupees). Read and write through `/api/_data/services` like any other table.
- `bookings`: `customer_name`, `phone`, `service_id`, `start`, `minutes`, `status` (booked, done, no_show, cancelled), `notes`.
  **This table is private.** It is not in `/api/_data`, so nothing can write a booking around the overlap rule. Use the routes below.
- `start` is a local date-time with no zone, `2026-10-09T10:30`, always in the shop's own time (IST). Never convert it through UTC and never add a `Z`.
- `minutes` is copied from the service when the booking is made, so changing a service later does not move old bookings. Changing a booking's `service_id` re-measures it.

### Opening hours and slot length

These are app settings, not code. `GET /api/_app` shows them under `settings`; change them with `PATCH /api/_app/settings` (needs the owner's or an agent's identity header), for example `{"hours": {...}, "slot_minutes": 20}`.
- `hours`: one key per weekday, `"0"` (Sunday) to `"6"` (Saturday), each `["HH:MM", "HH:MM"]` (24-hour, close up to `"24:00"`) or `null` for a closed day. All seven days must be there. The default is Mon-Fri 9-6, Sat 9-2, Sun 10-1.
- `slot_minutes`: minutes between the start times offered, a whole number from 5 to 240. The default is 30.
- A bad value answers `400` naming the `field`, and nothing changes; a boot import with a bad value fails. The defaults and checks live in `SETTINGS` in server/db/constants.ts, which the `settings` of flock.app.json repeats (without the checks).
- A new booking must lie inside the day's hours; one that would end after closing is refused. `/api/slots` and the Book page follow a change at once.
- **Existing bookings stay valid when the hours change.** A booking now outside the hours (or on a day that is now closed) is kept, listed and shown, can be marked done, no-show or cancelled and edited, and still holds its time against new bookings. Only moving it (a new `start` or service) or bringing it back from cancelled is judged by the new hours.

### Routes agents use (no `/api/_data` for bookings)

- `GET /api/bookings?from=2026-10-09&to=2026-10-15&status=booked&limit=100&cursor=...` lists bookings in start order, each with `service_name`. `from` and `to` are dates and both are included. Paged: pass back `nextCursor`.
- `GET /api/slots?date=2026-10-09&service_id=<id>` says which start times are taken (`taken`, as `HH:MM`), with the day's `open`, `close` and `slotMinutes`. Use it to answer "when is the next free hour on Friday".
- `POST /api/bookings` with `customer_name`, `service_id`, `start` (and optionally `phone`, `notes`, `status`).
- `PATCH /api/bookings/:id` with any of those fields. To move a booking, send a new `start`.
- `DELETE /api/bookings/:id`. Prefer `PATCH` with `status: "cancelled"`: it frees the slot and keeps the record.
- The kit shows these routes to agents: `/api/_data/_schema` lists `bookings` with a `routes` hint (no columns) and the chat framing repeats it. Clicking a booking sends its record to the chat.
- A clash answers `409 { error: "slot_taken", message }` naming the booking in the way; a bad value answers `400` naming the `field`. Done, no-show and booked bookings all hold their time; only cancelled ones free it.

### Pages

- `today`: today and tomorrow big, then the next days compact, one block per day (Schedule). Click a booking to mark it done (this never re-checks opening hours) or no-show, edit, move, cancel or delete it (cancel and delete ask first, with Undo). The `+` on a day opens Book on that day. Cancelled bookings are hidden here.
- `book`: pick a day and a service, tap a free time, then say who is coming. Taken times stay visible but cannot be picked, and times already past today count as taken.
- `services` (`pages/services.json`, drawn by AppShell, under the line "What people can book, and how long each takes",
  `customize.pages.services.subtitle`): the `all_services` view over `services` and a note on times. Cells
  edit in place, "+ New" adds a service from the "Service" row template (30 minutes, a "Before the visit" heading), and a
  service opens as its own page with every field, its body and Delete. The fields are named once in `src/fields.ts`
  (`defineTableFields`). Viewers without the "data" level see it read-only.
- What is open to reshape (`flock.app.json` `customize`): Today and Book are locked; Services takes blocks anywhere; services
  take the owner's own fields and a body; the owner may add their own lists and pages. Bookings are private and stay as the
  routes above write them.
- The agent chat sits beside the page; the booking last clicked, or the open row page, is sent as its context.

### Honest limits

- **Keep this app private.** It holds customer data; do not make it public until Flock supports public write rules (today a public app lets any visitor read and change its data).
- It books one thing at a time: there is one calendar, not one per staff member or room. Two stylists working in parallel need a `resource` column and the overlap check in `server/bookings-routes.ts` (`holding`) scoped to it.
- Customers do not book themselves: the app is private. The owner or staff book, or an agent does when asked.
- The Today page lists up to 500 bookings for the week; it says so if there are more.
- Deleting a booking cannot use the kit's change log (the table is private), so Undo books the same details again. If the time was taken in between, Undo says it could not.

### What to change first

1. The hours and slot length: the `hours` and `slot_minutes` settings (`PATCH /api/_app/settings`), no code change needed.
2. The sample services and bookings in server/db/seed.ts (a small clinic in Indiranagar): replace them with the owner's real services.
3. The page titles and nav names (each `label("title.<page>", …)` and `label("nav.<page>", …)`), the starter prompts in src/App.tsx and the accent (a name, one of coral, teal, blue, green, violet, amber; never a hex colour).
4. The object is `calendar` (find others with find-object.sh).
Renaming a column or table drops its rows at the next start, so do it before the app has real rows.
