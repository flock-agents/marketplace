# Trip setup and options (design rev 3, not built)

Revises `2026-11-29-trip-yes-to-app-interview-design.md` (rev 2). Everything in rev 2 not named here stays.

Owner, 2026-11-29: "App gets options in JSON from LLM call or search API call … We use it to build cards." "Keep it like
the app calling the LLM directly to get structured data AND also a tool for the agent. Any app has the choice. Use it for
options." This reverses, for apps, the 27 Nov "apps no longer search from their own code" (04326cf41): search is again a
platform call an app may make, like the model call, and stays a tool for agents.

## 1. Today (on feat/trip-yes-to-app + feat/trip-route)

1. Email Desk → Family Calendar events per booking; cancelled ones removed.
2. Family Calendar's trip-offer routine asks the Family group ("Want a trip dashboard?").
3. Yes → Butler names the trip and asks Flock for a new Trip Planner copy (`member_choose_help { new_copy, name }`); Flock
   installs it in the group, as the group agent's app, and opens its setup there.
4. Butler saves what's known (`set_trip_name`, `set_route`, `set_brief` with `known`, `add_booking`); the app's code
   builds the itinerary (legs, stays, nights, dates from the travel, "2 adults, 1 child (6)", Route/Days).
5. Setup: each Butler turn the app's `status` says what to ask back and what's missing; Butler asks in its own words and
   saves replies; another member can answer; `apply_setup` reads the setup transcript for anything Butler missed.
6. **Options (changes):** `status` gives Butler a "fill the route now" turn and Butler loops over the rows, searching
   and sending `add_candidates` itself. Outside the setup, the Find button starts a `find-options`/`find-stays` agent job.

## 2. Flock: search for apps, like the model call

- `POST /apps/:appId/search/:kind` (kinds the search service has: `flights`, `hotels`, `places`, `web`), body as the
  service takes it; answers `{ ok, data } | { ok: false, code, message }`. Restored from 1ddc8523f, on today's `runSearch`.
- An app may use it only if its manifest declares it (`"search": true`). Booked in the owner's usage as the app, under
  its paired agent, the same way `/apps/:appId/model` is; its own per-app limits.
- The agent's `search` tool is unchanged. The app SDK gets `platform.search(kind, body)` back.

## 3. Trip Planner: `find`

New op **`find { row_id?, ask? }`**, the same code as the Find button (`POST /api/route/:id/find` calls it too).
- With `row_id`: that leg or stay. Without: every unbooked leg and stay. Booked rows are never searched.
- The app's code works out each row's from/to, dates, travellers, nights to keep, currency.
- `ask`: the person's words ("cheaper", "near the beach"), from Butler.
- Likes, gathered by the app's code: the brief (must-haves, stay kinds, budgets), household facts (names, ages) and a
  short memory search (`/apps/:appId/memory/search`) for the family's travel likes.

Per row kind:

| Row | How |
|---|---|
| flight leg | `search("flights", …)` → JSON → the app's model call ranks with likes + `ask` → cards |
| stay | `search("hotels", …)` → JSON → model call ranks → cards |
| train leg | no train search exists: the existing `find-options` job on Butler (browser: IRCTC, ConfirmTkt), its instructions told to fit the family from what it knows; it answers with `add_candidates` as today |
| a booking site the family named, or one that needs a sign-in | the existing `search-site` job, unchanged |

Things to do and cities to visit can use the same pattern later (`search("places")` + a model call); not in this change.

Prices only come from a search, never from the model call. Every option becomes a card the way it does today (ranking,
photos, operator logos).

## 4. Setup's end and chat

- When the last needed item is confirmed or skipped (whichever save closes it: `setup_confirm`, `set_brief`,
  `setup_skip`, `apply_setup`), the app's code calls `find` for the whole trip, then `status` is `done`. No "fill the route
  now" turn.
- When options land, the group hears once that they are on the trip (one plain line, no link).
- In any chat later: "cheaper trains back?" → Butler calls `find { row_id, ask: "cheaper" }`; "leaving a day later" →
  `set_brief`, and the app finds again for the rows whose dates moved, keeping booked ones. The op's description and the
  "Setting up a trip" skill say when to call `find`.

## 5. Removed / kept

Removed: the "fill the route now" turn (FILL_NOW), Butler's row loop, `add_candidates` without a find. `row_dates`
stays as a read.

Kept: `apply_setup` (any setup, including a marketplace install with no offer); a new copy per trip; setup in the group;
another member's answers; failed installs cleaned up; the Butler upgrade fix; known vs confirmed; dates follow the travel;
the sim-round fixes.

## 6. Tests before any sim run

- Flock: the app search route answers for a declaring app and refuses one that does not; booked as the app; the agent's
  tool unchanged.
- Trip Planner, offline (fake search, fake model): `find` per row and for the whole trip; booked rows skipped; flights
  and stays become ranked cards; a train row starts the `find-options` job; likes and `ask` reach the model call; the
  setup's last confirm starts `find` once; a date change finds again only for the moved rows.
- Then the five rev 2 sims, then the live proof.
