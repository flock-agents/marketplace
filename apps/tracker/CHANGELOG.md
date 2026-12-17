# Changelog

## 1.2.0-beta.11

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.10

- The sample items are titled with a colon instead of a long dash ("Gupta Carpentry: wardrobe in the master bedroom"). Lists already set up keep their own titles.

## 1.2.0-beta.9

- The table lists every open item by due date again, whatever its status (New, In progress, Waiting), with Done items last, as 1.1 did (`sort: ["status.group", "due"]` in `pages/list.json`).
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The page is titled by the tracker's own name again (`heading: "$app"`; the tab still reads All), and says how many are in the list under the title.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- Built with Flock's component library 1.19.0 (page headings, empty words, subtitles). Needs Flock 0.34.0 or later. A customized copy: take the `list` page in `flock.app.json` `customize.pages`.

## 1.2.0-beta.8

- "Due this week" counts open items due in the next 7 days again, from today (`today+7`), not only up to Sunday.
- The table lists items by status in its order (New, In progress, Waiting, then Done), each by due date, so done items sit
  last again.
- Built with Flock's component library 1.18.0 (days from today in filters; a status sorts by its options' order). Needs
  Flock 0.34.0 or later. A customized copy: take `pages/list.json`.

## 1.2.0-beta.7

- The numbers at the top are back to open, waiting, overdue and due this week (block `counts`, in place of `by_status`).
  Tap a number to see those rows.
- The Overdue list is a fixed list: its heading says what it shows, so it has no search box or filter of its own.
- Built with Flock's component library 1.17.0; needs Flock 0.34.0 or later. A customized copy: take `pages/list.json`.
- The `title.list` label and `titleFromName` are gone: a page file's title is the page's own name, renamed as data.

## 1.2.0-beta.6

- The list is a page file, `pages/list.json`, made of blocks over the live list: how many rows are at each status (tap a
  number to see those rows), what is overdue, and every row as a table. `src/pages/ListPage.tsx` and `src/pages/shared.ts`
  are gone; the fields live in `src/fields.ts`. The "due this week" count is no longer shown.
- A row opens as its own page: every field, its own notes, ticks and lists (its body), and what links to it. Two sample
  rows come with a body.
- More is open to reshape without code: blocks anywhere on the page, row bodies, sub-items, row templates ("Vendor
  quote" ships with the app), the owner's own lists and pages. Status is a status field with groups (to do, doing, done).
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every change it had: a renamed page or field, hidden fields, its own fields and pages, and a
  changed view of `all_items` all carry over. A copy whose code was changed: take `pages/`, `templates/`, `src/fields.ts`,
  `src/App.tsx`, `server/index.ts`, `server/db/seed.ts` and the `customize` block of `flock.app.json`, and delete
  `src/pages/`. Built with Flock's component library 1.16.0; needs Flock 0.34.0 or later.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.3

- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2

- The list is a `DataView` block (`all_items`, declared in `flock.app.json` `customize.views` on the `list` page): a table at every width (phones scroll sideways, Title pinned), cells edit in place, "+ New" at the bottom adds a row, and Open shows the row in a `RecordView` (a modal on desktop, a full page on phones) with every field, Notes included, and Delete. The block draws its own search and Filter, so the page's Search, Status `FilterPill`, Add button and New row form are gone. The numbers above the list stay as they were. The view sorts by due date (Done rows no longer sit last: filter or sort them in the view instead). Viewers without the "data" level see it read-only; someone with "customise" can change the view or show it as a new page.
- The item page (`DetailPage.tsx`, route `#/item/<id>`) is gone: Open replaces it, and `detail` left `pages`. Opening a row still points the app chat at it (`onOpen`).
- The fields are named once with `defineTableFields("items", ...)` in `ListPage.tsx`; the form `FIELDS` in `shared.ts` went with the forms.
- A customized copy: take the component library 1.14.0 (`DataView`); replace the page's Search, FilterPill, Table and Add form with the block as in `ListPage.tsx`, keep your own extra columns as fields in `ITEM_FIELDS` (owner fields need nothing), delete `DetailPage.tsx` and its route in `App.tsx`, and add `customize.views.all_items`.

## 1.2.0-beta.1

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename the list page (it is the only page, so it stays), rename or hide Owner, Priority and Notes, and add their own fields to the rows. Title, Status and Due are locked (rename only): the counts, the status filter, the open-first order and the due-date sort read them. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- Home widgets, declared in `flock.app.json` `widgets` with no app code: what is In progress, by due date, and how many items are Waiting.

## 1.1.3-beta.2

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.3-beta.1

- The list page follows the kit's layout rules: the New row form keeps its heading but no longer sits in a second box inside its panel, and the search and filter sit in a `Row` (same spacing) instead of an inline style. Needs Flock 0.22.0 or later (the library with `Row`). Nothing else changed.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the clipboard drawn in its header), in place of the 📌 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: Add opens the new-row form right under the page header (above the numbers), with the first field focused; Escape closes it. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
