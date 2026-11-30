# Trip Planner: the approved look, bookings that link, and the Family Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Route and Places & days tabs look like the approved mockup; a booking shared in chat books its route row; every booked leg, stay and ticketed activity lands once on the family's Family Calendar; Butler offers a trip dashboard for travel that belongs to no trip.

**Architecture:** The trip app (marketplace `apps/trip-planner`) gets new card/timeline components on kit tokens, a photo proxy, a booking→row linker and an outbox that pushes booked rows through Flock's family gate (`platform.family.importEvents`, opened to apps declaring `family_push: true`). Family Calendar merges the pushes with Email Desk's (shared booking reference), lets the latest `changed_at` win on booking-matched events, and marks travel no trip covers as "trip offer due"; a new routine wakes Butler once to offer the dashboard, and Butler builds and fills it through the existing plan path.

**Tech Stack:** Bun, Hono, Drizzle (bun:sqlite), Zod, React (kit `../flock/ui`), Leaflet-style tile map already in `RouteMap.tsx`; Flock server (TypeScript, Bun tests).

**Spec:** `docs/superpowers/specs/2026-11-29-trip-planner-look-bookings-family-calendar-design.md` (approved 2026-11-29). Settled builder calls: `.superpowers/sdd/2026-11-28-trip-planner-route-and-days/builder-check-2026-11-29.md`. Implementer rules: `.superpowers/sdd/2026-11-28-trip-planner-route-and-days/implementer-rules.md`.

## Where the work lives (decided)

- **Marketplace, all of it on `feat/trip-route` in `~/Developer/mp-trip-search`** (trip-planner, family-calendar, email-desk, templates/family-butler). Reason: this branch already carries Family Calendar 3.1.1 and family-butler 1.10.0, which are not on `origin/v2` (v2 has 2.1.0 / 1.8.0); a separate branch off v2 would build against the wrong Family Calendar. One commit per app per task so the PR can be split per app later if the owner wants. Commit with `git -C ~/Developer/mp-trip-search`, adding only the task's files.
- **Flock: new worktree `~/Developer/flock-trip-push`, branch `feat/trip-family-push` off `origin/stage`** (Task 8 creates it). Commit with `git -C ~/Developer/flock-trip-push`.
- **Kit blocks `Route` / `DayPlan`** (`~/Developer/flock-trip-blocks`, `feat/trip-route-blocks`): **not changed.** The new timeline and card are the app's own components on kit tokens; the kit `Route` block stops being used by RoutePage. Only if a task finds it cannot meet the mockup without a kit change does it stop and report.

## Commands

- Trip server tests: `~/Developer/mp-trip-search/.superpowers/sdd/2026-11-28-trip-planner-route-and-days/app-test.sh <test file paths>` (assembles with the kit, then `bun test`). Filters match on the full path: pass file paths, not bare names.
- Trip client tests: `cd ~/Developer/mp-trip-search/apps/trip-planner && bun test tests/<file>`.
- Trip build: `app-test.sh --build` (must exit 0 before a UI task commits).
- Family Calendar / Email Desk tests: `cd ~/Developer/mp-trip-search/apps/<app> && bun test server/<file>` (email-desk: `server/__tests__/<file>` where its tests live).
- Flock: `cd ~/Developer/flock-trip-push/flock-app/server && bun test tests/<file>` — **named files only, never the full suite** (it has crashed the machine); never blanket-kill flock tmux.

## Global Constraints

