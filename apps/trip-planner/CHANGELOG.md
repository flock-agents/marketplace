# Changelog

## 0.14.1-beta.3

- **Places that close after midnight work.** A bar open 18:00 to 02:00 refused every time and was never suggested. Its evening now counts up to closing, and the small hours belong to the night before.
- **A plan that takes a whole day can be moved.**
- **The way to a moved plan is measured from the plan that ended last,** not from a short one that started later inside it.

## 0.14.1-beta.2

- **Moving a plan never changes how long it is.** One that ends past midnight was cut to 15 minutes, and one moved so late that it would end past midnight was cut at 23:50. Both keep their length now, and the time editor shows the end it will have.
- **A departure during a booked late evening is flagged.** One that ends past midnight was read as over that morning, so a train leaving during it raised no warning.

## 0.14.1-beta.1

- **Free time never covers something still going on.** A short plan inside a longer one (a check-in at 13:00 during a 12:30 to 16:30 function) no longer makes the rest of the longer one look free, and neither does a plan that ends past midnight.
- **A plan that ends past midnight keeps its evening.** Nothing else is placed, moved or suggested on top of it.

## 0.14.0

- **No "Watch flights and trains" routine.** Flock looks flights and waitlisted trains up itself, for every booking it knows of, so the routine goes away on the update. One that was switched off here is done by Flock. "Trip news" stays.
- The flight looks an older version left with Flock are cancelled at the first start.
- Needs Flock 0.37.1-beta.9 or later (`minFlockVersion`).

## 0.13.3
- Release of the betas below as a plain version. Needs Flock 0.35.1 or later.

## 0.13.3-beta.3

- Needs Flock 0.35.1-beta.2 or later (`minFlockVersion`) for `useBackClose` in its component library.
- The phone's Back closes a stay's photos, instead of closing the app.

## 0.13.3-beta.2

The setup hands the agent what it needs to know, never words to send (owner 2026-12-21).

- `status` says what is still to find out, by its key, and why where it helps (the skill no longer repeats it); the agent asks in its own words. What was asked is kept by item, as before, never by text.
- The save that closes the setup answers `setup_closed` in place of `say`, `intro` and `instructions`: whether options are being found or everything is booked, and the dashboard with what it holds and its link. The agent tells the family what helps; the link goes exactly as given. Options that are found come as news; none found, none comes, and the note says so.

## 0.13.3-beta.1

The app hands the agent facts, never words to send (owner 2026-12-21: "Apps should not force a content ever"). The agent decides whether, what and how to say it, and may say nothing. Names, dates, times and prices are never changed.

- **Trip watch:** `record_status` answers what is new as facts (`about`, `changes`: cancelled, time, seat, gate), all of them at once (`arrives` only when it was reported), in place of a finished `say` line for the most important one. The routine's prompt says what they are for.
- **News from the app:** options on the trip, a finished search, and a booking a mail added, moved or cancelled wake the agent with `news`, through a routine of its own, **Trip news** (`trip-news`). The app posts nothing itself: `chat.say`, the `tell-person` job and the ready lines are gone. News waits while a wake fails or the routine is off, and goes with the next news or the daily run, bookings first, without what no longer matters (a booking whose day has passed, one cancelled or moved kept a day longer, options or a search more than two days old); turning the flight watch off no longer touches it. A booking moved to dates that clash with the route is news too, and says so. Prices keep their seller's own currency, and one that is not in rupees is not held against the family's budget.
- `add_booking`, `suggest_activities` and `change_route` still answer `said`, now as what was saved for the agent to tell from, not a line to pass on.

## 0.13.2
- Release of the betas below as a plain version.

## 0.13.2-beta.1

- The menu offer (`agentInterface.offer`) has a `tip`: the line Flock's guide says once, word for word, to offer this app ("Btw, planning a trip? Tell me where and when, and I'll line up travel and stay options that fit your family."). No other change.
- The offer also has a `tipSolo` for someone who lives alone ("...stay options that fit you."); Flock says it instead of `tip` to them.

## 0.13.1

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

- An empty time, traveller list or price shows "-" instead of a long dash.

- The maps use the Leaflet the component library keeps for its own Map (`src/pages/leaflet.ts`), so the app ships one
  Leaflet instead of two. The `leaflet` package is gone from `package.json`; `@types/leaflet` stays for the types.
- The lock takes lucide-react 1.54.0, as the other templates do. Together the deploy set is 4.50 MB, down from 4.74 MB,
  well under the 5 MB limit.
- Built with Flock's component library 1.17.0. Nothing changes on the pages. A customized copy whose code was changed: take
  `src/pages/leaflet.ts` and import `L` from it in its map files instead of `leaflet`. Needs Flock 0.34.0 or later.
- **Shape the trip without code.** An agent can now add the family's own fields to stops and things to do, write a page for any stop or thing to do (notes, a checklist, links), add whole lists of their own (a packing list, a budget) and pages beside the trip. All of it is the app's data, so later updates keep it and the copy stays updatable. Declared in `flock.app.json` `customize`.
- The four pages stay as they are and are locked: they can be renamed, never hidden, because the route, search, bookings and map work lives in them. A new name and the owner's own pages show in the tabs (`customPages` in `src/App.tsx`).
- Status on stops and things to do shows as a status with groups. New things to do start as a family idea, with a short "Before you go" page.
- The sample trip has a page for Eravikulam National Park and the Tea Museum.
- Tests send the viewer's app level when they edit a stop, as Flock does.
- Needs Flock 0.34.0 or later (`minFlockVersion`).

## 0.13.0-beta.1

- **One write per booking.** The trip writes its bookings and kept places to Flock's event store only; Family Calendar shows them from there (4.0.0 and later). The second copy it also sent to Family Calendar is gone, so a kept place with no booking reference no longer shows twice.
- **Copies already sent stay right.** An item Family Calendar got from the trip before this version is still updated when it changes, and taken off when the trip drops it. Nothing new goes that way.
- Same Flock as 0.12.1-beta.4 (0.32.0-beta.1 or later), which has the event store; the family's Family Calendar needs 4.0.0 or later to show the trip. Without the store, the trip would still send to Family Calendar as before.

## 0.12.1-beta.4

- Each booked flight is looked up once, about 3 hours before it leaves, instead of an hourly check. It still runs only while "Watch flights and trains" is on, and the separate "Check flights before they leave" task is gone.
- A search for stays or travel finishes at its deadline when a booking site never answers, without the app checking every few minutes.
- The Stays page lets go of "Reading the listings…" at the deadline without a timer of its own.
- Needs Flock 0.32.0-beta.1 or later.

## 0.12.1-beta.3

- Back to the 0.12.1-beta.1 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 0.12.1-beta.2

- Back to the 0.12.0 content: the changes since then are undone, only the version moves on.

## 0.12.1-beta.1

- The Route, Stays and Places & days page titles follow the app's own labels, as Bookings already did. They read the same by default.
- A saved stay's heart and its shadow take the theme's colours, so they suit the dark theme too.
- The trip's name and currency settings are in the catalogue and settings files the planner checks a request against, and those files are regenerated from the app's own server.

## 0.12.0

