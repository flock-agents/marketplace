# Trip Planner: guide for the agent

This app holds one trip: stops on an itinerary and a map, and the bookings behind them.

## Importing a booking
When the person shares a ticket, booking email, PDF, screenshot or a PNR for this trip, read it and call `add_booking` once per booking. Look a PNR up on the airline or IRCTC site first.

- `kind`: `flight`, `train`, `stay` or `other`. `provider`: airline, railway or hotel. `ref`: the PNR or booking reference. `travellers`: names, at least one. `source`: `chat`, `email` or `pnr`.
- Flights and trains need `legs`: `{ number?, from, to, depart_at, arrive_at?, seat_status? }`. Times are local at the place, `YYYY-MM-DDTHH:MM`. A stay needs `stay`: `{ name, address?, check_in, check_out, check_in_time? }`, dates `YYYY-MM-DD`.
- Sharing the same booking again, or a change or cancellation email for it, uses the same provider and reference: the app updates the one booking. For a cancellation send `status: "cancelled"`.
- Never guess a time or reference: ask the person for what is missing.
- Never record passport or ID numbers.

## What to say
The app answers with a `said` line (or a `say` line when it refuses). Send the person that line word for word and nothing else.

## The watch
A watch wake lists `checks`. Look each one up and call `record_status` once with its `stop_id`. When the answer has a `say` line, send it word for word; otherwise send nothing. A refusal is for you: fix the call or skip that check; never send it to the person.

## Searching stays, flights and trains
When the person asks to find stays, flights or trains, save what they said with `set_brief`, ask for anything in its `missing` list, then call `search` with `kind` `stay` or `travel`.

- `search` answers `{ ok, run_id, sites, search, next }`. `search` lists the calls this app wants from Flock's search tool: `[{ tool: "search", id, kind, query }]` (hotels for a stay; flights out and back for travel; none for trains only).
- Call Flock's `search` tool once per entry, with its `kind` and `query` exactly as given. Send each answer with `add_search_results`: `{ run_id, search_id: <the entry's id>, data: <the tool's answer as it came> }`. The whole `{ ok, kind, data }` is fine, and so is a failed answer: send it anyway, so the search does not wait for it.
- Sending the same `search_id` again replaces its options. The app filters, ranks and tells the person when the search is done; say nothing to the person about the search yourself.
- The booking sites in `sites` are searched by their own `search-site` jobs; you do not search them here.
