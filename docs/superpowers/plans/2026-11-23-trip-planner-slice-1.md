# Trip Planner, slice 1: booked trip → itinerary → map → watch

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `trip-planner` kit app (one copy per trip) that takes bookings the agent reads from what the person shares in chat (forwarded email, PDF, screenshot, PNR), builds an ordered itinerary with flagged gaps, shows it on a free map, and watches flights and waitlisted trains, sending one plain line when something changes.

**Architecture:** Marketplace kit app (React + Hono + SQLite, `@flock/app-kit`). Code owns every write: the agent reads the booking and calls one operation with structured fields; the app validates, de-duplicates, makes itinerary stops, geocodes them on OpenStreetMap's free geocoder (cached), and computes gaps. A daily app-relay routine picks the bookings worth checking in code and wakes the agent only when there are some; the agent reports status through an operation, and the app decides whether anything changed and writes the exact line to send.

**Tech Stack:** Bun, Hono, Drizzle (SQLite), zod 4, React 19, Vite 7, Leaflet 1.9.4 with OpenStreetMap tiles, `@flock/app-kit` / `@flock/app-sdk` (supplied by Flock).

**Spec:** `docs/specs/2026-11-23-trip-planner-design.md` (this plan implements its "first slice": shared in chat → itinerary → map → change watch by status check).

## Global Constraints

- New package `apps/trip-planner`; `apps/itinerary` is not touched.
- One app copy = one trip. No trips table.
- Free map only: Leaflet + `https://tile.openstreetmap.org/{z}/{x}/{y}.png` with the attribution `© OpenStreetMap contributors`; geocoding via `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=<query>`, at most 1 request per second, every answer (hit or miss) cached in the app. **No Google Maps API.**
- The geocoder `User-Agent` is the generic `FlockTripPlanner/0.1`; never the user's name, email or trip details in headers.
- Messages the agent sends are the app's `say` / `said` strings, word for word, one plain line, no links or cards.
- Nothing is booked, paid or checked in by this slice.
- Passport or ID numbers are never stored by this slice (no column for them).
- Times are local wall-clock strings at the place: dates `YYYY-MM-DD`, times `HH:MM`, date-times `YYYY-MM-DDTHH:MM`. Setting `timezone` (default `Asia/Kolkata`) is only for "now".
- `minFlockVersion` `"0.24.0-beta.1"` (operations + app-relay routines, as `apps/fitness`).
- Kit rules from `docs/marketplace-guide/kit-app-architecture.md` apply: never edit `src/flock/`, generated `catalog.json` / `row-schema.json` / `settings.json`, or the platform fields of `flock.app.json`.
- No PR until the owner has tested it live.

## Review Focus

1. **The same booking shared twice, or a later change email for it** (same provider + PNR): updates the one booking and its stops; never duplicates. → Task 2 test `same ref twice updates, never duplicates`.
2. **A cancellation** (status `cancelled` for a known ref): its stops show cancelled and stop counting for gaps and watching. → Task 2 test `cancel marks stops`, Task 3 test `cancelled stops are ignored`, Task 5 test `cancelled bookings are never checked`.
3. **A place the geocoder cannot find** (homestay, viewpoint): falls back to the trip's town as `approximate`, never fails the import, never retries every boot. → Task 4 tests `miss falls back to town as approximate`, `misses are cached`.
4. **A pin the person dragged**: never overwritten by the geocoder. → Task 4 test `exact pins are never re-geocoded`.
5. **The watch with nothing to check** (no flights in 72h, no waitlisted trains): wakes no agent and spends no model. → Task 5 test `nothing due wakes nobody`.

---

## File structure (apps/trip-planner)

