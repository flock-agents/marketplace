# Changelog

## 1.2.0-beta.9

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.8

- Built with Flock's component library 1.19.0 (empty words, `confirmDelete`). Needs Flock 0.34.0 or later (a 0.34.0 beta counts).
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- A customized copy: take the `services` page in `flock.app.json` `customize.pages`.

## 1.2.0-beta.7

- Services has its line under the title again: "What people can book, and how long each takes".
- Built with Flock's component library 1.18.0 (page subtitles). Needs Flock 0.34.0 or later. A customized copy: take the
  `customize` block of `flock.app.json`.

## 1.2.0-beta.6

- The Services page is a page file, `pages/services.json`: the `all_services` view of every service, then the note that a
  new time applies only to new bookings. AppShell draws it. `src/pages/ServicesPage.tsx` is gone; the service fields live
  in `src/fields.ts`. Today and Book stay code (the slot and overlap rules are in `server/bookings-routes.ts`) and stay locked.
- A service opens as its own page: every field, its own notes (its body) and what links to it. Two sample services come
  with a body ("Before the visit" for the check-up, a note for the cleaning).
- More is open to reshape without code: blocks anywhere on the Services page, service bodies, the "Service" row template
  (30 minutes and a "Before the visit" heading, used by "+ New"), the owner's own lists and pages.
- The `title.services` label is gone: a page file's title is the page's own name, renamed as data.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every rename, hidden field, own field, saved view and own page: the Services block keeps its id.
  To take this by hand, add `pages/`, `templates/` and `src/fields.ts`, drop `ServicesPage` from `App.tsx`, and copy the
  new `customize` keys.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.3

- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2
- The Services page is a `DataView` block (`all_services`, declared in `flock.app.json` `customize.views` on the `services` page): a table at every width (phones scroll sideways, Service pinned) that edits in place, with "+ New" at the bottom (a new service takes 30 minutes until its time is changed), search and Filter. Open shows the service in a `RecordView` (a modal on desktop, a full page on phones) with every field, a note that a new time applies only to new bookings, and Delete, which asks first. The Add button and form, the Edit form and the panel under a row are gone, and `SERVICE_FIELDS` in `shared.ts` (the form fields) is now the column list in `ServicesPage.tsx`, named once with `defineTableFields("services", ...)`. `ServicesPage` takes only `onSelect`: opening a service still points the app chat at it. Viewers without the "data" level see it read-only. Bookings and their pages are unchanged.
- A customized copy: take the component library 1.14.0 (`DataView`); replace the Services page's Table, panel and Add form with the block as in `ServicesPage.tsx` (your own service columns go in `SERVICE_FIELDS`; owner fields need nothing), drop `selected` from its props in `App.tsx`, and add `customize.views.all_services`.
- `server/bookings-routes.test.ts`: the Clear samples test sends the viewer's app level (`X-Flock-App-Level`) as Flock does; the kit now refuses a signed-in viewer without one.

## 1.2.0-beta.1
- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename the Today and Book pages (both locked: Today is the heart of the app and its Book button opens the Book page), rename or hide the Services page, rename the service's name and minutes (locked: the booking picker and the overlap rule read them), rename or hide its price, and add their own fields to services. Bookings stay as they are: that table is written only by the app's own routes. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).

## 1.1.3-beta.2

- The Book, booking and Services pages follow the kit's layout rules: no box inside a box (a closed day or a failed load shows its note in place of the times card; a failed save shows as an error inside the booking; the New service form sits in its panel without a second box), and buttons and fields are spaced by `Row` instead of inline styles.
- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.
- Tests no longer use the old "blocked" schema state.

## 1.1.3-beta.1

- Today's past times grey out with Flock's shared page clock, not a timer of the page's own.
- Needs Flock 0.32.0-beta.1 or later.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the calendar drawn in its header), in place of the 📅 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: a picked booking opens under it in its day and a picked service under its row (they opened above the list). Add a service opens right under the page header. Escape closes them. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
