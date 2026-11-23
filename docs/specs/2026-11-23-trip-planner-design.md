# Trip Planner: design

Date: 2026-11-23 · Status: draft for owner approval · Branch: `feat/trip-planner` (marketplace repo, off `v2`)

## Why

Searching for hotels and flights is the biggest pain in planning a trip. Finding the *right* hotel or flight makes or breaks everything after it, so **search quality is the deciding feature**. The owner wants the agent to search where the family already books, signed in as them, bring back a short list of options to review, and book the one they pick. Around that, the trip should keep itself in order: a full itinerary with a map, web check-in, and a watch on flight changes. It should also work for a trip the family has already booked themselves.

It is a family template on the WhatsApp-first Flock (Family Butler / PA per person), installed from the marketplace like the meal planner and family calendar.

## Goals

1. Hotel and flight search that finds the option the family would have picked themselves, ranked by the family's own rules.
2. The agent books what the family chose, with one confirmation, through the existing checkout.
3. An itemised itinerary in order: getting there (flight/train) → transit → hotel → activities → transit between hotels → getting back, with gaps flagged.
4. A map of the whole trip inside the app.
5. Web check-in and flight-change watching without being asked.
6. A trip already booked elsewhere is picked up from email and filled in the same way.

## Non-goals (for now)

- Clutter of many trip apps in the Apps list (owner: solve later).
- Booking transit legs (cabs, local transport): suggested only, booking offered, never automatic.
- Paid seats, meals, insurance and other add-ons, unless asked.
- Visa, insurance and passport-validity checks, expense splitting, fare alerts before booking (raised as ideas; not in this design).
- Changing or porting the existing `itinerary` template.

## Anti-goals (a failure even if it works)

- A shortlist of plausible but wrong hotels: over budget, below the rating bar, far from what they came to do, or with rooms that look nothing like the photos promise.
- Asking for details the trip does not need (e.g. passport for a domestic trip).
- Booking or paying without the family's explicit yes on the final total.
- Sharing one trip exposing the family's other trips.
- Paying for Google Maps.

## Constraints

- Marketplace kit app (`docs/marketplace-guide/kit-app-architecture.md`): React + Hono + SQLite per app copy, `@flock/app-kit`, manifest-declared setup, ops, routines, settings.
- **App owns its setup** (2026-11-23 direction): Flock asks the manifest's setup questions, stores replies word for word; the app's `apply_setup { household, transcript }` turns them into rows with one model call and code validation, and returns the read-back. All household facts are sent to the app.
- **Structured model calls** go through the app model endpoint (`"model": true` in the manifest), counted in the user's metered usage, with a daily budget per app. The cheap tier (DeepSeek V4 Flash) is text-only, so anything that looks at photos uses the balanced tier.
- Browser work (sign-in, logged-in search, booking, check-in) runs in the paired agent's built-in browser. Passwords and card numbers are typed by the person in the live view, never by the agent (smooth-logins scope). Payment follows the agent-checkout rules: always one confirmation of the full total; UPI QR or collect; hand the page to the person for cards and OTPs.
- Sharing is per app (Private / a group / specific people / anyone with the link). Rows inside an app cannot be shared separately.
- Messages on WhatsApp are plain: one line, a link to the app when there is something to review, never a card.
- Free map only: open-source map library and free OpenStreetMap-based tiles and geocoding, within their usage rules. No Google Maps API.

## Approaches considered

| | What | Trade-off |
|---|---|---|
| A | Grow `itinerary` into version 2.0 | One trip app, routing already points to it; but its tables assume one trip, existing installs need a migration and owner approval on rows they hold |
| **B (chosen)** | **New `trip-planner` template, one app copy per trip; `itinerary` left untouched** | Clean design, no migration; sharing a trip uses the existing per-app sharing. Cost: many apps over time (clutter later) and two trip-like templates until `itinerary` is hidden for new installs |
| C | Trip app + a separate headless "Travel Desk" app for search/booking/check-in | Two installs for one job; nothing else needs flight search |

All-trips-in-one-app was rejected by the owner because sharing one trip with someone outside the family would expose every trip.

Search sources (decided with the owner: quality over speed or cost):

| | What | Verdict |
|---|---|---|
| Browser only | Agent searches each site | Live prices but slow and bot-blocked: used only where nothing else reaches |
| Price API first | SerpApi Google Hotels / Google Flights for dated prices across many properties | Breadth fast and cheap; free plan listed at 250 searches/month (verify) |
| Web search API | Exa / Parallel | No dates or availability: used for activities, reviews, neighbourhoods, not prices |

