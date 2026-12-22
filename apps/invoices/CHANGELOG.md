# Changelog

## 1.2.1
- Release of the betas below as a plain version. Needs Flock 0.35.1 or later.

## 1.2.1-beta.1

- Needs Flock 0.35.1-beta.2 or later (`minFlockVersion`) for `useBackClose` in its component library.
- The phone's Back closes an open invoice (or a new one being made) and its editor, instead of closing the app. An invoice is
  opened from the list in the page, not by its address, so Back had nothing of the app's to go back to.

## 1.2.0

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

- An empty balance shows "-" instead of a long dash.

- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- The Customers page is titled by what you call the people you bill (`noun.many`, "Clients" once you rename them), and its count says it in the same word, as in 1.1.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- A customer's GSTIN is kept trimmed and in capitals whoever writes it (the page, the chat or an agent), as the Add and
  Edit forms did in 1.1: `beforeWrite` (`server/gstin.ts`).
- The Customers list shows each one's GSTIN, phone and email again, and says how many customers there are under its title.
- Built with Flock's component library 1.19.0 (`beforeWrite`, page subtitles, "+ New" in a list). Needs Flock 0.34.0 or later. A customized copy: take
  `server/gstin.ts`, the `beforeWrite` line in `server/index.ts`, `pages/customers.json` and the Customers page's
  `subtitle` in `flock.app.json`.

- An invoice's customer is a relation (`customer_id` declared `type: "relation"`, `to: "customers"`, `back: "Invoices"`) and
  an invoice is named by its number (`tables.invoices.title`). A customer's page shows their invoices as chips by number,
  and "Linked from" lists them by number too. The column and its values do not change.
- The invoices list on a customer's page is a fixed list (`chrome: "none"`): its heading says what it is, so no search box
  or filter chip of its own.
- Built with Flock's component library 1.17.0. Needs Flock 0.34.0 or later. A customized copy: add `title` and the
  `customer_id` field to `customize.tables.invoices`, and `"chrome": "none"` to `templates/customer-body.json`.

- The Customers page is a page file, `pages/customers.json`: the `all_customers` list, drawn by AppShell, with "+ New".
  `src/pages/CustomersPage.tsx` (and its Add form) is gone. The Invoices, invoice and Settings pages stay code (GST,
  numbering and the guards on issued invoices are in the server) and stay locked.
- A customer opens as its own page: every field, their notes (the body) and their invoices, from the row body file
  `templates/customer-body.json`. Two sample customers come with notes.
- More is open to reshape without code: blocks anywhere on Customers, customer bodies, the owner's own lists and pages.
  Email and phone are email and phone fields; an invoice's status is a status field with groups.
- The Customers page title, and the list's search, now follow the page's and the list's own names (renamed as data). The
  tab still follows the customer noun.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names. Two
  server tests follow the current kit: a field the code drops is kept while it holds data.
- A customized copy keeps every rename, hidden field, own field, saved view and own page: the Customers block keeps its id.

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

- Tables stay tables on phones and edit in place (component library 1.14.0). The Invoices table scrolls sideways with the number pinned; a draft's Issued and Due dates edit in the cell (an issued invoice's are refused with the reason, by the same guard as before); the number, customer, total, balance and status are read-only. A row opens only through Open; "+ New" opens New invoice. `phone: "hide"` and the `due_text` column are gone (Due is the date itself).
- Customers is a `DataView` block (`all_customers`, declared in `flock.app.json` `customize.views`) laid out as a list: the name, with the phone and GSTIN under it. Open shows the customer in a RecordView (a modal, a full page on phones) where each field edits in place, with Delete. `CustomerPanel` and its Edit form are gone; the Add form stays. Search, Filter and the "⋯" view settings come with the block, so a person can filter or sort just for themselves and someone with the "customise" level can change the view for everyone or show it as a new page.
- The fields of `customers` and `invoices` are named once with `defineTableFields` in `src/pages/shared.ts`, for the block, the opened row and the owner's own pages.
- The server checks a customer's GSTIN on every write (`POST`/`PATCH /api/_data/customers`: 400 with `field: "gstin"`), since a cell or an agent now writes it without the page's form. `customerGstinProblem` in `server/db/constants.ts` is the one check, used by the Add form too.
- A viewer without the app level "data" sees no Add or New invoice and read-only cells.
- For a customized copy: take the library (1.14.0), then in `CustomersPage.tsx` replace the Search + Table + `CustomerPanel` with the `DataView` block and add `customize.views.all_customers`; in `InvoicesPage.tsx` drop `phone: "hide"` and `due_text`, give the Table `onCellChange` (a `PATCH` of the one field, showing a 409's message) and `onAdd`, and mark the computed columns `editable: false` or `render`; add the customers' GSTIN guard in `server/invoice-routes.ts` (it sits inside `guardInvoiceWrites`, so `server/index.ts` needs no change). Server tests send `X-Flock-App-Level` with `X-Flock-User`, as the kit now needs a level for undo, Clear samples and customize.

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename the Invoices, Customers and Settings pages (all locked: each is linked from the others, and issuing needs the customers and the business settings), rename a customer's name, GSTIN and address (locked: an issued invoice bills them and GSTIN decides IGST), rename or hide email and phone, and add their own fields to customers. Invoices, their lines and payments stay as they are: every field feeds the totals, the status or the printed tax invoice, and an issued invoice is fixed. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- A Home widget, declared in `flock.app.json` `widgets` with no app code: how many invoices are still drafts. Unpaid and overdue totals are not offered as widgets: the app works them out from the lines and payments, so a plain table query would get them wrong.

## 1.1.3-beta.1

- The invoices, invoice, customers and settings pages follow the kit's layout rules: the New customer and Record payment forms sit in their panel or card without a second box, and spacing comes from `Row` and the app's CSS (on the scale) instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row`).
- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.
- Tests: a schema change that drops a field applies at the start (no approval step, no `approvals` option).

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the receipt drawn in its header), in place of the 🧾 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: a picked customer opens under its row (it opened above the list); Add opens right under the page header. On an invoice, the top Record payment opens the payment form right under that button, and the Payments card's own button opens it in the card. Escape closes them. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
- New invoice lines default to no tax for an unregistered seller (18% when the seller has a GSTIN).
- The business identity (name, GSTIN, address, email, payment details) starts empty instead of the sample studio, and an empty value is valid. A real invoice cannot be issued while the company name is empty (the route answers `business_name_missing`; the page says "Add your company name in Settings before issuing" with an Open settings button); drafts can still be made and edited and print "Your company name" in its place. Sample invoices keep the sample seller as issued. New Settings page for the company details.
