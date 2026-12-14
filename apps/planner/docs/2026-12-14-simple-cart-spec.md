# A simpler cart (planner 5.6.0): spec

Status: **awaiting owner approval. Nothing is built.**
Branch: `feat/planner-simple-cart`, off marketplace `origin/stage` at 4c1162ff (planner 5.5.1-beta.2).
Picture of the model: the cart explainer artifact ("How the Meal Planner builds the cart", the "simpler model" section).

## 1. Why

A live family's planner (13 Dec prod pull) shows what goes wrong:

- **One line, sent 26 times.** "Pasta" was added to the Zepto cart on 7 Dec. The family said yes, but the agent asked how they wanted to pay instead of calling `order_cart`, so the cart stayed `open`. From 7 to 13 Dec, both reminders said "Your shopping cart has pasta for tomorrow", 26 times in all.
- **The same question every day.** "Mixed berries was ordered N days ago. Is it still in stock?" was asked every day. The item was due and stayed due for ever. Each unanswered ask led to a 1-day snooze and then the same ask again.
- **Nobody answers.** The family replied to none of these shopping messages after 8 Dec.

The causes are in the code:

- Nothing on the cart ever expires.
- `shoppingMessage` says "for tomorrow" for every line on an open cart, whatever its `for_date`.
- An item stays due until it is bought.
- An item counts as sure about its cycle after two purchases.
- Purchases count as soon as an order is placed, which needs the void/returned logic for orders that never got paid.

## 2. The model in short

The reminder no longer asks stock questions. It builds **tomorrow's cart** from what is due, and the family says "remove X" or "order".

- **What counts as a purchase:** only paid orders.
- **What can be reminded:** an item needs 3 paid purchases and a cycle of 30 days or less.
- **When it is due:** in a window from 1 day before it runs out to 3 days after.
- **How long a cart line lives:** every line is dated, and it ends with its day.
- **Removing an item** means "we still have it", so its run-out moves on by one cycle.
- **An unpaid order** is dropped silently.
- **Copying to the shop:** MCP shops get the cart copied early. Shops reached through a browser get it only after "order".

## 3. Rules

### 3.1 A purchase counts only once paid (owner, 14 Dec)

- **Placing an order records no purchases.** `markPlaced` stops calling `recordPurchase`.
- **How the app learns an order is paid**, either of:
  - `record_order { paid: true }`;
  - the order turns up in the shop's order history (`shop_reads` / `import_order_history`). A delivered order is a paid order. A history line matching an order the app placed (by `app_order_ref`, or by the date-and-product match it uses today) marks that order `paid`.
- **When paid**, each line with a qty becomes a purchase, dated the line's `for_date` (the delivery day), else the day of payment. Dating by delivery day removes the need for `lastingThrough`: an order placed tonight for tomorrow no longer starts the cycle a day early.
- **Unpaid after 24 h** (`UNPAID_AFTER_HOURS`, the `unpaid:<order>` job is kept): the order becomes `not_paid`, and nothing else happens.
  - No message to the family.
  - No lines go back onto a cart.
  - Nothing is voided, because nothing was ever counted.
  - An item still due shows up again on its own through the due check.
- **Paid late** (`record_order paid: true` on a `not_paid` order): its purchases are recorded then.
- **Removed:**
  - line source `returned` and `order_lines.rolled_from`;
  - `orders.unpaid_notice`, `UNPAID_PROMPT` and the order-clock wake that tells the family;
  - `voidPurchases`, the unpaid half of `rollUnpaid`, and the `taken_off` handling in `markPaid`;
  - `lastingThrough`.
- **Kept:** `ORDERING_STALE_MIN` (a cart stuck in `ordering` opens again; nothing was bought).

### 3.2 What can be reminded (owner, 14 Dec)

The app may put an item on tomorrow's cart by itself only when all of these hold:

- it has **at least 3 paid purchases**, so 2 cycles (`confident` becomes `cycles >= 2`);
- its cycle (`lasts_days`) is **30 days or less**, which still includes oil and masalas;
- it is not a subscription and not `dont_ask`.

Every other item still shows on the Pantry page with its cycle. It is just never added by the app.

### 3.3 No groups

- "Daily" is simply a short cycle (about 1 day). There is one due check for every item.
- `items.group` stays in the table but is no longer read.
- `set_item`'s `group` and the import's `group` are accepted and ignored, so older agents are not refused.
- `needs_group`, `GROUP_MEANS` and the group wording in the guide are removed.
- These parts of `ESTIMATE` are removed: `snoozeDays`, `askLeadDays`, `dailyStaleDays`, `maxAsks`, `unansweredLimit`, `missesBeforeWait`, `waitStep` and `waitMax`. `wait_factor` stays at 1.
- `dailyDue` and `pickAsks` become the single check `dueOn` (section 3.4).