**Decided: use all of them together**: a missed option can never be ranked. Price API for breadth, browser on every site the family named (Airbnb has no API coverage), web search for activities and reviews, then a signed-in check on finalists.

## The design

### One app per trip

- Template id `trip-planner`. Each copy is one trip, named "<Place> · <Mon YYYY>".
- Things that span trips are **not** in the app: traveller details, sites the family books on (including credit-card, airline and hotel points portals), stay preferences, budget habits. They live as household facts / app preferences in Flock and reach each new copy through `apply_setup`, so the second trip's setup asks only what is new.
- Each copy runs its own routines; they stop after the trip ends. Past trips stay as a record.
- PA routing: a trip request goes to Trip Planner (new copy) instead of Itinerary. Itinerary stays for existing installs.

### Starting a trip

Three ways in, all ending at the same app:

1. **Planning from scratch**: the person asks ("let's do Kerala in December"); the PA installs a new copy and the setup runs.
2. **Found in email, added without asking** (owner decision): when Email Desk sees a real booking confirmation (a PNR or booking reference from an airline, IRCTC, a hotel or booking site; not fare alerts, abandoned-cart reminders or offers) with a future date, the agent adds it to the matching trip (same place, overlapping dates) or creates a new trip copy. It then sends one plain line: "Added your Goa trip, 12–15 Dec (IndiGo + Taj Fort Aguada)." The trip has a Remove control. Bookings for other people are added with their names, and the updates go to the person whose mailbox it was. Cancellation and change emails update the trip.
3. **Shared in chat**: a forwarded email, a PDF or screenshot of a ticket or voucher, or a PNR + surname (looked up on the airline / IRCTC site).

An imported trip reads back what it found (where, when, who, what is booked) and the setup then asks only what is still missing.

### Setup (asks only what this trip needs)

Questions, each skipped when already known (from the household facts, an earlier trip, or the bookings found):

- Where, when, who is going.
- Budget: per night for stays; per person for flights.
- Kind of stay (hotel, Airbnb/homestay, resort, anything else that matters).
- Sites they book on, for stays and for flights/trains, including points portals. A points portal is just another booking site.
- Anything they already want to do or see there (must-dos).
- Traveller details, **only the fields this trip needs**: derived from the trip, not asked by a fixed list. Domestic flight: name as on ID (and date of birth only if the airline asks). Train: name, age, gender, berth preference. International: passport details and expiry. Frequent-flyer numbers and seat/meal preferences only when we book or check in. Asked just in time where possible.

`apply_setup` saves the trip, travellers, must-dos and preferences, and returns the read-back.

### Signing in

The agent signs in to each site the family named, in its built-in browser, once; the person types the password or OTP in the live view. Searches run logged out for breadth; signed-in only for the finalists (member prices, points prices) and for booking.

### Order of work

1. Setup.
2. In parallel: flights/trains search, and activity suggestions.
3. Activities approved by the family.
4. Hotel search, ranked by nearness to the approved activities.
5. Shortlists to the family to review.
6. Booking, one confirmation each.
7. Transit gaps filled with suggestions.
8. Routines: check-in, change watch.

### Activities

- Must-dos from setup go straight in (the person need not know exact names; the app resolves them).
- The agent suggests more using web search (Exa or Parallel): current guides, recent reviews, opening hours, filtered by the household facts (kids, elderly, diet). One line each on why and where.
- The family approves or rejects each; approved ones join the itinerary and map.

### Search and ranking: hotels

**Gather (wide):** price API for dated prices; the browser on every named site the API does not cover (Airbnb always); de-duplicate the same property across sites, keeping each site's price.

**Hard filters, in code, in this order:**
1. **Price within budget**: the first filter, so no deep look is spent on what they cannot afford. Only if nothing passes, show the closest "slightly over budget" options, labelled as such.
2. **Rating 8+**, per-site scale: Booking/Agoda ≥ 8.0/10; MakeMyTrip/Goibibo ≥ 4.0/5; Airbnb ≥ 4.7/5 (its ratings run high). Under ~20 reviews the rating is not trusted.
3. The family's must-haves from setup (e.g. kid-friendly, free cancellation if they asked).

**Deep look at the top 10–15** (signed in where the site has member or points prices):
- Recent reviews (last ~6 months), not just the average.
- Travel time to each approved activity and to the next leg.
- **Room photos**: actual rooms, not lobby or pool; the model judges them (balanced tier, images).
- Cancellation terms; the price as cash and as points where the site offers both.

**Rank** with one model call through the app model endpoint, against the family's order: rating, room photos, nearness to activities, then price as the tie-breaker. Top 5 shown, each with one line of why ("8.9, 12 min from Mattupetty, rooms look newly done, ₹1,200 under budget").