- **The trip goes into Flock's event store.** Each booking (flight, train, bus, stay, a booked ticket) and each place kept on a day is written to Flock's central event store, where every calendar will read from. It lands with whoever the app's chat belongs to: a trip planned in the Personal Assistant chat is the person's, one in the Family group is the family's. Flock 0.28.0 or later; the app declares `"events": true`.
- **One event per journey.** Each journey, stay and ticket is written by its own id and carries its booking reference (PNR), so the same journey read from mail joins it on its day instead of showing twice. A return flight on the same PNR as the way out keeps its own event. Kept places are `visit` events, with the trip's travellers.
- **What the trip drops comes off.** A cancelled or removed booking, or a place no longer kept, is cancelled in the store. A place kept again comes back.
- **The family calendar push stays.** Until the calendars read the store, the trip still sends its items to Family Calendar as in 0.11.0. Both writes are fine: the store merges them by the booking reference.
- **Flock's own checks, when it runs them.** Once Flock checks flights and waitlisted trains itself, the trip's own watch routines (trip-watch, trip-watch-soon) stand down, and the Bookings page shows Flock's latest seat and live status. Until then, both work as before.
- On an older Flock nothing changes: the app works as 0.11.0 did.

## 0.11.0

- **The plan's places go on the family calendar, booked or not.** Each day's places and things to do the family approved (a must-do, or an idea kept on its day) now go to Family Calendar on their day, at their time when they have one. A suggestion stays in the planner.
- **Every item says who is going.** Each item carries its travellers: a booking's passengers from its ticket, and for a thing not booked, the trip's (the names on its tickets).
- **What the plan lets go of comes off the calendar.** An item sent before that the plan no longer has (a route or day edit dropped it, an idea is no longer approved, a booking went) is sent once as cancelled. Before, a route edit left it on the calendar. Items that did not change are still not sent again.
- **What comes back goes back.** An item taken off and then back in the plan (approved again, re-added to the route) is sent once with `cancelled: false`, and Family Calendar 3.6.4 brings its event back.
- The app keeps all its pages, Bookings included, and stays private.

## 0.10.11

- **Another place for the trip, asked about once.** When it is not clear whether "Kerala" means switching this trip or comparing a second plan, Butler asks once. A second plan asks only what is new for that place, never the whole setup again. Asked which is better, Butler puts the plans side by side (dates, total so far, travel time, what is still open), and once the family picks one, asks whether to remove the other.
- **One app per trip name.** A trip whose app is already being made is not made twice.
- These used to live in Butler's own notes (Butler 1.13.0).
- The versions line up again: the app, the marketplace file and the catalog all say 0.10.11 (the app said 0.10.10, the others 0.10.8 and 0.10.7), and the catalog needs Flock 0.25.0-beta.10, as the app does.

## 0.10.10

- When someone joins, the app tells them how to use it: "Ask me "what's the plan" or to change a day."

## 0.10.9

- The setup status says when the trip is `usable` (its first real stop is on the route) and gives `share_with` (the travellers named on its bookings), so Flock can offer to share it "so they can look at the plan too".

## 0.10.8

- **A booking already made goes on the route during setup.** `row_booked` was not among the setup's tools, so marking the booked train on the Varkala route was refused while the trip was being set up (live), and the dashboard kept only the outline.
- **A route that is refused says how to fix it.** A part of the route in the wrong shape answered only "I can't use start in the route" (live: Butler sent the Varkala route four times and gave up). It now says the shape that part takes, such as `start is {"place": "<city>", "date": "YYYY-MM-DD"}`.

## 0.10.7

- **What was read of a hearted stay comes along with it.** A stay found again already has a few photos from the search, so the listing's own were not carried, and one hearted again by hand was skipped altogether (live Bali run: Villa Pacekan kept 5 of its 12 photos and none of its reviews, and asked to be fetched again). The listing's photos and reviews are now joined with what the search brought, the listing's first, whether or not the stay was hearted again.

## 0.10.6

- **A heart survives the stop being moved in the route.** Swapping two stops rebuilds the moved stop as a new row, so its hearted stays were not looked at when stays were found again (live Bali run: Ubud and Seminyak swapped, "Villa Pacekan" came back without its heart). A stay hearted on a row the route no longer has now carries its heart to the same stay found on a row since. A stay hearted at another stop still in the route is never taken.

## 0.10.5

- **A hearted stay follows the dates.** When a stop's dates move, its options are found again for the new dates. A stay hearted before and found again (the same stay by its name without filler words) keeps its heart and what was read of its listing, at the new price. One the new search does not bring back is not on the list.
- **"Fetch reviews" goes once a stay is read**; there is no "Refresh reviews". The stay's name ends in the link icon.

## 0.10.4

The Stays row's actions (owner, 2026-11-30).

- **A heart on each stay.** It keeps the stay on the stop's shortlist (`candidates.state` "shortlisted", `POST /api/compare/:row/save`). The Route page lists a stop's shortlisted stays under its stays line, each with its price a night, linking to the Stays page.
- **The stay's name is the link to its listing**, with a dotted underline. "View on Airbnb" is gone; the chevron beside the name (or a click on the row) opens the row.
- **"Fetch reviews" on each stay**, beside "Pick this stay". It reads that one listing (`details {id}`), read before or not. The header keeps a quiet "Fetch all reviews (N)" while more than one stay is unread. One read at a time for a stop, as before.
- **A leg by road reads as one.** A drive leg said "to choose · No way chosen yet" with a Find button that was refused. It now reads "By road: nothing to book", shows no Find, and is never the next thing to do.

## 0.10.2

- **An option found again shows again.** After a route change, a row's options are set aside as "found for the old dates". When the next search brought the same flights back for the same day, they stayed set aside and the leg said "Nothing found fits the family's budget and rating bar" (live Bali run, the leg out: 17 flights, none shown). An option found again for the row's dates as they are now is no longer set aside.

- **The map's stay card reads in dark mode.** Leaflet's popup is white whatever the theme, and the card's text is the theme's ink: white on white. The popup now takes the page's own surface and ink.

## 0.10.1

From the Bali dry run (2026-11-30).

- **A Wikimedia photo loads.** The agent sent each thing to do a `commons.wikimedia.org/wiki/Special:FilePath/…` link. That answers the original file, 5 to 7 MB each, over the photo route's 3 MB limit, so none of the 8 showed. The photo route now asks Wikimedia for the same file 960 px wide (`?width=960`), and reads a file's page link (`/wiki/File:…`) the same way. Photos already saved with such a link show without being saved again.
- **A flight goes to the airport that serves the stop.** After the stay was split into Ubud and Seminyak, every leg's flight search was refused (`bad_request`): the search takes airport codes and was sent "Ubud". Each end of a leg is now its name's airport, else the nearest airport within 120 km of where the geocoder puts it (Ubud and Seminyak: DPS).
  - Two stops the same airport serves are a drive apart: the leg is marked a drive with nothing to book, unless the person said how it goes.
  - A place with no airport the app knows goes to the agent's find-options job, never to a search that is refused.
  - The table of airports is small (72, with the cities that name them); it is the app's own, not a full list.
