# Changelog

## 1.2.0-beta.10

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.9

- The ticks show up to 500 items, as 1.1 did, so the list no longer stops at 100 while the Done bar counts every item.
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The ticks list open items first, then by due date, as 1.1 did (the Checklist's `sort` in `pages/list.json`); done items sit last in each part.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- Built with Flock's component library 1.19.0. Needs Flock 0.34.0 or later. A customized copy: take `pages/list.json` and the `list` page in `flock.app.json`.

## 1.2.0-beta.8

- Each part of the checklist has its "Add item" row again: an item typed there joins that part (block `ticks`).
- Under each item: who does it and when it is due ("Maya · Tomorrow"), as before.
- The Who filter is back above the list: pick a person to see only their items; an item added then is theirs.
- Built with Flock's component library 1.18.0 (a bound Checklist adds in place, `meta` of several fields, `chips`). Needs
  Flock 0.34.0 or later. A customized copy: take `pages/list.json`.

## 1.2.0-beta.7

- The progress bar is back (block `done_bar`): how many items are done out of all of them.
- The list ticks in place again as a checklist in parts by group, with who does each under it (block `ticks`, in place
  of the `checklist` list view).
- "Who does what", folded away, groups the items by person (block `who_items`); the table below still filters by Who.
- Built with Flock's component library 1.17.0; needs Flock 0.34.0 or later. A customized copy: take `pages/list.json`.

## 1.2.0-beta.6

- The page is a page file, `pages/list.json`, made of blocks over the live list: how many are left (tap it to see them),
  the items grouped under their headings and ticked in place, and every item as a table, folded away under "Every item as
  a table". `src/pages/` (ListPage, ManageItems, shared) and its test are gone; the fields live in `src/fields.ts`. The
  "Who" filter and the progress bar give way to the list's own search and filter.
- An item opens as its own page: every field, its own notes and ticks (its body), and what links to it. Two sample items
  come with a body.
- More is open to reshape without code: blocks anywhere on the page, hiding Who and Due, row bodies, sub-items, row
  templates, the owner's own lists and pages.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every change it had: a renamed page or field, its own fields and pages, and a changed view of
  `all_items` all carry over. A copy whose code was changed: take `pages/`, `src/fields.ts`, `src/App.tsx`,
  `server/index.ts`, `server/db/seed.ts` and the `customize` block of `flock.app.json`, and delete `src/pages/`. Built
  with Flock's component library 1.16.0; needs Flock 0.34.0 or later.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.3

- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2

- Edit items is a `DataView` block (`all_items`, declared in `flock.app.json` `customize.views` on the `list` page): every item in a table at every width (phones scroll sideways, Item pinned), edited in place, Done included, with "+ New" at the bottom, its own search and Filter. Open shows the item in a `RecordView` (a modal on desktop, a full page on phones) with every field and Delete, which asks first. The Edit and Delete button column and the edit form under a row are gone, and `ManageItems` takes no props. The Who filter belongs to the list now; the table has its own Filter.
- Viewers without the "data" level see the list read-only: no Edit items, no add row, and ticking does nothing. Someone with "customise" can change the table's view or show it as a new page, so `nav` is now `auto` with the list as the one page (`customPages` in `App.tsx`): the navigation appears once an owner page exists.
- The fields are named once with `defineTableFields("tasks", ...)` in `ManageItems.tsx`; the form `FIELDS` in `shared.ts` went with the form.
- A customized copy: take the component library 1.14.0 (`DataView`); replace `ManageItems` with the block as in `ManageItems.tsx` (add your own columns to `TASK_FIELDS`; owner fields need nothing), wrap the list's writes in `useAccess().mayEdit` as in `ListPage.tsx`, switch `App.tsx` to `nav="auto"` with `customPages`, and add `customize.views.all_items`.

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
