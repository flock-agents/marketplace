# Changelog

## 1.2.0-beta.1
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
