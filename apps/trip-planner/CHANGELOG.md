# Changelog

## 0.2.0

- Search runs through the paired agent: the `search` operation returns the search tool calls to make (`search: [{tool, id, kind, query}]`, the same hotels and flights bodies the app sent before) and the agent sends each answer back with the new `add_search_results` operation (a resend replaces that search's options). A run waits for those answers as it waits for its site jobs. A search started from the Options page wakes a `run-search` job to make the calls. The app no longer calls search itself: `"search": true` is gone from `flock.app.json`. Things to do are found by the agent (search tool places and web) and pinned with the app's own OSM geocoder.

## 0.1.0

- First slice: stops, bookings, geocoded places and status checks; opens with a Munnar trip in December as samples.
- Search: a trip brief, stay and travel searches through Flock's search API and booking-site agent jobs, a ranked Options page, suggested things to do, and the stay finalists as price pins on the map.
- Needs Flock 0.24.0 or later (the release after 0.24.0-beta.2, which ships app search); the same minFlockVersion in flock.app.json, flock.marketplace.json and the catalog.
