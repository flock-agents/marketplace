# Trip Planner: the approved look, bookings that link, and the Family Calendar

Date: 2026-11-29 · Status: owner answered the builder-check questions 2026-11-29; awaiting final approval · Builds on: `2026-11-28-trip-planner-route-and-days-design.md` (route, rows, clash rules, agent does search and booking: all still hold).

Mockup the owner approved for the look: canvas `https://claude.ai/artifact/NQWQsXtGjDXcshEkSgW5ep` (boards "Route · desktop (List / Map)", "Places & days · desktop (List / Map)", and the two map-view boards).

## Why

The live runs on 35871 showed three things. The pages read badly (labels everywhere, every row the same weight, options hard to find). A booking the person shares in chat lands on the Bookings tab but never on its route row, so the route keeps asking for something already bought. And Flock already has the place where a family's travel belongs and gets prepared for, Family Calendar with its Butler, but the trip app neither feeds it nor uses it; a flight booked outside Flock reaches Family Calendar from email and nobody offers a trip.

## Goals

1. The Route and Places & days tabs look like the approved mockup, on Flock's own theme.
2. A booking shared in chat (ticket, PDF, screenshot, PNR) marks its route row booked and is checked for clashes, like one the agent made.
3. Every booked leg, stay and ticketed activity is on the family's Family Calendar, once, whichever side learned of it first; Butler prepares for it with the prep it already does (check-in, cab, PNR check, packing).
4. When travel reaches Family Calendar that belongs to no trip, Butler asks once whether the family wants a trip dashboard; on yes the trip is built from those calendar events.

## Non-goals

- Prep inside the trip app. Family Calendar's plan-prep owns it.
- The trip app reading email. Email reaches Family Calendar through Email Desk, as today.
- Many trips in one app. One trip per app copy, as now.
- Booking through the agent end to end in this round's live test (owner: not now).

## Anti-goals

- Uppercase "eyebrow" labels, chip rows, kind tags on cards ("TRAIN · DIRECT"): owner, "reeks of AI slop".
- The marketing site's look (grid paper, hand-drawn squiggles, handwriting, brush underline): tried and dropped by the owner.
- Two prep plans for one flight, or two calendar events for one booking.
- Asking the family more than once about the same trip.

## Constraints

- The app's look uses only Flock kit tokens (`flock-app/packages/ui/theme/flock/tokens.css`): `--bg-warm`, `--surface`, `--tint*`, `--ink`…`--ink-4`, `--line`, `--line-2`, `--ua` (coral), `--risk`, `--info`, `--ok` (+ `-bg`), `--radius` 10, `--radius-lg` 16, Geist and Geist Mono; light and dark; 720 px and below.
- An app never calls another app. The push to Family Calendar goes through Flock's gate (`platform.family.importEvents`, today allowed only for Email Desk copies).
- Family Calendar 3.0 contract (`import_events`: `source`, `label`, `items[{ ref, match[], kind, title, date, end_date?, start_time?, end_time?, who?, location?, notes?, cancelled?, todos? }]`, at most 50 items / 32 KB; its merge rules; plan-prep "you never ask").
- Owner rules kept from the last design: buttons only message the agent; the agent books in its own browser and asks before paying; nothing booked changes on its own; edits never wake the agent.

## Approaches considered

1. **Trip app holds events; Calendar Desk skips held events** (a general "hold" registry in Flock). Rejected by the owner as clumsy: a second matching system beside the one Family Calendar already has.
2. **Trip app preps its own trips.** Rejected: duplicates Family Calendar's plan-prep and would need its own dedupe against it.
3. **Family Calendar is the one place for the family's travel** (chosen). The trip app pushes its bookings there; Family Calendar's existing merge recognises the same booking from email; its Butler's existing plan-prep makes the steps; Butler offers the dashboard.

## The design

### 1. The look (approved mockup)

Both tabs, on the kit theme, every card the same shape: **image, title, subtitle, description**. Times and dates sit in a mono column on the left; status is one plain coloured word at the card's right (`to choose` `--risk`, `to book` `--info`, booked `--ok`, `later` `--ink-3`). No eyebrow labels, no chip rows.

