# Changelog

## 1.2.0-beta.10

- Needs Flock 0.34.0-beta.1 or later (`minFlockVersion`), the first build with the component library it uses; 0.34.0 left every 0.34.0 beta unable to use it. No other change.

## 1.2.0-beta.9

- The catalogue tells agents to send `direction` (Spent or Received) with every transaction and the amount in plain rupees; a negative amount alone still means money spent.
- Deleting a row asks first again, with the words this app gave before (`confirmDelete` on each table in `flock.app.json`), and still has Undo.
- Investments says how many holdings there are under its title, hides its worth, invested and gain strip until there is a holding, and shows each holding's change as a coloured +29.2% or −3.1% again, as 1.1 did.
- Each page says what it shows when it has nothing yet, in this app's own words again (the page's `empty` in `flock.app.json`).
- Built with Flock's component library 1.19.0 (subtitles, `hideZero`, the `change` kind, empty words). Needs Flock 0.34.0 or later. A customized copy: take `pages/investments.json` and the `transactions` and `investments` pages in `flock.app.json`.

## 1.2.0-beta.8

- The sign of a transaction's amount is given through Flock's kit (`beforeWrite`, library 1.18.0) instead of swapping the
  request before the kit's routes: same rule, same results. Money spent is stored negative, money received positive; an
  agent's negative amount is still money spent; an edit that names neither the amount nor the direction changes neither.
- Built with Flock's component library 1.18.0. Needs Flock 0.34.0 or later. A customized copy: take `server/direction.ts`
  and `server/index.ts`.

## 1.2.0-beta.7

- Spent or received, never a minus sign. A transaction has a "Spent or received" field, and its amount is typed as a
  plain number: "Money spent" and "Money received" set it, and the app's own server gives the amount its sign before the
  row is stored (`server/direction.ts`). Changing the field turns the sign round. An agent that writes a negative amount
  still records money spent. Rows from before get the field from their sign at the next start; no amount changes.
- Investments shows the gain again: worth today, invested and gain in one strip, in compact rupees (₹2.75L). Each holding
  has a Gain and a Change (the gain over invested, a fraction shown as a percent: 0.292 reads 29%), worked out by the app at every read and shown in the table.
  The strip is a new block, `summary`; the two numbers it replaces (`totals`, with `worth` and `invested`) are gone, so a
  change the owner made to them is listed as off. The share by kind chart no longer names its series (the binding fills it).
- Goals have a Progress field: saved over target, a fraction shown as a percent (0.82 reads 82%), worked out at every read. The Goals page keeps its bar
  per goal.
- A transaction has a Receipt: photos or files of the bill, on its page. A transaction's page and its links are named by
  its merchant, not its date.
- Built with Flock's component library 1.17.1 (a percent formula is a fraction, shown with the `ratio` kind); needs Flock 0.34.0 or later. A customized copy: take `server/direction.ts`,
  `server/index.ts`, `server/db/schema.ts`, `server/db/constants.ts`, `src/pages/shared.ts`, `pages/investments.json` and
  the `customize` block of `flock.app.json`.

## 1.2.0-beta.6

- Transactions and Investments are page files, `pages/transactions.json` and `pages/investments.json`, drawn by AppShell.
  Investments shows worth today and invested as two numbers bound to the holdings, the share by kind as a bound chart,
  then the holdings table. The gain number is gone. `TransactionsPage.tsx`, `InvestmentsPage.tsx` and their Add forms are
  gone. Overview, Budgets and Goals stay code (the month totals and budget status come from the server).
- "+ New" starts from a row template, so every required field is filled: "Money spent" (default) and "Money received" for
  transactions, "Holding" for holdings, "Goal" for goals. Money spent is a negative amount.
- A transaction, holding or goal opens as its own page: every field, its own notes (its body) and Delete. Goals' Open now
  goes there too. A sample holding and a sample goal come with a body.
- More is open to reshape without code: blocks anywhere on Transactions and Investments, bodies on transactions, holdings
  and goals, the owner's own lists and pages.