| File | Responsibility |
|---|---|
| `flock.app.json` | Manifest: name, pages, tables, settings, `agentInterface` (operations + instructions), routine `trip-watch` |
| `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `icon.svg`, `CHANGELOG.md`, `ARCHITECTURE.md` | Copied from `apps/itinerary`, renamed; `leaflet@1.9.4` + `@types/leaflet` added; `"test": "bun test"` |
| `server/db/schema.ts` | Tables `stops` (public), `bookings`, `places`, `status_checks` (private) |
| `server/db/constants.ts` | Enums, `SETTINGS` |
| `server/db/seed.ts` | Sample trip (fictional Munnar trip, no real person) |
| `server/bookings.ts` | `BookingInput` zod schema, `importBooking()` |
| `server/gaps.ts` | Pure `findGaps()` |
| `server/geo.ts` | `createGeocoder()`, `resolvePins()` |
| `server/watch.ts` | `dueChecks()`, `recordStatus()`, the routine handler |
| `server/routes.ts` | `/api/bookings/import`, `/api/itinerary`, `/api/status` |
| `server/agentOps.ts`, `server/agent-guide.md` | Operations → routes (planner pattern), the guide text |
| `server/index.ts` | `createFlockApp({ ops })`, `mountKit`, routes, routine, boot pin resolve |
| `src/App.tsx`, `src/pages/ItineraryPage.tsx`, `src/pages/MapPage.tsx`, `src/pages/BookingsPage.tsx`, `src/pages/map-model.ts` | Pages; `map-model.ts` is the pure pin/leg builder |
| `server/*.test.ts`, `tests/map-model.test.ts` | Tests |

**Running tests** (no filter exists in the runner, so give it a dir holding only this app):

```bash
rm -rf "$SCRATCH/tp-apps" && mkdir -p "$SCRATCH/tp-apps" && cp -R ~/Developer/mp-trip-planner/apps/trip-planner "$SCRATCH/tp-apps/"
cd ~/Developer/flock-sim/flock-app && FLOCK_APP_SOURCES_DIR="$SCRATCH/tp-apps" bun run test:apps
```

`$SCRATCH` = the session scratchpad. Never run the full Flock server suite. Pure tests (`tests/`) also run with `cd apps/trip-planner && bun test tests/`.

---

### Task 1: Package and tables

**Files:**
- Create: everything in the "copied" row above, `server/db/schema.ts`, `server/db/constants.ts`, `server/db/seed.ts`, `server/index.ts` (kit only for now), `server/schema.test.ts`, `flock.app.json`

**Interfaces:**
- Produces (schema.ts, each spreading `kitColumns()`):
  - `stops`: `day` text not null, `time` text, `end_day` text, `end_time` text, `kind` text not null (`flight|train|transit|stay|activity|food`), `title` text not null, `place` text, `to_place` text, `lat` real, `lng` real, `to_lat` real, `to_lng` real, `coord` text not null default `"none"` (`exact|approximate|none`), `number` text (flight/train number), `seat_status` text (train `CNF B2 34` / `WL 12`), `status` text not null default `"planned"` (`planned|changed|cancelled`), `booking_id` text → `bookings.id`, `note` text.
  - `bookings` (private): `kind` (`flight|train|stay|other`), `provider` text not null, `ref` text not null, `key` text not null unique (`lower(provider)+":"+upper(ref)`), `status` (`booked|changed|cancelled`), `travellers` text (JSON string array), `source` (`chat|email|pnr`), `note` text.
  - `places` (private): `query` text unique, `lat` real, `lng` real, `found` integer boolean, `checked_at` text.
  - `status_checks` (private): `booking_id`, `stop_id`, `checked_at`, `status` (`on_time|delayed|cancelled|rescheduled|unknown`), `depart_at`, `arrive_at`, `gate`, `seat_status`, `changed` boolean.
  - `SETTINGS`: `destination` (string, default `""`, "Main town of the trip, used when a place cannot be found"), `timezone` (string, default `"Asia/Kolkata"`).
  - `mountKit` options: `privateTables: { bookings: "write through POST <api>/bookings/import (operation add_booking)", places: "the app's geocode cache", status_checks: "write through operation record_status" }`; `serverColumns: { stops: ["booking_id"] }`.
- Manifest: `name` "Trip Planner", `slug` "trip-planner", `version` "0.1.0", `usage` "template", `pages` `["itinerary","map","bookings"]`, `tables` all four, `objects` `["plane"]`, `nav` "auto", `chat` "side", labels `nav.*`/`title.*` = Itinerary / Map / Bookings, `useCases.for` = the four goals of this slice, `notFor` = "Searching or booking hotels and flights (coming later)", "A household's everyday money (use money)".

- [ ] **Step 1: Write `server/schema.test.ts`** (boot helper as in `apps/itinerary/server/schema.test.ts`): `exposes only stops` → `_schema` tables are exactly `["stops"]`; `stops has no passport or id column` → no column name matches `/passport|aadhaar|id_number/`; `seeds a sample trip` → after boot `GET /api/_data/stops` returns ≥ 6 rows all `_sample: true`, kinds include `flight`, `stay`, `activity`.
- [ ] **Step 2: Run** the test command. Expected: FAIL (package missing).
- [ ] **Step 3: Create the package**, schema, constants, seed (fictional "Munnar · Dec" trip: BLR→COK flight, transit, 2 stays, 3 activities, return flight; real coordinates of public places, `coord: "exact"`), manifest, `server/index.ts` = `createFlockApp()` + `mountKit(flock, { schema, seed, settings: SETTINGS, privateTables, serverColumns })` + `flock.listen()`.
- [ ] **Step 4: Run** tests. Expected: PASS. Also `cd apps/trip-planner && bun run check`. Expected: no errors.
- [ ] **Step 5: Commit** `feat(trip-planner): package, tables and sample trip`.

### Task 2: Import a booking

**Files:**
- Create: `server/bookings.ts`, `server/routes.ts`, `server/agentOps.ts`, `server/agent-guide.md`, `server/bookings.test.ts`
- Modify: `server/index.ts` (ops + routes), `flock.app.json` (`agentInterface`)

**Interfaces:**
- Consumes: Task 1 tables.
- Produces:
  - `BookingInput` (zod) = `{ kind: "flight"|"train"|"stay"|"other"; provider: string; ref: string; status?: "booked"|"changed"|"cancelled" (default booked); travellers: string[] (min 1); source: "chat"|"email"|"pnr"; legs?: Leg[]; stay?: Stay; note?: string }`, `Leg = { number?: string; from: string; to: string; depart_at: string; arrive_at?: string; seat_status?: string }`, `Stay = { name: string; address?: string; check_in: string; check_out: string; check_in_time?: string }`. flight/train need ≥1 leg; stay needs `stay`.
  - `importBooking(kit: Kit, input: unknown, by: string): { ok: true; booking_id: string; stops: number; said: string } | { ok: false; say: string }`
  - Route `POST /api/bookings/import` → `importBooking`, 200 / 400 with `{ ok:false, say }`.
  - Operation `add_booking` → that route; operation `guide` → returns `agent-guide.md`.
- Behaviour: key = `lower(provider)+":"+upper(ref)`. New key → insert booking + one stop per leg (`kind` = booking kind, `day`/`time` from `depart_at`, `end_day`/`end_time` from `arrive_at`, `title` "`<number> <from> → <to>`", `place` = from, `to_place` = to) or one `stay` stop (`day` = check_in, `end_day` = check_out, `time` = check_in_time, `title` = name, `place` = address ?? name). Known key → replace that booking's stops and update the row; if any leg time differs, stops get `status: "changed"`. `status: cancelled` → keep stops, set `status: "cancelled"`. Each new stop starts `coord: "none"`. If setting `destination` is empty, set it to the first stay's town (text after the last comma of `address`, else `to` of the first leg).
  - `said` exact forms: new flight/train `Added <number> <from>→<to>, <D Mon> <HH:MM> (PNR <REF>) for <travellers joined with ", ">.` (multiple legs: legs joined with "; "); stay `Added <name>, <D Mon>–<D Mon> (ref <REF>).`; update `Updated <same body>.`; cancel `Marked <provider> <REF> cancelled.`
  - Invalid input → `say` naming the first missing/invalid field in plain words, e.g. `I need the departure time for 6E 461 as YYYY-MM-DDTHH:MM.`

- [ ] **Step 1: Write `server/bookings.test.ts`**: `adds a flight with its stop` (said = `Added 6E 461 BLR→COK, 12 Dec 07:05 (PNR ABC123) for Shiva, Ankita.`, one stop kind flight day 2026-12-12 time 07:05); `adds a stay as one stop over its nights`; `same ref twice updates, never duplicates` (second call with new depart time → 1 booking, 1 stop, stop status `changed`, said starts `Updated`); `ref matching ignores case and provider case`; `cancel marks stops` (status cancelled, said `Marked IndiGo ABC123 cancelled.`); `refuses a flight with no legs` (ok false, say mentions the departure); `sets destination from the first stay`; `bookings are not writable through _data` (POST `/api/_data/bookings` → 404).
- [ ] **Step 2: Run** tests. Expected: FAIL.
- [ ] **Step 3: Implement** `bookings.ts`, the route, `agentOps.ts` (copy the shape of `apps/planner/server/agentOps.ts`: `ROUTES` map + `agentOps(getHono)`), `createFlockApp({ ops: agentOps(() => flock.hono) })`.
- [ ] **Step 4: Write `agent-guide.md` and `agentInterface`.** `instructions` (exact): `Trip Planner holds one trip. When the person shares a ticket, booking email, PDF, screenshot or a PNR for this trip, read it and call add_booking once per booking (look a PNR up on the airline or IRCTC site first). Never guess a time or reference: ask for what is missing. Send the person the app's said line word for word and nothing else. A watch wake names its own steps.` Operations: `guide`, `add_booking` (description lists the `BookingInput` shape in one line, as planner does), `record_status` (Task 5).
- [ ] **Step 5: Run** tests. Expected: PASS.
- [ ] **Step 6: Commit** `feat(trip-planner): add_booking imports flights, trains and stays`.

### Task 3: Itinerary and gaps

**Files:**
- Create: `server/gaps.ts`, `server/gaps.test.ts`
- Modify: `server/routes.ts` (`GET /api/itinerary`)

**Interfaces:**
- Consumes: `stops` rows.
- Produces: `findGaps(stops: StopRow[]): Gap[]`, `Gap = { kind: "no_transfer_from_arrival"|"no_stay"|"no_transfer_between_stays"|"no_way_back"; day: string; after_stop_id?: string; say: string }`; `GET /api/itinerary` → `{ days: { day: string; stops: StopRow[]; gaps: Gap[] }[] }`, days ascending, stops by `time` (nulls last) then kind order flight, train, transit, stay, activity, food.
- Rules (cancelled stops ignored):
  - `no_stay`: every night from the first flight/train arrival day (or first stay's check-in) to the day before the last flight/train departure, not covered by a stay (`day` ≤ night < `end_day`). say `No stay booked for the night of <D Mon>.`
  - `no_transfer_from_arrival`: a flight/train whose `to_place` is not a stay, followed on its arrival day by a stay, with no `transit` stop on that day at or after its arrival time. say `No way from <to_place> to <stay title> yet.`
  - `no_transfer_between_stays`: two stays where the second's `day` equals the first's `end_day`, different `place`, no transit that day. say `No way from <first> to <second> yet.`
  - `no_way_back`: at least one flight/train exists and none departs on or after the last stay's `end_day`. say `No way back booked after <D Mon>.`

- [ ] **Step 1: Write `server/gaps.test.ts`**: one test per rule with the exact `say`; `a complete trip has no gaps` (the seed trip); `cancelled stops are ignored` (a cancelled stay leaves its nights as `no_stay`); `a stay-only trip has no way-back gap`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `findGaps` and the route.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): itinerary by day with flagged gaps`.

### Task 4: Coordinates

**Files:**
- Create: `server/geo.ts`, `server/geo.test.ts`
- Modify: `server/routes.ts` (after a successful import, `void resolvePins(...)`), `server/index.ts` (resolve once at boot)

**Interfaces:**
- Produces: `createGeocoder(opts: { fetch?: typeof fetch; minGapMs?: number /* default 1000 */; db }): { lookup(query: string): Promise<{ lat: number; lng: number } | null> }` (cache by trimmed lower-case query in `places`; a miss is cached and not retried for 7 days; requests serialised ≥ `minGapMs` apart). `resolvePins(kit: Kit, geo: Geocoder, destination: string): Promise<number>` (count updated).
- Behaviour: only stops with `coord = "none"` are touched. Look up `place` (and `to_place` into `to_lat/to_lng`). Hit → `exact`. Miss → look up `destination`; hit → that point with `coord: "approximate"`; miss → leave `none`. Each update goes through `kit.emitChange("stops", id, "update", "app")` so open pages move the pin. Network errors leave the stop `none` and are not cached.

- [ ] **Step 1: Write `server/geo.test.ts`** with a fake `fetch`: `hit sets exact`; `miss falls back to town as approximate`; `misses are cached` (second resolve makes no request); `exact pins are never re-geocoded` (a stop PATCHed by the user with lat/lng and `coord: "exact"` is untouched); `requests are spaced` (`minGapMs: 50`, two lookups ≥ 50ms apart); `sends the generic user agent` (header equals `FlockTripPlanner/0.1`); `network error leaves none and does not cache`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): free OpenStreetMap coordinates, cached`.

