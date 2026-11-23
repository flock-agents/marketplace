# Trip Planner, lane S: search, ranking and shortlist

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From a trip brief, find hotels and flights/trains wide (platform search API + the agent searching each site the family books on), filter them in code by the family's rules, look closely at the finalists, rank them (one model call with room photos for stays, code for flights), and show a top-5 shortlist to review, measured by an offline search eval.

**Architecture:** Code owns the pipeline in `server/search/*`: brief → gather (API breadth now, one narrow agent job per named site) → de-duplicate → hard filters → deep look → rank → shortlist. The agent only does browser work and returns structured candidates through operations; the app never trusts free text. The platform search API is behind an injected `SearchApi` (lane F builds the real one), so everything runs and tests without it.

**Tech Stack:** Bun, Hono, Drizzle (SQLite), zod 4, React 19, `@flock/app-kit`, `@flock/app-sdk` (`platform.model.json`, `platform.agent.intent`), lane F's `platform.search`.

**Spec:** `docs/specs/2026-11-23-trip-planner-design.md` (sections "Search and ranking: hotels", "Search and ranking: flights and trains", "Shortlist", "Activities", "The search eval"). Lane A plan: `docs/superpowers/plans/2026-11-23-trip-planner-slice-1.md`.

## Global Constraints

- Hotel filter order is the owner's: **price within budget first**, then rating, then must-haves. Ranking order: **rating → room photos → near activities → price as tie-breaker**.
- Rating bars (normalised to /10 by ×2 for /5 scales): Booking, Agoda ≥ 8.0/10; MakeMyTrip, Goibibo ≥ 4.0/5; **Airbnb ≥ 4.7/5**; Google ≥ 4.0/5; any other site ≥ 8.0/10 equivalent. Fewer than **20 reviews** = rating not trusted.
- Only if nothing passes the budget: keep the **3** closest over-budget options, labelled `over_budget`. Only if nothing passes the rating: keep untrusted-rating options, labelled `few_reviews`.
- Deep look on the top **15** after filters; show the top **5** stays and top **5** flights/trains.
- Ranking model call: `platform.model.json` with `tier: "balanced"` and images (cheap tier is text-only). At most **3** room photos per candidate, **45** images per call. App manifest declares `"model": true` and `"search": true`.
- Travel time v1 = straight-line km × **1.4** road factor ÷ **30 km/h**, in code (no maps API).
- No Book button in this lane. Nothing is paid or booked.
- WhatsApp line, exact: `Found <n> stays and <m> flights for <place>, take a look.` (omit a part that is 0: `Found 6 stays for Munnar, take a look.`). Sent only through intent `tell-person`, word for word.
- No Google Maps API. No user name, email or trip details in any header sent to a third party.
- Lane A owns scaffolding; this lane adds files under `server/search/`, `src/pages/Shortlist*`, `evals/` and edits shared files only as listed per task.
- No PR until the owner has tested it live.

## Review Focus

1. **Every option over budget** (Goa in peak week on a small budget): show the 3 closest labelled over budget, never an empty page and never a silent overshoot. → Task 4 test `only over budget keeps three closest, labelled`.
2. **The same hotel from two sites at different prices**: one card, both prices and links, cheapest first. → Task 2 test `merges one hotel across sites keeping both prices`.
3. **A site job that never answers** (agent stuck on a login or captcha): the run finishes on what it has after the deadline and says which site was missed. → Task 3 test `deadline finishes without the silent site`.
4. **A hotel the family said "Not this" to**: never shown again in a later run of the same trip, even from another site. → Task 8 test `rejected stays never come back`.
5. **The model unavailable or out of credits**: still a shortlist, ranked by code without photo judgement, and the why line says photos were not checked. → Task 6 test `model down ranks by code and says so`.

---

## File structure (apps/trip-planner, new files unless noted)

