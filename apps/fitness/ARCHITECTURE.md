# Kit app architecture (shared)

This is the shared part of every kit app's `ARCHITECTURE.md`: the ten apps under `apps/` that carry `"assemble": true`, and Flock's base scaffold (`packages/scaffolds/base` in the Flock repo), copy everything below the marker word for word above their own section. Change it here, then in every copy (`scripts` in the Flock repo will generate the copies from one source later).

<!-- shared-start -->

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

Agents write through the same routes with their api tool (path `/a/<app-id>/api/...`), which stamps each write with the agent; the per-app section says which routes and values each app expects.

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

**A routine.** Recurring work that keeps the app's own data current (sleep pulled from Zepp, new orders into a table) runs in the app, in a routine handler. Declare it in `routines` in `flock.app.json`: `{ "id": "sleep-sync", "name": "Sync sleep", "trigger": { "type": "schedule", "cron": "0 7 * * *" }, "executionMode": "app-relay", "handler": "sleep-sync", "prompt": "…" }` (the `prompt` is what the agent is asked when the handler wakes it), and the connectors it reads in `config.requires.skills`. Write the handler in `server/routines/<id>.ts` (`export default async (ctx) => { … }`) and pass it to `mountKit(flock, { schema, routines: { "sleep-sync": sleepSync } })`. Pairing installs the routine on the agent; Flock decides when it runs (its schedule, its event source reading something new, the owner's Run now) and hands the run to the handler. In it, `ctx.connectors.exec(skillId, fn, params)` reads through the paired agent's connector on the routine's account, `ctx.kit.db` is the app's database, `ctx.state.get()` / `ctx.state.set(json)` keep the routine's small state (the last item seen), `ctx.notify(text)` tells the owner without a model call, and `ctx.wakeAgent(message, data)` wakes the agent with the routine's prompt, only when something needs judgement (it is a model call). A throw is a failed run the owner sees on the routine's page. Work only the agent can do (a reminder drafted from overdue invoices) stays a routine on the agent that writes through `/api/_data`.

**An object** (the sticker in the header or on a card). Pick one from the library with `find-object.sh`, add it to `objects` in `flock.app.json` so the assemble step copies it, and use it by name.

## Samples and import

- **Samples.** On the first start with empty tables the kit runs `seed.ts` and marks every row it wrote: `/api/_data` returns them with `"_sample": true`, pages show them lighter with a Sample chip and a banner offers **Clear samples** (`POST /api/_data/_samples/clear`). Editing a sample makes it the owner's; clearing keeps a sample that a real row points at. Keep the seed as it is and never put an owner's data in it.
- **Import.** When Flock installs the app with the owner's details already known, it writes `data/.flock/import.json` (`{ importId, by, settings?, rows, samples?, noSeed? }`) before the first start. `mountKit` applies it in one transaction after the schema sync and before any route answers: every row (parents first, `$ref` following the links `schema.ts` declares with `.references()`), the settings, and `samples` marked as samples instead of the seed. A failed import leaves the tables empty and is reported on `/api/health`. `row-schema.json` is what the request is checked against, and `e2e-rows.json` is the fixture the end-to-end flow imports.

## What must not be edited

- `src/flock/` is the component library's: the assemble step and every library update overwrite `ui/`, `theme/`, `COMPONENTS.md`, `CHANGELOG.md` and `VERSION`. App-only objects added to `src/flock/objects/` are kept. Put the app's own CSS in `src/App.css` with theme tokens.
- The platform fields of `flock.app.json`: `type`, `access`, `spa`, `apiPrefix`, `buildCommand`, `buildDir`, `deployDir`, `processConfig`, `config.requires`, `assemble`. The deploy is a bundle; do not add a prune step or a `--watch`.
- `scripts/bundle-server.ts`, the generated `catalog.json`, `row-schema.json` and `settings.json`, and the kit's own `_` tables in the database.
- The name, object, accent, starters and labels are read at run time from `display` in the installed copy's `flock.app.json` (`GET /api/_app`); what `App.tsx` passes after `??` and the second argument of each `label(key, fallback)` are only fallbacks. When `display` sets a value, change it there, or the change in code never shows.

