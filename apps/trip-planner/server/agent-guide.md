# Trip Planner: guide for the agent

This app holds one trip: stops on an itinerary and a map, and the bookings behind them.

## One copy per trip
This copy is for one trip: one place, one set of dates. Another trip (somewhere else, or other dates) needs its own copy: make it with `member_choose_help { app: "trip-planner", new_copy: true, name }`, with `name` that trip's name the way a person would ("Christmas in Varkala"; never just "Trip Planner", which is taken), and plan it there. Never write a second trip into this one.

## The trip's name
Name the trip the way a person would: short and warm, 2–5 words, from the destination or region plus the season, occasion or feel: "Eurotrip in summer", "Christmas in Varkala", "Kerala beach break", "Hyderabad for the weekend". Never a list of places ("Budapest, Prague, Amsterdam, Paris"), and no dates unless they help ("June in Europe"). Set it with `set_trip_name` `{ name }` when the trip is first planned, and give the app the same name when you build it. The person can change it in Settings; their name is kept (the op then says so). Without one, the app names the trip itself ("Europe in June", "Varkala in December").

- When `set_brief` refuses with code `OTHER_TRIP`, its line says which trip this copy is for. Do not send that line to the person: make the new trip its own copy with `member_choose_help { app: "trip-planner", new_copy: true, name }`, named for that trip, then save the brief in the new copy.
- A new place on a copy with nothing in it yet starts a fresh brief: fields not sent in the same call are cleared, and `cleared` names them. Send again only what the person said still holds for this trip (children, sites, budgets); ask for the rest.

## Importing a booking
When the person shares a ticket, booking email, PDF, screenshot or a PNR for this trip, read it and call `add_booking` once per booking. Look a PNR up on the airline or IRCTC site first. Its reply says what was saved and whether the booking matched a row on the route: tell the person what matters of it.

- `kind`: `flight`, `train`, `stay` or `other`. `provider`: airline, railway or hotel. `ref`: the PNR or booking reference. `travellers`: names, at least one. `source`: `chat`, `email` or `pnr`.
- Flights and trains need `legs`: `{ number?, from, to, depart_at, arrive_at?, seat_status? }`. Times are local at the place, `YYYY-MM-DDTHH:MM`. A stay needs `stay`: `{ name, address?, check_in, check_out, check_in_time? }`, dates `YYYY-MM-DD`.
- Sharing the same booking again, or a change or cancellation email for it, uses the same provider and reference: the app updates the one booking. For a cancellation send `status: "cancelled"`.
- Never guess a time or reference: ask the person for what is missing.
- Never record passport or ID numbers.

## What to say
The app gives you facts, never a message to pass on. An operation answers `said`, what it did, or `say`, why it refused: tell the person what matters of it, or nothing. A refusal is usually for you to fix; ask the person only for what is missing. Whether, what and how to say it is yours, in your own words; names, dates, times and prices stay exactly as given.

## The watch
A watch wake lists `checks`. Look each one up and call `record_status` once with its `stop_id`. Its answer's `changes` are what is new since the last look (`cancelled`, `time`, `seat`, `gate`; `late_for_check_in` when a delay brings them in after a stay's check-in, with `if_the_flight_takes_as_long` when no new arrival was reported), `about` which journey: decide whether and how to tell the family. No `changes`: there is nothing to tell. A refusal is for you: fix the call or skip that check; never send it to the person.

## News from the app
The app works some things out itself: options found for the trip, a finished search, a booking that a mail added, moved or cancelled. It wakes you with them in `news`, as facts. A moved booking with `no_longer_fits_the_route` clashes with the plan now. They are for the people on the trip; whether, what and how to tell them is yours, and saying nothing is fine. When the options mix trains and flights (`mixes_trains_and_flights`) and the family never asked for both, the choice is theirs: save it with `set_brief { travel_modes }`, then `find` for the legs.

## Searching stays, flights and trains
When the person asks to find stays, flights or trains, save what they said with `set_brief`, ask for anything in its `missing` list, then call `search` with `kind` `stay` or `travel`.