### 3.4 The due window

- For delivery day `D` (tomorrow, at the 7 pm reminder), an item is **due when `run_out − 1 ≤ D ≤ run_out + 3`**.
- When `D` is more than 3 days past run-out with no new paid purchase, the item drops out silently and stays out until its next paid purchase. Nothing is due for ever.
- New constants:

  ```ts
  DUE_WINDOW = { before: 1, after: 3 }
  REMIND_MAX_CYCLE_DAYS = 30
  REMIND_MIN_PURCHASES = 3
  ```

### 3.5 Items the plan needs

This covers items whose amount follows the plan (`follows_plan`) and prep items the family buys ready (dosa batter, sprouts). They use the same due check, with the plan setting the date:

- **When:** if the plan uses up what was bought before a meal in the next `PREP_CART_DAYS` days, the item goes on tomorrow's cart. Its note says what it is for ("for Thursday's breakfast").
- **No 3-purchase rule:** the plan says it is needed, so it is not a guess from history.
- **Never bought before:** the item goes on the cart too. If they have some, they remove it, and that removal counts as "still have it". It is no longer asked about.

### 3.6 A dated local cart

- **Every line has a `for_date`, its delivery day.** The 7 pm reminder builds tomorrow's lines.
- **A line the family adds by hand** (`set_cart_line`, or the Cart page) is dated the next delivery day, which is tomorrow.
- **Lines expire.** A line not ordered by the end of its `for_date` is gone. It is deleted without a message whenever a cart is read or built, so no timer is needed. An item still due comes back the next evening through the due check.
- **No more "shown, not ordered" lines.** Lines at qty 0 (`low` lines waiting for an answer) are removed. On the Cart page, unticking a line removes it.
- **One open cart per shop stays:** a line goes on the cart of the shop the item is bought on. The family sees all of it as one "tomorrow's cart" message.

### 3.7 One shopping message, at 7 pm

The message follows this pattern:

- **MCP shop:** "Tomorrow's cart on Zepto: milk, curd, onions, about ₹412. Remove any, or say order."
- **Browser shop:** "Tomorrow's cart on Blinkit: milk, curd, onions. Remove any, or say order." There is no shop price before ordering (owner, 14 Dec).
- **"₹N short of free delivery":** kept, for MCP shops only, from their `sync_cart`.
- **Empty cart:** no shopping message.

Each line is said once, the evening before its day. Because lines expire, the same line is never repeated day after day.

Removed:
- the numbered stock questions: `asks`, `STOCK_REPLIES`, `answer_running_low`, the reply parsing in `REMINDER_PROMPT` step 6;
- `items.asks_unanswered` and `last_ask_key`;
- the `ask` and `unanswered` item events;
- `house.asks_confirmed` and `asks_still_have`.

How the family's replies are handled:

| Reply | What happens |
|---|---|
| "remove the curd" | `set_cart_line { item, qty: 0 }`. On a line the app added, this records a `removed` item event (shown on the item page, not counted as a cycle) and moves the item's run-out to `D + one cycle`. |
| "add pasta" | A hand-added line for tomorrow. |
| "order" / "yes" | `order_cart`, for every shop that has lines. |

### 3.8 Copying to the shop (owner, 14 Dec)

`CART_SYNC` becomes `CART_COPY`:

| Shop | Connects through | Copy |
|---|---|---|
| Zepto | MCP (`zepto-mcp`) | `evening`: at the 7 pm reminder, only when the cart changed since the last copy |
| Swiggy Instamart | MCP (`swiggy-instamart-mcp`) | `evening` |
| Blinkit | browser skill `zomato-blinkit` | `at_order`: only after "order" |
| BigBasket | browser skill `bigbasket` | `at_order` |
| Amazon Fresh | browser skill `amazon` | `at_order` (as today) |
| any other shop | unknown | `at_order` |

- **`evening` shops:**
  - The reminder marks a cart `sync: true` only when its `sync_state` is `pending`.
  - A "remove X" after 7 pm is copied in the same turn, as today.
- **`at_order` shops:**
  - They take today's Amazon path: `building_at_order`, and the agent builds the shop's cart at checkout.
  - The family sees the shop's price there, before paying.
  - There is no debounced `sync:<app>` job for them.

### 3.9 Order without asking

Unchanged: at 7 pm, tomorrow's cart is ordered, and the message is "I've ordered … on Zepto, about ₹412."

### 3.10 A yes orders first (agent guide)

In `skills/planner/instructions.md` and `REMINDER_PROMPT`, a yes to a cart calls `order_cart { app }` **before** anything else, the payment question included. Then the agent checks out and records the order with `record_order`. This is what left the 7 Dec cart open.

## 4. Upgrade (data migration, one run)

On upgrade, with no message to the family:

1. **Old cart lines go:** every open-cart line with `for_date` null or before today, and every qty-0 line. The live family's pasta line goes here.
2. **Unpaid purchases go:** purchase events whose `order_id` is an app order that is not `paid`. A later history read records the real ones as paid.
3. **The ask state is cleared:** `asks_unanswered`, `last_ask_key` and every `snoozed_until` that came from an ask.
4. **Every item is recomputed** under the new rules.
5. **Unpaid notices stop:** orders with `unpaid_notice = pending` are set so no message goes out.

## 5. Files (for the build plan)

- **`server/estimate.ts`:**
  - Add `dueOn(item, D)` (the window, 3 purchases, 30 days).
  - `confident` becomes 2 cycles.
  - Remove `isDue`, `pickAsks`, `dailyDue` and the group leads.
  - `pantryStatus` reads `dueOn`.
- **`server/reminder.ts`:**
  - `build` makes tomorrow's lines from `dueOn` plus plan items.
  - Expired lines are dropped before building.
  - No asks and no qty-0 lines.
  - The 3 pm run builds no cart (section 6, point 1).
- **`server/cart.ts`:**
  - `markPlaced` records no purchases.
  - `markPaid` records them, dated by delivery day.
  - `rollUnpaid` only sets the status.
  - `setLine` dates hand-added lines tomorrow, records `removed` on removing an app-added line, and refuses no `for_date`.
  - `dropExpired(tx, today)` is added.
- **`server/items.ts`:**
  - `answer_running_low` route removed (it answers 410 with a pointer to `set_cart_line`).
  - `group` is ignored.
  - The history import marks a matching app order `paid`.
- **`server/messages.ts`:** a new `shoppingMessage` (section 3.7); `unpaidText` and `STOCK_REPLIES` removed.
- **`server/orderJobs.ts`:** the unpaid job stops waking anyone (no `UNPAID_PROMPT`). The stuck job is kept.
- **`server/db/constants.ts`:**
  - `CART_COPY`.
  - Add the `DUE_WINDOW`, `REMIND_*` and `removed` event kind.
  - Remove `returned`, `ask` and `unanswered`, and the `ESTIMATE` fields listed in section 3.3.
- **`server/routines/reminders.ts`:** `REMINDER_PROMPT` steps 3 and 6.
- **`flock.app.json`:** operation descriptions for `get_reminder`, `set_cart_line`, `set_item`, `record_order`, `order_cart`; `answer_running_low` removed.
- **`skills/planner/instructions.md`:** the stock-reply section removed; the yes-orders-first rule added.
- **Migration:** in `server/legacy/migrations.ts` (section 4).
- **Pages:**
  - Cart page: dated lines, no qty-0 rows.
  - Pantry: "Due" in place of "Low"/"Snoozed" for asks, and "Not reminded: fewer than 3 orders" / "lasts over a month" on the item page.
- **Docs:** `CHANGELOG.md` gets 5.6.0.

## 6. Points for the owner to decide

1. **3 pm reminder: the plan only, no shopping.** Tomorrow's cart is said once, at 7 pm. *Recommended:* the 3 pm shopping line is what doubled the pasta message.
2. **Items the family stated** ("milk every day, 1 litre") with no purchases yet: do they count as reminder-worthy straight away? *Recommended: yes.* What the family says outweighs having no history. Without this, stated milk waits for 3 paid orders.
3. **Plan items never bought** (section 3.5) go on the cart without asking. *Recommended: yes*, since "remove any" covers them.
4. **A hand-added line is dated tomorrow.** If they add it at noon and say "order" at once, it is still ordered today. If they don't order, it is gone after tomorrow.
5. **How "paid" is learned** (section 3.1) depends on the agent calling `record_order paid: true`, or on a later history read. If neither happens, items learn later but nothing goes wrong. Before building, I'll check in prod how often orders reach `paid` today.

## 7. Tests (planner's own, targeted; never the full suite or whole-server tsc)

- **`estimate.test.ts`:**
  - the window edges (−1, +3, +4);
  - 2 vs 3 purchases;
  - a 30-day vs a 31-day cycle;
  - a removal pushes the run-out by one cycle.
- **`cart.test.ts`:**
  - placed records nothing, paid records lines dated by delivery day;
  - unpaid at 24 h: no lines back, no wake;
  - late paid;
  - expiry;
  - a hand-added line's date.
- **`reminder.test.ts`:**
  - **The pasta replay:** a line added 7 Dec 12:40 with no order. Expected: said once at 7 pm on 7 Dec, gone after 8 Dec, never said again.
  - **The berries replay:** 2 purchases. Expected: never added.
  - **Copy flags:** `sync: true` only for Zepto/Instamart with a pending cart, never for Blinkit/BigBasket/Amazon.
  - **Message wording:** with and without a price.
- **Migration test:** on a copy of the shape of the live cart (an open cart, a null-date line, a qty-0 line).