- The `title.transactions` and `title.investments` labels are gone: a page file's title is the page's own name, renamed as data.
- `server/index.ts` no longer passes `customize`: the kit reads it from `flock.app.json`, with the files it names.
- A customized copy keeps every rename, hidden page or field, own field, saved view and own page: both blocks keep their ids.

## 1.2.0-beta.5

- Built with Flock's component library 1.14.3: a view grouped by a date that holds a time groups each row by its day here. Nothing to change in a customized copy.

## 1.2.0-beta.4

- Built with Flock's component library 1.14.2: Escape closes a small menu or picker also while focus is still on the button that opened it. Nothing to change in a customized copy.

## 1.2.0-beta.3

- Built with Flock's component library 1.14.1: Escape closes the small menus and pickers, a failed save takes back only its own change, number cells read 1.5k, 2L and 1.2cr, an edit that moves a row out of a view says so with Undo, and on phones only the first column stays pinned. Needs Flock 0.34.0 or later (`minFlockVersion`).
- Flock now refuses every change on this app's own routes from someone who may only look, so writes here need the "data" level like the list's rows do. Nothing to change in a customized copy.

## 1.2.0-beta.2

- Tables stay tables on phones and edit in place (component library 1.14.0). Each page's main data is a `DataView` block, declared in `flock.app.json` `customize.views`: `all_transactions` (Transactions) and `all_holdings` (Investments). Search, Filter and the "⋯" view settings come with the block, so a person can filter or sort just for themselves and someone with the "customise" level can change the view for everyone or show it as a new page.
- Transactions is a list: the merchant, with the date and category under it and the signed amount at the right. The page's own Search, Category pill and date range are gone (Filter does both). The Add form stays.
- Investments is a table whose cells edit in place; "+ New" opens a new Add form, since every field is required. The Change column is gone (a block shows stored fields only; the strip still shows the gain).
- A row opens only through Open, in a RecordView (a modal, a full page on phones) where every field edits in place, with Delete. Goals keep their bars; Edit became Open. `RowPanel.tsx` is gone.
- The fields of transactions, holdings and goals are named once with `defineTableFields` in `src/pages/shared.ts`, for the blocks, the opened row and the owner's own pages. `withChange` and `GOAL_FIELDS` are gone.
- A viewer without the app level "data" sees no Add and read-only cells.
- For a customized copy: take the library (1.14.0); replace each page's Search, filters, Table and `RowPanel` with its `DataView` block and add `customize.views`; open goals with `RecordView`; delete `RowPanel.tsx`; remove any `phone: "hide"` and Table `expanded`.

## 1.2.0-beta.1

- The owner (or their agent, through `flock_customize`) can shape the app without changing its code: rename or hide the Transactions, Budgets, Investments and Goals pages (Overview is locked), rename the fields of every list, and add their own fields to transactions, holdings and goals. Every template field is locked (rename only, never hidden), because the totals, budgets, net worth, the share by kind and the goal bars are worked out from them. The changes are the app's data, so every later update keeps them and the app stays updatable. Declared in `flock.app.json` `customize`. Needs Flock 0.33.0 or later (the kit with customization).
- Home widgets, declared in `flock.app.json` `widgets` with no app code: what the investments are worth today and the goals, by target date.

## 1.1.3-beta.2

- The Budgets, Goals and Transactions pages and the row panel follow the kit's layout rules: no box inside a box (a New form sits in its panel without a second card), and spacing comes from `Row` and `Stack` instead of inline styles. Needs Flock 0.22.0 or later (the library with `Row` and `Stack`).

## 1.1.3-beta.1

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the receipt drawn in its header), in place of the 💰 emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: a picked transaction or holding opens under its row, and a goal's Edit opens under that goal (they opened above the list). Add a transaction opens right under the page header. Escape closes them. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
- Overview leads with this month's spending for a budget or running-costs use, and with net worth for an investments use: the new `overviewLead` setting (`auto` by default: net worth once real holdings exist, the sample holdings not counted). The income/saved strip is hidden when no income is recorded.