- Look uses only kit tokens from `~/Developer/flock-trip-blocks/flock-app/packages/ui/theme/flock/tokens.css`: `--bg-warm`, `--surface`, `--tint*`, `--ink`…`--ink-4`, `--line`, `--line-2`, `--ua`, `--risk`, `--info`, `--ok` (+ `-bg`), `--radius` (10), `--radius-lg` (16), Geist and Geist Mono; light and dark; works at 720 px and below.
- Every card has the same shape: **image, title, subtitle, description**. Times/dates in a mono column on the left. Status is one plain coloured word at the card's right: `to choose` (`--risk`), `to book` (`--info`), `booked` (`--ok`), `later` (`--ink-3`).
- Never: uppercase eyebrow labels, chip rows, kind tags ("TRAIN · DIRECT"), grid paper, squiggles, handwriting, brush underline.
- Visual reference for every UI task: canvas `https://claude.ai/artifact/NQWQsXtGjDXcshEkSgW5ep`; sources on disk `/private/tmp/claude-502/-Users-shivashankar-Developer-flock/8e65bd89-ad24-49ba-9d08-7a8623215edc/scratchpad/tripviz/project/Main.dc.html` (Route list), `RouteMap.dc.html` (Route map), `Days.dc.html` (Places & days list), `DaysMap.dc.html` (Places map), `Phone.dc.html` (phone). Build matches the mockup's layout.
- Buttons only message the agent; the agent books in its own browser and asks before paying; nothing booked changes on its own; edits never wake the agent.
- An app never calls another app: the push goes through `platform.family.importEvents`.
- Family Calendar contract: `import_events` `{ source, label, items[{ ref, match[], kind, title, date, end_date?, start_time?, end_time?, who?, location?, notes?, cancelled?, todos?, changed_at? }] }`, at most 50 items / 32 KB. `kind` is always `"event"` from the trip app (plan-prep types it).
- Push source `trip:<appId>`; item ref `trip:<appId>:<rowId>` (activities: `trip:<appId>:act:<activityId>`); match = booking ref bare upper case (`ABC123`) + flight/train numbers without spaces (`LH763`, `16526`).
- Titles: `Flight to <city>, <carrier> <number>` / `Train to <city>, <number>` / `Stay at <name>` / activity title; notes `Part of the <trip title> trip`.
- Waiting buttons show a spinner and their word ("Finding ideas…", "Finding options…", "Finding stays…", "Finding more…", "Swapping…", "Booking…") until the answer lands or the existing 10-minute rule (`ANSWER_DEADLINE_MIN`) turns it back.
- Copy for an unlinked booking, exact: `Saved. It doesn't match a leg on the route: add it in the chat if it belongs here.`
- Butler's offer, shape exact: `Your flight to Goa on 14 Jan is on the calendar. Want a trip dashboard for it?` with Yes / Not now; plain text on WhatsApp.
- No PR until the owner has tested (Task 14).

## Review Focus

1. **A booking for a city spelled differently from the route** ("Bengaluru" vs "Bangalore", "BOM" vs "Mumbai", "Praha hl.n." vs "Prague"): must still link — Task 7 tests aliases, IATA codes and station names.
2. **Email arrived first, then the trip app changes the time** (or the reverse, with an older email re-read later): the later change by `changed_at` wins, an older one never overwrites — Task 9 tests both orders and a re-read stale email.
3. **No family / older Flock / gate 403 at push time:** the booking is still saved and linked, the push waits in the outbox and goes on the next change — Task 10 tests a failing `importEvents` then a later success.
4. **Return flight added by email weeks after the trip dashboard exists:** within the trip's pushed dates ±1 day → no offer; outside → offer — Task 11 tests both edges (exactly +1 day and +2 days).
5. **Photo URL that is a 200 HTML page, huge, slow, or 404:** card shows the tint, never a broken image, never refetched in a loop — Task 1 tests each.

---

### Task 1: Photo proxy and `photo` fields

**Files:**
- Create: `apps/trip-planner/server/photos.ts`, `apps/trip-planner/server/photos.test.ts`
- Modify: `apps/trip-planner/server/index.ts` (mount), `server/db/schema.ts` (`route_rows.photo`, `activities.photo` text, nullable), `server/route/ops.ts` (`set_route` stop input accepts `photo`), the activities intake in `server/days/ideas.ts` (suggestions accept `photo`), `server/search/intake.ts` callers unchanged, `server/agent-guide.md` and `flock.app.json` (`suggest-activities` instructions: "a photo link for each idea"; `set_route` doc: "a landmark photo link for each city stop"), `server/schema.test.ts`
- Create: `apps/trip-planner/src/pages/photo.ts`

**Interfaces:**
- Produces: `photoRoutes(hono, opts: { dir: string; fetch?: typeof fetch; maxCacheBytes?: number; timeoutMs?: number })` serving `GET /api/photo?u=<encoded url>`; `photoKey(url: string): string` (sha256 hex); client `photoSrc(url: string | null | undefined): string | null` → `/api/photo?u=…` or null for non-http(s).
- Limits reused from `tiles.ts` shape: timeout 8000 ms, `image/*` only, max 3 MB per photo (`MAX_PHOTO_BYTES = 3_000_000`), cache cap 100 MB (`MAX_PHOTO_CACHE_BYTES`), same eviction as tiles. A failure is remembered (`<key>.fail` marker, 24 h) and answered 404 without refetching.