**Route tab**
- Header: trip title, one subtitle line ("2 – 13 June · 2 adults · 11 nights"), and a **List · Map** switch.
- **List**: a timeline. Left column = date (and time for a booked leg); a rail; then one card per row: start and home are a plain line; a leg is a card (logo or mode icon, "Budapest to Prague", the chosen option or "No way chosen yet", status); a city is a card (landmark photo, city name, "3 nights · 2 – 5 Jun", one line about it, status).
- A card with a decision **expands in place** (one at a time; the next decision open on load) into indented option cards of the same shape. Leg options: logo, "RegioJet 1041 · €58", "Train · 07:40 → 14:20", one line ("Direct, 6h 40m. Prague keeps 3 nights."), **Choose**. A clash or a nights change is said in that line, in `--risk` when it clashes. Stay options: photo, "Hotel Moments · €420", "Andrássy út · 8.9", one line, **Choose**. A chosen leg opens to its sellers with **Book**. "Find more" sits under the list. States (searching, no answer yet, booking in progress) keep their owner-set lines in the same place.
- **Map**: the route map full width: numbered city pins with a small card (name, "3 nights · 2 – 5 Jun"), legs as lines (solid when chosen, dashed when not), the places being visited as small `--ua` points where the zoom leaves room; the map fits the stops; legs to and from home run off the edge dotted. A pin opens that city.

**Places & days tab**
- City switcher, then the **title card with the cover photo** (city, "3 nights · 2 – 5 June", one line), then **List · Map**.
- **List**: the days as now (headings per day, mono times on the left), every item the same card shape: activity (photo, title, "09:00 → 10:00", one line); a booked one shows "2 tickets · €24" in `--ok` where the status sits; a suggestion has a dashed `--ua` border and **Keep · Remove · Ideas**; free time is the same card shape, dashed, with its name and time ("Free afternoon", "11:55 → 17:00") and **Add something · Ideas**. Travel lines stay plain text between cards.
- **Map**: the city with the stay and each place numbered in the day's order, coloured by day; lines are the way between them.

**Loaders**: every button that waits on the agent (Ideas, Swap, Find options, Find stays, Find more, Book) shows a spinner and its waiting word ("Finding ideas…") until the answer lands or the existing 10-minute no-answer rule turns it back.

**Photos**: the agent sends a photo URL with each idea and a landmark photo for each city (`add_candidates` / suggestions gain `photo`; `set_route` stops gain `photo`); the app fetches each once and serves it from its own path (same pattern and limits as the map tiles: timeout, image only, size cap, cache cap). No photo → the card's image area shows the tint, never a broken image.

### 2. A booking shared in chat links to its row

