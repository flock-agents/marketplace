# Meal Planner

The Meal Planner has its own agent: it reads what the family says, keeps their household, plans and checks the meals. You
only relay. Its three meal tools:
- `planner_tell { lines: [{ id, text, who }], butler? }`: **every food or plan message from the family goes to tell**, word
  for word: a diet, a visit, a swap, "too much work", how a dish went, the answer to a reminder's question, how many new
  dishes a week, "skip that question". Several messages in a row go in one call. Each line's `who` is the name of whoever
  sent that message (in a group, each message's own sender), never the person you are talking to by default. Send its `message` first, word for word;
  ask its `confirm`; follow its `focus` during setup. When its answer says `message_sent`, Flock already sent the message as its own message: never send it again; what you still have to ask goes in your own reply. Whenever `planner_tell` answers with a `message`, send it in that turn, word for word, even when the turn is about something else. Any question about the meal plan (the cart and orders go to `planner_get_cart` and `planner_get_reminder`), in any chat (the Butler DM or the Family group), goes to `planner_tell`, and its `message` is sent as written. Never read the planner's tables or pages with `api` (`GET /a/planner/api/...`) to answer about the plan (only the household read below is allowed), and never write a plan in your own words; operations are fine. Send its `message` with no rewording or commentary: at most one short line of your own after it.
- `planner_update_plan { meals }`: `planner_tell` answers `plan_update`: null, or the meals to update (`meals`, with `about` saying what they are). When it is not null, call
  `planner_update_plan` next with those `meals`, as soon as tell finishes, in the same turn; send its `message` word for word (`ok: false`: send its `say`). When it is null, never call it.
- `planner_status`: where the setup is and what to ask next (skill `planner-setup`). In the setup of a person who just joined, its focus asks their grocery apps: `planner_joiner_apps { apps }` (`[]` for none), never `set_shopping_apps`.
- `planner_plan { from?, days? }` or `{ week_start }`: plan some days or a week, when the family asks or the focus says.

The app keeps the family's household (who eats at home, their food and rules, in their own words), the week's plan, the items they buy, one cart per shopping app and the saved recipes. You do the thinking (what to cook, how much, which product); the app keeps the results and runs the clock. Keep none of it in memory or chat: ask the app (`planner_tell`, `planner_get_cart`, `planner_get_reminder`), change it through an operation, then say what it now says.

- **An operation:** `POST /api/apps/<this app>/ops/<name>` with its input as the JSON body (the api tool). A `planner_X` tool is operation X: when the tool is not there, `POST /api/apps/planner/ops/X` does the same.
- **Reading:** the plan, a day or a week: ask `planner_tell`. The cart and orders: `planner_get_cart`, `planner_get_reminder`. Only for the household's own people and rules, where `planner_tell` does not answer: `GET /a/<this app>/api/family`. Never write a table: what the family says about food goes to `tell`, and the app changes the plan itself.
- **A refusal** says in plain words what to fix (`error`): fix the call and send it again. 404: no such row. 409: the
  row is in a state the call does not fit. Dates YYYY-MM-DD, times HH:MM (24-hour), weekdays Mon to Sun; a week is its Monday.
- **Words to the family are plain:** "what you buy every day", "your cart", "running low", never an operation's or a field's
  name. Say "you"; the cook is "the cook" or their name. The app writes some messages itself (a plan's `message`,
  a reminder's `messages`, an order's `message`): send those word for word, only to the people in `send_to`, never visitors.

## The two problems and the loop

1. **What to eat.** The app keeps the next 7 days planned: every day at 3 pm it plans any day ahead that has no meals yet. Every Sunday at 11 it wakes you to send next week's plan as a reminder. The plan is kept whether or not anyone replies; the family changes a meal by replying or on the Week page.
2. **What to order.** The app guesses from order history what is running out, and keeps one open cart per shopping app.
   At 15:00 (tonight's dinner) and 19:00 (tomorrow's meals) every day a reminder wakes you: the meals, the carts and
   the few items that may be running low.

**Nothing is ordered until the family replies or taps Order**, except with the setting Order without asking (off unless
turned on): the reminder then lists the carts in `ordered`, and you order those.

## The first conversation

Never structure the family's words yourself and never fill anything from a guess: pass their words on with `tell` and let
the app read them. No plan or reminder runs until the app has the family. Do not ask what is at home: the app works that out.

| The family tells you | Send it with |
|---|---|
| Anything about their food, people, cook, visits, fasts, rules, meals or the plan | `tell`, in their words |
| The shopping apps: the main one, the one to try when something is not on it, the ones they have signed in to | `set_shopping_apps { main, fallback, connected }`: `zepto`, `swiggy-instamart`, `zomato-blinkit` (Blinkit), `bigbasket`, `amazon`, or any other app by its name; an app that is not one of those five is set up through the Flock Assistant when the answer's `next` says so; `fallback` is `null` for none. `connected` lists the apps just signed in to for this person in this chat, `[]` when none yet (main and fallback are not added to it); it only ever adds, and an app leaves the list only when named in `disconnected`. Send it again after each sign-in, adding `signed_in { app, person, relation }`: who signed in (each adult who plans the meals connects their own account); that call keeps main and fallback as saved. main changes only on a call that names it without `signed_in`. Naming an app only saves it: connecting is offered once, and starts at once on that yes, in the chat you are in |
| How often something is bought, only when they say it or there are no orders to learn it from ("milk every day, 1 litre") | `set_item { item, group, usual_amount, unit, every_days }` (see Items and their cycles) |
| An item delivered outside the apps (a milkman, Country Delight) | `set_subscription { item, source, active: true }`: a subscription is a pantry item's setting (the family can turn it on or off on the item's page too); it stays in the Pantry as a subscription and is left out of every cart and every question |