- [ ] **Step 1: Write failing tests** in `server/photos.test.ts`: `serves an image once and from cache after` (fetch called once for two GETs, body equal, `content-type` kept); `refuses a 200 text/html answer` (404, nothing cached); `refuses over 3 MB by content-length and by body`; `times out` (fetch never resolves, `timeoutMs: 50` → 404); `a failed url is not fetched again within 24 h` (two GETs → fetch called once); `refuses non-http(s) and private hosts` (`file:`, `http://127.0.0.1/`, `http://10.0.0.1/` → 400, fetch not called). In `schema.test.ts`: `route_rows and activities have photo`. Client: `tests/photo.test.ts` `photoSrc` returns null for `""`, `javascript:x`, and the encoded path for `https://a/b.jpg`.
- [ ] **Step 2: Run** `app-test.sh server/photos.test.ts server/schema.test.ts` — expect FAIL (module not found / column missing).
- [ ] **Step 3: Implement** `server/photos.ts` mirroring `tiles.ts` (cache dir `<data>/photos`, same User-Agent constant style `FlockTripPlanner/0.4 (photos for a self-hosted trip planner app)`); add columns; accept `photo` (string, `isWebUrl` from `search/intake.ts`, else dropped) on set_route stops and suggestions; write `photo` through.
- [ ] **Step 4: Run** the same tests plus `app-test.sh server/route/route.test.ts server/days/ideas.test.ts` — expect PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): photos served by the app, photo on city stops and ideas`.

### Task 2: `TripCard` and the Route list (timeline, expand in place, options)

**Files:**
- Create: `apps/trip-planner/src/pages/TripCard.tsx` (card + `Status` word + `CardImage`), `src/pages/Timeline.tsx`
- Modify: `src/pages/RoutePage.tsx`, `src/pages/route-model.ts`, `src/App.css` (or the pages' CSS: tokens only), `tests/route-model.test.ts`
- Visual reference: `Main.dc.html` (Route · desktop List) and `Phone.dc.html`.

**Interfaces:**
- Produces: `TripCard(props: { image?: string | null; icon?: ReactNode; title: string; subtitle?: string; description?: string; status?: StatusWord; tone?: "risk" | "ok" | "default"; dashed?: boolean; actions?: ReactNode; onClick?: () => void; open?: boolean; children?: ReactNode })`; `type StatusWord = "to choose" | "to book" | "booked" | "later"`; `statusColor(w: StatusWord): string` (`var(--risk)`, `var(--info)`, `var(--ok)`, `var(--ink-3)`). Image falls back to a `--tint` block when `image` is null or the `<img>` errors (no broken image).
- Produces in `route-model.ts`: `timelineItems(rows: RouteRow[], spans, options): TimelineItem[]` where `TimelineItem = { id: string; kind: "start" | "home" | "leg" | "city"; left: { date: string; time?: string }; card: { title; subtitle; description; status?: StatusWord; image?: string | null } ; options?: OptionCard[] }`; `OptionCard = { id; title; subtitle; description; clash: boolean; action: "Choose" | "Book" }`; `firstOpenId(items): string | null` (the next decision).
- Consumes: Task 1 `photoSrc`.

- [ ] **Step 1: Write failing tests** in `tests/route-model.test.ts`: `a leg with no option reads "No way chosen yet" and status "to choose"`; `a city card reads "3 nights · 2 – 5 Jun"`; `a booked leg shows its time in the left column and status "booked"`; `leg option line: title "RegioJet 1041 · €58", subtitle "Train · 07:40 → 14:20", description "Direct, 6h 40m. Prague keeps 3 nights."`; `an option that clashes has clash true and its line says the clash`; `stay option: "Hotel Moments · €420" / "Andrássy út · 8.9"`; `a chosen leg's options are its sellers with action "Book"`; `firstOpenId is the first row needing a decision`; `no card text contains an uppercase eyebrow like "TRAIN ·"` (assert `/\b[A-Z]{3,} ·/` absent from every title/subtitle). Header: `tripSubtitle(rows)` → `"2 – 13 June · 2 adults · 11 nights"`.
- [ ] **Step 2: Run** `bun test tests/route-model.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the model functions, `TripCard`, `Timeline` (left mono date column, rail, cards; start/home plain line), and RoutePage: header title + subtitle + **List · Map** switch (segmented, state kept in `localStorage` key `tp-route-view` in try/catch); one card open at a time, the next decision open on load; "Find more" under the list; the existing state lines (searching, no answer yet, booking in progress) keep their owner-set wording in the card's description slot. Option cards indented under the open card. Buttons still only call `useChat` sends as today.
- [ ] **Step 4: Run** `bun test tests` and `app-test.sh --build` — expect PASS / exit 0. Open the built page against `Main.dc.html` side by side; at 390 px no horizontal scroll.
- [ ] **Step 5: Commit** `feat(trip-planner): the route as the approved timeline of cards`.

### Task 3: Route map view

**Files:**
- Modify: `src/pages/RouteMap.tsx`, `src/pages/map-model.ts`, `src/pages/RoutePage.tsx` (Map side of the switch), `tests/map-model.test.ts`
- Visual reference: `RouteMap.dc.html`.

**Interfaces:**
- Produces in `map-model.ts`: `routeMapModel(rows, spans, places): { pins: { n: number; rowId: string; lat; lng; name: string; sub: string }[]; legs: { from: [lat,lng]; to: [lat,lng]; style: "solid" | "dashed" | "dotted-off" }[]; points: { lat; lng }[]; bounds }`. `dotted-off` = a leg to or from home (home is outside the bounds); bounds fit the stops only.
- Consumes: Task 2 RoutePage switch.

- [ ] **Step 1: Write failing tests**: `pins are numbered in route order with "3 nights · 2 – 5 Jun"`; `a chosen leg is solid, an unchosen one dashed`; `legs to and from home are dotted-off and home is not in bounds`; `points are the city's places, at most 8 per city`.
- [ ] **Step 2: Run** `bun test tests/map-model.test.ts` — expect FAIL.
- [ ] **Step 3: Implement**; full-width map; pin card (name + sub); `--ua` small points shown only from zoom 11 up; tapping a pin switches to List with that city open.
- [ ] **Step 4: Run** `bun test tests` and `app-test.sh --build` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): route map with numbered stops and leg lines`.

### Task 4: Places & days list

**Files:**
- Modify: `src/pages/DaysPage.tsx`, `src/pages/days-model.ts`, `tests/days-model.test.ts`
- Visual reference: `Days.dc.html`.

**Interfaces:**
- Consumes: `TripCard` (Task 2), `photoSrc` (Task 1).
- Produces in `days-model.ts`: `cityTitleCard(stop) → { image, title, subtitle: "3 nights · 2 – 5 June", description }`; `dayCards(day) → DayCard[]`, `DayCard = { kind: "activity" | "suggestion" | "free" | "travel"; time: string /* "09:00 → 10:00" */; title; subtitle?; description?; image?; booked?: string /* "2 tickets · €24" */; actions: ("Keep" | "Remove" | "Ideas" | "Add something")[] }`.

- [ ] **Step 1: Write failing tests**: `a booked activity shows "2 tickets · €24" where the status sits`; `a suggestion is dashed with Keep, Remove, Ideas`; `free time reads "Free afternoon" with "11:55 → 17:00" and Add something, Ideas`; `travel between cards stays a plain line (kind "travel")`; `city title card subtitle "3 nights · 2 – 5 June"`.
- [ ] **Step 2: Run** `bun test tests/days-model.test.ts` — FAIL.
- [ ] **Step 3: Implement**: city switcher, title card with cover photo, **List · Map** switch (`tp-days-view`), day headings, mono times left, cards per the model (suggestion/free: dashed `--ua` border).
- [ ] **Step 4: Run** `bun test tests`, `app-test.sh --build` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): places and days as the approved cards`.