- **The Stays page on a phone.** Filters, sort and List/Map share one row (Filters is its icon), the stop's name is not repeated under its tab, and a photo is a little shorter. The page's subtitle is gone at every width.

## 0.10.0

Choosing a stay, from the live Wayanad run (2026-11-30). The Flock Assistant first built a side-by-side compare page in that one trip copy; this is that work brought into the template and reshaped into a listing page.

- **Stays page.** A stop's stay options as a vertical list, one row per stay: photos with arrows, the site and area, rating and review count, the room, what the listing offers, a guest review, price a night and the total, cancellation, a link to view it on its site, and "Pick this stay". A row opens in place for all its photos and reviews. Filters on the left: price a night, site, must-haves, and rating ("top half of its site"). List or Map view (a price pin per stay). A trip with several cities has a tab per city, and the filters are that city's own.
- **The route shows one line per stop.** "8 stays · from ₹4,305 a night" and "See all stays", which opens that stop on the Stays page. A chosen stay reads as before.
- **Listings are read on request.** "Get photos & reviews" wakes the agent's new `stay-details` job, which opens each listing and answers with `add_stay_details` (photos, rating, reviews, the room, its highlights, where it is). One read at a time: a second ask while one is out is refused, and the job is told to do the reading itself (two agent sessions read the same eight listings in the live run).
- **A Booking.com photo is saved as the page gives it.** Its address loads only with its signature (`?k=…`), which is for that size. The job said "the full-size image links", so the agent changed the size and dropped the signature: 40 of 60 photos never loaded. The job now asks for each address exactly as the page gives it; one that will not load is left out (and the agent is told), one saved earlier is not shown, and a photo that fails on the page is dropped from its stay.
- **Ratings are compared within a site.** Airbnb's guests rate near 4.9 of 5 and Booking.com's near 8.5 of 10, so sorting by rating put every Airbnb stay first. The Rating sort keeps each site's stays together, "Top rated" names the site, and the rating filter is the top half of each site.
- **A listing's own facts stand.** Once a listing is read, the search step's line about the stay is not shown beside it, and a must-have the listing offers is no longer "not listed" ("has pool" stood beside "Pool not listed").
- **A thing to do's photo is checked against the place.** "Giant swing" in Wayanad showed Bangkok's. A Wikipedia photo is now kept only when its article is within 100 km of the thing's own point, or names the stop's city. A photo sent later fills one that was missing. A photo the lookup saved before this check is asked about once more and cleared when its place refuses it.
- **A thing to do's photo comes from its own page.** The place search gives no photo, so 5 of 6 Wayanad suggestions (local businesses with no Wikipedia article) showed a placeholder. The app now keeps each suggested place's own page link and point from the search, and takes the picture the page names for link previews (never a logo or an icon, never a social profile's). A public spot with no page of its own (a dam, a lake, a viewpoint) still gets Wikipedia's picture: by its name, then by where it is (the nearest article within 1 km that shares a word of its name). A place with no page, or a page that names no picture, and no Wikipedia article still shows a placeholder.

## 0.9.4

From live run 6.

- **"When" says the stays' nights beside the trip's.** "4 Dec–6 Dec, 2 nights" read as Hyderabad's nights, which is 1 (the other is on the train home). When the stays hold fewer nights than the trip, it now reads "4 Dec–6 Dec, 2 nights (1 in Hyderabad)".
- **A skipped musts means no suggested things to do.** "No activities for now" still got six suggestions in Hyderabad at the setup's end. Musts skipped now places no suggestions.

## 0.9.3

From live run 5 part B (goa-in-january).

- **A booking always takes its leg, whatever the trip's travel modes.** The IndiGo flight out was added before the route was set, and `set_route` never linked it: the leg out was searched for trains. Now every live booking that holds no row links after `set_route`, `change_route` and the setup's route from the brief. Travel modes only steer searches for unbooked legs.
- **A way to travel said for one direction is that leg's.** "coming back on 26 Jan by train" had become the whole trip's `travel_modes: ["train"]`.
  - New `change_route { op: "set_mode", leg: "out" | "back" | row id, mode }` sets one leg's mode. A leg's options found another way are set aside, and a booked leg is refused.
  - The skill says to use it, never the trip's `travel_modes`.
- **Every must they name is kept.** "Pool and near the beach" was asked back as "a pool" alone. `near` is part of musts: "a pool, near the beach".

## 0.9.2

From live run 5 on 35871.

- **Travellers come from the ticket.** Every booking had got Butler's guess of three; the Hyderabad flight's ticket named four, Gowri too.
  - `add_booking` reads the passengers of the Family Calendar event its reference is on (`get_booking_travellers`, through Flock's app read). They replace what the agent sent.
  - When the agent's list disagrees, the reply says so: "Travellers from the ticket: … (not …)."
  - With no ticket to read (an older Flock, no calendar), the agent's list stands.
- **Who is asked back from the tickets.** The trip's who now names the tickets' passengers:
  - "3 adults, 1 child (6): Gowri Shankar, Shiva Shankar, Ankita Mishra, Agastya" when the counts agree;
  - "4 on the tickets: …" when they don't.
  
  A who confirmed before a ticket named others is asked back again. The skill says: never fill in travellers yourself, and never ask back "just you".
- **A stop's nights follow its booked legs.** Hyderabad still read the planned 2 nights, though it is entered on the 4th and left on the 5th.
- **Vague words are never a thing to do.** "something fun to do together as a family" had become an activity. A must-do that names nothing ("something fun", "anything nice to do", "things to do with the kids", "fun stuff") stays in the brief, but no activity is made from it.

## 0.9.1

From the final review.

- **F2: no request header makes an agent's call the person's.** `x-trip-person-words` passed Flock's proxy, so an agent could mark its own confirm or brief save as the family's. The header path is gone. Only `apply_setup`'s own in-process requests carry the person's words, marked in process and never by a header. A request with that header from an agent is treated as the agent's.
- **F5: `add_booking` provider parsing.**
  - A train is IRCTC's unless a booking site is named, so the same PNR from the mail import is one booking. Its own name and number go on the leg ("Kerala Express 12625").
  - Flight numbers split in any case ("IndiGo 6e 6404").
  - Travellers sent as counts keep the counts ("2 adults, 1 child (6)").
  - An "other" booking's title is never its provider.

## 0.9.0

From live run 4 on 35871. Both offers' new copies got no bookings, and both setups closed with nothing asked back.

- **`add_booking` takes the shapes Butler tried** (eight refusals in a row, all "I need the airline, railway or hotel name").
  - A one-leg journey may come flat (`from`, `to`, `depart_at`, `arrive_at` or `arrive_on` at the top).
  - The provider may come as `operator`, `airline`, `carrier`, `name` or `title`: "IndiGo 6E 6404" and the calendar's "Flight to Hyderabad, IndiGo 6E 6404" both read as IndiGo, flight 6E 6404. A train with none named is IRCTC's.
  - Travellers sent as counts read as "The family".
  - A refusal to the agent names the field and shows the exact shape to send. The person's own page gets the line alone.
  - The op description opens with the shape and says a refusal is for the agent to fix, never to pass on. The skill's offer section shows one example `add_booking` line.
- **A setup never closes on the agent's own word.**
  - Where, when and who can't be skipped.
  - The app keeps when each key was first asked: the time a status, Flock's setup-focus read or a save's `setup_now` listing it was returned. A new value saved as known is asked again.
  - `setup_confirm` of a key counts only in a turn the person's own message started (`ctx.askerMessageAt`, Flock's `x-flock-asker-message-at`) after that ask. Otherwise it is refused and the key stays known.
  - A save without `known` confirms a key only in such a turn. Otherwise the key stays known: in run 4, travellers saved in the "app is ready" wake had read as the person's answer to who.
  - Skips of the other keys follow the same rule.
  - The person's own page, and `apply_setup` (quotes checked against their lines), confirm as before.
  - On a Flock without `askerMessageAt`, the agent can't confirm or skip at all: such a setup closes only from the person's own page.

## 0.8.9

- **Staying with family is per stop** (review I3: "my brother's in Hyderabad" while Goa still needs a hotel). The trip-wide skip marked every unbooked stop and deleted Goa's options.
  - `change_route { op: "set_stay", stop, stay: "own" }` marks the stop the person named. `stay: "book"` gives it a stay to find again.
  - The trip-wide stay skip marks a stop only on a trip of one stop. On a trip of several stops it marks none.
  - A stop with a stay chosen, booked or being bought is never marked, and `set_stay` refuses it with a line.
  - Nothing found is deleted any more: a marked stop's options are kept, set aside (stale).
  - The trip-setup skill tells Butler to name the stop.

## 0.8.8

- **The trip-setup skill holds how a trip is filled** (Butler 1.12.0 moved these mechanics out of its SOUL). New sections:
  - **Filling the trip from a calendar offer:** `trip_offer_events`; `set_trip_name` with `auto`; `set_route` from home to where the way home arrives, a night train's night counting to the stop, and every booking's travellers; `set_brief`; then one `add_booking` per booking with its `ref`, `changed_at`, arrival day and travellers.
  - **Names and ages:** what comes from household facts against what comes from memory, and `household_fact` for ages.
  - **Another destination:** `replace: true` for a correction, or a new copy filled as known for a second plan.

## 0.8.7

- **A must-do's point is believed only near the trip** (live run 3 on 35871: the must-do "beach visit" was placed with "About 15432 km from Varkala: allow around 386 hours each way by road").
  - A must-do is looked up near each stop first ("beach visit, Varkala"), then by its own name.
  - A point more than 300 km from every stop is ignored. The must-do then goes to its stop (its only stop, the stop its name names, or the first) with no travel note.

## 0.8.6

- **A booked train keeps its departure time, and its arrival day when no time is known** (live run 3 on 35871).
  - What happened: Butler sent each train with `depart_at` and a date-only `arrive_on`, because the event had no arrival time. Linking a booking to its leg set the leg's times only when both were timed, so both Varkala trains and Hyderabad's train back kept no times at all.
  - With no arrival on the way out, Varkala's days ran from the route's planned 25 Dec (4 nights, counting the night train's night), so the PADDLE CULT stay booked 26–29 Dec read as a clash.
  - Now the leg takes its departure time and the arrival day (date only). The stop's days follow them, and the stay is booked, not a clash, whichever was added first.
  - A booking with no arrival day at all still leaves the leg as it was.

## 0.8.5

- **Re-spacing keeps the leaving day's cut-off.** An idea the app pushes later on a stop's leaving day now ends no later than 2 hours before the departure. If it no longer fits, it moves to another day of the stop, or back to "Ideas not placed yet".

## 0.8.4

- **A stay skipped is a stay with family: it is never searched** (live 35871: the family were staying at their brother's in Hyderabad, and the stay item was skipped. Even so, the setup's end searched stays, and the stop read "stay to choose" with five hotel cards).
  - While the setup's stay item is skipped, every stop with no booking is marked as staying with family or friends. It gets no stay search and no stay options, it is never the next decision, and it reads "staying with family".
  - A trip with its legs booked and its stays skipped closes as all booked.
  - Answering the stay again (`set_brief` with kinds or a budget) makes those stops searchable again.
  - A copy searched before this version loses its stay options once, at start.
  - The trip-setup skill says it: staying with family or friends is `setup_skip { key: "stay" }`.
- **A short stop's ideas go on its travel days** (live 35871: Hyderabad, one night from 4 Dec 15:00 to 5 Dec 21:05, had no full day, so all six ideas sat under "Ideas not placed yet").
  - Ideas now go into the free time of the arrival and leaving days: from 2 hours after the arrival, and up to 2 hours before the departure.
  - A stop's full days are filled first. Must-dos are still placed before the app's suggestions.
  - A travel day whose leg has no time is left out, as before.

## 0.8.3

- **The dashboard's intro goes in the family group too** (owner's rule changed; Flock 7a15ad144 sends a group's app link absolute and unsigned, and opening it signs in with WhatsApp or reuses a session). The closing save's instructions now say: send `say`, then `intro`, word for word, in the group or a DM alike, and the intro once. "never in the family group" is gone from the instructions and the trip-setup skill.

## 0.8.2

- **A setup that closes with everything booked promises no options** (live 35871: Varkala closed with every row booked, and the intro still said "The options will be on it in a minute"). When every leg and stay is booked, or a leg the family drives, the closing save searches nothing, so:
  - its `say` is "Your trip's all booked, I've put it together.";
  - its `intro` is "This is your <trip> dashboard: the route, bookings and things to do in one place. Here it is: <link>".
  - its `instructions` drop "The app posts the trip's options into the chat itself when they are ready."

  When any row is still to book, the options wording stays.
- **The family's own must-dos get a day first** (live 35871: "Jatayu rope car" was saved as approved with no day, while the app's suggestions were placed).
  - At the setup's end, each must-do goes on the emptiest full day of a stop before the suggestions are laid out. The stop is the trip's only stop, the one its name names, or the one within 50 km; otherwise the nearest stop.
  - A must-do farther than 50 km from its stop says the travel time in its why: "About 91 km from Alleppey: allow around 2.5 hours each way by road."
  - A must-do saved later (or on a copy already set up) is placed the next time the days are read.
- **The Route header says the trip's nights** (live 35871: "25 – 30 December · … · 3 nights", the stay's). When the trip runs longer than its stays, it reads "5 nights (3 in Varkala)", or "(N at the stops)" past three stops.