When the agent records a booking (`add_booking`, from a ticket, PDF, screenshot or PNR), the app, in code:
- matches it to its route row: a flight or train to the leg whose two places match (place names or the airports/stations of those cities) on that date; a stay to the stop whose place matches and whose dates overlap;
- a booking with several legs: a connection (DEL→FRA→BUD) matches the route leg by its first origin and last destination; a return splits across the outbound and return legs;
- one match → the row becomes booked (status done, `booking_id`, `held_dates` = the booking's own dates), and the clash check runs as for any booked row;
- a booking that disagrees with the plan (other dates than the stop's nights, another train than the chosen option): nothing changes on its own; the row is booked and shows the clash, as the existing rule says;
- no match, or two → it stays on Bookings only and the reply says so in one line ("Saved. It doesn't match a leg on the route: add it in the chat if it belongs here."); never a silent guess.

### 3. Bookings go to Family Calendar

- **What**: each booked leg (`journey`), stay (`stay`) and ticketed activity (`occasion`) of the trip.
- **When**: the moment it becomes booked; again when it changes (time, date, cancel); `cancelled: true` when cancelled. So check-in and cab steps can be planned in time. (Owner check: "at the end of the trip" was read as "as each booking is made".)
- **Where** (owner: there is mostly one family calendar): the Family Calendar of the group the trip app sits in; a trip app in someone's DM pushes to that person's own Butler's Family Calendar.
- **How**: through Flock's gate, `platform.family.importEvents`, source `trip:<app id>`. Each item:
  - `ref` = `trip:<app id>:<row id>` (a later push of the same row updates that event);
  - `match` = the booking reference (bare, upper case: `ABC123`) and the flight or train number (`LH763`, `16526`), the same shapes Email Desk's `referenceNumbersIn` finds in a confirmation email, so Family Calendar's first merge rule (a shared identifier on the same day) joins the two;
  - `kind: "event"` (plan-prep gives it its type, journey or stay, as it does for email; no contract change);
  - `title` ("Flight to Budapest, LH 763", the same shape Email Desk writes), `date`, `start_time`, `end_date`/`end_time` (a stay's check-out), `location`, `notes` ("Part of the Europe trip"), `cancelled` when cancelled;
  - `changed_at`: when the change itself happened (see "Which change wins").
- **Which change wins** (owner): for an event matched by a booking reference, the most recent change wins, from either side, judged by when the change happened, not when it was read: an email's own sent time (Email Desk passes it as `changed_at`), the trip app's own update time for a booking it changed. Today Family Calendar lets only the first source change times and dates; for booking-matched events that rule becomes "latest `changed_at`". A cancel lands from either side, as now.
- **Retry**: a push that fails (no family yet, an older Flock) is kept and sent with the next change; it never blocks recording the booking. Ticketed activities push from `activity_booked`.
- **Who prepares**: Family Calendar's plan-prep, as today: Butler gets the new or moved event once and plans its steps (check-in, cab to the airport, PNR check, packing). The trip app makes no steps.
- **Who gets it first**: booked outside Flock → Email Desk pushes the confirmation first, Butler preps it; when the trip app later pushes the same booking it merges on the reference and nothing is planned twice. Booked inside Flock → the trip app pushes first; the confirmation email merges into it.

### 4. Butler offers a trip dashboard

- Family Calendar, in code, after plan-prep types an event `journey` or `stay`: if no `trip:` source is on it and it does not fall within the dates of any trip's pushed events (±1 day), it marks the event "trip offer due" (a new column on its events). Events within 3 days of each other count as one trip: one offer. A lone flight or train is offered too (owner).
- A separate wake after plan-prep (plan-prep never asks) has Butler ask once, in the family chat (plain text on WhatsApp): "Your flight to Goa on 14 Jan is on the calendar. Want a trip dashboard for it?" Yes / Not now. A no or no answer is final for that trip.
- The answer is stored on the offer, so the same trip is never asked about again.
- On yes: the trip app is made the way Butler's request made the Europe trip on 35871 (a plan that builds it from its template), and sits with Butler in the family group; Butler then fills it from those calendar events: `set_route` (start, legs, stops, nights, travellers) and one `add_booking` per booking, each linking to its row by section 2. The app never reads Family Calendar or email itself; Butler carries the data.

### What changes where

| Repo | Change |
|---|---|
| marketplace `apps/trip-planner` (branch `feat/trip-route`) | the look (section 1), photos, loaders, booking→row link, the push (section 3), `add_booking` reply lines |
| Flock (own branch off stage) | let an app declaring `family_push: true` in its manifest use `platform.family.importEvents` (today Email Desk only), target = the group the app sits in, else the person's own Butler's; source `trip:<app id>`; add `end_date`, `end_time`, `cancelled`, `changed_at` to `ImportItem`; trip pushes skip the memory-marking step |
| marketplace `apps/family-calendar` | latest-`changed_at` wins for booking-matched events; the "trip offer due" column, the offer wake to Butler and the stored answer; accept a `trip:` source |
| marketplace `apps/email-desk` | pass each mail's own sent time as `changed_at` |
| marketplace `templates/family-butler` | Butler's offer line and the fill-from-calendar steps |
| Flock kit `Route` / `DayPlan` blocks | only if the new card shape needs it (left to the builder) |

## Settled with the owner (2026-11-29)

- Push each booking as it is made.
- A lone flight or train is offered a dashboard too.
- Target calendar: the group the trip app sits in (mostly there is one family calendar).
- The trip app is made through the existing plan path, as for the Europe trip.
- Latest change wins, by when the change happened.

## Calls made for the builder (owner can override)

- `kind: "event"` to Family Calendar; plan-prep types it.
- "Covered by a trip" = within that trip's pushed events' dates ±1 day; 3-day grouping for one offer.
- Connection and return matching as above; disagreement = clash, never an automatic change.
- Map points cycle through the five kit colours.
- Photos reuse the tile proxy's limits; a failed photo shows the tint and is not retried in a loop.

## Left to the builder

- Exact sizes, spacing and the phone layout of the new cards, within the tokens.
- How a city's airports and stations are recognised for the booking→row match (a small table for the common ones vs geocoding).

## Separately (not in this design)

- Flock bug: answering a question card inside a thread posts the answer to the main chat (`server/src/routes/dashboard-tasks.ts` answerAgentAsk sends to `context.chatSessionId`); the asking session never gets it. Fix on its own Flock branch.