### Task 5: Places map view

**Files:** Modify `src/pages/DaysPage.tsx`, `src/pages/map-model.ts`, `tests/map-model.test.ts`. Visual reference: `DaysMap.dc.html`.

**Interfaces:** Produces `dayMapModel(stop, days, places): { stay: {lat,lng} | null; points: { n: number; lat; lng; day: number; color: string }[]; lines: { from; to; color }[] }`; `DAY_COLORS = ["var(--ua)", "var(--info)", "var(--ok)", "var(--risk)", "var(--ink-3)"]`, cycled by day index.

- [ ] **Step 1: Failing tests**: `points numbered in each day's order`; `day 6 takes DAY_COLORS[0] again`; `lines join a day's points in order starting from the stay`; `an item with no coordinates is left off, numbering continues without a gap`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `bun test tests`, `app-test.sh --build` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): the city's day map, coloured by day`.

### Task 6: Waiting buttons

**Files:** Create `src/pages/WaitButton.tsx`, `tests/wait.test.ts`; Modify `RoutePage.tsx`, `DaysPage.tsx`, `BookCard.tsx`, `src/pages/latest.ts` if the waiting state lives there.

**Interfaces:** Produces `waitingWord(action: "ideas" | "swap" | "find" | "stays" | "more" | "book"): string` (the words in Global Constraints) and `isWaiting(sentAt: string | null, answeredAt: string | null, now: Date): boolean` (true until answered or `ANSWER_DEADLINE_MIN` = 10 minutes passed). `WaitButton({ action, waiting, onClick, children })` shows spinner + word and is disabled while waiting.

