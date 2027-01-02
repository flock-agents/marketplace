# Changelog

## 1.1.1-beta.1

Needs Flock 0.38.0-beta.3.

- Works through Google's own sign-in: log in to Google once, on Google's page, and allow Google Sheets there. Every function then runs on Google's API, by Flock itself.
- New: `createSpreadsheet`.

## 1.0.2

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.0.1

- Functions run with the run_skill tool, not `sheets-exec.sh` or `POST /api/internal/skill-exec`.
- Work done in the browser uses the browser tool on the Google sign-in (`open` with its `session` and the url, then `act` on its `persistentSessionId`), not the `authenticated-crawl` skill.