### Search and ranking: flights and trains

Same shape. Gather via price API (Google Flights) plus the named sites (airline sites, MakeMyTrip, IRCTC for trains). Filter by budget first. Deep look: total journey time, layovers, baggage included, arrival time against hotel check-in, points price. Rank and show the top options with a line of why.

### Shortlist

In the app, per search: photo, name, rating and review count, price per night and total (and points price where offered), cancellation terms, the site it is from, one line of why, and controls **Open listing / Shortlist / Not this / Book**. "Not this" feeds the next search. On WhatsApp: one plain line ("Found 6 stays and 4 flights for Munnar, take a look") with the link.

### Booking

- The person picks; the agent opens the option signed in, re-checks price and availability, and asks once with the final total from the site: "Book Tea Valley Resort, 12–15 Dec, 2 adults 2 kids, ₹20,400 on Booking (your Genius account, free cancel till 10 Dec)? Yes / No." If the site offers points, a coupon or pay-at-hotel, the question shows it beside the cash price.
- If the price or availability changed since the shortlist, say so and ask again.
- In a family group, only admins can say yes to a booking (money needs an admin).
- The agent fills guest and passenger names from the travellers; skips paid extras unless asked.
- Payment through the existing agent checkout (UPI collect or QR; hand the page over for card details and OTPs).
- After booking: the confirmation becomes an itinerary entry with its reference; a reminder a day before free cancellation ends.

### Itinerary

Ordered entries per day, by kind: **flight, train, transit, stay, activity, food**. Each has time, place (with coordinates), booking reference if any, status. The app flags gaps: no way from the airport to the first hotel, no stay for a night, no way between two hotels, no way back. Transit gaps get a suggestion ("taxi ~3h, ~₹3,500") with an offer to book a cab; nothing is booked automatically.

### Map (inside the app)

- An open-source map library (Leaflet or MapLibre) with free OpenStreetMap-based tiles, no key.
- Every itinerary stop as a numbered pin in trip order; legs as lines styled by kind (flight / train / road); a day picker.
- During a hotel search, the finalists show as price pins beside the approved activities.
- Coordinates: taken from search results where they carry them; otherwise looked up by name on a free OpenStreetMap geocoder by the app's server, slowly and within its usage rules, and cached in the app so no place is looked up twice. When a lookup fails, the pin falls back to the town, marked "approximate", and the person can drag it. Airbnb shows only an approximate area until booked; its pin is marked approximate and corrected after booking.

### Check-in and watching (routines)

- **Web check-in**: a routine fires when the airline opens check-in (per airline; often 48h before). With PNR and surname, it checks in, picks free seats together for the family, and sends the boarding passes on WhatsApp. Paid seats only if asked.
- **Watching**: airline and booking-site emails through Email Desk push, plus a daily status check for any flight within 72h. A delay, cancellation or gate change reaches the person as one plain message with what to do next (rebook options, telling the hotel about a late arrival).
- **Trains**: IRCTC PNR status; a waitlisted ticket is tracked until it is confirmed.
- All of these stop after the trip.

### The search eval (before the owner tests)

Search quality is the deciding feature, so it is measured before anyone tests it live:
- About 10 real trip briefs: Indian and international; family, couple, budget variations; at least one from the owner's own booked trips (with their permission, pointing at the confirmation emails).
- For each brief, the owner or the builder marks the options they would actually book. Score: do those land in the top 5?
- The same eval decides the ranking model: an LLM call vs a decision model such as Jev (TypeSafe AI), on these briefs rather than vendor numbers.
- Expectations are written from first principles before reading any prompt.

## Decided by the owner

- Search quality is the decider; search where they book; review-only shortlist; the agent books after they decide.
- Points: points portals are simply booking sites named in setup.
- Hotel order: price (early filter) → rating 8+ → room photos → near activities.
- Activities: both named by the family and suggested by the agent.
- Map in the app, free maps only, no Google Maps API.
- Already-booked trips are picked up from email and **added without asking**.
- One app per trip; clutter solved later.
- Traveller details asked only when the trip needs them.
- **Search APIs are paid by Flock:** one Flock-held key for the price API (SerpApi) and the web search API (Exa or Parallel), called through a small server-side proxy and metered in the user's usage like app model calls. Users set up nothing.
- **A trip created from email is private** to the person whose mailbox it was; sharing it with the family (or anyone) is one tap through the normal per-app sharing.
- **Passport and ID numbers live only in the trip app that needs them**, asked again on the next international trip. Only "has a passport, expires <Mon YYYY>" is kept as a household fact, so any trip can warn about expiry.