- [ ] **Step 1: Failing tests**: `waitingWord("ideas") === "Finding ideas…"` (each of the six); `isWaiting true at 9m59s, false at 10m00s, false once answered`.
- [ ] **Step 2: Run** `bun test tests/wait.test.ts` — FAIL. **Step 3: Implement** and replace the six buttons. **Step 4: Run** `bun test tests`, `app-test.sh --build` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): buttons that wait on the agent show it`.

### Task 7: A booking shared in chat links to its row

**Files:**
- Create: `apps/trip-planner/server/route/link.ts`, `server/route/place-names.ts`, `server/route/link.test.ts`
- Modify: `server/routes.ts` (`/api/bookings/import` calls the linker and appends its line to `said`), `server/bookings.ts` (`ImportResult` ok gains `linked: string[]`), `server/agent-guide.md` (one line: the reply says whether it matched a route row; relay it)

**Interfaces:**
- Produces: `linkBooking(kit: Kit, bookingId: string, by: string): { linked: string[]; say: string | null }` — `linked` = route row ids booked; `say` = the unlinked copy (Global Constraints) or null. `samePlace(a: string, b: string): boolean` in `place-names.ts` (normalised name, alias table of common cities ↔ their IATA codes, main airport and station names, e.g. `bangalore|bengaluru|blr|kempegowda`, `prague|praha|prg|praha hl.n.`, `budapest|bud|keleti|nyugati|liszt ferenc`, `mumbai|bombay|bom|csmt`, `delhi|new delhi|del|ndls`, `goa|goi|gox|madgaon|thivim`, `trivandrum|thiruvananthapuram|trv|tvc`, `varkala|vkl|varkala sivagiri`, `kochi|cochin|cok|ers|ernakulam`, `frankfurt|fra`, `vienna|wien|vie`, `munich|münchen|muc`, `paris|cdg|ory|paris nord`, `london|lhr|lgw|stn`, plus the coordinates fallback: both names resolved in `places` and within 60 km → same).
- Decided (spec "left to the builder"): **alias table + 60 km coordinate fallback from the existing `places` cache**; no new geocoding call in the link path.
- Rules (spec §2, exact): flight/train → leg whose `from`/`to` places match on the booking leg's date (`depart_at` date equals the row's `depart_at` date, or the row has no time yet and the date is within the stop span's travel day); connection (several legs, last `to` ≠ first `from`, consecutive) → one route leg by first origin and last destination; return (legs come back to the first origin) → split: outbound legs to the outbound route leg, return legs to the return route leg; stay → stop whose place matches and whose dates overlap. Exactly one match per booking part → row `status: "done"` via `nextStatus(row, { kind: "booked", bookingId })`, `booking_id`, `held_dates = heldText({from: check_in, to: check_out})` for a stay (leg: the travel date both ends), then `settleHeld(kit, before, by)` so the clash check runs. Never change nights, chosen option or dates of the row. Zero or two matches → nothing changes; `say` is the copy. A cancelled booking → linked rows get `status` back by the existing cancel path (keep what `importBooking` does today) and stay linked (needed for the cancel push in Task 10).

- [ ] **Step 1: Write failing tests** in `link.test.ts` (fixtures: a Europe route DEL → BUD → PRG → VIE → DEL and a Kerala route BLR → TRV/Varkala): `a flight DEL→BUD on the leg's date books that leg`; `"Bengaluru" and "BLR" match a leg from "Bangalore"`; `a connection DEL→FRA→BUD books the one DEL→BUD leg`; `a return BLR→TRV + TRV→BLR books both legs`; `a stay in Prague 2–5 Jun books the Prague stop and held_dates "2026-06-02|2026-06-05"`; `a stay 3–5 Jun on a 2–5 Jun stop books it, keeps nights 3, and the row shows the clash`; `a train other than the chosen option books the row and keeps chosen_id`; `a flight on another date links nothing and say is the exact copy`; `two equal legs (same places, same date) → nothing linked, the copy`; `re-sharing the same booking does not link twice or change anything`; `the import reply said ends with the copy when unlinked`.
- [ ] **Step 2: Run** `app-test.sh server/route/link.test.ts` — FAIL.
- [ ] **Step 3: Implement** `samePlace`, `linkBooking`; call it in the import route after `importBooking` succeeds; emit changes for written rows.
- [ ] **Step 4: Run** `app-test.sh server/route/link.test.ts server/bookings.test.ts server/route/route.test.ts server/route/state.test.ts server/route/final-review.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): a booking shared in chat books its route row`.

### Task 8: Flock gate opens to `family_push` apps (new Flock branch)

**Files (in `~/Developer/flock-trip-push/flock-app`):**
- Modify: `server/src/family/import-route.ts` (`pusherOf`, `payloadOf`, target choice, `markPushed` skipped for trip pushes), `server/src/family/import-events.ts` (`ImportItem` gains `end_date?`, `end_time?`, `cancelled?`, `changed_at?`; new `TargetDeps` reads as needed), `server/src/app-sdk/context.ts` (the `family` doc and `ImportItem` type), `server/tests/app-family-import-route.test.ts`

**Interfaces:**
- Produces: `pusherOf(appId): { ok: true; person: string; kind: "email" | "trip" } | { ok: false; error }` — `email` for package `email-desk` (unchanged); `trip` when the app's manifest (`appManifestFile(id)` JSON, read through a new `Deps.manifestFlag(appId, "family_push"): boolean`) has `"family_push": true`. Source pinned to `email:${appId}` for email, `trip:${appId}` for trip. Target for trip when no `targetAppId`: `tripTarget(appId, person, callDeps): string | null` = the Family Calendar whose `groupChatOf` equals the trip app's `groupChatOf` when the trip app is a group app; else the person's own Butler's (the non-group entry of `familyCalendarTargets(person)` that passes `butlerPersonOf === person`); `importRefusal` still checked. Trip pushes never call `markPushed` (answer `marked: 0`). `GET /family/targets` for a trip app answers `[tripTarget]` or `[]`.

