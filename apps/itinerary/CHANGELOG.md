# Changelog

## 1.2.0-beta.1
- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename or hide the Bookings, Packing and Budget pages (Plan is locked), rename or hide the optional fields of Plan and Bookings, and add their own fields to both. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- Home widgets, declared in `flock.app.json` `widgets` with no app code: the bookings still to book, how many things are left to pack, and the trip spend so far.

## 1.1.4-beta.2

- The Plan, Bookings and Budget pages and the row panel follow the kit's layout rules: no box inside a box (a New form sits in its panel without a second card), and spacing comes from `Row`, `Stack` and the app's own CSS on the spacing scale (`src/pages/plan.css`) instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row` and `Stack`).

## 1.1.4-beta.1

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.3

- The Butler offers it as "Planning a family holiday", third in its list of what it can help with
  (`agentInterface.offer`).

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the plane drawn in its header), in place of the ✈️ emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: a picked plan item opens under it in its day and a picked booking under its row (they opened above the list). Add opens right under the page header. Escape closes them. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
