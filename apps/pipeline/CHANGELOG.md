# Changelog

## 1.2.0-beta.10

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.9

- The value strip shows every stage again, a stage with no value as ₹0, as 1.1 did (Flock's library keeps every option of a choice field in a strip). It still hides while every stage is ₹0.
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The Pipeline page is titled by what a row is called (`noun.many`, default Deals; declared again in `labels`), and both pages count in that word, as 1.1 did.
- Each card shows its value in short (₹2.75L), as 1.1 did (`kinds` in `pages/board.json`).
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- Built with Flock's component library 1.19.0. Needs Flock 0.34.0 or later. A customized copy: take `pages/board.json`, `labels` and `customize.pages` in `flock.app.json`.

## 1.2.0-beta.8

- Both pages say how many deals there are again, under their title ("12 deals").
- The value in each stage stays hidden until a deal has a value, as before (blocks `value_by_stage` and `stage_values`).
- Built with Flock's component library 1.18.0 (page subtitles, `hideZero`). Needs Flock 0.34.0 or later. A customized
  copy: take `pages/` and the `customize` block of `flock.app.json`.

## 1.2.0-beta.7

- The value in each stage reads in compact rupees (₹2.75L) on All deals, and shows above the board again (block
  `stage_values`).
- A board card reads as before: the deal, its value, the next step, then who and when.
- Built with Flock's component library 1.17.0; needs Flock 0.34.0 or later. A customized copy: take `pages/board.json`.
- The `title.board` and `title.table` labels and `titleFromName` are gone: a page file's title is the page's own name, renamed as data. `noun.many` is gone too: nothing reads it.

## 1.2.0-beta.6

- Both pages are page files made of blocks over the live deals: `pages/table.json` (the value in each stage, then every
  deal as a table) and `pages/board.json` (the board by stage). `src/pages/` (TablePage, BoardPage, shared) is gone; the
  fields, stage words and tones live in `src/fields.ts`. The value strip always shows, and the board's cards show the
  deal's fields as the view lists them.
- A deal opens as its own page: every field, its body and what links to it. "+ New" starts from the "New lead" row
  template, with headings for who to talk to and what they need. Two sample deals come with a body.
- More is open to reshape without code: blocks anywhere on All deals, row bodies, sub-items, row templates, the owner's
  own lists and pages. Stage is a status field with groups (to do, doing, done). Pipeline stays locked.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every change it had: renamed or hidden pages and fields, its own fields and pages, and changed
  views of `all_deals` and `pipeline` all carry over. A copy whose code was changed: take `pages/`, `templates/`,
  `src/fields.ts`, `src/App.tsx`, `server/index.ts`, `server/db/seed.ts` and the `customize` block of `flock.app.json`,
  and delete `src/pages/`. Built with Flock's component library 1.16.0; needs Flock 0.34.0 or later.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.3

- `flock.app.json` lists All deals before Pipeline, as the app shows them; nothing else changes.
- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2

- Two pages over the one deals table, each one saved view: All deals (a table, first) and Pipeline (the board by stage). Both are `DataView` blocks (`all_deals`, `pipeline`, declared in `flock.app.json` `customize.views`), so the owner, or the app chat, can change each view for everyone (fields shown, filter, sort, layout) or make a new page from it, and anyone can search, filter, sort and hide columns just for themselves. Needs the Flock component library 1.14.0.
- All deals edits in place: click a cell to change it, "+ New" at the bottom adds a deal, and the Open button (the small icon on phones) opens the deal with every field. On phones it stays a table that scrolls sideways with the name pinned. The Board's card opens the same way. `DealPanel` (the panel under a row or card) is gone, and so are the table page's own search, stage filter and Add form.
- People who may only look at the app (no "data" level) see no editing, no "+ New" and no Add.
- A customized copy: take `src/pages/shared.ts` (`DEAL_FIELDS`, `defineTableFields`, `selectedOf`), `TablePage.tsx` and `BoardPage.tsx`, the page order in `App.tsx`, and `customize.views` and the new `nav.*` labels in `flock.app.json`; delete `DealPanel.tsx`. Keep your own card or columns by passing them to the `DataView` (`card`, `view.properties`).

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