## Calls made in this design (owner can override)

- New template `trip-planner`; `itinerary` untouched for existing installs.
- Per-site rating thresholds (Airbnb 4.7, ~20-review minimum).
- Logged-out search for breadth; signed-in only for finalists and booking.
- Budget asked per night (stays) and per person (flights).
- Only group admins confirm bookings.
- Transit legs suggested, not booked.
- One plain WhatsApp line per shortlist, change or added trip.
- Ranking on the balanced tier because it looks at photos.
- Rating filter before deep look; top 10–15 get the deep look; top 5 shown.
- **Code runs the pipeline, the agent does the browser steps.** The app's server owns the order of work (as the planner's job routes do): it calls the price and search APIs, filters, ranks, and wakes the paired agent with one narrow job per browser step (search site X for these dates, check these finalists signed in, book this one, check in). The agent writes results back through app ops. This keeps search steps checkable and lets the search eval run without a live agent for the API parts.
- **Ranking: LLM only for now.** The eval measures it; a Jev comparison is added only if ranking turns out to be the weak step.
- **Boarding passes:** sent as a file where the WhatsApp channel supports attachments; otherwise a link to the pass in the app.
- **PA routing and hiding `itinerary` for new installs:** a separate change in the same release (family-butler / PA template), not in this app's branch.

## Platform dependencies

These come from other lanes and are not built here; the delivery order follows them:
- `apply_setup` and the app model endpoint (being built for the planner: flock-runner / marketplace-runner lanes).
- Email Desk per person (design awaiting approval) for import from email and change emails.
- Agent checkout (exists) and built-in browser sign-in (exists).
- An install path an agent can call to create a new trip copy (the PA installs templates today; reuse it).

So the first slice is the part that needs none of the pending lanes: **trips shared in chat (forward / PDF / screenshot / PNR) → itinerary → map → change watch by status check**. Email import joins when Email Desk per person lands; search and ranking come next with the eval; then booking; then check-in.

## Left to the builder

- Table design (trips, travellers, stops, bookings, shortlists, places cache, packing, budget), pages and nav.
- Which web search API (Exa or Parallel; check current pricing, figures conflict across sources) and the proxy and metering details for the Flock-held keys.
- Map library choice (Leaflet vs MapLibre) and the exact free tile/geocoder providers within their usage policies.
- How sites without an API are searched in the browser (per-site scripts vs the agent driving).
- Per-airline check-in opening times and flows; which airlines first.
- Daily model budget for the app.
- Order of delivery (suggested first slice: import from email + itinerary + map + change watch; then search/rank with the eval; then booking; then check-in).

## Amendment 2026-11-23: Parallel only (owner)

Parallel (parallel.ai) has its own Hotels and Flights APIs with live prices, so **search uses Parallel only**; SerpApi and Exa are dropped. One Flock-held key (`PARALLEL_API_KEY`) in FWS.

- **Hotels** (`/v1/hotels/search`, ~$5/1k, up to 40 results): hotels and vacation rentals for the dates and guests, nightly and total price, each seller's offer with its link, free cancellation, coordinates, photos, star class, amenities. Vacation rentals arrive in the same results.
- **Flights** (`/v1/flights/search`, ~$5/1k): itineraries with live fares, booking link, legs, stops and layovers.
- **Places** (`/v1/places/search`): attractions with coordinates, rating, opening hours (activity pins; OSM geocoding stays the free fallback).
- **Search** (`/v1/search`): activities, reviews, neighbourhoods.
- **Rating is two steps:** Parallel gives only a rating tier (fair / good / great / excellent), no number or review count. First pass keeps great and excellent (after the budget filter); the per-site numeric bar (8.0/10, 4.0/5, Airbnb 4.7/5, ≥20 reviews) is applied in the deep look, from the finalists' seller pages the agent opens through Parallel's offer links. Hotel details by token are gone.
- Placeholder prices: hotels 10, flights 10, places 5, web 5 credits.

## Amendment 2026-11-24: photos (owner)

Real Parallel answers (12–14 Dec Munnar test): 40 hotels in 2.4 s, offers mostly from Booking.com and Airbnb only, usually one photo each. The owner first paused ranking by photos, then kept it on since it is built: **the photo check stays** — one balanced model call with the finalists' photos (Parallel's plus those the agent collects on the booking sites), combined in code with rating → nearness → price; without usable photos or the model, that finalist is ranked in code and its why-line says photos were not checked. **Photos are shown** on every option: Parallel's and the agent's (URLs only, not stored, placeholder when a link has expired).