| File | Responsibility |
|---|---|
| `server/search/schema.ts` | Tables `brief`, `search_runs`, `candidates`, `rejections`, `activities`; re-exported from `server/db/schema.ts` (shared edit) |
| `server/search/brief.ts` | `BriefInput`, `setBrief()`, `getBrief()` |
| `server/search/types.ts` | `SearchApi` and its request/result types, `CandidateInput` |
| `server/search/search-api.ts` | `platformSearchApi(platform)` adapter |
| `server/search/dedupe.ts` | `mergeCandidates()` pure |
| `server/search/gather.ts` | `startSearch()`, `addCandidates()`, `finishIfDone()` |
| `server/search/filters.ts` | `RATING_BARS`, `applyFilters()` pure |
| `server/search/deep.ts` | `travelMinutes()`, `deepLook()` |
| `server/search/rank.ts` | `rankStays()`, `rankFlights()` |
| `server/search/activities.ts` | `suggestActivities()`, `addActivitySuggestions()` |
| `server/search/routes.ts` | `/api/brief`, `/api/search`, `/api/shortlist`, `/api/candidates/:id`, `/api/activities/suggest` |
| `src/pages/ShortlistPage.tsx`, `src/pages/shortlist-model.ts` | Page; pure card builder |
| `evals/briefs/*.json`, `evals/candidates/*.json`, `evals/labels.json`, `evals/run.ts`, `evals/score.ts` | The search eval |
| `server/search/*.test.ts`, `tests/shortlist-model.test.ts`, `tests/eval-score.test.ts` | Tests |

**Shared-file edits (only these):**
- `server/db/schema.ts`: `export * from "../search/schema";`
- `server/index.ts`: `flock.hono.route("/api", searchRoutes(kit, deps))` where `deps = { api: platformSearchApi(flock.platform), model: flock.platform.model, intent: (n, p) => flock.platform.agent.intent(n, p), now: () => new Date() }`; add `brief`, `search_runs`, `candidates`, `rejections` to `privateTables` with hints.
- `server/agentOps.ts`: four `ROUTES` entries: `set_brief`, `add_candidates`, `suggest_activities`, `search`.
- `flock.app.json`: `"model": true`, `"search": true`; `pages` + `"shortlist"`; `tables` + the five; labels `nav.shortlist`/`title.shortlist` = "Options"; four operations; three intents (`search-site`, `suggest-activities`, `tell-person`); one instructions sentence appended.
- `src/App.tsx`: one page entry `shortlist`.
- `src/pages/MapPage.tsx` (lane A): finalists layer, Task 8 Step 6, only after lane A's Task 7 is merged.

**Running tests:** same as lane A's plan (copy `apps/trip-planner` alone into `$SCRATCH/tp-apps`, then `cd ~/Developer/flock-sim/flock-app && FLOCK_APP_SOURCES_DIR="$SCRATCH/tp-apps" bun run test:apps`). Pure tests: `cd apps/trip-planner && bun test tests/`. Never the full Flock server suite.

---

### Task 0: Worktree

- [ ] **Step 1:** Wait until lane A's Task 1 commit (`feat(trip-planner): package, tables and sample trip`) is on `feat/trip-planner`: `git -C ~/Developer/mp-trip-planner log --oneline | grep "package, tables and sample trip"`. Expected: one line.
- [ ] **Step 2:** `git -C ~/Developer/marketplace-todocal worktree add -b feat/trip-planner-search ~/Developer/mp-trip-search feat/trip-planner`. Expected: worktree created. All later paths are under `~/Developer/mp-trip-search`; commit with `git -C ~/Developer/mp-trip-search`, never `commit -a`.
- [ ] **Step 3:** Before each task, `git -C ~/Developer/mp-trip-search merge feat/trip-planner` to pick up lane A; resolve shared-file conflicts by keeping both sides' entries.

### Task 1: Trip brief

**Files:** Create `server/search/schema.ts` (all five tables now, so the schema settles once), `server/search/brief.ts`, `server/search/routes.ts` (brief routes), `server/search/brief.test.ts`. Shared edits: `server/db/schema.ts`, `server/index.ts`, `server/agentOps.ts` (`set_brief`), `flock.app.json` (`set_brief` operation, tables).

