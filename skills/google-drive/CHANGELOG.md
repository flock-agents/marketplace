# Changelog

## 1.1.1-beta.1

Needs Flock 0.37.6-beta.1.

- Works through Google's own sign-in: connect Google for Google Drive once, on Google's page. Every function then runs on Google's API, by Flock itself.
- New: `createFolder`, `uploadFile`, `renameFile`, `moveFile` and `trashFile`. Renaming, moving and binning work on files and folders Flock made.

## 1.0.2

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.0.1

- Functions run with the run_skill tool, not `drive-exec.sh`.
- Work done in the browser uses the browser tool on the Google sign-in (`open` with its `session` and the url, then `act` on its `persistentSessionId`), not the `authenticated-crawl` skill.
