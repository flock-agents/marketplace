# Trip Planner Route and Days Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the trip planner's Itinerary/Options/Map screens with the approved Route tab and Places & days tab, backed by a real route (stops, legs, nights), per-row agent requests (find options, find stays, book), and app-side day placement.

**Architecture:** Two repos. Flock gets two app-only kit blocks (`Route`, `DayPlan`) in `flock-app/packages/ui`, shipped in a Flock release first. The trip app (`apps/trip-planner`, marketplace repo) gets a `route_rows` table as the trip's skeleton, pure modules for nights arithmetic, row states and day placement, agent ops that build the route from chat, intents the row buttons send to the agent, and two pages built on the kit blocks. The spike (`spike/one-timeline`, Flock `test/trip-planner-live`) is the visual reference only; its hardcoded data is not reused.

**Tech Stack:** React + Hono + SQLite (drizzle) kit app, `@flock/app-kit`, `@flock/app-sdk`, bun test; Flock `packages/ui` (React, CSS on kit tokens).

**Spec:** `docs/superpowers/specs/2026-11-28-trip-planner-route-and-days-design.md` (marketplace repo, branch `spike/one-timeline`, commit 8826368). Older spec still in force for search/ranking/booking rules/email import: `docs/specs/2026-11-23-trip-planner-design.md` (branch `feat/trip-planner`).

## Global Constraints

- Tabs: Route · Places & days · Bookings. Itinerary, Options and Map pages leave the nav (Map returns later).
- Row statuses shown: ✓ (done), "to choose" (amber, `--risk`), "to book" (blue, `--ua`), a grey waiting word ("stay after the leg").
- Copy fixed by the owner: "No options yet for {date}, {n} people." · "Searching in progress. Options will show here." · "Searching in progress. Stays will show here." · "Booking in progress. The agent will ask you in the chat if it needs something." Buttons: "Find options", "Find stays", "Find more", "Choose {title}", "Book on {seller} · {price}", "Change", "Add something", "Ideas", "Swap", "Remove", "Ask the agent to fix" (a clash), "+ Add a stop" (opens the chat).
- No button opens a seller's site. Booking and searching are agent intents (`platform.agent.intent(name, payload)`).
- No list of open decisions at the top of a page; no day tabs inside a city.
- The trip end never moves without the person's confirm. A leg changes only the two stops it touches.
- Person edits never wake the agent and never post in the chat; they go to `change_log`.
- The route is built and changed by the agent from the chat; the app has no stop editor.
- Dates `YYYY-MM-DD`, times `HH:MM`, local at the place (existing convention in `server/db/schema.ts`).
- Kit blocks use only kit tokens (`--ink*`, `--line*`, `--surface*`, `--ua*`, `--ok*`, `--risk*`, `--body`, `--mono`), work in light and dark, and at 720px and below.
- Branches: Flock `feat/trip-route-blocks` off `origin/stage`; marketplace `feat/trip-route` off `feat/trip-planner-search`. No PR until the owner has tested.

## Review Focus

0. Choosing an option that clashes with something already booked further along the route: the clash shows on the option card before choosing, and after choosing the booked row shows the clash with "Ask the agent to fix"; nothing booked is changed or cancelled on its own (Tasks 4b, 7, 11).
1. The agent never answers a find or book request: the row must not say "Searching in progress" forever; after 10 minutes it shows "No answer yet." with "Find options" / "Find stays" again (Task 7).
2. A one-stop trip (the live Varkala copy after migration): the route shows start, leg, one stop, leg, end, and the nights bar has one segment (Tasks 5, 12).
3. An option that arrives on or after the next leg's departure leaves the stop with 0 nights: its card says so and choosing it needs a confirm (Task 4).
4. The person changes a leg while the agent is still searching stays for the stop after it: the options that land carry the old dates and must show as "for the old dates" with "Find stays" again, not as current (Task 7).
5. A booked stay whose nights change: the row shows the clash line and "Ask the agent to fix"; nothing is cancelled (Task 6).

---

