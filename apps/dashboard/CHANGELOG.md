# Changelog

## 1.2.0-beta.5

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.4

- Built with Flock's component library 1.19.0 (empty words, `confirmDelete`). Needs Flock 0.34.0 or later (a 0.34.0 beta counts).
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The Overview's Recent shows the last 8 events again, as 1.1 did.
- A number with its own unit (kg, steps) shows the unit beside each of its last readings on the Overview.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- A customized copy: take `src/pages/OverviewPage.tsx` and the `recent` and `readings` pages in `flock.app.json`.

## 1.2.0-beta.3

- The chosen number's last five readings show in its own format again: a reading in rupees as money (₹34,600), a % as a
  share, minutes as minutes.
- Built with Flock's component library 1.18.0 (a View's `kinds`). Needs Flock 0.34.0 or later. A customized copy: take
  `src/pages/OverviewPage.tsx`.

## 1.2.0-beta.2

- Overview shows again what it showed before the page files: under the trend, the chosen number's last five readings, and
  the five latest events as "Recent". Each is a fixed list (`View` with `chrome: "none"`, "Show all" past five) and a
  row opens as its own page, where it can be edited or deleted with Undo. Recent and Readings keep every row.
- The numbers at the top stay code: each is the newest reading of its label, with the change from the one before, which a
  bound StatStrip cannot work out.
- Built with Flock's component library 1.17.0. Needs Flock 0.34.0 or later. A customized copy: take
  `src/pages/OverviewPage.tsx`.

## 1.2.0-beta.1

- Recent and Readings are new pages, made of blocks: `pages/recent.json` (how many events of each kind, then every event)
  and `pages/readings.json` (every reading, grouped by label). AppShell draws them; the app now has three tabs. Overview
  keeps the numbers and the trend, in code, and is locked. Its readings list and Recent section moved to the new pages, so
  `useDelete.tsx`, the Edit form, `App.css` and its layout test are gone.
- An event or a reading opens as its own page: every field, its notes and Delete with Undo. Two sample events come with a
  body.
- The app now opens its shape to reshaping without code (`customize`): renames, the owner's own fields on readings and
  events, event bodies, the "Note" (default) and "Alert" row templates, blocks anywhere on Recent and Readings, the
  owner's own lists and pages. Needs Flock 0.34.0 or later (`minFlockVersion`).
- A page file's title is the page's own name (renamed as data), so there are no `title.recent` or `title.readings` labels.
- A customized copy: add `pages/`, `templates/`, `src/fields.ts` and the `customize` declaration, and take `App.tsx` with
  its three pages. Readings and events are kept as they are.

## 1.1.3-beta.2

- The events list on the Overview page follows the kit's layout rules: its buttons are spaced by `Row` instead of an inline style. Needs Flock 0.22.0 or later (the library with `Row`).

## 1.1.3-beta.1

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.
- Tests no longer use the old "blocked" schema state.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the globe drawn in its header), in place of the 📊 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: Edit on a recent event opens under that event, not above the list. Escape closes it. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
