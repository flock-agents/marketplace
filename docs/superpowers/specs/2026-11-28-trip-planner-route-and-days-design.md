# Trip Planner: the route and the days

Date: 2026-11-28 · Status: approved by the owner 2026-11-28 · Builds on: `docs/specs/2026-11-23-trip-planner-design.md` (branch `feat/trip-planner`), which still holds for search quality, ranking, booking rules and email import. This document replaces its screens.

Spike for reference (throwaway, hardcoded Europe trip): marketplace `spike/one-timeline` (`apps/trip-planner/src/pages/PlanPage.tsx`) and Flock `test/trip-planner-live` (`flock-app/packages/ui/src/components/Route`, `DayPlan`). Screenshots: artifact `Hkp6YCQ8AF9BF4JXq6T9zD`, board "Built from Flock blocks".

## Why

The live run on 2026-11-28 (Varkala, fake WhatsApp, 35871) showed the app as it stands is not usable: one flat list where a train, a hotel and an activity look the same; options on a separate page the agent skipped; hotel options stuffed into a note; no way to see how choosing a flight or a train moves the rest of the trip. The owner wants the trip to read like a route (Inspirock's "View / edit route" was the reference): where we go, how we get between places, how many nights in each, and what is still to decide, with the days of each place planned under it.

## Goals

1. One route for the whole trip, any number of stops: start → leg → stop → leg → … → end.
2. Every leg and stop reads as one line with one status; detail opens in place, one row at a time.
3. Decisions happen in their own row, in order: legs and dates first, then a stay at each stop (rooms depend on the nights), then the days.
4. Choosing an option shows what it does to the stops around it before you choose ("Budapest +1 night, Prague 2").
5. Each city's days as one timeline with times, travel between things, and what still needs booking.
6. The agent does the searching and the booking; the app shows the results and the state.

## Non-goals

- A map tab in this round. The map comes back as its own tab once tiles are served by the app (images from openstreetmap.org are blocked by the app's content policy today). Not on the Route tab.
- Comparing whole trips side by side (the earlier "Compare" board): the inline preview covers it.
- Chat cards for the route and the day (registering Route and DayPlan as chat blocks): later.

## Anti-goals

- A list of "things to choose" at the top of the page. Open decisions live only in their row (owner: it confused).
- Day tabs inside a city. The days are one timeline.
- Any button that opens a seller's site. The agent books in its own browser.
- The app inventing its own search or booking flow. Buttons send the agent a message; the agent's existing tools and approvals do the work.
- Long explanatory lines. "Booking in progress. The agent will ask you in the chat if it needs something." is the length.
- Moving anything the person placed without asking (see Placement).

## Constraints

- Marketplace kit app (`docs/marketplace-guide/kit-app-architecture.md`), the existing `apps/trip-planner` package, its tables and ops. Its search work (agent `search` tool, `add_candidates`, brief, sites, distances) stays.
- Built from Flock's UI kit. Two new kit blocks (below) live in Flock's `packages/ui` and need a Flock release; the app's `minFlockVersion` moves with it.
- Agent requests go through the app's intents (`platform.agent.intent(name, payload)`), as the app's existing `search-site` and `run-search` intents do.
- Payment rules unchanged: the agent asks before it pays.

## Approaches considered

1. **One timeline with everything inline** (first mockup): flights, transfers, hotel, activities and options in one long list. Rejected: unreadable, no structure, every item the same weight.
2. **Route + a "to choose" list at the top**: rejected by the owner as confusing.
3. **Route tab + Places & days tab, decisions inline, rows open in place** (chosen): the route stays a skeleton you can read in seconds; the days get their own space.

## The design (as decided)

### Tabs

Route · Places & days · Bookings. Itinerary, Options and Map tabs go (Map returns later, see Non-goals).

### Route tab

- Top: trip title, dates, travellers; a **nights bar**: one segment per stop, sized by its nights, a draft stop drawn dashed. No banner.
- The route: one row per stop and per leg.
  - Stop: number, city in bold, "3 nights · 28 – 31 Oct".
  - Leg: small mode icon, "Fly · 1h" in a quieter weight.
  - Start and end: dot, place, date.
  - Each row ends in **one status**: ✓ (done), **to choose** (amber), **to book** (blue), or a waiting word in grey ("stay after the leg").
- Tap a row: its detail opens under it; one open at a time; the next open decision is open when the page loads.
- **Row states**, the same for legs and stays:
  1. *to choose, nothing yet*: "No options yet for 31 Oct, 2 people." + **Find options** (leg) / **Find stays** (stop).
  2. *searching*: "Searching in progress. Options will show here."
  3. *options*: kit option cards in the row, each with the time and price and one chip saying its effect on nights; tapping previews (the nights bar and the dates in the rows update); **Choose** fixes it. "Find more" asks again.
  4. *to book*: the chosen option with its sellers as a pick list (cheapest selected) and one button **Book on {seller} · {price}**.
  5. *booking*: "Booking in progress. The agent will ask you in the chat if it needs something."
  6. *booked ✓*: the details (carrier, times, reference) in the row; tickets in Bookings.
- A stop's stay cannot be searched until both legs around it are chosen (its nights depend on them); its row says so.
- **The trip end stays fixed.** An option that arrives later takes nights off the next stop; one that would push past the end says so on its card. The person can extend the trip later.

### Places & days tab

- City tabs (one per stop), then the city's **days in one timeline**, a heading per day ("Mon 4 Nov", "Sun 3 Nov · arrive").
- Line kinds: moments (leave the hotel, check in) as a ring; travel between things on the line ("Walk · 15 min", "Tram 2 · 12 min"); activities as cards (photo, kind, title, one line, times); free time as a dashed slot with **Add something** and **Ideas**.
- Booked activities show "✓ 2 tickets · €45" inside the card. A suggested activity is drawn dashed with Swap and Remove, and under it the same Book card as the route (sellers pick list + Book on …). Nothing else gets a booking box.

### What a choice touches (owner: the important part)

A leg depends on what comes before and after it. For every option, before it is chosen, the app works out in code what it changes along the route and what it clashes with, and shows it on the option card:
- nights at the stop before and the stop after (the two-stop rule above);
- a booked stay whose dates no longer fit the new arrival or departure;
- a booked onward leg the arrival misses or reaches with too little time (minimum connections: 30 min same station, 2 h flight to flight, 3 h when a flight meets another mode);
- booked activities on a day no longer in that city, or before the new arrival time;
- a chosen but unbooked stay whose nights changed (back to *to book*, price re-checked).

Choosing an option with clashes asks once in place. After choosing, every clashing booked row shows its clash with **Ask the agent to fix**; nothing booked is changed or cancelled on its own.

### Who does what

The app, in code, with no model call:
- add, move, remove, mark "not for us", reorder;
- travel time between neighbours from stored coordinates (under ~1.5 km a walk, else tram/cab with an estimate, labelled as one);
- placing an activity: the slot the person picked, a gap long enough for its duration within its opening hours, between the places it is nearest to; if something is already there, two or three placements with their cost, never a silent move;
- flags: closed that day, needs a timed ticket, runs past dinner.

The agent, through intents:
- **find-options** (a leg), **find-stays** (a stop), **find-more**: searches (its `search` tool and its browser on the family's sites) and writes the options into the app (`add_candidates`); the chat gets one short line ("Found 3 ways, they're on the route").
- **book**: books the chosen option on the chosen seller in its own browser; asks before paying; marks it booked in the app with the reference.
- **ideas** for a free slot, **swap** a suggestion, **fit it in** when nothing fits, filling a place's missing facts (opening hours, duration, ticket rules), and taste calls.
- Every edit the person makes is an event the agent hears, so it can follow up ("tickets sell out 6 weeks ahead; want me to book?").

### New kit blocks (Flock `packages/ui`)

- **Route**: rows of `end | leg | stop`, each with a status (`done | todo | book | later`); one open row (`openId`, `onToggle`); `body(item)` renders what the open row shows. Rail down the left; a leg still to choose draws it dashed.
- **DayPlan**: rows of `day | point | move | activity | slot`; activity has `state` (`set | suggested`), `booked`, photo, times; `aside(item)` renders under a card (the Book card), `actions(item)` the card's own buttons.

Both use the kit's tokens and work in light and dark and at phone width. App-only in this round.

### Data the app needs (beyond today's)

- Stops and legs as the trip's skeleton, in order, with nights per stop derived from leg dates and the fixed trip end.
- Each option tied to the row it answers (leg or stop), with its effect on nights computed by the app.
- A status per row and per activity: to choose / searching / options / to book / booking / booked.
- For each place: coordinates, usual duration, opening hours, ticket rule (unknown allowed, never guessed).
- Booking sellers per option, with price; the booking reference once booked.

### Where the route comes from (owner)

The agent builds and changes the route from the chat: "Europe, 28 Oct to 10 Nov: Budapest, Prague, Amsterdam, Paris" becomes stops, legs and a first split of nights through app ops; "make Prague 4 nights" or "add Vienna after Prague" changes it the same way. The app has no stop editor; **+ Add a stop** opens the chat.

### Rules settled after the builder check (owner agreed 2026-11-28)

- **Nights arithmetic.** Each stop's planned nights are pinned once set. A leg's dates change only the two stops it touches: an earlier or later departure gives or takes nights at the end of the stop before it, and an earlier or later arrival at the start of the stop after it. Slack never passes further down the route, and the trip end never moves. An option that would leave a stop with no night, or push past the end, says so on its card and can still be chosen, which shortens the stop or extends the trip only after a confirm.
- **Changing a choice.** Anything chosen can be changed (Change in its row). If a stop's nights change after its stay is chosen but not booked, the stay goes back to *to book* with the new dates and the agent re-checks the price. If the stay is already booked, the row shows the clash ("booked for 3 nights, the trip now has 2") with **Ask the agent to fix**; nothing is cancelled on its own.
- **Edits don't wake the agent.** The person's edits are written to a change log the agent reads on its next turn. Nothing posts in the chat because of an edit. Rules the app knows (sells out, timed ticket, closed that day) are flagged by the app itself in the row.
- **Search per row.** Find options and find stays run for one row: its place, dates and travellers; trip-wide preferences (budget, rating bar, sites, who's travelling) stay in the brief. A stay search also gets the stop's own preferences, such as near what and parking. A request in the chat ("find stays") fills the first open stay row, or the agent asks which city when there are several.
- **Who fills the days.** The agent suggests activities for a city; the app's placement code puts each in a slot, drawn dashed as a suggestion until the person keeps it. Arrivals, check-in, check-out and departures are generated from the legs and stays. Travel lines between things are computed by the app.
- **Shipping.** The two blocks ship in a Flock release first; the app raises `minFlockVersion` to it and is not offered to older Flocks. The block API may still change before that release (row states map onto block statuses plus a status word).
- **Existing copies.** An installed copy is migrated on update: its stops become one stop with its legs, its options attach to that stop. Test copies can start fresh.

## Next, separately

Bookings found in email build this same app: the agent reads booking and ticket emails through Email Desk and creates or fills the route from them, each booking attached to its row as booked, with the same clash checks. Its own spec after this build is live.

## Left to the builder

- Table shapes and migrations from today's `stops` / `candidates` / `bookings`.
- How the app shows the agent's in-progress state when the agent never answers (time-out wording and retry).
- The exact nights-bar colours and the phone layout of option cards.
- Tests: the placement rules, the nights arithmetic under the fixed end, and the row state machine.