**Interfaces:**
- Tables (each `...kitColumns()`):
  - `brief` (one row): `place` text, `start_date`, `end_date`, `adults` int, `children_ages` text (JSON int[]), `stay_budget_per_night` int (₹), `flight_budget_per_person` int (₹), `stay_kinds` text (JSON `("hotel"|"homestay"|"airbnb"|"resort"|"other")[]`), `stay_sites` text (JSON string[]), `travel_sites` text (JSON string[]), `must_haves` text (JSON `("free_cancellation"|"kid_friendly"|"pool"|"breakfast"|"elder_friendly")[]`), `must_dos` text (JSON string[]), `from_place` text, `travel_modes` text (JSON `("flight"|"train")[]`).
  - `search_runs`: `kind` (`stay|travel`), `status` (`gathering|ranking|done|failed`), `pending_sites` text (JSON string[]), `missed_sites` text (JSON string[]), `deadline_at` text ISO, `said` text.
  - `candidates`: `run_id`, `kind` (`stay|flight|train`), `key` text (dedupe key), `name`, `lat` real, `lng` real, `rating` real (/10), `reviews` int, `offers` text (JSON `Offer[]`), `photos` text (JSON `{url, room: boolean}[]`), `recent_reviews` text (JSON `{text, date}[]`), `trip` text (JSON flight/train detail), `cancellation` text, `state` (`new|dropped|finalist|shown|shortlisted|rejected`), `reason` text, `labels` text (JSON `("over_budget"|"few_reviews"|"photos_unchecked")[]`), `minutes_to_activities` int, `scores` text (JSON), `why` text, `rank` int.
  - `rejections`: `kind`, `key` (unique per kind).
  - `activities` (public): `name` not null, `place`, `lat`, `lng`, `why`, `source` (`family|agent`), `status` (`suggested|approved|rejected`, default `suggested`).
- `BriefInput` = partial of the brief columns with arrays as arrays; `setBrief(kit, input, by): { ok: true; said: string; missing: string[] } | { ok: false; say: string }`. Merges into the one row (only fields sent change; `null` clears). `missing` lists what a stay search still needs from `place, start_date, end_date, adults, stay_budget_per_night, stay_sites` and a travel search from `from_place, travel_modes, flight_budget_per_person, travel_sites`.
- `said` exact: `Saved: <place>, <D Mon>–<D Mon>, <adults> adults<, k children>.` Each `must_dos` entry is also written to `activities` (`source: "family"`, `status: "approved"`) if not already there by name.
- Routes: `GET /api/brief`, `POST /api/brief` (→ `setBrief`). Operation `set_brief` → `POST /api/brief`.