- [ ] **Step 1: Create the worktree**: `git -C ~/Developer/flock-trip-live fetch origin && git -C ~/Developer/flock-trip-live worktree add ~/Developer/flock-trip-push -b feat/trip-family-push origin/stage`; copy the main checkout's `flock-app/.env` only if a test needs it (none should).
- [ ] **Step 2: Write failing tests** in `tests/app-family-import-route.test.ts` (use `_setFamilyImportDepsForTesting`): `a trip app with family_push pushes with source trip:<id>`; `a trip app with source email:<id> is refused 400`; `an app without family_push and not email-desk is refused 403`; `a trip app in group G pushes to G's Family Calendar, not the oldest group's`; `a trip app in a DM pushes to its person's own Butler's calendar`; `a trip push marks nothing`; `end_date, end_time, cancelled, changed_at pass through to the call`; `Email Desk behaviour unchanged` (the existing tests still pass).
- [ ] **Step 3: Run** `bun test tests/app-family-import-route.test.ts` — FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `bun test tests/app-family-import-route.test.ts tests/email-desk-isolation.test.ts tests/chats-agent-privacy.test.ts` and `bunx tsc --noEmit -p .` (server) — PASS.
- [ ] **Step 6: Commit** `feat(family): apps declaring family_push send their bookings to their group's Family Calendar`.

### Task 9: Family Calendar takes `changed_at`; latest change wins on booking-matched events

**Files:** Modify `apps/family-calendar/server/calendar.ts` (`ITEM_FIELDS`, `checkItem`, `importOne` field rule), `server/db/schema.ts` (`event_sources.changed_at` integer ms, nullable; `events.changed_at` integer ms, nullable), `server/import.test.ts`, `flock.app.json` + `CHANGELOG` (version 3.2.0), agent-guide line on `changed_at`.