## 0.8.1

- **`add_booking` takes a stay the way Butler sends it** (live 35871: the PADDLE CULT Varkala stay was refused three times). A stay given flat now becomes the booking's `stay`, in any of these shapes:
  - name, title, hotel or property;
  - check_in / check_out, check_in_at / check_out_at, start / end, or a "leg" of two dates;
  - the Family Calendar event as it reads it: "Stay at PADDLE CULT Varkala", date, end_date, start_time, location.

  A stay with no provider is its own provider.
- **A leg's arrival with no time** (`arrive_at` as a date) is that day with no time, never an invented 00:00 (live 35871: the train back read "arrives 00:00").

## 0.8.0

- **A train card shows its tickets clearly** (owner, live 35895: a grey line "SL: WL 74 · 3A: WL 58 · 2A: WL 41 · checked 0m ago. SMVB TVCN Special. 06555.").
  - **Chips under the times.** One chip per class, coloured by status: available green, RAC amber, waitlisted coral, Regret or not bookable struck grey. Each shows its fare when known ("3A · WL 58 · ₹4,485").
  - **The family's classes first**, from the brief's new `train_classes`, else 3A, 2A, 1A, CC, EC. At most three chips, then "+2 more", then the check's age ("checked just now" under a minute).
  - **A headline.** When none of the family's classes has seats, a "Waitlisted" or "No seats" tag sits by the price, and Choose reads "Choose (waitlist)".
  - **The train's own name and number.** "SMVB TVCN Special" with "06555 · SMVB → VAK", never "Indian Railways", and the note never repeats them.
  - **Overnight, not halts.** "Overnight" replaces the job's halts count ("33 stops"); a day train shows none.
  - The server gives each train option `seats`, `seats_tag` and `seats_age`.

