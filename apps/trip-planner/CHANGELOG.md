# Changelog

## 0.2.0

- Search runs through the paired agent, and options have one way in: the `search` operation returns the search tool calls to make (`search: [{tool, kind, query}]`, the same hotels and flights bodies the app sent before); the agent runs them with Flock's search tool, reads the answers itself and sends the options with `add_candidates` (`site: "search"`, each offer filed under its seller), the same operation the site jobs use. `add_candidates` also takes a seller site the run is not waiting for as extra prices instead of refusing the batch. A run waits for the search's last batch (`done`) as it waits for its site jobs, or its deadline. A search started from the Options page wakes a `run-search` job with the same steps. The agent guide now says to call `set_brief` on every change to dates, budget, travellers, travel mode or sites; to show only the app's shortlist, never raw search or website options; and to say where each fact came from, never a distance the data did not give. The app no longer calls search itself: `"search": true` is gone from `flock.app.json`. Things to do are found by the agent (search tool places and web) and pinned with the app's own OSM geocoder.

## 0.1.0

- First slice: stops, bookings, geocoded places and status checks; opens with a Munnar trip in December as samples.
- Search: a trip brief, stay and travel searches through Flock's search API and booking-site agent jobs, a ranked Options page, suggested things to do, and the stay finalists as price pins on the map.
- Needs Flock 0.24.0 or later (the release after 0.24.0-beta.2, which ships app search); the same minFlockVersion in flock.app.json, flock.marketplace.json and the catalog.