**Interfaces:**
- Produces: item field `changed_at` (ISO date-time; refused if not parseable). Rule in `importOne`: an event is **booking-matched** when the hit was found by a shared identifier (the first merge rule, `findMatch`'s id path — expose which rule matched as `findMatch(...) → { hit, by: "ref" | "id" | "title" } | null`). For booking-matched events: a field changes when the item's `changed_at` is later than `events.changed_at` (null counts as oldest), from any source; then `events.changed_at` = the item's. Without `changed_at`, or not booking-matched: today's origin rule unchanged. Cancel from either side unchanged. A cancelled event still never comes back.

- [ ] **Step 1: Failing tests** in `import.test.ts`: `email first, then trip push with later changed_at moves the time`; `trip first, then an older email re-read does not move it back`; `same order without changed_at keeps the origin rule`; `title-matched (no shared id) events keep the origin rule even with changed_at`; `changed_at "yesterday-ish" garbage is refused with a reason`; `trip:<id> source accepted`; `moved event is offered to plan-prep again` (eventsToPlan shows `change: "moved"`).
- [ ] **Step 2: Run** `cd apps/family-calendar && bun test server/import.test.ts` — FAIL.
- [ ] **Step 3: Implement.** **Step 4: Run** `bun test server/import.test.ts server/plan.test.ts server/events.test.ts server/schema.test.ts server/manifest.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(family-calendar): 3.2.0 the latest change wins on a booking both sides know`.

### Task 10: Trip app pushes booked rows to Family Calendar

**Files:**
- Create: `apps/trip-planner/server/calendar-push.ts`, `server/calendar-push.test.ts`
- Modify: `server/db/schema.ts` (private table `calendar_pushes`: `ref` unique, `item` JSON text, `sent_hash` text nullable, `last_error` text nullable, `changed_at` text), `flock.app.json` (`"family_push": true`, `calendar_pushes` in `privateTables`, version 0.4.0, `minFlockVersion` unchanged: an older Flock answers 404 and the push waits), `server/index.ts` (wire `flock.platform.family` and `flock.platform.appId`), `server/routes.ts` (after import+link), `server/route/routes.ts` (after any row change that alters a booked row's date/time or cancels it), the `activity_booked` route in `server/days/routes.ts`

**Interfaces:**
- Consumes: Task 7 `linkBooking` result; Task 8 gate; Task 9 `changed_at`.
- Produces: `itemsForTrip(kit: Kit, appId: string): ImportItem[]` (pure: one per booked route row and per booked activity; fields per Global Constraints; stay: `date` check-in, `end_date` check-out, `start_time` check-in time; leg: `date`/`start_time` from `depart_at`, `end_date`/`end_time` from `arrive_at` when another day/time; `location` = from-place for a leg, stay address for a stay; `cancelled: true` for a cancelled booking's rows; `changed_at` = the booking's `updated_at`); `pushTrip(kit, family: { importEvents(p, o?): Promise<Result<…>> } | undefined, appId: string): Promise<{ sent: number; waiting: number }>` — upserts each item into `calendar_pushes`, sends only items whose hash differs from `sent_hash` (≤ 50 per call, ≤ 32 KB), stores `sent_hash` on items the answer did not refuse, `last_error` otherwise; never throws; never blocks the booking reply (called after the response data is computed, awaited with a 15 s cap). Label: `Trip: <trip title>`.

- [ ] **Step 1: Failing tests**: `a booked flight row becomes "Flight to Budapest, LH 763" with match ["ABC123","LH763"] and ref trip:<app>:<row>`; `a stay has end_date = check-out`; `a booked activity pushes with ref trip:<app>:act:<id>`; `nothing booked → no call`; `a second push with nothing changed sends nothing`; `a moved booking sends the item again with a later changed_at`; `a cancelled booking sends cancelled: true`; `importEvents fails → booking saved, item waiting, next change sends both`; `platform.family undefined → waiting, no throw`; `51 items → two calls`.
- [ ] **Step 2: Run** `app-test.sh server/calendar-push.test.ts` — FAIL.
- [ ] **Step 3: Implement** and wire the three call sites.
- [ ] **Step 4: Run** `app-test.sh server/calendar-push.test.ts server/bookings.test.ts server/route/link.test.ts server/days/book.test.ts server/schema.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): booked legs, stays and tickets go to the family's calendar`.

### Task 11: Family Calendar "trip offer due" and the offer wake

**Files:** Modify `apps/family-calendar/server/calendar.ts` (after `planDone` records types), `server/db/schema.ts` (internal table `trip_offers`: `id`, `event_ids` JSON, `first_date`, `last_date`, `title_line`, `state` `due|asked|yes|no`, `asked_at`, `answered_at`), `server/routines.ts` (new `tripOfferRoutine`), `server/agentOps.ts` (op `trip_offer_answer` `{ offer_id, answer: "yes" | "no" }` and read op `trip_offer_events` `{ offer_id }` → the offer's events with times, places, sources' match ids), `flock.app.json` (routine `trip-offer`, cron `35 * * * *`, `executionMode: "app-relay"`, handler `trip-offer`, its prompt; ops declared), `server/routines.test.ts`, `server/plan.test.ts`, CHANGELOG (3.2.0, same release as Task 9 if not yet tagged).

**Interfaces:**
- Produces: `markTripOffers(cal: Cal): number` called at the end of `planDone`: for each event typed `journey` or `stay`, active, not past: covered if it has a `trip:` source row, or its date lies within [min date − 1 day, max end_date/date + 1 day] of the events of any one `trip:` source; uncovered events within 3 days of each other (chain) group into one offer; an event already in an offer (any state) is never offered again; a lone flight/train is offered. `tripOfferRoutine(ctx)`: offers in `due` → one `ctx.wakeAgent(TRIP_OFFER_PROMPT, { offers: [{ offer_id, line }] })`, then `state: "asked"`; a failed wake stays `due`. `line` exact shape: `Your flight to Goa on 14 Jan is on the calendar. Want a trip dashboard for it?` (journey: "flight"/"train" from the title's first word, else "trip"; stay only: `Your stay at <place> on <d Mon> is on the calendar. …`). `asked` with no answer is final (never re-asked). `TRIP_OFFER_PROMPT`: send each `line` to the family chat as plain text with Yes / Not now; on the family's answer call `trip_offer_answer`; on yes follow the trip steps in the SOUL (Task 13). Plan-prep never asks (rule 10 untouched).

- [ ] **Step 1: Failing tests**: `a journey with no trip source is marked due after plan_done`; `a journey with a trip: source is not`; `a flight one day after a trip's last pushed date is covered; two days after is offered`; `flight out 14 Jan + stay 14–17 + flight back 17 Jan → one offer`; `two flights 5 days apart → two offers`; `an asked offer is never woken again, answered or not`; `the wake carries the exact line`; `trip_offer_answer stores yes/no; a second answer is refused`; `an occasion never makes an offer`.
- [ ] **Step 2: Run** `bun test server/plan.test.ts server/routines.test.ts` — FAIL. **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test server/plan.test.ts server/routines.test.ts server/manifest.test.ts server/import.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(family-calendar): offer a trip dashboard once for travel no trip covers`.

### Task 12: Email Desk passes each mail's sent time as `changed_at`

**Files:** Modify `apps/email-desk/server/family/push.ts` (`FamilyBlock.sentAt?: string`; `planImport` sets `item.changed_at` = the latest `sentAt` of the blocks folded into it), `server/routines/memory-extraction.ts` (fill `sentAt` from the mail's own `date` — the `k.date` already parsed there — when building blocks, `push.ts:407`), its push tests under `server/__tests__/`, `flock.app.json` version patch bump + CHANGELOG.

**Interfaces:** Consumes Task 9 (`changed_at` accepted; Family Calendar 3.2.0 must be installed first, else the field is refused — note it in the CHANGELOG and set the email-desk release after Family Calendar 3.2.0).

- [ ] **Step 1: Failing tests**: `an item carries the mail's sent time as changed_at (ISO)`; `two mails folded into one item carry the later`; `a mail with no date sends no changed_at`.
- [ ] **Step 2: Run** the push test file — FAIL. **Step 3: Implement.** **Step 4: Run** the push and memory-extraction test files — PASS.
- [ ] **Step 5: Commit** `feat(email-desk): send each mail's own time with its calendar items`.

### Task 13: Butler offers and fills the trip dashboard

**Files:** Modify `templates/family-butler/SOUL.md` (a short "Trips from the calendar" section), `flock.template.json` (version 1.11.0), `CHANGELOG.md`, `README.md` (one line), and a test under `templates/family-butler/tests/` following the existing ones (asserts the section and the exact offer line handling).

**Interfaces:** Consumes Task 11 ops (`trip_offer_answer`, `trip_offer_events`) and the trip app ops (`set_route`, `add_booking`).
- Content to decide nothing more than: on the Family Calendar trip-offer wake, send each line as-is (plain text on WhatsApp, no links); on yes: `trip_offer_answer yes`, then ask for the trip app through the existing plan path exactly as the Europe trip was made on 35871 (delegate to the Flock Assistant: "a Trip Planner for <place>, <dates>, in this family group"); when the app exists, read `trip_offer_events`, call `set_route` (start = home city, legs, stops with nights, travellers from the family members on the bookings) then one `add_booking` per booking (source `email`), and relay each reply line (an unlinked one included); on "Not now" or anything else: `trip_offer_answer no`, say nothing more. Never ask twice.

- [ ] **Step 1: Failing test**: the template test asserts the SOUL has the section, names `trip_offer_answer`, `trip_offer_events`, `set_route`, `add_booking`, and contains no link-sending instruction for WhatsApp.
- [ ] **Step 2: Run** — FAIL. **Step 3: Write** the section (plain words, the house style of SOUL.md). **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(family-butler): 1.11.0 offers a trip dashboard and fills it from the calendar`.

### Task 14: Live test on 35871 with the owner's real email

**Files:** none committed except fixes found (each its own commit in the owning repo, re-reviewed).

- [ ] **Step 1: Flock** — in `~/Developer/flock-trip-live` (branch `test/trip-planner-live`) merge `feat/trip-family-push`; check no live chats are mid-turn on 35871; relaunch 35871 on its existing home `~/.flock-trip-fresh` with `/private/tmp/claude-502/-Users-shivashankar-Developer-flock/8e65bd89-ad24-49ba-9d08-7a8623215edc/scratchpad/trip-fresh-stack.sh` (never wipe; confirm a new pid is listening).
- [ ] **Step 2: Apps** — upgrade Family Calendar (3.2.0), Email Desk, family-butler template (1.11.0) and the trip app (0.4.0) on 35871 through Flock's updater from the `feat/trip-route` checkout (or `deploy-trip.sh` in the same scratchpad for the trip app); upgrade `europe-trip` to the new UI; drop `varkala-trip` from `deploy-trip.sh`.
- [ ] **Step 3: Owner deletes the Varkala app** (back up `~/.flock-trip-fresh/a/data/apps/varkala-trip` first). Do not touch other apps.
- [ ] **Step 4: Run the flow** — Email Desk on the owner's connected mailbox picks up the existing Varkala booking emails → items on Family Calendar (check `changed_at` on them) → plan-prep types them journey/stay and makes check-in/cab/PNR/pack steps once → the trip-offer routine wakes Butler → one offer line in the family chat. Never send from the owner's email.
- [ ] **Step 5: Owner answers Yes** → the trip app is made through the plan path in the family group; Butler calls `set_route` and `add_booking`; each booking books its route row (no "doesn't match" line for the Varkala bookings); the trip app's push merges into the email events (one event per booking on Family Calendar, no second prep plan).
- [ ] **Step 6: Look check** — owner reviews both tabs (List and Map) against the canvas on desktop and phone; europe-trip shows the same look.
- [ ] **Step 7: Report** the results with screenshots; no PR until the owner says the test passed (then marketplace PR(s) and the Flock PR, both to `stage`).
