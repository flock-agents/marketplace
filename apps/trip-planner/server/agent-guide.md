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
