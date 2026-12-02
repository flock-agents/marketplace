---
name: Amazon Shopping
description: Search products, add to cart, place orders, and track deliveries on Amazon.in
category: integration
requiresInstance: true
auth:
  type: browser_session
  session_name: amazon.in
  setup_instructions: "Log in to your Amazon.in account via the dashboard browser session."
tier: installable
---

# Amazon Shopping

Search for products, manage your cart, place orders, and track deliveries on Amazon.in using the connected browser session.

## Setup

The user must:
1. Open a browser session for Amazon.in via the dashboard
2. Log in to their Amazon account
3. Ensure their delivery address and payment methods are saved in their Amazon account

## When to Activate

- User asks to order something from Amazon
- User asks to search for a product on Amazon
- User wants to check order status or track a delivery
- Past orders are needed (what was bought, how often): `view-order-history`
- User asks to compare prices on Amazon

## How to Use

1. **Search products**: `read-products`, and show its product cards — for every product but groceries (clothes, gifts, gadgets, home items), sized or not; never a Choice for products
   - **Every shopping ask is a fresh search.** Never show results from your notes or an earlier chat: prices, stock and ASINs go stale. What was picked before may only shape the filters (size, brands liked).
   - **No size question.** Size is a variant like colour: each card shows the variant Amazon's page opens on, priced from its own page, and the card's button reads every other colour and size. Ask nothing before searching unless the ask is too vague to search (what kind of item). When the owner names a size, or you already know it for this kind of item, pass it as `size` exactly as they wrote it — a preference: a product sold under that very size shows in it, any other shows in its default variant. Never convert sizes between systems (40 ↔ M, UK ↔ US).
   - **Read with `read-products`, every time, however the ask was worded** — a hand-off that lists what to capture ("name, price, rating, photo URL") or asks for "a list" changes nothing. It searches Amazon.in and shows each result in the owner's size, read from that variant's own page (title, price, M.R.P., rating, badge, bullets, delivery, stock, photos):

     With the run_skill tool: skill `amazon`, function `read-products`, params `{"query": "men cotton casual shirt", "max": 5, "title": "Cotton shirts"}`.

     `query` is the search with the owner's filters in it (`"asins": ["B0C2YCBW9Y", …]` instead reads products you already have); `size` (optional) a size the owner named, as they wrote it (`"M"`, `"UK 9"`); `max` the products to show (5; at most 10); `title` the block's title. `notInSize` lists the products shown in their default size because they are not sold in the owner's: say so in a few words.
   - **Send its `block` exactly as it is**, in your reply: never retype parts of it, trim, merge or rebuild it, and never add a card of your own beside it. End the reply with one question (which to add to the cart). `skipped` and `note` say what was left out and why: say so in a few words. When the output is long and saved to a file, read that file with `cat` (Bash), never the Read tool — Read cuts long lines, and a cut block is a broken card.
   - **"See all colours and sizes: <product> [<ASIN>]"** — the owner pressed the card's button for that product: run `read-variants` for the ASIN in brackets (with `size` when the owner named one) and send its `block` the same way: the same products again, that one now with every colour and size read from its own page. Say first, in a few words, that it takes a minute or two.

     With the run_skill tool: skill `amazon`, function `read-variants`, params `{"asin": "B07DMZDRV4"}`.
   - **When it fails**: `CAPTCHA_DETECTED` or `SESSION_OUTDATED` — say so, the owner clears it in the Amazon.in browser session; `RATE_LIMITED` — try again in a few minutes; `PAGE_CHANGED`, `SCRIPT_ERROR` or no answer — Amazon.in's pages have changed: read by hand once with your `browser` tool (`open` with `session` set to the Amazon.in sign-in's name from `list` and `https://www.amazon.in/` gives a `persistentSessionId`; then one `read` with it and `pages`, up to 5 at once: each result's `https://www.amazon.in/dp/<ASIN>` with steps `[{"action": "readText"}, {"action": "readImages"}]`; `close` it after), show only what you read — one variant per product, its own large photo — and tell the owner the full cards are back once the skill is updated.
   - Only read values go on a card; never invent an ASIN, a colour or a size.
   - Groceries and Amazon Fresh only: show the results with their photos (the browser tool's steps `readText`, then `readImages`: the browsing guide) in an ItemPicker to pick how many — never as markdown images, and no `image` for an item whose picture you could not match
2. **Add to cart**: Add the selected item to the user's cart
   - **Checkout from product cards**: a message starting `[Checkout from …'s product cards]` has one line per cart item, ending with its ASIN in brackets. With your `browser` tool on the Amazon.in sign-in (`open` with its `session` gives a `persistentSessionId`), go to `https://www.amazon.in/dp/<ASIN>?psc=1` for each line (`act` with that `url`) and click Add to Cart — that exact ASIN, never a search for it. Then go to Place order.
3. **Place order**: Walk through checkout — always confirm the total and delivery address with the user before placing the order
4. **Track orders**: Check the Orders page for delivery status updates
5. **Read order history**: `view-order-history` reads every order back to a start date, newest first, with its items — never scroll the orders page by hand for this.

   With the run_skill tool: skill `amazon`, function `view-order-history`, params `{"since": "2026-09-01"}`.

   - `since` ("YYYY-MM-DD"): the first day to read back to; default 3 months before today. `maxResults` is only an upper bound (at most 250). It pages through Amazon.in's orders list (10 a page; the last 3 months, or each year back to `since`'s) until an order older than `since` shows or the list ends (25 pages at most).
   - Returns `{ orders, since, reachedSince, oldestDate, stopReason, pages, totalOrders }`: the orders dated on or after `since` (an order whose date could not be read is kept, `date: null`), each `{ orderId, date ("YYYY-MM-DD"), dateText, total, status, statusLabel, items: [{ asin, name, url, image, quantity }], itemsPartial }`. `quantity` is null when the card shows none (one).
   - Every order comes back, groceries or not: one-time buys are for you to leave out.
   - `reachedSince: true`: every order since `since` is in `orders` (an older one was seen, or the list ended). `false`: it stopped at a bound (`stopReason` `"cap"` or `"pages"`), and `oldestDate` is as far back as it read; say so when you report the history as complete.
   - `itemsPartial: true`: the card shows only some of the order's items (an Amazon Fresh order, say): `order-details` with its `orderId` reads them all — `{"orderId": "408-1234567-1234567"}` → `{ order: { orderId, date, dateText, total, status, statusLabel, items } }`.
   - On `CAPTCHA_DETECTED` or `SESSION_OUTDATED` the owner clears it in the Amazon.in browser session; on `PAGE_CHANGED`, read the orders pages by hand with your `browser` tool (`https://www.amazon.in/your-orders/orders?timeFilter=year-2026&startIndex=0`, then `startIndex=10`, …).

## Rules

- ALWAYS confirm with the user before placing an order — show item, price, and delivery estimate
- Never store or display payment details
- If a product is out of stock, suggest alternatives
- Compare prices when the user asks — check multiple sellers for the same item
- For groceries, check Amazon Fresh availability first

## No App Handoff — Everything In Chat

- NEVER tell the user to open the Amazon app or website
- Everything happens in this chat — search, cart, checkout, order tracking
- For payment, walk through checkout in the browser session — never redirect to app
- If something cannot be done via the browser session, say so explicitly

## Channel Behavior

When the message came from a channel (Telegram, WhatsApp, etc.):
- Do NOT output intermediate working messages
- Only output the FINAL result: product details, cart summary, or order status
- Keep your response to ONE concise message with the complete result

## Notes

- All prices are in INR (Amazon.in)
- Amazon has a complex checkout flow — always verify address and payment before confirming
- Payment follows the payments guide: walk through checkout and pay only after the user confirms the total
- Product availability and pricing can change between search and checkout
