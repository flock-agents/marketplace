# Changelog

## 2.2.0

- Calendar Desk keeps the PA's own events: `add_event`, `update_event`, `cancel_event`, `set_private` and `list_private`. They are rows of source `flock` in the same table; a ref already held updates its row instead of adding one, and a cancelled event is kept with status `cancelled` (`update_event` leaves it cancelled; `status: null` brings it back), and `update_event` refuses a ref another event holds.
- `list_upcoming` items carry `status`, `private` and `refs`.
- Memory facts no longer become events. Existing `fact:` rows stay listed until their date passes and are never written or withdrawn again.

## 2.0.4

- The plan_events and meeting_prep instructions make their calls with the api tool, the body a JSON object, not `flock-api` with a heredoc or a single-quoted string.
- The planning and prep instructions say what Flock knows (the `facts`, the guests) instead of describing memory.