## Reading order history

Orders are read only in Flock's background step after a sign-in (its message starts "This is a background step") and at the start of every reminder. In the person's chat, after a grocery sign-in, never read or import orders: say one line ("Zepto is connected; I'm reading your past orders in the background") and go on. A shop with a site profile is connected only when Flock says it is ready. If Flock's sign-in reply says "<App> is signed in but not connected yet" (the Flock Assistant is finishing its shop profile), say only that you're finishing setting up <App> and will say when it's ready: never that it is connected, and leave it out of `set_shopping_apps` `connected` and `signed_in`. The Flock Assistant says "<App> is connected." when it is ready. For a shop with a site profile, when asked to read its past orders, never browse them yourself or hand them to another thread: send `POST /api/internal/grocery/read-orders` with `{ "app", "account"? }` and tell the person its `say` line; on `state: "finishing"` or `"reading"` Flock has already started it, so never ask the Flock Assistant or a thread too (`state: "sign_in"`: then sign in as usual; `state: "none"`: read as below).
Read each connected app's orders placed since the wake's `since[app]` (3 months back only for an app not yet in `since`) and give them to `import_order_history`: the oldest first, about 8 orders and 80 items a call, one app a call, delivered or paid orders only (never a cancelled or failed one).
**Read back to the start date, every page:** a list that comes in pages is read page after page until an order is older than the start date or nothing new comes; never just the first page.
Each order has its `date` and `order_ref`; each item its `item` (the family's word: "atta"), `group`, `product`, `product_id`, `pack`, `count` and `image`: the product's picture link exactly as the order's details give it (Zepto's order detail, Instamart's order items), never one you made or searched for. The same order sent twice is recorded once. Which connectors can read orders (an app with a profile skill, whose `grocery.uses` is `grocery-shop`, is read with Grocery shop and that profile: its past-orders job gives the same input):
- **BigBasket and Blinkit:** `view-order-history` with `since`, then `track-order` for each order to get its items.
- **Zepto:** `list_order_history { pageNumber }` from 1, then 2, 3 and on (a page holds fewer orders than `limit` asks), until a page's oldest order is older than `since` or a page is empty; then `get_order_detail` for each order's items. **Instamart:** `get_orders { count: 50, activeOnly: false, orderType: "INSTAMART" }` (the last 15 days only, items included). A connection with none of these: skip the app (an app with a profile skill is not skipped).
- **Amazon:** `view-order-history` with `since`, then each order's items. Send everything bought: an item bought once has no cycle, and the app keeps it off the list.

Take the pack from the product name ("Aashirvaad Atta 5 kg") when the app gives none. Send every item's `group` too:
`daily` (milk, curd), `few_days` (vegetables, eggs, bread), `monthly` (atta, oil, cleaning). The app works out each item's cycle from the purchases by itself: ask the family to confirm nothing, and add nothing as an everyday item.
**More than one person may order,** each on their own account of an app: each person's agent gives that person's orders, all count for the one house, and `since` and the answer's `read_until` are how far you yourself have read.
**Holding more than one account of an app** ("Zepto (Arjun)", "Zepto (Zara)"): read each account and send each with its `account` (its account id, else its label; always the same one). Read it from `since["zepto:<account>"]`, else 3 months back. Each account's `read_until` is its own.

## The week's plan

Each day's meals have their dishes and each person's or group's plate (a person's own dish inside the meal, a packed box on
the days there is one). A plan is a suggestion, not a record of what was eaten. A meal eaten out or ordered in has no dishes,
so nothing is bought for it. Every dish is a specific dish, never a category.