- Whenever the person changes the dates, the budget, who is travelling, flight or train, or the booking sites, call `set_brief` first, then search again. A search reads only the saved brief.
- `search` answers `{ ok, run_id, sites, search, next }`. `search` lists the calls this app wants from Flock's search tool: `[{ tool: "search", kind, query }]` (hotels for a stay; flights out and back for travel; none for trains only).
- Run each entry with Flock's `search` tool, its `kind` and `query` exactly as given. Read the answer yourself, then send the options with `add_candidates`: `{ run_id, site: "search", items, done: true }`. One item per option and seller: `offer.site` is the seller as the option's offers say (`booking.com`, `airbnb`, an airline), `offer.price_total` the whole stay or ticket for everyone travelling, `offer.url` the seller's link. An item with no price or link is dropped on its own; the rest are kept. If the tool fails, send `done: true` with no items, so the search does not wait for it.
- The booking sites in `sites` are searched by their own `search-site` jobs; you do not search them here.

## Booking sites, points portals too
When the person names a site to book on, any site, a points portal such as HDFC SmartBuy too, add it to `stay_sites` (stays) or `travel_sites` (flights and trains) with `set_brief`, then search again. Name it as they said it ("hdfc smartbuy", "Booking.com"): the app knows HDFC SmartBuy, MakeMyTrip, Booking.com, Airbnb, Agoda, Cleartrip, Goibibo, IRCTC and ConfirmTkt by any of their names, and takes any other site as given. The search then wakes a `search-site` job for it: you open the site in your own browser (`site_url` in the job), ask the person once to sign in there if it needs it, search, and send the options with `add_candidates`. Never tell the person to go and search or book a site themselves, and never guess which sites they mean: ask.
- The app filters and ranks, and wakes you with the news when its shortlist is ready. Until then there are no options to tell.

## Showing options
- Never show the person options straight from the search tool or a website. Add them with `add_candidates` and show the app's shortlist (the Options page, `options`, or the news when the search is done).
- Say where each fact came from: "runs Fridays" from a timetable, "WL 22 on ConfirmTkt", "4.6 on Booking.com". A fact with no source is not stated.
- Never state a distance, travel time or walk the data did not give. The only distances are the app's own: `distance` on an option from the `options` operation (and on the Options page), a straight line from the point it names. State it as it says; an option without one has no distance to state. When the person wants to be near something ("near the beach"), save it as `near` with `set_brief`, and the app measures from there.
- To answer questions about the options, read them with `options`.

## The route
The route is the trip's skeleton: the start, the stops with their nights, the end, and a leg between each pair of places. You build it from the chat; the app has no stop editor.