- **Things to do near each stop, on the days, when the trip is set up** (owner, live 35895: "Places and days are empty").
  - **What went wrong.** The suggest-activities job ran from the brief's place, "Kerala", 30 s before `set_route` (Varkala, Alleppey). Its ideas were Kerala-wide (Munnar, Thekkady, Kochi, Thrissur): 7 of 8 matched no stop, so they never reached a day.
  - **Now.** The setup's end also finds things to do near each stop: a `places` search near the stop, then the app's model call (task rank) picks up to six that fit the family (their ages, likes, must-dos), each with a why and when it is best. They are laid over the stop's days as suggestions, as `suggest_activities` places them.
  - **No region-wide job.** With search in code, the brief-wide suggest job no longer runs.

- **(a) Options are held to what was asked** (owner's live run on 35895: a ₹5,063 stay against ₹10–15k a night, and flights at ₹26,796 for three against ₹8k a person, were the top picks).
  - The find's top picks are only options that meet the brief's budget (a night for stays, with the new `stay_budget_min_per_night` for a range; a person for flights), its stay kind, and must-haves the data says are missing. The model picks among those.
  - What misses goes below, the nearest three, each labelled with how it misses ("₹8,932 per person, over your ₹8,000"; "₹5,063 a night, under your ₹10,000–15,000"; "a holiday rental, not a hotel"), on the card and as the option's `misses`.
  - When nothing fits, those nearest ones are the row's options, labelled.

- **(f) The setup ends the Meal Planner way** (today's Flock runs no manifest setup steps). The save that closes the setup answers `say`: "Give me a minute, I'm putting your trip together.", with instructions. The options message (d) goes out by itself (chat.say). The same answer carries `intro`: "This is your <trip> dashboard: the route, stays and travel options in one place. The options will be on it in a minute. Here it is: <app path>/?flock_scope=app#/route" (the link last, with no full stop after it) The link is built the way Meal Planner builds its own, from the app's base path. Butler sends it right after `say`, only in a person's own chat, never in the family group.
- **(c) A destination change switches this trip** (live 35895: "coastal Kerala instead for christmas & new year week"). `set_brief { place, replace: true }` switches a copy that holds no bookings. It keeps who's going, where they leave from, budgets, kinds and sites, and drops the old place's options, things to do, must-dos and near. A name the app made follows ("Kerala in December"). A copy with bookings is never switched: the line says to ask whether it is a second plan. The OTHER_TRIP line names both ways: `replace: true` for "X instead", a new copy to compare.
- **(b) Ask before mixing modes** (live 35895: trains down, flights back, never asked). When the legs' top picks mix trains and flights and the brief's `travel_modes` does not name both, the options message says so and asks: "Trains Bengaluru → Varkala are waitlisted, so I've shown flights too. Fly both ways, or go by train both ways?" (or "The legs mix trains and flights. …"). The setup skill saves the answer in `travel_modes` and finds again.
- **(d) The options message counts what landed** (live 35895: "Options for 1 stay are on the trip now" went out when trains and flights had landed too). It waits until no row of the trip is still being searched (the trains' jobs included). Then it lists each open row with its top three picks and their prices: a night for stays, a person for travel, and a train's best seats per class. It is held to (a): a row whose first pick misses says "nothing fits what you asked; nearest: …", each with how it misses.

## 0.7.1

- **Train options always carry their ticket availability.** The owner's rule (2026-11-30): "when providing train options, we need to always provide with the availability of tickets. Not just the time. It's not like flights where we can go ahead and book with just the time."
  - **The find-options job** reads each train's availability on the travel date, in the classes that fit the family. It sends it as `availability: [{ class, status, count?, fare?, checked_at }]`: AVAILABLE-n, RAC n, GNWL/WL n, REGRET or not bookable. It sends `[]` with a note when it could not read it.
  - **Stored on the train's trip.** A newer answer replaces the availability.
  - **Ranking.** Confirmed seats come first, then RAC, then not checked, then waitlisted. A train with none to buy goes last, labelled `not_bookable`, and its why says why. A train with no availability is kept, labelled `availability_not_checked`, and never ranked above one with known seats.
  - **The route reads options in their ranked order.** A train option carries `availability` and `availability_line` ("3A: Available 42 · 2A: WL 12 · checked 2h ago"). Past a day it adds ", may have changed".
  - **The card** shows that line beside the times.
  - **Why-line.** A train's why-line says its tickets.
  - **The group's options line** names each train leg's best tickets.
  - **The agent's instructions** say to give the availability, never the times alone.
  - **Every row's options are read in the app's ranked order, not as found.** This covers stays and flights too. Within a row, the current find's options come first and an older find's (stale, for other dates) after.
  - **Statuses** are read in the compact IRCTC forms too ("GNWL12/WL8", "RAC12", "WL22", "CNF", "PQWL5", "RLWL3", "TQWL4", "NOT AVAILABLE"), and a waitlist's count is its current position, after the slash.
- **A trip named from its place and month follows them** (live 35895: "Europe in December", then "in February actually"). When a save (`set_brief`, `set_route`) moves the trip's place or month and its name was made by Butler or the app itself from them (`set_trip_name` with `auto: true`, kept at the time it was made, review TP-8), the app renames it, "Europe in February", the way `set_trip_name` does (the `trip_name` setting: the Route header, the calendar push, the agent). Any other name, and one the person set in Settings, is kept. The new name, and every `set_trip_name`, also renames the app's display name in Flock (`platform.app.rename`, Flock 7abcb6cc1). The id and URL stay. On `name_taken`, an older Flock (`unavailable`) or a failure, the app keeps its own name, logs it, and the save never fails or waits.
- **New brief dates move a route set to the old ones, when the trip keeps its length.** The brief's dates change, the route had exactly the old dates, and nothing on it is booked or timed. If the new dates have the same number of nights, the whole route shifts (start, end and every stop), and `when` is saved as the new month. If the number of nights changes (Dec 10–20 to Feb 10–15 with Paris 4 + Rome 5), the route stays. `when` is then asked back as the new dates, and the route is set again through `set_route`, whose checks refuse nights that don't fit. A first brief, or one with other dates than the route's (a stay's last night), never moves it. A sample route is never touched.
- A save's `setup_now` says to ask from it "unless your setup-focus block says you already asked and nobody has replied", and the setup skill says the same: Flock's held line (you asked and nobody has replied, so ask nothing this turn) wins over a save's setup.
- **The group's lines reach the group** (Task 13; found live in the sims). The setup's "Options for … are on the trip now." and `booking_changed`'s cancel, "now leaves" and "on the trip now" lines are said in the app's own chat with `platform.chat.say` (Flock Task 12, SDK 0.8.0): the exact line, no model call, plain on WhatsApp. The tell-person intent had run in its own session and only became an owner notification. It is now the fallback when chat.say is missing (an older SDK) or answers not ok, logged.
- The manifest declares `"chat": { "say": true, "placement": "side" }` (the chat panel's placement is kept beside it). The once and one-line-per-push guards are as before.
- A new train taken from the family's mail lands its departure on its leg (and its arrival when known, or from its arrival-day item), so the trip's dates follow it (sims s7c).
- A cancelled leg never pulls a booked stay's dates: the leg it opens keeps its day, and the stay beside it stays booked, with no clash (sims s7a).
- `set_route` with the same places keeps the existing rows (ids, options, a find under way), matching places as `add_booking` does ("Bangalore" for Bengaluru, a way home to Yelahanka). Only rows that changed are new (sims: Butler's repeat set_route after the setup rebuilt the rows, and the setup's find jobs answered "no such row").
- A new train taken onto a leg replaces times the leg kept from a cancelled train (its departure now, its arrival from its arrival-day item). Rows are kept only for the same name or one known city or station group, never for names that share a word ("Goa", "North Goa").

## 0.7.0

Needs Flock's receive call (Task 10: `receives` in the installed package's manifest); an older Flock never calls it.

- **A setup that closes with no route builds it from the brief, and never finds for the sample trip** (Task 6b sim, round 3: Coorg asked for in chat; Butler saved the brief and confirmed every item but never sent `set_route`, so the setup's find searched the sample route: "No trains connect Bengaluru and Budapest"). At the setup's close, a trip with no stop of its own gets home → the place (its nights from the dates) → home from the brief, the sample trip cleared in the closing save's name; a find never takes a sample row.
- **A setup with nothing to find has no line to say later** (Task 6b sim, round 2: Varkala closed its setup with every row booked; after a cancellation's find landed a train, the group also got the setup's "Options for 1 journey are on the trip now." after the cancellation's own line). A setup's find that started no row marks its line spent.
- **A start a year gone is refused as the wrong year** (Task 6b sim, round 2: "15 to 18 January" said on 30 Nov 2026 was saved as 2026-01-15). `set_brief` refuses a start date 300 or more days gone and names the year it falls next, so the agent saves it again.
- **A leg the family takes by train gets no flight cards** (Task 6b sim: Coorg "by train" showed flights on both legs, from the find-options job). The job's payload says `ways` (`["train"]`, or the leg's own train/bus/ferry mode), and a flight a job sends back for such a leg is dropped in code. With flights wanted, or nothing said, every kind still comes through.
- **A booking's cancellation, change or new booking reaches the trip, in code** (owner 2026-11-29: "any event should sort of propagate to the appropriate action to the live apps"). The manifest declares `"receives": { "op": "booking_changed", "kinds": ["event"] }`, so Flock posts an Email Desk push's items to the new op `booking_changed`, which answers `{ taken, ignored }`. No model call is made, and nothing wakes the agent for an item it ignores.
  - **Ours.** An item is this trip's when its ref or any `match` value (PNR, confirmation number) is one of its bookings' refs.
    - A cancellation takes the booking off its row: the row opens again, `find` runs for it, and the group hears one plain line ("The train on 25 Dec (16526 Bengaluru → Varkala) is cancelled. Other ways to go are being found and will be on the trip.").
    - A change under the same ref (a later `changed_at`, or none) moves the booking's dates and times. The leg holding it takes the new times, the stops beside it follow, and the rows whose dates moved find again; booked rows are kept. There is one line only when a date or time moved.
    - A repeat with nothing new, or an older `changed_at`, does nothing.
  - **New.** A new item is taken only when it fits the route: its date is within the trip (± 3 days), and its title, place and notes name the one leg (on its travel day) or stay it books. It must also say whether it is a train or a flight, and give a departure time (a stay: its check-out). It goes in through `add_booking` and books its row ("The train on 29 Dec (Varkala → Bengaluru) is on the trip now."). An item that does not book a row is not kept.
  - **Everything else** (a school play, a Mumbai flight, other dates, a deadline) is ignored, with no side effects.
  - At most one group line per push.
- Review fixes (2026-11-30):
  - **The booking's other day.** An item from the same mail on the booking's other day (a hotel mail's check-out item, a night train's arrival item) never moves the booking. It only fills a check-out or arrival the booking lacks. An item on no day of the booking is `ignored` and logged.
  - **Round trips.** A round trip's moved return under a new ref is found by its PNR.
  - **New stays** are taken from their check-in day's item; the next item of the booking sets the check-out.
  - **Stay dates follow the booking.** A booked stay's later check-in or check-out moves the plan's nights (and the trip's start or end) with it, so no clash is left, and the rows that moved find again.
  - **The cancel line.** It promises options only when a find started for the row ("Other ways to get to Varkala…", "Other places to stay in Varkala…"); otherwise it only says what was cancelled.
  - **New journeys.** A new journey must name both ends of the leg.
  - **No writes for an ignored item.** Take or ignore is decided before anything is written.
  - **Who changed it.** These writes read as the email's (an agent), never the person's.

## 0.6.0

- **`find { row_id?, ask? }`: the app finds a trip's options itself** (spec rev 3, owner 2026-11-29: "App gets options in JSON from LLM call or search API call … We use it to build cards."). The Find button and the new op are one handler. A flight leg or a stay is one `platform.search` (`flights` / `hotels`; the manifest declares `"search": true`) and one model call (task `rank`) that picks and orders the options with the family's likes (the brief, the household's names and ages, a short memory search) and `ask`, their words ("cheaper", "near the beach"). Prices come only from the search. Without `row_id`, every leg and stay still to book; booked rows never. A train leg goes to the `find-options` job as before, its payload gaining `likes` and `ask` and its instructions one line (fit this family from what you know of them); so does a leg of unknown mode the flights search finds nothing for, and every row on a Flock with no app search ("Search is not available on this Flock."). A failed search leaves the row saying why.
- **The setup's end finds the options.** The save that closes the setup's last item (`setup_confirm`, `setup_skip`, `set_brief`, `apply_setup`) starts `find` for the whole trip once, and `status` is `done`: the "fill the route now" turn (`act_now`) is gone. When the options are on the trip, the group hears one plain line ("Options for 3 journeys and 2 stays are on the trip now."), no link.
- **A date change finds again** for the rows whose dates moved (`set_brief`, `change_route`, `set_route` after the setup), booked rows kept.
- **Removed: Butler filling a row itself.** `add_candidates` for a row answers a find only: with no find out it is refused ("call find"). A find's late answer for old dates is still kept, stale. `row_dates` stays a read. The setup tools trade `add_candidates` for `find`; the op descriptions, the setup skill and the app's instructions say to call `find` for a leg or stay on the trip and never to show options straight from the search tool.

- **Must-haves the data cannot show never drop a stay** (owner ruling 2026-11-30). Hotel search results carry no amenities: a stay is dropped only when its data says it lacks one (cancellation terms), else kept and its card says so ("Pool not listed"); the model's ranking weighs them. A row whose options the filters all drop says "Nothing found fits the family's budget and rating bar." and is not options; the setup's group line counts rows with cards.
- A leg with no mode follows the brief's ways to travel: train only is the find-options job, flight only the flights search, both run the search and the job.
- The model's `why` never carries a price, an amount or a number the search did not give.
- The setup's find survives a restart: on boot it finds again for the rows still waiting, then tells the group once.

## 0.5.1

- A booking matches its leg by the city's stations too: Yelahanka, Yesvantpur and KSR are Bengaluru; Kacheguda and Secunderabad are Hyderabad (Task 6 sim: the Hyderabad train home to Yelahanka never linked, so the leg home stayed open and from was asked).
- A save while the setup is open (`set_route`, `set_brief`, `add_booking`, `change_route`, `setup_confirm`, `setup_skip`) answers with `setup_now`: the setup as it stands after it, to ask from (Task 6 sim: the focus read when the copy was ready still listed from after the bookings went in).
- A half-answered question says to ask only the part not saved: "From Bengaluru" leaves only the way to travel (Task 6 sim: Coorg was asked the whole "Where will you leave from…?").
- **A trip they drive.** `travel_modes` takes `drive`. When the family only drives, every leg with nothing chosen or booked becomes a drive (`mode: "drive"`), which has nothing to book: `from` is answered, no fare is asked, `row_dates` and the fill step leave those legs out (Task 6 sim: Coorg's "We'll drive from Bengaluru" could not be saved, so from was skipped and the legs stayed open with no options).
- The setup skill reads `status` again after saving what is known, so the bookings just added count (Task 6 sim: Hyderabad, flight and train booked, was asked where they leave from).
- The setup skill asks nothing while the copy is being made: what the offer and memory hold is saved first, then `status` asks only what is still needed (Task 6 sim: "who's going, and where will you be leaving from?" before the app, then who asked back, and from not needed on a booked trip).
- The Route header shows children apart, with their ages: "2 adults, 1 child (6)", never "3 adults" (the shortlist's trip gives `adults` and `children_ages` beside the head count).
- The setup asks the trip's dates back as the travel runs (the route's dated start and end first, then the brief's): Christmas in Varkala is "25 Dec–30 Dec, 5 nights", even when the brief was given 29 Dec.

## 0.5.0

Needs Flock 0.25.0-beta.10 or later (a new copy per trip, and its setup in the group the yes came from). The floor moves to the next stage release when this lands.

- **Its own setup** (Flock's app setup: `agentInterface.setup` and `offer`). Butler offers it as "Planning a family holiday" (third) and runs it with the published `trip-setup` skill. Each question (where, when, who, from, stay, fare, musts, sites) is known, confirmed or skipped (private `setup_items`). `set_brief` and `set_route` take `known: [fields]` for what came from the Family Calendar offer or Butler's memory. Those are asked back, and only the family's yes (`setup_confirm`) or their correction (saved again without `known`) confirms them. `setup_skip` leaves one. `status` answers `{ done, focus, act_now? }`: the ask-backs, then only the questions this trip still needs, in one short message. A booked journey or stay asks no from, stay, fare or sites. It is done only when every needed item is confirmed or skipped. With something still to book and nothing looked for yet, it stays open one more turn with `act_now` to fill the route.
- `apply_setup { transcript }` (the setup's `read`): one model call reads the setup chat for answers Butler did not save. Only a value quoted from the family's own lines is saved, as confirmed, each on its own.
- Model calls are counted under their own tasks (`model.tasks`): stay ranking is `rank` (300 an hour, 1500 a day), so a burst of searches is not held to the default 60 an hour, and `apply_setup` is `setup` (60 an hour, 300 a day).
- **Trip dates follow the travel.** The Route header and the start and end rows read the first leg's departure and the last leg's arrival when those legs have them, else the stays' dates. Christmas in Varkala (night train out 25 Dec, PADDLE CULT 26–29 Dec, train back arriving 30 Dec) reads 25–30 Dec, not 26–29 Dec. Hyderabad (flight 4 Dec, overnight train back 5 Dec) reads 4–6 Dec.
- **Butler fills a route row itself** (owner 2026-11-29). The new read `row_dates {row_id?}` gives each row still to book with its dates and `for_dates`. `add_candidates {row_id, for_dates, items}` with no Find out for the row is taken for the row's own dates, and refused with a line naming them for other dates. A Find's late answer is still kept, stale. The setup's fill step (`act_now`) now says: "Fill the route now: for each row in row_dates, search it with Flock's search tool and send the options with add_candidates". The setup tools gain `row_dates` and `add_candidates`. The Find buttons work as before.

## 0.4.3

- A booking linked to a leg gives the leg its times (both known), as a chosen option does, so the stop after an overnight train starts the day it arrives and its stay books the stop without a clash; the train back then books the leg on. A leg it timed gives the times back when the booking goes. The guide says how a stop's nights count (from the day the way in leaves to the day the way on leaves). Live: Christmas in Varkala showed the PADDLE CULT stay as a clash and the 29 Dec train back unlinked.

## 0.4.2

- `set_route` ends the sample trip first, as the first booking already did: a trip app made for a real trip (Butler filling it from the Family Calendar) never keeps the sample Budapest/Prague/Amsterdam stops beside the trip it was set to.

## 0.4.1

- **A sensible trip name** (owner 2026-11-29: "a nice name, not a formula"). A `trip_name` setting the agent sets with the new `set_trip_name` op ("Eurotrip in summer", "Christmas in Varkala"; a list of places is refused) and the person can change in Settings (theirs is kept). The Route header, the calendar label and its notes ("Part of <name>") use it first. Without one the app names the trip itself, read naturally: one stop's place, one country, one continent, else "<first stop> & N more", with the trip's month ("Europe in June", "Varkala in December") or "trip" when it has no dates. The geocoder now keeps each place's country (once, also for a place found before). The agent's instructions say to name the trip like a person would and give the app the same name.
- Option cards like a flight list, prices in the person's currency, no row reads "later", moving things between times, Change beside Book, and the photo checks (tasks 16–21 on this branch).

## 0.4.0

- `add_booking` takes `changed_at`, the source's own time (a mail's, a calendar event's): that booking's calendar push carries it, so a booking filled from the calendar never looks newer than its mail and never reads as moved. A booking made in the app keeps the app's time. Prices with no currency show the plain number (never ₹); a placed activity with no stop of its own is a map point of its day's stop; the photo proxy gives up a host lookup after 3 s and serves a kept photo without one.
- Booked legs, stays and tickets go to the family's calendar: after each booking change (a booking shared, changed, cancelled or removed, a row or activity booked, a route change) the app sends one Family Calendar item per booked route row and per booked activity through Flock's gate (`platform.family.importEvents`, source `trip:<app id>`; the manifest declares `"family_push": true`). Each item's ref is `trip:<app id>:<row id>` (`trip:<app id>:act:<activity id>` for a ticket), its match the booking reference and flight or train numbers without spaces (`ABC123`, `LH763`), its title "Flight to Budapest, LH 763", "Train to Prague, RJ 1041" or "Stay at Hotel Josef", its notes "Part of the <trip> trip", and its `changed_at` the booking's own update time; a cancelled booking sends `cancelled: true`. Items wait in the private `calendar_pushes` outbox and only what changed is sent (at most 50 items and 32 KB a call). A push that fails (no family yet, an older Flock that answers 404, a refusal) never stops the booking being saved: it goes with the next change.

## 0.3.0

- The trip is a route, built and changed from the chat: `set_route` lays out the start, a leg between each pair of places, the stops with their nights, and the end; `change_route` adds a stop, removes one or sets its nights; `changes_since` tells the agent what the person edited, since person edits never wake it. The app has no stop editor. Three tabs replace Itinerary and Options: Route (each stop and leg with its state, "to choose", "to book" or done, and a nights bar that shows what a chosen leg moves), Places & days (things to do placed in the days of each stop, with Ideas, Swap and a clash shown when a booking no longer fits) and Bookings. Options are found per row: "Find options" and "Find stays" wake the `find-options` and `find-stays` jobs, which send their results with `add_candidates` (`row_id`, `for_dates`; options for dates a row no longer has are kept but marked stale). "Choose" fixes an option on its row and moves only the two stops the leg touches; the trip end never moves without the person's confirm. "Book on ..." wakes the `book` job, which records the booking with `add_booking` and then `row_booked` (or `activity_booked` for a thing to do); a booking that no longer fits wakes `fix-clash`. `suggest_activities` takes `offers` (seller and price) so a thing to do can be booked from the app. Opens with a Europe route (Budapest, Prague, Amsterdam, Paris, 28 Oct to 10 Nov) as a sample.
- A copy installed before this version keeps its trip: at the first start after the update its old stops and trip dates become a route (start, leg, one stop per place it stays at, leg, end), its stay options attach to the stop, and every booking attaches to its row as booked. Nothing old is deleted, it runs once, and a copy that already has a route is left as it is.
- Route reads one amber row, the next decision ("to choose"); every other undecided leg reads grey "later", a stay shows no status until both its legs are chosen ("stay to choose"), and a leg is titled with its date ("Budapest → Prague · 31 Oct") and marked with a dot until it is chosen. Find on a row already searching says "Still searching. Options will show here."
- A map sits beside the route on the Route tab (above it, compact, on a phone): the route's stops by number, the start and end place, and each leg as a line, dashed until chosen; tapping a stop's pin opens its row. Places come from the app's geocoder only; one it has no point for is listed under the map. The app fetches and keeps OpenStreetMap's tiles itself and serves them at `/api/tiles/:z/:x/:y.png`, since the page may load images only from the app (8 s timeout, images only, the cache stops growing at 50 MB).
- Ideas sent from the chat with no stop are placed too: the app gives each its stop (the trip's only stop, the stop its place names, or the one within 50 km) and puts it in a free slot of that stop's days. One it cannot place shows on Places & days under "Ideas not placed yet" (on its city, or the nearest one) with Add to a day, Keep, Swap and Remove. Ideas left unplaced before this are placed the first time their city's days are read. `suggest_activities` replies with a `said` line saying how many were placed and where; nothing asks the person to approve or reject.
- Things to do carry when they are best (`best_time`: morning, afternoon, evening, sunset or any), and the app starts them then: a sunset point about 45 minutes before sunset there. Older ideas named for the sunset are moved to it once, unless the person placed them. Free time within one part of the day is named for it (Free morning, Free afternoon, Free evening); longer free time reads "Free from 13:00", and a walk or a cab ride (an estimate) shows between two things that both have a place. The app leaves time for that way between the ideas it places, spaces out ones it had put back to back (or puts them back in the list), and marks a tight change between the person's own instead of moving them.
- A find that found nothing reports back: the `find-options` and `find-stays` jobs send `add_candidates` with `items: []` and a one-line note, and the row shows "No options found: {note}" with its find button.
- Needs Flock 0.25.0 or later (the release with the chat blocks the route pages use); the same minFlockVersion in flock.app.json, flock.marketplace.json and the catalog.

## 0.2.0

- Search runs through the paired agent, and options have one way in: the `search` operation returns the search tool calls to make (`search: [{tool, kind, query}]`, the same hotels and flights bodies the app sent before); the agent runs them with Flock's search tool, reads the answers itself and sends the options with `add_candidates` (`site: "search"`, each offer filed under its seller), the same operation the site jobs use. `add_candidates` also takes a seller site the run is not waiting for as extra prices instead of refusing the batch. A run waits for the search's last batch (`done`) as it waits for its site jobs, or its deadline. A search started from the Options page wakes a `run-search` job with the same steps. The agent guide now says to call `set_brief` on every change to dates, budget, travellers, travel mode or sites; to show only the app's shortlist, never raw search or website options; and to say where each fact came from, never a distance the data did not give. The app no longer calls search itself: `"search": true` is gone from `flock.app.json`. Things to do are found by the agent (search tool places and web) and pinned with the app's own OSM geocoder. One copy is one trip: `set_brief` refuses another place, or dates that neither overlap the saved ones nor move by at most 3 days, on a copy that already holds bookings, real stops or search options (`code: "OTHER_TRIP"`, its line naming the trip this copy is for and saying to ask the Flock Assistant for a new Trip Planner); a new place on a copy with nothing in it yet starts a fresh brief, clearing the fields not sent and the things to do, and the answer's `cleared` names them. Booking sites, points portals too: the app knows HDFC SmartBuy, MakeMyTrip, Booking.com, Airbnb, Agoda, Cleartrip, Goibibo, IRCTC and ConfirmTkt by their usual names (`server/search/sites.ts`); `set_brief` stores a named site as its id, an unknown one as given, and a `search-site` job is told the site's name, link and note (sign-in, points, read-only); the guide says to add any site the person names and search it, never to send the person to do it. Distances are the app's own: a stay with coordinates gets `distance_km` and `from` (straight line to what the family wants to be near, brief `near`, else the nearest approved thing to do, else the place's centre), on the Options page and in the new `options` operation, which gives the agent the shortlist with where each fact came from; the brief's save geocodes the place, `near` and unpinned must-dos, and sample rows never count.

## 0.1.0

- First slice: stops, bookings, geocoded places and status checks; opens with a Munnar trip in December as samples.
- Search: a trip brief, stay and travel searches through Flock's search API and booking-site agent jobs, a ranked Options page, suggested things to do, and the stay finalists as price pins on the map.
- Needs Flock 0.24.0 or later (the release after 0.24.0-beta.2, which ships app search); the same minFlockVersion in flock.app.json, flock.marketplace.json and the catalog.