## Part A: Flock kit blocks (repo `flock`, branch `feat/trip-route-blocks`)

### Task 1: `Route` block

**Files:**
- Create: `flock-app/packages/ui/src/components/Route/Route.tsx`, `route.css` (start from the spike's versions on `test/trip-planner-live`, commit 51153df9c)
- Modify: `flock-app/packages/ui/src/index.ts` (export `Route`, types `RouteProps`, `RouteItem`, `RouteMode`, `RouteStatus`)
- Test: `flock-app/packages/ui/src/components/Route/Route.test.tsx`

**Interfaces:**
- Produces:
  - `type RouteMode = "fly" | "train" | "bus" | "drive" | "ferry" | "walk"`
  - `type RouteStatus = "done" | "todo" | "book" | "later"`
  - `type RouteItem = { type: "end"; id; title; caption? } | { type: "leg"; id; mode?; title; status; statusText? } | { type: "stop"; id; n; title; caption; status; statusText? }`
  - `Route(props: { items: RouteItem[]; openId?: string | null; onToggle?: (id: string) => void; body?: (item: RouteItem) => ReactNode })`

- [ ] **Step 1: Write the failing tests**

```tsx
it("draws one line per item, with one status each", () => {
  // items: end, leg done, stop todo statusText "stay to choose", leg book, end
  // expect 5 <li>; the done leg has a .fl-route-status-done with a check icon and no word;
  // the stop shows "stay to choose"; the book leg shows "to book"
});
it("shows body only for the open row", () => {
  // openId = the stop's id; body returns <p>detail-{id}</p> for every item
  // expect exactly one "detail-" text, for the stop; its button has aria-expanded="true"
});
it("calls onToggle with the row id when its line is pressed; end rows are not buttons", () => {});
it("draws a todo leg's rail dashed and a todo stop's number outlined", () => {
  // .fl-route-leg.fl-route-todo exists; .fl-route-todo .fl-route-num exists
});
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `cd flock-app/packages/ui && bun test src/components/Route`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `Route` in `Route.tsx` and `route.css`** as in the spike, with `RouteStatus` words `{ done: "", todo: "to choose", book: "to book", later: "later" }` overridable by `statusText`.

- [ ] **Step 4: Run the tests** (same command). Expected: PASS

- [ ] **Step 5: Commit** `feat(ui): Route block for the trip planner's route view`

### Task 2: `DayPlan` block

**Files:**
- Create: `flock-app/packages/ui/src/components/DayPlan/DayPlan.tsx`, `dayplan.css` (from the spike)
- Modify: `flock-app/packages/ui/src/index.ts` (export `DayPlan`, types `DayPlanProps`, `DayPlanItem`)
- Test: `flock-app/packages/ui/src/components/DayPlan/DayPlan.test.tsx`

**Interfaces:**
- Produces:
  - `type DayPlanItem = { type: "day"; id; title; caption? } | { type: "point"; id; time; text; icon? } | { type: "move"; id; text; icon? } | { type: "activity"; id; time; end?; title; kind?; caption?; meta?; image?; state?: "set" | "suggested"; booked? } | { type: "slot"; id; time; text }`
  - `DayPlan(props: { items: DayPlanItem[]; aside?: (item) => ReactNode; actions?: (item) => ReactNode })`

- [ ] **Step 1: Write the failing tests**

```tsx
it("renders each item kind: day heading, point, move, activity card, slot", () => {});
it("draws a suggested activity dashed (.fl-day-suggested) with its kind word plus ' · suggested'", () => {});
it("shows the booked tag inside the card: '✓ 2 tickets · €45' text and no aside when aside returns null", () => {});
it("puts aside() under the card, never beside it (.fl-day-has-aside has one column)", () => {});
it("passes slot items to actions()", () => {});
```

- [ ] **Step 2: Run** `cd flock-app/packages/ui && bun test src/components/DayPlan`. Expected: FAIL
- [ ] **Step 3: Implement** as in the spike.
- [ ] **Step 4: Run the tests.** Expected: PASS
- [ ] **Step 5: Commit** `feat(ui): DayPlan block for a city's days`

### Task 3: Flock release note

**Files:**
- Modify: `flock-app/package.json` version (next minor after `origin/stage`), `CHANGELOG.md` line "Kit: Route and DayPlan blocks (app-only)"

- [ ] **Step 1:** Bump, run `cd flock-app/packages/ui && bun test src/components/Route src/components/DayPlan` (PASS), commit `chore: release with Route and DayPlan`. Record the version: it is `MIN_FLOCK` for Task 13.

---

## Part B: the trip app (repo `marketplace`, `apps/trip-planner`, branch `feat/trip-route`)

All app test commands run from `apps/trip-planner` after `bun install`.

### Task 4: Nights arithmetic

**Files:**
- Create: `server/route/nights.ts`
- Test: `server/route/nights.test.ts`

**Interfaces:**
- Produces:
  - `type RouteRow = { id: string; seq: number; type: "start" | "leg" | "stop" | "end"; place: string | null; nights: number | null; depart_at: string | null; arrive_at: string | null; mode: RouteMode | null; status: RowStatus; chosen_id: string | null; booking_id: string | null }` (exported from `server/route/types.ts`, created here)
  - `stopDates(rows: RouteRow[], tripStart: string, tripEnd: string): Record<string, { from: string; to: string; nights: number }>`
  - `effectOf(rows: RouteRow[], legId: string, option: { depart_at: string; arrive_at: string }, tripEnd: string): { before?: { stopId: string; delta: number }; after?: { stopId: string; delta: number }; emptiesStop: boolean; pastEnd: boolean; chip: string }`

- [ ] **Step 1: Write the failing tests** (Europe trip from the spec: start 28 Oct, Budapest 3, Prague 3, Amsterdam 3, Paris 3, end 10 Nov)

```ts
it("a leg arriving a day later takes a night off the stop after it only", () => {
  // Budapest→Prague option departing Fri 1 Nov: before = Budapest +1, after = Prague -1; Amsterdam and Paris unchanged
  expect(e.chip).toBe("Budapest +1 night, Prague 2");
});
it("an option keeping the planned dates says so", () => { expect(e.chip).toBe("Prague keeps 3 nights"); });
it("an option leaving the next stop with no night sets emptiesStop", () => {});
it("an option past the trip end sets pastEnd and never moves tripEnd", () => {});
it("stopDates of a one-stop trip gives one stop with all the nights", () => {});
```

- [ ] **Step 2: Run** `bun test server/route/nights.test.ts`. Expected: FAIL
- [ ] **Step 3: Implement** both functions; nights are whole days between a stop's arrival date and its next leg's departure date; unchosen legs use the stop's planned `nights`.
- [ ] **Step 4: Run.** Expected: PASS
- [ ] **Step 5: Commit** `feat(trip-planner): nights arithmetic for the route`

### Task 4b: What a choice touches, and what it clashes with (the core of this plan)

The owner's priority: a leg depends on what comes before and after it. Choosing (or previewing) an option must show every consequence for the route and every clash with something already booked, before and after the choice.

**Files:**
- Create: `server/route/deps.ts`
- Test: `server/route/deps.test.ts`

**Interfaces:**
- Consumes: `RouteRow`, `stopDates`, `effectOf` (Task 4); booked items: `bookings` + their `stops` rows, and booked activities (Task 9 columns; until Task 9 lands, pass `[]`)
- Produces:
  - `type Booked = { id: string; kind: "stay" | "leg" | "activity"; rowId: string | null; from: string; to: string; place: string; label: string }` (`from`/`to` are `YYYY-MM-DDTHH:MM`; a stay's are check-in 14:00 and check-out 11:00 unless the booking says otherwise)
  - `type Consequence = { kind: "nights"; stopId: string; delta: number } | { kind: "clash"; booked: Booked; why: "stay_dates" | "missed_connection" | "short_connection" | "day_gone" | "overlaps_arrival"; say: string } | { kind: "stay_to_recheck"; stopId: string } | { kind: "past_end" } | { kind: "empties_stop"; stopId: string }`
  - `consequences(rows: RouteRow[], booked: Booked[], change: { legId: string; option: { depart_at: string; arrive_at: string; from_place: string; to_place: string } }, tripEnd: string): Consequence[]`
  - `optionChips(cs: Consequence[]): string[]` (first chip = the nights chip from `effectOf`; then one chip per clash, its `say`)
  - Minimum connection times (constants in `deps.ts`): same station or stop 30 min; flight to flight 2 h; anything involving a flight and another mode 3 h; arriving at a stay after 22:00 → `overlaps_arrival` warning, not a clash.

- [ ] **Step 1: Write the failing tests** (Europe trip; Canal House booked 3–6 Nov; Eurostar booked Wed 6 Nov 11:15; Rijksmuseum booked Mon 4 Nov 09:00)

```ts
it("a Budapest→Prague option on 1 Nov only moves Budapest and Prague nights; no clash with Amsterdam bookings", () => {});
it("a Prague→Amsterdam option arriving 4 Nov clashes with Canal House (booked from 3 Nov): why 'stay_dates', say 'Canal House is booked from Sun 3 Nov'", () => {});
it("the same option also clashes with the Rijksmuseum on Mon 4 Nov 09:00 if it arrives after 09:00: why 'day_gone' or 'overlaps_arrival'", () => {});
it("an Amsterdam→Paris option leaving 6 Nov 10:30 from Centraal before the booked Eurostar 11:15 is a missed connection for the Eurostar", () => {});
it("a flight landing 1h before a booked onward flight is 'short_connection' (needs 2 h)", () => {});
it("an unchosen leg's option with nothing booked around it gives only the nights consequence", () => {});
it("optionChips lists the nights chip first, then one chip per clash in route order", () => {});
it("consequences never returns a moved trip end; past_end instead", () => {});
```

- [ ] **Step 2: Run** `bun test server/route/deps.test.ts`. Expected: FAIL
- [ ] **Step 3: Implement** `consequences` from `effectOf` (nights) plus a walk over `booked` in route order: stays against the new stop dates, legs against arrival + minimum connection, activities against the days and arrival time; `stay_to_recheck` for a chosen, unbooked stay whose nights changed.
- [ ] **Step 4: Run.** Expected: PASS
- [ ] **Step 5: Commit** `feat(trip-planner): a choice's consequences and clashes along the route`

### Task 5: Route table, change log and the agent's route ops

**Files:**
- Modify: `server/db/schema.ts` (add `route_rows`, `change_log`; add `row_id` to `candidates` in `server/search/schema.ts`), `flock.app.json` `tables`/`privateTables`, `row-schema.json`
- Create: `server/route/ops.ts`, `server/route/routes.ts`
- Modify: `server/agentOps.ts` (`ROUTES` gains the ops below), `server/index.ts` (mount routes)
- Test: `server/route/route.test.ts`

**Interfaces:**
- Consumes: `RouteRow`, `stopDates` (Task 4)
- Produces:
  - table `route_rows` = the `RouteRow` columns + `prefs` (JSON `{ near?: string; parking?: boolean }`) + kit columns
  - table `change_log`: `at`, `actor` ("person" | "agent"), `what` (JSON)
  - agent ops: `set_route { start: {place, date}, stops: [{place, nights}], end: {place, date} }` → replaces the skeleton, legs created between consecutive places with status `todo`; `change_route { op: "add_stop" | "remove_stop" | "set_nights", ... }`; `changes_since { at }` → change_log rows since
  - `GET /api/route` → `{ rows: RouteRow[], stops: stopDates(...) }`

- [ ] **Step 1: Write the failing tests**

```ts
it("set_route builds start, legs between places, stops and end in order", () => {
  // stops Budapest 3, Prague 3 → types [start, leg, stop, leg, stop, leg, end]; every leg status 'todo'
});
it("set_route refuses nights that overrun the trip end, with a say line", () => {});
it("change_route add_stop after Prague inserts a stop and splits the leg into two todo legs", () => {});
it("a person's write through the app API adds a change_log row with actor 'person'; an agent op adds 'agent'", () => {});
```

- [ ] **Step 2–4:** run `bun test server/route/route.test.ts` (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(trip-planner): the route skeleton and the agent's route ops`

### Task 6: Row states

**Files:**
- Create: `server/route/state.ts`
- Test: `server/route/state.test.ts`

**Interfaces:**
- Produces:
  - `type RowStatus = "todo" | "searching" | "options" | "book" | "booking" | "done" | "later" | "clash" | "no_answer"`
  - `type RowEvent = { kind: "find" } | { kind: "options_added"; forDates: string } | { kind: "choose"; candidateId: string } | { kind: "change" } | { kind: "book" } | { kind: "booked"; bookingId: string } | { kind: "nights_changed" } | { kind: "timeout" }`
  - `nextStatus(row: RouteRow, event: RowEvent, ctx: { currentDates: string }): RowStatus`
  - `blockedStay(rows: RouteRow[], stopId: string): boolean` (true until both legs around the stop are `book` or `done`)

- [ ] **Step 1: Write the failing tests**

```ts
it("todo → searching → options → book → booking → done", () => {});
it("change from book or done returns to options", () => {});
it("nights_changed on a stop whose stay is 'book' stays 'book' (price re-checked by the agent)", () => {});
it("nights_changed on a stop whose stay is 'done' becomes 'clash'", () => {});
it("options_added for other dates than currentDates leaves the row at 'todo'", () => {});
it("timeout while searching or booking gives 'no_answer'", () => {});
it("a stay is blocked until both legs around its stop are chosen", () => {});
```

- [ ] **Step 2–4:** `bun test server/route/state.test.ts` FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): route row states`

### Task 7: Row buttons → agent intents, options into the row

**Files:**
- Modify: `server/route/routes.ts` (`POST /api/route/:id/find`, `/choose`, `/book`, `/change`), `server/search/routes.ts` and `server/search/ops.ts` (`add_candidates` takes `row_id` and `for_dates`), `flock.app.json` intents, `server/agent-guide.md`
- Test: `server/route/intents.test.ts`

**Interfaces:**
- Consumes: `nextStatus`, `blockedStay`, `consequences`, `optionChips` (Task 4b)
- Produces:
  - intents (manifest `agentInterface.intents`): `find-options { row_id, from, to, date, travellers, keep_nights }`, `find-stays { row_id, place, check_in, check_out, near?, parking? }`, `book { row_id, candidate_id, seller, price }`, `fix-clash { row_id }`, `ideas { stop_id, day, start, end }`, `swap { activity_id }`, `fit-in { activity_id, day }`
  - `POST /api/route/:id/find` → sends `find-options` or `find-stays`, row → `searching`, sets `deadline_at = now + 10 min`
  - `POST /api/route/:id/book { seller }` → sends `book`, row → `booking`
  - `add_candidates { row_id, for_dates, items }` → row → `options` when `for_dates` matches the row's current dates, else options kept with `stale: true`
  - a chat request "find stays" without a row: the guide tells the agent to use the first stop whose stay is `todo` and not blocked, else ask which city

- [ ] **Step 1: Write the failing tests**

```ts
it("find on a leg sends find-options with the leg's places, date and travellers, and the row turns searching", () => {
  // stub platform.agent.intent; assert name and payload
});
it("find on a blocked stay is refused with the say line 'Stays are searched once the legs are chosen.'", () => {});
it("book sends the chosen candidate and seller; the row turns booking", () => {});
it("add_candidates for the row's dates turns it to options; for old dates keeps it todo and marks the candidates stale", () => {});
it("a row past its deadline reads no_answer on GET /api/route", () => {});
it("choose with clashes returns them and needs confirm: true; on confirm, every clashing booked row turns clash and chosen-unbooked stays turn book", () => {});
```

- [ ] **Step 2–4:** `bun test server/route/intents.test.ts` FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): row buttons ask the agent; options land in their row`

### Task 8: Per-row search

**Files:**
- Modify: `server/search/gather.ts`, `rank.ts`, `brief.ts` (place, dates and `near` come from the row; budget, rating bar, sites and travellers stay in the brief)
- Test: extend `server/search/gather.test.ts`, `rank.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
it("a stay run for the Amsterdam row uses Amsterdam, 3–6 Nov and the row's parking pref, with the brief's budget", () => {});
it("two rows can have runs at once; candidates keep their row_id", () => {});
```

- [ ] **Step 2–4:** run the two files, FAIL → implement → PASS (and the files' existing tests still pass).
- [ ] **Step 5: Commit** `feat(trip-planner): searches run per route row`

### Task 9: Day placement and travel lines

**Files:**
- Modify: `server/search/schema.ts` `activities` (add `day`, `start`, `end`, `duration_min`, `opening` JSON, `ticket` ("none" | "timed" | "sells_out" | null), `state` gains "kept", `booked` text)
- Create: `server/days/place.ts`, `server/days/lines.ts`
- Test: `server/days/place.test.ts`, `server/days/lines.test.ts`

**Interfaces:**
- Produces:
  - `travelLine(a: {lat,lng}, b: {lat,lng}): { mode: "walk" | "transit"; minutes: number; text: string }` (under 1500 m straight-line: walk at 4.5 km/h ×1.3; else transit, text ends "(estimate)")
  - `placements(activity, day: string, part: "morning" | "afternoon" | "evening" | null, dayItems: Activity[], stay: {lat,lng} | null): Array<{ start: string; end: string; replaces?: string; addsMinutes: number; label: string }>` (at most 3; never moves a kept item)
  - `flags(activity, day): string[]` from `"closed that day"`, `"needs a timed ticket"`, `"sells out"`, `"runs past dinner"` (past 19:30)
  - `dayLines(stopId): DayPlanItem[]` generated: arrival/check-in from the leg in and the stay, check-out/departure from the leg out, travel lines between consecutive activities, free gaps ≥ 90 min as slots

- [ ] **Step 1: Write the failing tests**

```ts
it("places an activity in the chosen part of the day between the two places it is nearest to", () => {});
it("offers 'Instead of {title}' and the next free part of another day when the slot is taken", () => {});
it("never offers a placement inside opening hours it does not have; unknown hours are allowed and flagged 'hours unknown'", () => {});
it("travelLine: 750 m is 'Walk · 13 min'; 4 km is transit with '(estimate)'", () => {});
it("dayLines puts 'Check in, {stay}' after the arrival and a slot for a 2-hour gap", () => {});
```

- [ ] **Step 2–4:** run both files FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): day placement and travel lines in code`

### Task 10: Days API and the agent's activity ops

**Files:**
- Modify: `server/search/activities.ts` (agent `suggest_activities` now takes `{ stop_id, items: [{ name, place, why, duration_min?, opening?, ticket? }] }`; each item is placed with `placements(...)[0]` and saved `state: "suggested"`), `server/route/routes.ts` (`GET /api/days/:stopId` → `dayLines`; `POST /api/activities/:id/keep|remove|move { day, part }`), `server/agent-guide.md`
- Test: `server/days/api.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
it("suggested activities come back placed and suggested; keep turns them set; remove hides them", () => {});
it("move with a taken slot returns the placement choices, not a moved item", () => {});
it("person writes go to change_log and send no intent", () => {});
```

- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): days API and placed suggestions`

### Task 11: Route page

**Files:**
- Create: `src/pages/RoutePage.tsx` (from the spike's `RoutePage`, on `GET /api/route`), `src/pages/route-model.ts` (rows → `RouteItem[]`, status words, nights bar segments)
- Test: `tests/route-model.test.ts`

**Interfaces:**
- Consumes: `Route` (Task 1), `/api/route`, `/api/route/:id/find|choose|book|change`
- Produces: `routeItems(rows, stops): RouteItem[]`; `statusWord(row): { status: RouteStatus; text?: string }` mapping `todo→todo "to choose"` (stop: "stay to choose"), `searching/options→todo`, `book/booking→book "to book"`, `done→done`, `later→later "stay after the leg"`, `clash→todo "clash"`, `no_answer→todo "no answer yet"`; `firstOpen(rows): string | null`

- [ ] **Step 1: Write the failing tests** for `routeItems`, `statusWord` (each mapping above) and `firstOpen` (the first `todo` leg, else the first stay `todo`).
- [ ] **Step 2–4:** `bun test tests/route-model.test.ts` FAIL → implement → PASS. Build the page: nights bar; one open row (`firstOpen` on load); per state the copy and buttons in Global Constraints; option cards via kit `BigCard` with `chips={optionChips(...)}` (clash chips in amber); Choose on an option with clashes asks once in place ("This clashes with: … Choose anyway?"); Book card = seller pick list + "Book on {seller} · {price}"; a `clash` row shows "Booked for {n} nights, the trip now has {m}." + "Ask the agent to fix" (`fix-clash`); "+ Add a stop" opens the app chat with "Add a stop to the trip".
- [ ] **Step 5: Commit** `feat(trip-planner): Route tab`

### Task 12: Places & days page and nav

**Files:**
- Create: `src/pages/DaysPage.tsx`, `src/pages/days-model.ts`
- Modify: `src/App.tsx` (nav: route, days, bookings), delete `src/pages/ItineraryPage.tsx`, `ShortlistPage.tsx`, `MapPage.tsx` and their models/tests (`tests/shortlist-model.test.ts`, `tests/map-model.test.ts`) unless still imported
- Test: `tests/days-model.test.ts`

- [ ] **Step 1: Write the failing tests** for `daysItems(apiLines): DayPlanItem[]` (day headings, booked tag text "{n} tickets · {price}", suggested state) and for "a one-stop trip shows one city tab".
- [ ] **Step 2–4:** FAIL → implement → PASS. Page: city tabs (one per stop), `DayPlan` with `actions` (slot: Add something / Ideas → intents; suggested: Swap → intent, Remove → API) and `aside` (suggested with sellers: the same Book card as the Route page, shared from `src/pages/BookCard.tsx`).
- [ ] **Step 5: Commit** `feat(trip-planner): Places & days tab; old tabs out`

### Task 13: Migration, manifest and release

**Files:**
- Create: `server/route/migrate.ts`
- Modify: `flock.app.json` (`version` 0.3.0, `minFlockVersion` = `MIN_FLOCK` from Task 3, intents, ops, nav), `server/db/seed.ts` (sample = the Europe route), `CHANGELOG.md`
- Test: `server/route/migrate.test.ts`, `server/schema.test.ts` (manifest test: every op has a handler)

- [ ] **Step 1: Write the failing tests**

```ts
it("a copy with stops and a brief for Varkala becomes start, leg, one stop, leg, end, with its bookings kept on the rows", () => {});
it("running the migration twice changes nothing the second time", () => {});
```

- [ ] **Step 2–4:** FAIL → implement → PASS; then `bun test` for the whole app (not the Flock suite) and `bun run app:build`. Expected: all pass, build exits 0.
- [ ] **Step 5: Commit** `feat(trip-planner): 0.3.0 route and days`
- [ ] **Step 6: Live check on 35871** (fresh home `~/.flock-trip-fresh`, fake WhatsApp): ask the Butler for "Europe, 28 Oct to 10 Nov: Budapest, Prague, Amsterdam, Paris"; check the route appears, Find options fills the Budapest → Prague row, Choose moves the nights bar, Book on … shows "Booking in progress…". Report to the owner before any PR.

---

## After this plan (separate, owner 2026-11-28)

**Bookings found in email build this same app.** The agent reads booking and ticket emails (flights, trains, hotels) through Email Desk, and creates or fills a trip route from them: `set_route` from the booked places and dates, each booking attached to its row as booked ✓, with `consequences` run so any clash between two found bookings shows. Its own spec and plan come after the fresh-planning build is live.
