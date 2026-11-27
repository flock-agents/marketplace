# Trip Planner: architecture

The shared kit-app part is `docs/marketplace-guide/kit-app-architecture.md` in flock-agents/marketplace.

## This app

One app copy is one trip. `stops` is the public table (flights, trains, transit, stays, activities, food) the pages and agents read through `/api/_data/stops`. `bookings`, `places` and `status_checks` are private: written only by the app's own routes (booking import, geocode cache, status watch). No passport or ID numbers are stored.

Times are local wall-clock strings at the place (`YYYY-MM-DD`, `HH:MM`). A flight stop: `day`/`time` = departure, `end_day`/`end_time` = arrival, `place` = from, `to_place` = to. A stay: `day` = check-in, `end_day` = check-out.

### Operations

The agent works through three operations (`server/agentOps.ts` maps each to a route): `guide` returns the full guide text (`server/agent-guide.md`); `add_booking` posts one booking to `/api/bookings/import` and returns `{ ok, said }`; `record_status` posts one looked-up status to `/api/status` and returns `{ ok, changed, say? }`. The agent sends the `said` / `say` line word for word and nothing else. A refusal comes back as an error whose message is that line; a `record_status` refusal is for the agent only (fix the call or skip that check), never sent to the person.

### Bookings

One booking per provider + reference (`key`): sharing it again updates the booking and its stops in place, never duplicates. Each fresh stop is paired with the old one it updates (the stay with the stay; a leg by number and route, else by number, else unnumbered legs in order), so a stop keeps its id, its note, its pins and its status checks; only times, seat, status and places are rewritten, a place whose text changed loses that end's pin, and a title the person edited is kept while the route is the same. Old stops left over are deleted (with their checks); new ones come in as `changed`. A cancellation (an `add_booking` with status `cancelled`, or the watch cancelling every stop of a booking) marks the stops cancelled, and it is final: sharing that booking again answers `<provider> <REF> was cancelled; nothing changed.` and changes nothing; a different reference is a new booking. The first real booking clears the sample trip (the kit's Clear, one undoable change).

### The watch routines

Two app-relay routines, both in `server/watch.ts`, wake the agent with the same prompt and the same `checks` shape:

- `trip-watch`, daily at 07:00 (`dueChecks`): flights departing in the next 3 days and train tickets still waitlisted.
- `trip-watch-soon`, hourly at :05 (`soonChecks`): flights departing in more than 2 and at most 4 hours (so each flight is looked up about 3 hours before it leaves) that have no `status_checks` row from the last 2 hours.

Neither ever checks a cancelled booking or stop. With nothing due a routine wakes no agent and spends no model. Otherwise the agent looks each check up and calls `record_status`. The app decides what changed, most important first (cancelled > time > seat > gate); only the first change is said and only its fields are saved, so a change not yet said is said on the next check. A gate alone is said only within 6 hours of departure, and only when it differs from the gate last said. A flight delay that makes them late for the same day's stay check-in adds a line about it. The person hears only when something changed.

### Map sources

All free, no key. Pages use Leaflet 1.9.4 with OpenStreetMap tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`, attribution "© OpenStreetMap contributors"). Places are geocoded server-side with Nominatim (`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=...`), at most one request per second, with the generic `User-Agent` `FlockTripPlanner/0.1` (never the person's name, email or trip details). Every answer, hit or miss, is cached in the private `places` table so a place is asked once. A place that cannot be found falls back to the trip's town (setting `destination`) as `approximate`; a pin the person dragged is `exact` and never re-geocoded, even when a re-shared booking changes only the leg's destination (then only `to_place` is asked).

### Search

Everything under `server/search/`, mounted by `searchRoutes` in `server/index.ts`. The trip brief (`brief`; operation `set_brief`) says the place, dates, travellers, budgets and sites. `search` starts a run (`search_runs`): it hands the agent the search tool calls for what Flock's search covers (`search: [{tool, kind, query}]`: hotels for a stay, flights out and back for travel; the app never calls search itself) and wakes one `search-site` intent per booking site it does not. Options have one way in, `add_candidates`: the site jobs send theirs under their site, and the agent reads the search tool's answers itself and sends them with `site: "search"` (each offer filed under its seller, marked as a search price). The run waits for every site and for the search's `done` (`"search"` on `pending_sites`, never counted as missed), or its deadline. A search started from the Options page wakes a `run-search` intent to make the calls. Options are merged per listing (`candidates`, `dedupe.ts`), filtered (`filters.ts`), the top 15 marked finalists (`deep.ts`), looked at closer by a `look-closer` intent (`add_details`), then ranked (`rank.ts`: one model call over the stays' photos and reviews, `"model": true`; flights and trains in code). The top five show on the Options page (`#shortlist`); a run whose site jobs went quiet finishes at its deadline (a 5-minute sweep). Options the family turns down go to `rejections`. `activities` (public) holds things to do, the family's own and the agent's `suggest-activities` suggestions; the agent finds them (search tool places and web) and their pins are geocoded with this app's Nominatim geocoder (`geo.lookup`). When a stay search has finalists, the Map page shows them as price pins.

### Private tables

`bookings` (one row per provider + reference, `key`), `places` (geocode cache) and `status_checks` (every looked-up status and the line the person was sent), and search's `brief`, `search_runs`, `candidates` and `rejections` are private: written only by the app's own routes, hidden from `/api/_data`. No column holds a passport or ID number.