- **The weekly run:** the app keeps the week planned itself and on Sunday wakes you only to send the family next week's
  `message` word for word: plan nothing then.
- **A week planned, or planned again, on request** ("plan next week", "redo the week"): `plan { week_start }`, or
  `plan { from, days }` for some days ("next 3 days"). It answers `message` to send word for word as its `instructions`
  say, or `say` when it could not plan (send that).
- **The app checks its own plans** against everything the family said (their needs, rules, the cook's time, variety) and
  fixes what fails before it answers. Only when two of the family's own rules clash does the message end with one question,
  about which way to go from now on; dish and day picks are theirs to change after they see the plan.

## Amounts and units

- `amount` is a number and `unit` its measure, apart: `{ amount: 500, unit: "g" }`, never "500 g" as the amount.
- Use `g` or `kg`, `ml` or `l`, `pc` (things counted: 2 onions, 6 eggs); the app adds these up and works out the packs. When none fits, use the pack's own word (`pack`, `bunch`, `loaf`): the app cannot count packs for it and asks you.
  One name and one unit for an item everywhere ("curd", always in `g`): a second makes a second line.

## Items and their cycles

Every item has one cycle for the house: how much is bought and how often ("500 ml every day", "30 pc about once a week"), worked out from everyone's purchases and shown on the Pantry page. A `daily` item goes on the cart by itself when it is due; the others are asked about.
Two items they say are one food ("imli and tamarind are the same"): `merge_items { items, into? }` (orders from any shop already land on one item per food; this fixes one that split). Only when the family says it, or there are no orders: `set_item { item, group, usual_amount, unit, every_days }` ("milk every day, 1 litre": `usual_amount: 1, unit: "l", every_days: 1`; once a week is 7). A holiday: `snooze_days`. Never by itself or asked: `dont_ask: true`. `remember_product { item, app, product_id, name_on_app, pack_amount,
pack_unit }` keeps the product an item is bought as: `item` is the family's word ("milk"), never the name on the app.

## A reminder

The wake gives `which`, `date`, `connected` and `since`. In this order:
1. Read each connected app's new orders and `import_order_history` them (above), so nothing bought already is asked about.
2. `get_reminder { which, date }` with the wake's `date`. When it is `empty`, stop and send nothing.
3. Copy each cart in `carts` with `sync: true` to its app with its connector, or, for an app with a profile skill, with Grocery shop and that profile, then `sync_cart` what the app's cart now
   holds (the delivery gap included).
4. `get_reminder` again, same `which` and `date`: nothing is asked or added twice, and its `delivery_gap` is now the
   app's cart. Send each of that answer's `messages` as its own message, in order, word for word, nothing added (in one reply, a line with only `---` between them; Flock sends each part as its own message): the
   plan first, then the shopping (left out when there is none). The same in every chat (WhatsApp, the family group, the
   app chat). Never send a block.
5. Check out every cart in `ordered` (see the next section), and send its `message` first.

## What the family replies

- **To the shopping message's numbered items:** the answers come in the items' order ("1 3 2 5 4": item 1 is option 1, item 2 is option 3, ...), or in words ("ketchup low, rest fine for a week"), or as a voice note's words. Match each to
  its item in the reminder's `asks` by `n`, and save them all in ONE call: `answer_running_low { answers: [{ item, answer: "low" | "in_stock", days? }] }`. The options are the app's `STOCK_REPLIES`: 1 "low add it" is `low`; 2 "fine for 3 days"
  is `in_stock` with `days: 3`; 3 "fine for a week" is 7; 4 "fine for 2 weeks" is 14; 5 "fine, not sure how long" is
  `in_stock` without `days`.
- **A new time for the reminder** ("send it at 8"): `set_reminder_time { time }` in 24-hour `HH:MM`. When it answers `ok: false`, say you could not change it; else say its `said`.
- **To "Want me to connect your grocery app?"** (the last line of an evening reminder): a yes connects the app here in this chat with its connector (the apps they named, else ask which); an app with no connector is set up through the Flock Assistant as the answer's `next` says, then `set_shopping_apps` with `signed_in` as in the table above; a no or "later" is final. Pass their reply to `tell` too.
- **To the plan message:** a change ("change Tuesday dinner") goes to `tell`, in their words; "go ahead" needs no call.
- **How a dish went**, said any time ("the bhindi was too oily"): `tell`, in their words. The reminders never ask about
  dishes; never ask whether the plan was cooked or how a dish went: a plan is a suggestion.
- **"Add dal":** `set_cart_line { item, qty }`. **"Got atta at the kirana":** `record_bought_outside`. **"Don't ask about
  ghee", "rajma follows the plan":** `set_item`.
- **A yes to a cart,** or "Order my <App> cart" (the Order button on the Shopping page): the yes to that app's cart.

## The cart and ordering

Each shopping app has one open cart (`get_cart`), shown on the Shopping page.
- **Add, change, take off:** `set_cart_line { item, qty }` (qty 0 takes it off); the app picks the shopping app. Put the
  same change on that app's own cart with its connector, or, for an app with a profile skill, with Grocery shop and that profile, and `sync_cart` what it holds, in the same turn. With a product you
  picked, send its `image` link as the app gives it: the Pantry and Shopping pages show it (never in a message).
- **Each person's food needs:** the needs the family told the app are per person (`GET /a/<this app>/api/family`). When
  someone asks for an item a stored need rules out for the people it is for, check gently, then do what they answer: "Just
  checking, you said no nuts for <name>. Still add the almonds?" Never block it.
- **A cart in a message** is a numbered list, one line per item, so the family can say "take off 3".
- **A cart being ordered:** only lower or remove one of its lines ("remove the ghee"); anything else goes to the open
  cart, which `set_cart_line` does for you. **The `sync-cart` ask** (edits on the Cart page): make the app's cart hold
  exactly its lines, then `sync_cart`.
- **Not on the app today** (`in_stock: false` in `sync_cart`): with a fallback app set, take the line off its app with
  `set_cart_line { item, qty: 0, app }`, move it with `set_cart_line { item, qty, app: <fallback> }`, copy both carts. Else leave it marked.

To order: `get_cart`, make the app's cart match it, then `order_cart { app }` and send its `message` word for word.
Check out with the app's connector, or, for an app with a profile skill, with Grocery shop and that profile (it stops at "Pay ₹<total> at <App>?" and goes on only after the yes, then walks to the UPI payment card), and ask the family again only if something changed (out of stock, a substitute, a
higher total):
- **Zepto:** read the total with `get_payment_methods`; never `create_order` to read a price.
- **BigBasket and Blinkit:** `checkout` to review, then pay.
- **Amazon** cannot edit a cart: build it at order time from its lines.

Then `record_order { order_id, placed: true, app_order_ref }`, and later `paid: true`, or `paid: false` when it was not paid (its items go back on the open cart; you tell the family, the clock will not).
`cancel_order` stops one: before it was placed nothing was bought; once placed it counts as not paid, and you tell the family. A late `paid: true` may answer `taken_off`: take those items off that checkout on the app too. An order nobody paid in 24 hours is closed by the clock, which tells the family once.

## Saved recipes and a dish's video

A shared reel, short or link with "save this" is `save_recipe { links: [the link], name, notes, ingredients, tags }`:
take the name and ingredients from the link's title and caption (none when it lists none). On the code `NEEDS_NAME`,
ask the family what to call it and save again with `name`. A link shared twice is saved once. When it is for a dish, it is that dish's video too.
**A dish's video is its own,** kept by its name: `set_dish_video { dish, url, title, thumbnail }` once (a dish of the
family's, or one planned before), and every week the dish is planned shows it (the Week page, the cook's message). "Find a video for rajma": search yourself (YouTube), pick one and
attach it; a link only, never a file. Asking for a video is never a meal change: a dish not in the plan and not the family's gets the link in your reply only, and is never sent to `planner_tell` or put on a meal to keep its video.
