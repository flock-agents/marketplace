# Changelog

## 1.2.0-beta.1

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename the list page and its fields, and add their own fields to the items (shown in Edit items, its table and its form). Every template field is locked (rename only): the list groups by Group, ticks and counts Done, orders and flags overdue by Due, filters by Who and shows Item as the line itself. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- Home widgets, declared in `flock.app.json` `widgets` with no app code: how many items are left and the next ones still to do.

## 1.1.3-beta.3

- The list page and Edit items follow the kit's layout rules: the Who filter and the Edit and Delete buttons are spaced by `Row` instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row`).

## 1.1.3-beta.2

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.3-beta.1

- Staging load test build: no changes from 1.1.2.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the notebook drawn in its header), in place of the ✅ emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: Edit item opens its form under that item's row, not above the list. Escape closes it. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