- [ ] **Step 1: Write `server/search/brief.test.ts`:** `saves a brief and reads it back` (exact `said`); `only sent fields change`; `missing names what a stay search needs` (empty brief → `["place","start_date","end_date","adults","stay_budget_per_night","stay_sites"]`); `refuses an end before the start` (ok false, say `The trip can't end before it starts.`); `must-dos become approved family activities, once`; `brief is not writable through _data` (POST `/api/_data/brief` → 404).
- [ ] **Step 2: Run** tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): trip brief for search`.

### Task 2: Candidates in, merged

**Files:** Create `server/search/types.ts`, `server/search/dedupe.ts`, `server/search/dedupe.test.ts`.

**Interfaces:**
- `Offer = { site: string; price_total: number; price_per_night?: number; points_price?: string; url: string; cancellation?: string; member_price?: boolean }`.
- `CandidateInput = { kind: "stay"|"flight"|"train"; name: string; lat?: number; lng?: number; rating?: number; rating_scale?: 5|10; reviews?: number; offer: Offer; photos?: { url: string; room?: boolean }[]; recent_reviews?: { text: string; date?: string }[]; trip?: { number: string; carrier: string; from: string; to: string; depart_at: string; arrive_at: string; stops: number; duration_min: number; baggage_kg?: number; class?: string }; property_token?: string }`.
- `SearchApi = { hotels(q: { place: string; check_in: string; check_out: string; adults: number; children_ages: number[]; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>; hotel(q: { property_token: string; check_in: string; check_out: string }): Promise<ApiResult<{ photos: {url: string; room?: boolean}[]; recent_reviews: {text: string; date?: string}[]; lat?: number; lng?: number }>>; flights(q: { from: string; to: string; date: string; return_date?: string; adults: number; children: number; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>; web(q: { query: string; max: number }): Promise<ApiResult<{ title: string; url: string; text: string }[]>> }`, `ApiResult<T> = { ok: true; items: T } | { ok: false; code: "unavailable"|"quota"|"bad_request"|"error"; message: string }`.
- **Adapter to lane F's SDK** (`server/search/sdk-adapter.ts`): `platform.search.<kind>` answers `SearchResult<T> = { ok: true; data: T } | { ok: false; code; message }` (lane F plan, Task 1 types). Map `data` → `items` (converting lane F's `HotelsResult` / `FlightsResult` / `HotelDetails` / `WebResult` fields into the shapes above), and codes: `not_declared`, `not_linked`, `unavailable`, `upstream_unavailable` → `unavailable`; `daily_budget`, `out_of_credits`, `rate_limited` → `quota`; `bad_request` → `bad_request`; anything else → `error`. Google ratings arrive out of 5 (`source: "google"`). Test `adapter maps lane F results and codes` with a fake platform.
- `dedupeKey(c): string` — stays: name lower-cased, accents stripped, words `hotel|resort|the|by|and|&|homestay|villa` and punctuation removed, spaces collapsed; flights/trains: `<number>@<depart_at>`.
- `mergeCandidates(existing: CandidateRow[], incoming: CandidateInput[]): { insert: CandidateRow[]; update: CandidateRow[] }` — same key, or (stays) same key-less name within **150 m** when both have coordinates → one candidate; offers merged by `site` (newer replaces), sorted by `price_total` ascending; photos and reviews unioned by url/text; rating kept from the source with the most reviews.

- [ ] **Step 1: Write `server/search/dedupe.test.ts`:** `merges one hotel across sites keeping both prices` (Booking ₹21,000 + MakeMyTrip ₹19,800 → one candidate, offers `[MMT, Booking]`); `names differing only by "Hotel"/"Resort" merge`; `same name 2 km apart stays two`; `flights merge by number and departure`; `same site again replaces its offer`; `rating comes from the source with more reviews`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): merge candidates across sites`.

### Task 3: Gather — API breadth and one agent job per site

**Files:** Create `server/search/search-api.ts`, `server/search/gather.ts`, `server/search/gather.test.ts`. Modify `server/search/routes.ts` (`POST /api/search`, `POST /api/search/:run/candidates`, `GET /api/search/:run`). Shared: `server/agentOps.ts` (`search`, `add_candidates`), `flock.app.json` (operations + intents `search-site`, `tell-person`).

**Interfaces:**
- `platformSearchApi(platform: any): SearchApi` — if `platform.search` exists, delegate each method; otherwise every method resolves `{ ok: false, code: "unavailable", message: "search is not available on this Flock" }`.
- `startSearch(kit, deps, kind: "stay"|"travel"): Promise<{ ok: true; run_id: string; sites: string[] } | { ok: false; say: string }>` — refuses with the brief's `missing` (`I still need <list in words> before I can search.`). Creates a run (`deadline_at` = now + **30 min**). Calls `api.hotels` (stay) or `api.flights` per mode/direction (travel) and merges results. Then for every named site that the API does not cover — for stays every entry of `stay_sites` except `google`; Airbnb always when `stay_kinds` has `airbnb` or `homestay` even if not named; for travel every entry of `travel_sites` — calls `deps.intent("search-site", { run_id, site, kind, brief, api: "<app api path>" })` once and lists it in `pending_sites`.
- `addCandidates(kit, deps, input: { run_id: string; site: string; items: CandidateInput[]; done: boolean; note?: string }, by)` → `{ ok: true; added: number; merged: number }`. Items missing `offer.url` or `offer.price_total` are refused one by one (`dropped` count). `done: true` removes the site from `pending_sites`. Then `finishIfDone()`.
- `finishIfDone(kit, deps, run_id, now)`: when `pending_sites` is empty or `now > deadline_at`, moves leftovers to `missed_sites`, sets `ranking`, runs Tasks 4–6, sets `done`, then sends the line (Task 8). Called after each `addCandidates`, by `GET /api/search/:run`, and by a 5-minute interval in `server/index.ts` for runs still `gathering`.
- Intent `search-site` instructions (exact): `Search <site> for the trip in the payload (kind stay or travel; the brief has place, dates, travellers and budget). Use the signed-in account if there is one. Collect up to 25 options that fit the dates, each with its price for the whole stay or ticket, the listing link, rating and review count, cancellation terms, and for stays up to 5 photo links (say which show a room) and up to 5 recent reviews; for flights and trains the number, times, stops, duration and baggage. Send them with add_candidates in batches, the last with done true. If the site blocks you or needs a sign-in you do not have, send done true with a note. Message nobody.`
- Intent `tell-person` instructions: `Send the text in the payload to the person, word for word, as one message. Nothing else.`

- [ ] **Step 1: Write `server/search/gather.test.ts`** with fake `SearchApi`, fake `intent` spy: `refuses a search with an incomplete brief` (exact say); `API results land as candidates`; `wakes one job per named site the API does not cover` (stay_sites `["booking","airbnb","google"]` → jobs for booking and airbnb only); `airbnb is searched for homestays even if not named`; `API unavailable still runs the site jobs`; `refuses items without a link or price, keeps the rest`; `done from every site finishes the run`; `deadline finishes without the silent site` (missed_sites = that site); `a second search starts a new run, keeps rejections`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement** (Tasks 4–6 are called through `finishIfDone`; stub them as identity until those tasks land). **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): gather options from the search API and each booking site`.

### Task 4: Hard filters

**Files:** Create `server/search/filters.ts`, `server/search/filters.test.ts`.

**Interfaces:**
- `RATING_BARS: Record<string, { min: number; scale: 5|10 }>` = `{ booking: {8,10}, agoda: {8,10}, makemytrip: {4,5}, goibibo: {4,5}, airbnb: {4.7,5}, google: {4,5} }`, default `{8,10}`. Site of a candidate's rating = the site it was kept from (Task 2).
- `applyFilters(cands: CandidateRow[], brief: Brief, rejected: Set<string>, nights: number): { passed: CandidateRow[]; dropped: { id: string; reason: "rejected"|"over_budget"|"rating"|"few_reviews"|"must_have" }[] }` in this order: rejected keys → budget (stays: cheapest offer ÷ nights ≤ `stay_budget_per_night`; flights/trains: cheapest offer ÷ travellers ≤ `flight_budget_per_person`) → rating vs its bar → `reviews < 20` → must-haves (`free_cancellation` = any offer's cancellation text contains "free"; others = name/reviews/flags text match, case-insensitive; unknown counts as not met). Fallbacks per Global Constraints (3 closest over budget labelled `over_budget`; untrusted-rating kept labelled `few_reviews`). Flights/trains skip rating and reviews.

- [ ] **Step 1: Write `server/search/filters.test.ts`:** `price filter runs before rating` (a cheap 7.5 and a pricey 9.2: the 9.2 is dropped as over_budget, the 7.5 as rating); `airbnb needs 4.7`; `makemytrip 4.1 passes`; `under 20 reviews drops when others pass`; `only over budget keeps three closest, labelled`; `only few-review options keeps them, labelled`; `rejected stays never pass`; `free cancellation must-have`; `flights filter on budget per person only`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): family's filters, budget first`.

### Task 5: Deep look

**Files:** Create `server/search/deep.ts`, `server/search/deep.test.ts`.

**Interfaces:**
- `travelMinutes(a: {lat:number;lng:number}, b: {lat:number;lng:number}): number` = round(haversine km × 1.4 ÷ 30 × 60).
- `deepLook(kit, deps, passed: CandidateRow[], brief: Brief): Promise<CandidateRow[]>` — order `passed` by rating desc then cheapest price asc, take **15** as `finalist` (rest `dropped`, reason `not_top`). For each finalist with a `property_token` and fewer than 3 room photos or no recent reviews, call `api.hotel` once (errors ignored). Set `minutes_to_activities` = mean `travelMinutes` to approved activities with coordinates (null if none or no candidate coordinates). For flights: `trip` already holds what ranking needs.

- [ ] **Step 1: Write `server/search/deep.test.ts`:** `travel minutes from distance` (Munnar town → Mattupetty Dam ≈ 13 km straight → 36 min ± 2); `keeps the top fifteen by rating then price`; `fetches details only when photos or reviews are missing`; `a details failure keeps the candidate`; `no approved activities leaves minutes empty`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): closer look at the finalists`.

### Task 6: Rank

**Files:** Create `server/search/rank.ts`, `server/search/rank.test.ts`.

**Interfaces:**
- `rankStays(finalists: CandidateRow[], brief: Brief, model: { json<T>(req: any): Promise<{ok:true;json?:T}|{ok:false;code:string;message:string}> }): Promise<CandidateRow[]>` — ONE call: `{ tier: "balanced", purpose: "rank-stays", system: <below>, user: JSON of each finalist {id, name, rating, reviews, price_per_night, cancellation, minutes_to_activities, recent_reviews (≤5)}, images: up to 3 room photos per finalist (≤45 total) as {url, label: "<id>"}, schema }`. Schema: `{ items: { id: string; room_photos: 0..5 integer; reviews_signal: -2..2 integer; why: string ≤ 120 chars }[] }`. System prompt (exact): `You judge hotel options for a family. For each option: room_photos = how good the actual rooms look in its photos (0 none or not a room, 5 excellent, clean, recently done); reviews_signal = what the recent reviews say beyond the score (-2 serious problems, 0 nothing notable, +2 consistently praised); why = one plain line a parent would read, naming the rating, how near it is to their plans, how the rooms look and the price against budget. Judge only from what is given.`
- Code order (owner's): rating rounded down to 0.5 desc → `room_photos` desc → `minutes_to_activities` asc (nulls last) → `reviews_signal` desc → cheapest price asc. Top 5 → `state: "shown"`, `rank` 1–5. Unknown ids or missing items from the model → those candidates get code-only `why`.
- Model refusal/unavailable → same order without photos/signal, every shown card labelled `photos_unchecked`, `why` built in code: `<rating>/10 from <reviews> reviews · <minutes> min from your plans · ₹<per night>/night (<₹x under|over> budget). Photos not checked.` (drop parts that are unknown).
- `rankFlights(finalists, brief, checkInTime?: string): CandidateRow[]` — code only: price ≤ budget assumed (filtered); order by stops asc → duration asc → arrival fits check-in (arrives ≤ 4h before check-in time or after it) → price asc. `why` exact form: `<carrier> <number> · <HH:MM>→<HH:MM> · <non-stop|n stop(s)> · <Hh Mm> · ₹<per person>/person<, 15 kg bag>`.

- [ ] **Step 1: Write `server/search/rank.test.ts`** (fake model; expectations from first principles, not from the prompt): `one model call with room photos only, at most three each`; `rating outranks nicer photos`; `photos break a rating tie`; `nearness breaks a photo tie`; `price is the last tie-breaker`; `model down ranks by code and says so` (labels contain `photos_unchecked`, why ends `Photos not checked.`); `unknown ids from the model are ignored`; `flights: non-stop before cheaper one-stop`; `flight why line form`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): rank stays with room photos, flights in code`.

### Task 7: Activity suggestions

**Files:** Create `server/search/activities.ts`, `server/search/activities.test.ts`. Modify `server/search/routes.ts` (`POST /api/activities/suggest`, `POST /api/activities/suggestions`). Shared: `server/agentOps.ts` (`suggest_activities`), `flock.app.json` (operation + intent `suggest-activities`).

**Interfaces:**
- `suggestActivities(kit, deps)` → `deps.intent("suggest-activities", { brief, approved: names, rejected: names, api })`. Called when `set_brief` first has `place` + dates, and from the page's "Suggest more" button.
- Intent instructions (exact): `Suggest up to 8 things to do for the trip in the payload that fit this family (kids' ages, elders, diet from what you know). Use web search for current guides, opening hours and recent reviews. Skip anything already approved or rejected. Send them with suggest_activities: name, place (town or address), one line why. Message nobody.`
- `addActivitySuggestions(kit, items: { name: string; place?: string; why: string }[], by)` → inserts `source: "agent"`, `status: "suggested"`, skipping names already present (case-insensitive). Coordinates via lane A's `createGeocoder().lookup(place ?? name)`.
- Approve/reject: the page PATCHes `/api/_data/activities/:id` `{ status }`. Approving after a stay run is `done` marks the run `stale` in `GET /api/shortlist` (`stale: true`), so the page offers "Search again".

- [ ] **Step 1: Write tests:** `suggestions arrive as suggested, once by name`; `family must-dos are never duplicated by suggestions`; `suggestions get coordinates`; `approving after a search marks the shortlist stale`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(trip-planner): activity suggestions to approve`.

### Task 8: Shortlist route, page and the WhatsApp line

**Files:** Create `src/pages/shortlist-model.ts`, `tests/shortlist-model.test.ts`, `src/pages/ShortlistPage.tsx`. Modify `server/search/routes.ts` (`GET /api/shortlist`, `POST /api/candidates/:id`). Shared: `src/App.tsx`, `flock.app.json` (page, labels), `src/pages/MapPage.tsx` (Step 6).

**Interfaces:**
- `GET /api/shortlist` → `{ stay: { run: RunSummary|null; cards: CandidateRow[]; shortlisted: CandidateRow[]; missed_sites: string[]; stale: boolean }, travel: {same} , activities: ActivityRow[] }`.
- `POST /api/candidates/:id` `{ state: "shortlisted"|"rejected"|"shown" }`; `rejected` also writes `rejections` (kind + key).
- On run `done`: `said` = the exact line (Global Constraints) using both runs' shown counts when the other run finished within the last 30 min, else just this one; plus ` (Couldn't search <sites>.)` when `missed_sites` is not empty. Sent via `deps.intent("tell-person", { text })` once per run.
- `buildCard(c: CandidateRow, nights: number, budget?: number): { title; photo?: string; rating?: string /* "8.9 · 1,240 reviews" */; price: string /* "₹6,800/night · ₹20,400 total" */; points?: string; cancellation?: string; site: string; other_sites: string[]; why: string; labels: string[]; url: string }` pure.
- Page: two sections, Stays and Flights/Trains, each with a run status line (`Searching Booking, Airbnb… (2 of 3 sites)`, `Couldn't search Airbnb`), the cards, and **Open listing / Shortlist ♡ / Not this**; a "Search again" button (`POST /api/search {kind}`) shown when `stale` or no run; an Activities section with Approve / Reject per suggestion and "Suggest more". No Book button.
- Map: when `MapPage` exists, add a "Show options" toggle that draws shown stay cards with coordinates as price pins (`₹6.8k`), visually distinct from itinerary pins, reading `GET /api/shortlist`; no change to lane A's `buildMapModel`.

- [ ] **Step 1: Write `tests/shortlist-model.test.ts`:** `price line per night and total`; `points shown beside cash when present`; `other sites listed after the cheapest`; `labels become chips` (`over_budget` → "Over budget", `few_reviews` → "Few reviews", `photos_unchecked` → "Photos not checked"). Add to `gather.test.ts`: `done run tells the person once` (exact line `Found 5 stays for Munnar, take a look.`); `line names missed sites`; `rejected stays never come back` (reject → new run with the same hotel from another site → not shown).
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement** routes and `shortlist-model.ts`. **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Build the page** (`src/flock/ui` components and theme tokens only), then `bun run app:build`. Expected: exit 0.
- [ ] **Step 6:** If lane A's Task 7 is merged, add the map toggle; rebuild. Expected: exit 0.
- [ ] **Step 7: Commit** `feat(trip-planner): options page and the one-line message`.

### Task 9: The search eval

**Files:** Create `evals/briefs/*.json` (10), `evals/candidates/<brief>.json`, `evals/labels.json`, `evals/score.ts`, `evals/run.ts`, `tests/eval-score.test.ts`, `evals/README.md`.

**Interfaces:**
- Briefs (each a `BriefInput` + `id` + `notes`): `munnar-family-4` (2 adults, kids 6 & 9, ₹7k/night, hotel/resort, Booking + MakeMyTrip), `goa-couple-peak` (₹5k, Airbnb + Booking, Dec 28–Jan 1), `jaipur-elders` (elder_friendly, ₹6k), `coorg-homestay` (homestay, Airbnb), `delhi-budget-solo` (₹2.5k), `udaipur-anniversary` (₹15k, pool), `rishikesh-friends` (4 adults, ₹3k), `bali-family-intl` (₹9k, Agoda + Booking), `dubai-couple-intl` (₹12k, Booking), `singapore-family-intl` (₹14k, kids 3 & 8, Agoda). Travel briefs: the 4 non-Kerala Indian ones also carry `from_place: "Bengaluru"` with flights.
- `evals/candidates/<brief>.json`: `{ recorded_at, sources: string[], items: CandidateInput[] }`. Recorded with `bun evals/run.ts --record <brief>` once lane F's search is live on an instance (env `FLOCK_API_URL`, `FLOCK_APP_TOKEN` of an installed trip app) and the agent's site results captured from that run's `candidates` table. Until then only `munnar-family-4` has a hand-built set (≥ 30 items, real public hotels, prices as seen on the day, noted in `recorded_at`) for a smoke run.
- `evals/labels.json`: `{ "<brief>": { "would_book": string[] /* candidate names */, "labelled_by": "owner"|"builder", "at": "YYYY-MM-DD" } }`. Every brief starts as `{ "would_book": [], "labelled_by": "TODO-owner", "at": "" }` except `munnar-family-4`, labelled by the builder (`"labelled_by": "builder"`) for the smoke run only. **Never fill owner labels.**
- `scoreBrief(shown: string[], wouldBook: string[]): { hit: boolean; found: number }` — hit when ≥ 1 would-book name is in the top 5 shown (dedupe-key match). `bun evals/run.ts [--live] [brief…]`: offline = filters + deep look (no API calls) + `rankStays` with the code fallback; `--live` = same with `platform.model.json` through `FLOCK_API_URL`/`FLOCK_APP_TOKEN`. Prints one line per brief (`munnar-family-4  hit  2/3 in top 5`) and the total `hits n/m labelled`, skipping unlabelled briefs (listed as `awaiting owner labels`).

- [ ] **Step 1: Write `tests/eval-score.test.ts`:** `a would-book in the top five is a hit`; `a would-book at sixth is a miss`; `names match by dedupe key` ("The Tea Valley Resort" = "Tea Valley"); `unlabelled briefs are skipped, not failed`.
- [ ] **Step 2: Run** `bun test tests/eval-score.test.ts`. Expected: FAIL. **Step 3: Implement** `score.ts`, `run.ts`, fixtures. **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Smoke:** `cd apps/trip-planner && bun evals/run.ts munnar-family-4`. Expected: one result line, exit 0.
- [ ] **Step 6:** `evals/README.md`: how the owner labels a brief (open the candidates file, copy the names they would book into `would_book`, set `labelled_by: "owner"` and the date), how to record and how to run live.
- [ ] **Step 7: Commit** `feat(trip-planner): search eval with ten trip briefs`.

### Task 10: Checks and hand-back

- [ ] **Step 1:** Regenerate `catalog.json`, `row-schema.json`, `settings.json` with Flock's `gen-schemas` (as lane A Task 8). `bun run check`. Expected: clean.
- [ ] **Step 2:** Full app test run. Expected: all pass.
- [ ] **Step 3:** Merge into `feat/trip-planner` only after lane A's Task 8 live test is green: `git -C ~/Developer/mp-trip-planner merge feat/trip-planner-search`. Rerun Step 2 there.
- [ ] **Step 4:** Live test with the owner (instance of their choice, lane F build on it): set a brief for a real upcoming trip, run stay and travel searches, watch the site jobs, review the options page and the message. Ask the owner to label the eval briefs.
- [ ] **Step 5: Commit** `chore(trip-planner): search schemas and catalog`.

---

## Self-review notes

- Spec coverage: brief (T1), gather wide with API + per-site agent (T2–T3), filters in owner order (T4), deep look incl. reviews, photos, distance, cancellation, points (T5, points via `Offer.points_price`), rank with room photos on balanced (T6), flights ranked (T6), activities both ways (T1 must-dos, T7), shortlist with Open/Shortlist/Not this and remembered rejections, no Book (T8), map pins (T8 Step 6), WhatsApp line (T8), eval (T9).
- Assumed from lane F: `platform.search.{hotels,hotel,flights,web}` returning `ApiResult` as typed in Task 2; `platform.model.json` accepting `images: { url: string; label?: string }[]`; manifest flag `"search": true`. If lane F differs, only `search-api.ts` and the `rankStays` request change.
- Names: `setBrief`, `mergeCandidates`, `dedupeKey`, `startSearch`, `addCandidates`, `finishIfDone`, `applyFilters`, `RATING_BARS`, `travelMinutes`, `deepLook`, `rankStays`, `rankFlights`, `suggestActivities`, `addActivitySuggestions`, `buildCard`, `scoreBrief`; ops `set_brief`, `search`, `add_candidates`, `suggest_activities`; intents `search-site`, `suggest-activities`, `tell-person`.
