# Changelog

## 1.2.0-beta.12

- No longer offered by the Butler as a family job: the menu offer (`agentInterface.offer`, "Planning a family holiday") is removed; Trip Planner owns that offer. Homes that have Itinerary keep it as it is. No other change.

## 1.2.0-beta.11

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.10

- The packing list shows up to 500 items, so it no longer stops at 100 while the Packed bar counts every item (1.1 read 200).
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- A plan item's time is kept as 24h HH:MM whoever writes it (the page, the chat or an agent): "9:30" is kept as "09:30",
  so each day lists 9:30 before 19:30 again, as the 1.1 Add form did. `beforeWrite` (`server/times.ts`).
- "+ New" works on the Plan and Budget pages: a new plan item is a thing to do (`kind` defaults to "do") and takes its day
  from the day it is added under; a new budget category starts with a limit of 0. Existing rows keep their values.
- The Plan page says how many things are planned, day by day, and the Budget page says it is what was spent against what was
  planned, under their titles again.
- Built with Flock's component library 1.19.0 (`beforeWrite`, page subtitles, "+ New" in a list). Needs Flock 0.34.0 or
  later. A customized copy: take `server/times.ts`, the `beforeWrite` line in `server/index.ts`, the two defaults in
  `server/db/schema.ts`, and the Plan and Budget `subtitle` in `flock.app.json`.

## 1.2.0-beta.9

- Packing is a checklist in parts again, one per person: tick items off, and add an item inside a person's part, where it
  becomes theirs (block `packing_ticks`). The list by who (`packing_list`) is still there, folded away under "Every item
  as a list" (block `packing_all`).
- Each plan kind shows its icon again: a plane for a flight, a bed for a stay, food and a sun for things to do.
- Built with Flock's component library 1.18.0 (a bound Checklist adds in place; a select's `icons`). Needs Flock 0.34.0 or
  later. A customized copy: take `pages/packing.json` and `src/fields.ts`.

## 1.2.0-beta.8

- Budget shows what was planned and what is left again, beside the total spent, as before 1.2.0-beta.7. Each category
  shows its Left (limit less spent) and Used (spent over the limit, as a percent): two worked-out fields of the budget
  table, read only, never stored.
- Packing shows a Packed bar again: packed items out of all.
- The two budget lists are fixed lists: no search box and no filter chips, since their headings say what they hold.
- Nothing is lost: no table or column changes. The plan never had a place for tickets, so none is added.
- A customized copy: take `pages/budget.json`, `pages/packing.json` and the `trip_budget` fields `left` and `used` of
  `flock.app.json`. Built with Flock's component library 1.17.0; needs Flock 0.34.0 or later.
- The `title.plan`, `title.bookings`, `title.packing` and `title.budget` labels are gone: a page file's title is the page's own name, renamed as data.

## 1.2.0-beta.7

- Every page is a page file made of blocks over the live tables: Plan (`pages/plan.json`), Bookings (how many at each
  status, then every booking), Packing (how many are left, then the list by who, ticked in place) and Budget (the total
  spent, the budget by category, the bookings with a cost). `src/pages/` is gone; the fields live in `src/fields.ts`.
  Plan and Packing add rows with "+ New" in the list, in place of their Add forms.
- A row opens as its own page with every field and its body. A booking's plan item is a link, and a plan item's page
  lists its bookings. Two plan items and a booking come with a sample body.
- A trip is short-lived, so all of it is open to reshape without code: every page (Plan can now be hidden too), blocks
  anywhere, fields on all four tables, row bodies, sub-items on the plan, row templates, the owner's own lists and pages.
  Status is a status field with groups (to do, done).
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every change it had: renamed or hidden pages and fields, its own fields and pages, and changed
  views of every block carry over. A copy whose code was changed: take `pages/`, `src/fields.ts`, `src/App.tsx`,
  `server/index.ts`, `server/db/seed.ts` and the `customize` block of `flock.app.json`, and delete `src/pages/`. Built
  with Flock's component library 1.16.0; needs Flock 0.34.0 or later.

## 1.2.0-beta.6

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Packing is a list grouped by who carries it: tick an item packed right in the list (also by keyboard), and Add opens a small form for the item and who. It was a table. A customized copy: take `src/pages/PackingPage.tsx` and `PACK_FIELDS` in `src/pages/shared.ts`.
- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2

- Each page's data is a `DataView` block, one saved view of one table (declared in `flock.app.json` `customize.views`): Plan is a list grouped by day (`plan_by_day`), Bookings a table of every booking (`all_bookings`), Packing a table grouped by who with Packed ticked in place (`packing_list`), and Budget holds two blocks: the budget by category (`budget_by_category`) and the bookings that cost something, most expensive first (`bookings_with_cost`). The owner, or the app chat, can change each view for everyone or make a new page from it; anyone can search, filter, sort and hide columns just for themselves. Needs the Flock component library 1.14.0.
- Bookings and the budget edit in place: click a cell, "+ New" adds a row, Open (a small icon on phones) shows every field with Delete. Phones keep a real table that scrolls sideways with the name pinned. `RowPanel` (the panel under a row) is gone; Plan's Add keeps the full form, since a plan item needs its day, kind and what.
- People who may only look at the app (no "data" level) see no editing and no Add.
- A customized copy: take `src/pages/*` (the `*_COLUMNS` field lists and `defineTableFields` in `shared.ts`) and `src/App.tsx`, add `customize.views` to `flock.app.json`, and delete `RowPanel.tsx` and `plan.css`.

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