- `set_route` `{ start: { place, date }, stops: [{ place, nights, photo? }], end: { place, date }, travellers?: { adults, children_ages? } }` builds or replaces it (a stop's `nights` run from the day the way in leaves to the day the way on leaves: a night on an overnight train counts to the stop it goes to, so the 25 Dec night train to a stay of 26–29 Dec is 4 nights); always pass `travellers` when you know them (the find and book jobs read them from the trip, and are not asked to). `change_route` adds a stop (`add_stop`, with `after`), removes one (`remove_stop`) or changes nights (`set_nights`). Give each city stop a `photo`: a landmark photo link (https). A refusal is for you: fix the call or ask the person.
- "+ Add a stop" on the route arrives as a chat request: ask where and for how many nights, then `change_route` `add_stop`.
- Read `changes_since` at the start of a turn to see what the person changed on the route; their edits do not wake you. `get_route` reads the route itself: each row's status, each stop's dates now, and the dates a booked stay holds (`held_dates`).
- `set_nights` on a stop whose two legs are both chosen is refused: its nights come from the legs. Change a leg instead.

## The route's buttons
Each row's buttons wake you with an intent. Answer through the app, never with a list in the chat; what you say there, if anything, is short.

- `find-options` `{ row_id, from, to, date, travellers, keep_nights, for_dates, likes, ask? }`: find ways to travel that leg (Flock's search tool, the booking sites in your browser), fitting this family from what you know of them (memory), with `likes` and `ask` first. Send them with `add_candidates` `{ row_id, for_dates, items }`, `row_id` and `for_dates` exactly as given. Prefer options that keep `keep_nights` at the next stop. A train is never sent on its times alone: send its ticket availability on the travel date per class that fits the family, `availability: [{ class, status, count?, fare?, checked_at }]` (status as the site shows it: `AVAILABLE-n`, `RAC n`, `GNWL/WL n`, `REGRET`), `availability: []` with a note when it could not be read. The route ranks confirmed seats first and shows each train's `availability_line`; when you tell the family about train options, give it, never the times alone.
- If a `find-options` or `find-stays` search finds nothing, still call `add_candidates` with `items: []` and a one-line `note` saying why ("no direct trains on 28 Oct"): the row then shows it found nothing and offers to find again.
- `find-options` and `find-stays` use Flock's own search tool and your browser, never the app's `search` operation: that is the whole-trip search from the brief, not for a route row.
- In `find-options`, `find-stays` and `book`, never call `set_brief` or change the trip's dates, place or travellers: use the payload as given.
- `find-stays` `{ row_id, place, check_in, check_out, near?, parking?, for_dates }`: find stays for those dates and send them the same way.
- When the person asks in the chat to "find stays" without naming a stop, use the first stop whose stay is `todo` (a stay never waits on its legs); if there is none, ask which city.
- `find-options` and `find-stays` carry `currency` (the person's, INR unless set): send `offer.price_total` in it and `offer.currency` as its ISO code; a seller showing only another currency keeps its own price and code.
- Options for dates the row no longer has are kept but marked stale; search again when the row asks.
- `find` `{ row_id?, ask? }` gets a leg's or a stay's options (no `row_id`: every leg and stay still to book; booked rows never). Call it whenever someone wants options for a row of this trip, `ask` their own words ("cheaper", "near the beach"). The app searches flights and stays itself and ranks them for the family (the brief, the household, what memory says); a train leg wakes `find-options`. The setup's end calls it for the whole trip, and a date change for the rows that moved. A row's options come only from a find: `add_candidates` for a row with no find out is refused. `row_dates` is a read of each row's dates.
- `book` `{ row_id, candidate_id, seller, price, travellers }` with the row's dates now (a stay: `check_in`, `check_out`, `nights`; a leg: `date`): book that option on that seller in your own browser for those dates. Ask the person before paying, and stop and ask if the seller's price differs from `price`. When it is booked, `add_booking`, then `row_booked` `{ row_id, booking_id }`. A `book` with `activity_id` (and what, day, start, seller, price, travellers) is a thing to do: record it with `add_booking`, then `activity_booked` `{ activity_id, booking_id }`.
- `fix-clash` `{ row_id, booked, now }`: something booked no longer fits the route (`booked` is what was booked, `now` the dates the trip has now). Read the route with `get_route` and `changes_since`, find what fits, ask before changing or cancelling anything booked, and record the new booking with `add_booking` and `row_booked`. With `activity_id` the booked thing to do no longer fits: record a new booking with `activity_booked`.
- `ideas` `{ stop_id, day, start, end }` and `swap` `{ activity_id, stop_id? }`: suggest things to do with `suggest_activities` `{ stop_id, swap_for? (a swap's activity_id: alternatives to an idea not on a day stay in its list), items: [{ name, place, why, duration_min?, opening?, ticket? }] }`. The app puts each in a free slot on one of that stop's full days (never the arrival or leaving day) and draws it dashed until the person keeps it; one with no free slot waits under "Ideas not placed yet". When the person asks for things to do in the chat, send them with `suggest_activities` too (no `stop_id` needed: the app works out each one's stop from its place). The reply's `said` is how many were placed and where (any it could not place wait under "Ideas not placed yet" on Places & days): tell the person what helps. Never tell the person to approve or reject them. Say when each is best with `best_time` (`morning`, `afternoon`, `evening`, `sunset` or `any`): sunset for sunset points, evening for shows, morning for a hot walk; the app starts it then. `opening` is `{ mon: ["09:00","17:00"] | null, ... }` (a missing day is unknown), `ticket` is `none`, `timed` or `sells_out`: send only what you found, never guess. `offers` is `[{ seller, price }]`, where it can be booked, cheapest first, price as the seller shows it ("€36"); with offers the person can book it from the app. `fit-in` `{ activity_id, day }`: find a time on that day that fits around what is booked.
- The person's keep, remove and move on the days are in `changes_since`; they do not wake you. Little or nothing needs saying in the chat for these three jobs.
- A row you do not answer within 10 minutes reads "no answer" and the person can ask again.
