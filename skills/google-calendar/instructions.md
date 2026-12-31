---
name: Google Calendar
description: View and manage Google Calendar events
icon: 📅
category: integration
requiresInstance: true
tier: installable
---

# Google Calendar

Call every function with the run_skill tool: skill `google-calendar`, the function's name, and its params as an object. With
several accounts, `"accountHint"` in the params (an email address) picks one.

Times are ISO 8601 with an offset, e.g. `2026-05-03T15:30:00+05:30`. A day alone, `2026-05-03`, makes a whole-day event.

- `listEvents` `{ timeMin?, timeMax?, maxResults?, calendarId?, details? }`: events from the day of `timeMin` (today when left
  out) to `timeMax` (a month later when left out), 25 unless `maxResults` says otherwise. It covers every calendar shown in the
  person's Google Calendar, or only `calendarId`. `details: { max, skipIds? }` adds guests, description and Meet link to up to
  `max` events.
- `getEvent` `{ eventId, calendarId? }`: one event. `eventId` is a listed event's id or the event's link.
  `{ eid, check: true }` only tells whether it still `exists`.
- `createEvent` `{ summary, start, end, description?, location?, attendees?, calendarId? }`: `attendees` are email addresses,
  and each gets an invitation by email. Gives the new `eventId`.
- `updateEvent` `{ eventId, summary?, start?, end?, description?, location?, calendarId?, notifyGuests? }`: changes only what
  you give; with only a new `start`, the event keeps its length. An event with guests changes only with `notifyGuests: true`:
  each guest gets an email about it, so do it only when that is wanted.

`calendarId` is a calendar's address. A listed event's id needs none.

Example: `createEvent`, params
`{"summary": "Team standup", "start": "2026-05-03T15:30:00+05:30", "end": "2026-05-03T16:00:00+05:30"}`
