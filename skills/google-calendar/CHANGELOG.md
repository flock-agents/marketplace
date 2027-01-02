# Changelog

## 1.0.8-beta.1

Needs Flock 0.38.0-beta.3.

- Works through Google's own sign-in: log in to Google once, on Google's page, and allow Google Calendar there. Every function then runs on Google's API, by Flock itself.
- `updateEvent` changes an event with guests only with `notifyGuests: true`, because Google emails each guest about it.

## 1.0.6

- An example in a comment uses a made-up name.

## 1.0.5

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.0.4

- Page scripts never click, focus or type: the event editor's Save button (`save-button.ts`) and each agenda row and popover close button in `listEvents`' detail walk are found and marked (`data-flock-target`), then pressed with Flock's own real clicks. Which element is found, the waits, error codes and JSON outputs are unchanged.
- The unused shell twins (`createEvent.sh`, `getEvent.sh`, `listEvents.sh`, `updateEvent.sh`, `_google_helpers.sh`) are removed; the `.ts` scripts were always the ones that ran.

## 1.0.3

- Functions run with the run_skill tool, not `calendar-exec.sh` or `POST /api/internal/skill-exec`.
