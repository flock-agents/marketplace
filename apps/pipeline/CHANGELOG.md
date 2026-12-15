# Changelog

## 1.2.0-beta.1

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename or hide the Table page (Board is locked), rename or hide the Owner and Next step fields of deals (the board's cards leave a hidden one out), and add their own fields to deals. Deal, Stage, Value and Due are locked (rename only): the board's lanes, the value strip and the due-date order read them. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- Home widgets, declared in `flock.app.json` `widgets` with no app code: the proposals out, by due date, how many new leads, and the value won so far.

## 1.1.3-beta.1

- The Deals board and the table follow the kit's layout rules: the New deal form sits in its panel without a second box inside, and the search, filter and card details are spaced by `Row` and `Stack` instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row` and `Stack`).
- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the briefcase drawn in its header), in place of the 🧭 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: a picked deal opens under its row on the table and under its card in its column on the board (it opened above them). Add opens right under the page header. Escape closes either. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