### Task 5: Watch flights and waitlisted trains

**Files:**
- Create: `server/watch.ts`, `server/watch.test.ts`
- Modify: `server/index.ts` (`flock.setRoutines`), `server/agentOps.ts` (`record_status`), `server/routes.ts` (`POST /api/status`), `flock.app.json` (`routines`)

**Interfaces:**
- Produces: `dueChecks(stops: StopRow[], bookings: BookingRow[], now: string /* local YYYY-MM-DDTHH:MM */): Due[]`, `Due = { booking_id: string; stop_id: string; number: string; from: string; to: string; depart_at: string; provider: string; ref: string; seat_status?: string }`. `recordStatus(kit, input, by): { ok: true; changed: boolean; say?: string } | { ok: false; say: string }` with input `{ stop_id: string; status: "on_time"|"delayed"|"cancelled"|"rescheduled"|"unknown"; depart_at?: string; arrive_at?: string; gate?: string; seat_status?: string }`.
- Due rules: non-cancelled flight stops departing within the next 72h; non-cancelled train stops before departure whose `seat_status` starts with `WL` or `RAC`.
- Routine (manifest): `{ "id": "trip-watch", "name": "Watch flights and trains", "description": "Every morning the app checks which flights leave in the next 3 days and which train tickets are still waitlisted. Only when there are some does it ask the agent to look them up; you hear only when something changed.", "trigger": { "type": "schedule", "cron": "0 7 * * *" }, "executionMode": "app-relay", "handler": "trip-watch", "prompt": <below> }`. Handler: `due = dueChecks(...)`; empty → return; else `ctx.wakeAgent(prompt, { api, checks: due })`.
- Prompt (exact): `The trip watch found bookings to check (checks below). For each one, look up its current status on the airline's site or IRCTC (flight number and date, or PNR) and call record_status once with what you found; use status unknown if you cannot tell. If a reply has a say line, send it to the person word for word. Send nothing else.`
- `recordStatus` writes a `status_checks` row always. Changed when: status `cancelled` (stop → cancelled), `depart_at` differs from the stop's (stop time/day updated, status `changed`), or `seat_status` differs (stop updated). `gate` alone is changed only within 6h of departure. say forms: `<number> <from>→<to> on <D Mon> is cancelled.`; `<number> <from>→<to> now leaves <HH:MM> (was <HH:MM>).` (`<D Mon HH:MM>` if the day moved); `Train <number> on <D Mon>: now <seat_status> (was <old>).`; `<number> leaves from gate <gate>.` A flight change whose new arrival is after the same-day stay's `time` adds ` Check-in at <stay> is <HH:MM>; tell them you'll be late?`

