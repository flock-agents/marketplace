# Changelog

## 1.2.0-beta.5

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.4

- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The page is titled by the directory's own name again (`heading: "$app"`; the tab still reads All), and says how many entries it holds under the title.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- Built with Flock's component library 1.19.0 (page headings, empty words, subtitles). Needs Flock 0.34.0 or later. A customized copy: take the `gallery` page in `flock.app.json` `customize.pages`.

## 1.2.0-beta.3

- A card with no picture shows its kind's drawing again, as before 1.2.0-beta.2: a toolbox for a plumber, a light bulb
  for an electrician, a thali, a chai cup, a tiffin box, a broom, a washing machine, a plant; a phone for any other kind.
  The gallery view sets it with `placeholder`, and the app carries those drawings again.
- Phone is a phone field: it reads as a number to call, and a new value must look like a phone number (digits with
  spaces, hyphens, dots or brackets, and a leading +). Numbers already kept are read as they are.
- A customized copy: take `pages/gallery.json` (or add the `placeholder` to your own gallery view), the `objects` and
  the `phone` field of `flock.app.json`. Built with Flock's component library 1.17.0; needs Flock 0.34.0 or later.
- The `title.gallery` label and `titleFromName` are gone: a page file's title is the page's own name, renamed as data.

## 1.2.0-beta.2

- The gallery is a page file, `pages/gallery.json`: one gallery block over the live entries, with the picture link as
  each card's picture, its own search and filter, and "+ New". An entry opens as its own page, with every field
  editable, its own notes and lists (its body), what links to it, and Delete with Undo. `src/pages/` (GalleryPage,
  DetailPage, shared) and its test are gone; the fields live in `src/fields.ts`. A card with no picture shows a plain
  placeholder in place of the kind's drawing, so the app carries only the `phone` object now.
- The entry page (`detail`, route `#/entry/<id>`) left `pages`: a copy that renamed it keeps the name, unused.
- More is open to reshape without code: blocks anywhere on the page, row bodies, the owner's own lists and pages. Two
  sample entries come with a body.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every change it had: renamed pages and fields, hidden fields, its own fields and pages. A copy
  whose code was changed: take `pages/`, `src/fields.ts`, `src/App.tsx`, `server/index.ts`, `server/db/seed.ts` and the
  `customize` block of `flock.app.json`, and delete `src/pages/`. Built with Flock's component library 1.16.0; needs
  Flock 0.34.0 or later.

## 1.2.0-beta.1

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename or hide the Phone, Website, Picture link and Notes fields of entries (a hidden picture shows the kind's object instead), and add their own fields to entries. The All and entry pages, Name and Kind are locked (rename only): the gallery, search, the kind filter and the entry page read them. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).

## 1.1.3-beta.2

- The Directory page follows the kit's layout rules: no box inside a box (a New form sits in its panel without a second card), and spacing comes from `Row` and `Stack` instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row` and `Stack`).

## 1.1.3-beta.1

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the phone drawn in its header), in place of the 📇 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: Add opens the new-entry form right under the page header with the first field focused; Escape closes it. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
