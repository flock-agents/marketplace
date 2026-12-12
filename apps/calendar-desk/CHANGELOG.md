# Changelog

## 3.1.0-beta.6

- Staging load test build: no changes.

## 3.1.0-beta.5

- Back to the 3.1.0-beta.3 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 3.1.0-beta.4

- Back to the 3.0.0 content: the changes since then are undone, only the version moves on.

## 3.1.0-beta.3

- Staging load test build: no changes.

## 3.1.0-beta.2

- Staging load test build: no changes.

## 3.1.0-beta.1

- A kit app now (`assemble: true`). Flock builds each version once and every copy, in every Flock on a host, shares that build. Before, each copy built itself. A copy still gets its own id, name and data when it runs. Installed copies update in place and keep their data, connected accounts and settings.
- The server ships as one bundled file (`bun server/index.js`, built by `app:build`) and answers Flock's kit health at `GET /api/health`. `/health` still answers.
- Needs Flock 0.30.0-beta.2, the first that moves an installed prebuilt copy onto a kit build. An older Flock stays on 3.0.0.
- The build type check covers the server only, not its tests (as other kit apps do).

## 3.0.0

- Calendar Desk is now the **Private Calendar**. The slug and package id stay `calendar-desk`, so existing copies upgrade in place. It stays headless: no pages.
- Declares `"events": true`. Each Google read puts every event it shows into Flock's central event store with `platform.events.put`: ref `google:<account>:<Google key>`, kind `meeting` when timed and `event` when all day, no reminder (`reminderMinutes: null`; Google reminds itself). Only a changed event is written again. An event Google confirmed deleted is cancelled in the store. Nothing is written back to Google.
- First start on 3.0 moves the app's own rows into the store: Google rows still shown and the PA's own events (a cancelled one as cancelled; handed-over and old memory rows stay out). Its planning steps go over with `platform.events.adoptSteps` (open to-dos re-pointed to the store, closed ones closed), and once more when prep moves into core. Idempotent.
- `add_event`, `update_event` and `cancel_event` leave the agent interface: agents add, change and cancel events with Flock's own event tools. Their handlers stay, unused.
- The meeting-prep and event-planning routines stand down once `platform.events.prepInCore()` answers true. It is feature-detected: missing or failing reads false, and they keep working.
- Needs Flock 0.28.0, the first with the event store (`EVENTS_MIN_FLOCK`): an older Flock stays on 2.2.1 and keeps its event tools. Should a 3.0 copy still run where `platform.events` is missing, it reads and plans exactly as 2.x.

## 2.2.1

- An event a group now holds (sorted to Family, taken into a family trip, or handed over) leaves this calendar. The fact rows an older build made from memory are withdrawn once their fact leaves the platform's snapshot, and Flock leaves out of that snapshot every fact behind a group's event. Nothing is created or updated from facts, and a failed snapshot changes nothing.
- Fix: an unused variable in `initialize` failed the type check.

## 2.2.0

- Calendar Desk keeps the PA's own events: `add_event`, `update_event` and `cancel_event`. They are rows of source `flock` in the same table; a ref already held updates its row instead of adding one, and a cancelled event is kept with status `cancelled` (`update_event` leaves it cancelled; `status: null` brings it back), and `update_event` refuses a ref another event holds.
- `list_upcoming` items carry `status` and `refs`. Calendar Desk keeps no private mark: ownership decides privacy. An event the PA holds stays with it, and goes to a group only when the person asks in their chat.
- Memory facts no longer become events. Existing `fact:` rows stay listed until their date passes and are never written or withdrawn again.
- `cancel_event` takes `reason: "handed_over"`, called by Flock itself once a hand-over completes (never by the PA): the row is kept with status `handed_over`, out of `list_upcoming`, the widget and the planner, and a later `add_event` or `update_event` on it answers `HANDED_OVER` (409) instead of bringing it back. `cancel_event` on it answers `HANDED_OVER` too: the cancellation goes to the group with `send_event_to_group`.
- `add_event` and `update_event` take `endDate`, the last day of an event that spans days (new `end_date` column).
- `cancel_event` by a ref that more than one live event holds answers `AMBIGUOUS` (409) with their `eventKeys`; by a ref no live event holds it answers `NOT_FOUND` (404). Neither changes anything.
- Needs Flock 0.26.0-beta.1, the release that routes events to their owners.

## 2.0.4

- The plan_events and meeting_prep instructions make their calls with the api tool, the body a JSON object, not `flock-api` with a heredoc or a single-quoted string.
- The planning and prep instructions say what Flock knows (the `facts`, the guests) instead of describing memory.
