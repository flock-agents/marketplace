# Trip Planner: architecture

The shared kit-app part is `docs/marketplace-guide/kit-app-architecture.md` in flock-agents/marketplace.

## This app

One app copy is one trip. `stops` is the public table (flights, trains, transit, stays, activities, food) the pages and agents read through `/api/_data/stops`. `bookings`, `places` and `status_checks` are private: written only by the app's own routes (booking import, geocode cache, status watch). No passport or ID numbers are stored.

Times are local wall-clock strings at the place (`YYYY-MM-DD`, `HH:MM`). A flight stop: `day`/`time` = departure, `end_day`/`end_time` = arrival, `place` = from, `to_place` = to. A stay: `day` = check-in, `end_day` = check-out.

### Operations

The agent works through three operations (`server/agentOps.ts` maps each to a route): `guide` returns the full guide text (`server/agent-guide.md`); `add_booking` posts one booking to `/api/bookings/import` (same provider + reference updates the booking and its stops, never duplicates; a cancellation marks its stops cancelled) and returns `{ ok, said }`; `record_status` posts one looked-up status to `/api/status` and returns `{ ok, changed, say? }`. The agent sends the `said` / `say` line word for word and nothing else. A refusal comes back as an error whose message is that line.

### The trip-watch routine

`trip-watch` is an app-relay routine, daily at 07:00. The app computes what is due itself (`dueChecks` in `server/watch.ts`): flights departing in the next 3 days and train tickets still waitlisted, never cancelled bookings. With nothing due it wakes no agent and spends no model. Otherwise it wakes the agent with the checks and their `stop_id`s; the agent looks each up and calls `record_status`, and the person hears only when something changed.

### Map sources

All free, no key. Pages use Leaflet 1.9.4 with OpenStreetMap tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`, attribution "© OpenStreetMap contributors"). Places are geocoded server-side with Nominatim (`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=...`), at most one request per second, with the generic `User-Agent` `FlockTripPlanner/0.1` (never the person's name, email or trip details). Every answer, hit or miss, is cached in the private `places` table so a place is asked once. A place that cannot be found falls back to the trip's town (setting `destination`) as `approximate`; a pin the person dragged is `exact` and never re-geocoded.

### Private tables

`bookings` (one row per provider + reference, `key`), `places` (geocode cache) and `status_checks` (every looked-up status and the line the person was sent) are private: written only by the app's own routes, hidden from `/api/_data`. No column holds a passport or ID number.
