# Changelog

## 1.1.1-beta.1

Needs Flock 0.38.0-beta.3.

- Works through Google's own sign-in: log in to Google once, on Google's page, and allow Google Docs there. Every function then runs on Google's API, by Flock itself.
- New: `createDocument`.

## 1.0.3

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.0.2

- Page scripts never click, focus or type: `replaceText` finds and marks the Replace all button (`data-flock-target`) and Flock's own click presses it, so Google Docs only ever sees real input. Outputs and error codes are unchanged.
- The unused shell twins (`appendText.sh`, `getDocument.sh`, `insertText.sh`, `listDocuments.sh`, `replaceText.sh`, `_google_helpers.sh`) are removed; the `.ts` scripts were always the ones that ran.

## 1.0.1

- Functions run with the run_skill tool, not `docs-exec.sh`.
- Work done in the browser uses the browser tool on the Google sign-in (`open` with its `session` and the url, then `act` on its `persistentSessionId`), not the `authenticated-crawl` skill.