- [ ] **Step 1: Write `server/watch.test.ts`**: `due picks flights within 72h only`; `due picks waitlisted and RAC trains only`; `cancelled bookings are never checked`; `nothing due wakes nobody` (handler with a fake `ctx.wakeAgent` spy: not called); `due wakes once with all checks`; `same status is not a change` (changed false, no say); `delay updates the stop and says it` (exact say); `cancel says it and marks the stop`; `waitlist to confirmed says it`; `late arrival mentions check-in`; `gate alone only near departure`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement**, wire the routine and `record_status` op.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): daily watch on flights and waitlisted trains`.

### Task 6: Itinerary and Bookings pages

**Files:**
- Create: `src/App.tsx`, `src/pages/ItineraryPage.tsx`, `src/pages/BookingsPage.tsx`, `src/App.css`
- Modify: `server/routes.ts` (`GET /api/bookings` → bookings with their stops, for the page: private table)

**Interfaces:**
- Consumes: `GET /api/itinerary`, `GET /api/bookings`, kit `_events` for live updates (use the library's data hooks as `apps/itinerary` pages do).
- Itinerary page: one section per day, header `<Weekday D Mon>`; each stop a row with icon by kind, time, title, place, booking ref chip, `Changed` / `Cancelled` tone; each gap an inline warning row with its `say`. Empty state: `Share a ticket, booking email or PNR in the chat and it will show up here.`
- Bookings page: one card per booking: provider, ref, travellers, status, its stops; a **Remove** action that deletes the booking and its stops (`DELETE /api/bookings/:id`, add the route; undo not required for private rows).

- [ ] **Step 1: Add the `GET /api/bookings` and `DELETE /api/bookings/:id` tests** to `server/bookings.test.ts`: `lists bookings with their stops`; `remove deletes booking and stops`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement** routes. **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Build the pages** using only `src/flock/ui` components (see its `COMPONENTS.md`), theme tokens only.
- [ ] **Step 6: Build:** `cd apps/trip-planner && bun run app:build`. Expected: exit 0.
- [ ] **Step 7: Commit** `feat(trip-planner): itinerary and bookings pages`.

### Task 7: Map page

**Files:**
- Create: `src/pages/map-model.ts`, `tests/map-model.test.ts`, `src/pages/MapPage.tsx`

**Interfaces:**
- Produces: `buildMapModel(days: ItineraryDay[], day: string | "all"): { pins: { n: number; stop_id: string; lat: number; lng: number; title: string; approximate: boolean }[]; legs: { from: [number, number]; to: [number, number]; style: "air"|"rail"|"road" }[]; bounds: [[number, number], [number, number]] | null }`. Pins numbered in trip order across the whole trip (numbers stay the same when a day is picked); cancelled and `coord: "none"` stops skipped; legs from flight (`air`), train (`rail`), transit (`road`) stops with both ends; consecutive pins on the same day joined by `road` when no leg covers them is NOT done (only real legs).
- Map page: Leaflet map with OSM tiles and attribution, numbered `divIcon` pins (approximate ones dashed outline + "approx." in the popup), legs as polylines (`air` dashed, `rail` solid, `road` dotted), day picker (`All days` + each day), fit to `bounds`. Approximate and exact pins are draggable; drop → `PATCH /api/_data/stops/:id` `{ lat, lng, coord: "exact" }`.

- [ ] **Step 1: Write `tests/map-model.test.ts`**: `numbers pins in trip order`; `day filter keeps trip numbers`; `skips cancelled and unplaced stops`; `legs by kind`; `bounds cover every pin`; `no pins gives null bounds`.
- [ ] **Step 2: Run** `bun test tests/`. Expected: FAIL. **Step 3: Implement** `map-model.ts`. **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Build MapPage**; import `leaflet/dist/leaflet.css` in the page.
- [ ] **Step 6: Build** `bun run app:build`. Expected: exit 0.
- [ ] **Step 7: Commit** `feat(trip-planner): free map of the trip`.

### Task 8: Package checks and live test

**Files:**
- Modify: `catalog.json` (repo root: add the `trip-planner` item as the other templates are listed, `latestVersion` "0.1.0", tag `trip-planner-v0.1.0` cut only at merge), generated `apps/trip-planner/catalog.json`, `row-schema.json`, `settings.json`, `e2e-rows.json`, `ARCHITECTURE.md` ("This app" section: one trip per copy, operations, routine, map sources)

- [ ] **Step 1:** Regenerate the generated files with Flock's `gen-schemas` (same tool other kit apps use; find it under `~/Developer/flock-sim/flock-app`). Run `bun run check` in the package. Expected: clean.
- [ ] **Step 2:** Full app test run (command at the top). Expected: all trip-planner tests pass.
- [ ] **Step 3:** Ask the owner which instance to install on (never 35850 without asking; never restart an instance with live chats). Install the package there from this worktree, then in the app's chat: share one real flight confirmation and one hotel voucher (the owner's choice), confirm the `said` lines, the itinerary, the gaps and the pins; run the `trip-watch` routine by hand.
- [ ] **Step 4:** Report to the owner with what was seen. No PR until they have tested it.
- [ ] **Step 5: Commit** `chore(trip-planner): catalog entry and generated schemas`.

---

## Self-review notes

- Spec coverage for slice 1: chat import (T2), itinerary order + gaps (T3), map + free geocoding + approximate/drag (T4, T7), watch with plain lines incl. trains (T5), one trip per copy (T1), no passport storage (T1 test). Email import, search, ranking, booking, check-in, setup questions and PA routing are later plans by design.
- Name consistency: `importBooking`, `findGaps`, `createGeocoder`, `resolvePins`, `dueChecks`, `recordStatus`, `buildMapModel`; ops `guide`, `add_booking`, `record_status`; routine `trip-watch`.