---

## This app: Fitness

One person's fitness dashboard, kept by their coach agent.

### Tables

- `metrics`: readings (`label`, `value`, `unit`). Tracker metrics keep their names: Steps, Calories burned, Distance,
  Sleep, Deep sleep, Sleep score, Resting heart rate, Weight, Body fat, PAI. Targets are readings too (`Calorie target`…).
- `events`: meals (kind `Meal`, with `kcal`, `protein_g`, `fiber_g` and the full nutrient breakdown), workouts
  (`Workout … · N min`), alerts and milestones.
- `plan_items`, `meal_plan_items`: the day's workout plan and planned meals. `water_logs`: water by the glass.
- `pace_samples`, `pace_nudges`: today's running totals per sync, and each pace wake.

### Pages

Today and Yesterday (`src/pages/DayPage.tsx`), History, Exercises (opened from the workout plan).

History (`src/pages/HistoryPage.tsx`) opens with Past days (`PastDays.tsx`): a read-only `Table`, one row per finished day and a
column per tracked number, each toned against its target; on a phone it scrolls sideways with the day column pinned. Under it
the week's nutrients (`NutrientsBlock.tsx`) are a `RowList` per group: the nutrient, and its daily average at the right. Both
read the app's own routes (`/api/days`, `/api/nutrition`), worked out from the readings and meals, so neither is a `DataView`
over a table and the app declares no `customize` views.

### Settings (`GET/PATCH /api/_app/settings`)

- `person`, `timezone`, `exercises_note` (`server/profile/settings.ts`): who the dashboard is for. Nothing personal is
  in the code; `timezone` drives every local day (`server/time/dates.ts`), empty means the server's zone.
- `focus`: the goals shown on Today. `pace.*`: the pace check (`server/pace/params.ts`).

### Goals (`server/db/constants.ts`, `server/today/goals.ts`)

Each goal may declare `requires` (tracker metrics). A goal is available when it requires nothing (Calories in, Protein,
Fiber, Water, Workout, Weight, Waist) or one of its metrics has a reading in the last 7 days. `GET /api/today` returns
`available` and `trackerData` (false: the page shows a "Connect a tracker" hint).

### Trackers (`server/trackers/`)

Each adapter is `server/trackers/<id>/index.ts` exporting `{ id, name, skillId, metrics, sync(ctx, days) }`, listed in
`server/trackers/index.ts`, with its connector in `flock.app.json` `config.requires.skills` as `{ skillId, optional: true }`.
`run.ts` runs every adapter whose connector `connectors.list()` reports granted and ready, one at a time, each isolated;
none is a quiet no-op. The `tracker-sync` routine (hourly, 6:30–22:30) and the Sync button (`POST /api/trackers/sync-now`)
share one pass; a failed adapter's reason shows beside the button. Each step of a pass (start, each adapter done, finish)
is announced on the kit's change stream as table `tracker_sync`; the page fetches `GET /api/trackers/sync-now` again then
(no timer). A pass the button started holds the app busy until it ends. Rows are written as `app:<id>-sync` with ids
`<id>-<label>-<stamp>`, so re-runs dedupe and the owner's own edits are never overwritten. The pace check runs only when
an adapter read today's activity (`todayAsOf`).

### Own routes

`/api/today`, `/api/days`, `/api/pace`, `/api/plan`, `/api/exercises`, `/api/meal-plan` (+ `/eaten`), `/api/nutrition`,
`/api/nutrients`, `/api/trackers/sync-now`.

### Change first

A new tracker: add an adapter under `server/trackers/` and register it. A new goal: add it to `DAILY_GOALS` with
`requires` when only a tracker fills it.
