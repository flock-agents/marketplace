# Trip Planner: architecture

The shared kit-app part is `docs/marketplace-guide/kit-app-architecture.md` in flock-agents/marketplace.

## This app

One app copy is one trip. `stops` is the public table (flights, trains, transit, stays, activities, food) the pages and agents read through `/api/_data/stops`. `bookings`, `places` and `status_checks` are private: written only by the app's own routes (booking import, geocode cache, status watch). No passport or ID numbers are stored.

Times are local wall-clock strings at the place (`YYYY-MM-DD`, `HH:MM`). A flight stop: `day`/`time` = departure, `end_day`/`end_time` = arrival, `place` = from, `to_place` = to. A stay: `day` = check-in, `end_day` = check-out.
