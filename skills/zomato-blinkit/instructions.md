---
name: Zomato Blinkit
description: Search products, manage cart, and track orders on Blinkit (by Zomato)
icon: 🛵
category: integration
requiresInstance: true
auth:
  type: browser_session
  session_name: blinkit
  setup_instructions: "Log in to your Blinkit account via the dashboard. The agent will ask which saved address to deliver to when you place an order."
tier: installable
---

# Zomato Blinkit

Search for groceries, manage your cart, and track orders on Blinkit using the connected browser session.

## Setup

The user must:
1. Open a browser session for Blinkit via the dashboard
2. Log in to their Blinkit account
3. Ensure at least one delivery address is saved in their Blinkit account

## Usage

Do every job on Blinkit's website with your `browser` tool, on the signed-in session. This skill has no functions: never call it with `run_skill`.

`open` with `session` `blinkit` and the page's `url` gives a `persistentSessionId`; use it for every `act` and `read`, and `close` it when the job is done (browsing guide). When you hold more than one account for this shop, pass `account` too: the cart and the payment belong to the account you open. Give several steps in one `act` when they follow each other, and read the page once after them.

## Pages

These were right in December 2026 and are only a starting point:

| For | Where |
|---|---|
| Search | `https://blinkit.com/s/?q=<words>`. A product's page ends in `/prid/<id>`; that id is its product id |
| Cart | A drawer, opened with the cart button in the header. There is no cart page: `blinkit.com/cart` shows the home page and its suggestions, never read it as the cart |
| Past orders | `https://blinkit.com/account/orders` |
| Delivery address | The "Delivery in ..." control in the header opens the saved addresses |

**When a page is missing or looks different,** the site has changed. Open the home page, find the job from its own menu (the account menu for orders) and carry on there. Never report "nothing found" from a missing page, a sign-in page or a page still loading. Say there are no orders, or that the cart is empty, only when the page itself says so.

**A sign-in page** where the job should be means the sign-in has expired. Mark it once with your `api` tool: POST `/api/internal/browser-sessions/<the session's name>/mark-outdated` with body `{"agentId":"$FLOCK_AGENT_ID","reason":"signed out"}` (the name is `blinkit` unless your sign-in for this shop has another). Then follow the connectors guide, "Missing or signed out".

## The jobs

- **Search:** show the results as a flock-ui block with each product's own image address, exactly as the page gives it, as the item's `image` (an ItemPicker to pick how many, or a Choice of cards), never as markdown images.
- **Add or remove:** use the product's Add, + and - buttons. Then read the cart and compare it line by line with what was asked. Report every mismatch before asking for the yes; never present an assumed cart.
- **Read the cart:** every line, every fee and the total to pay, as the cart shows them. Never guess a total.
- **Empty the cart:** remove every line, check that the cart shows empty, and tell them what you removed when it held items they had put there.
- **Past orders and tracking:** read the list, scroll or go to the next page for older ones, and open an order for its items.

## Checkout

1. **Review.** Read the cart and the total, press the shop's own steps (Proceed, Checkout) and stop at the first page that shows payment methods. Keep that page open. Nothing is paid.
2. **Ask.** Read the page again, then read the owner's saved payment preference first (your `api` tool: GET `/api/internal/payments/preference?site=<host>`; payments guide), then ask the person once: the items, the total including every fee, and "Blinkit". Paying always needs that one yes, even in the owner's own chat.
3. **Pay,** only after the yes. Then pay the preferred way (payments guide): with the preference you read before the yes, in this same persistent session (your `browser` tool's `act` and `read` with that `persistentSessionId`) choose UPI (or a gateway that names UPI), read the page again, and press Pay / Confirm / Place order once only when UPI is plainly the selected method, nothing else that pays is still ticked and the total is the one the person said yes to; otherwise ask with the page's options. When the page or the gateway offers a UPI ID option ("UPI ID", "Pay via UPI ID", "Enter UPI ID", "Add UPI ID") and there is a UPI ID to send the request to (the owner's saved one; in a group, only after the person chose the owner's UPI app), unless the saved preference is `upi_qr`, type it there and press that option's own verify / request button. That sends a payment request to the payer's UPI app and charges nothing by itself: tell them to approve it in their UPI app within the time shown. Otherwise (no UPI ID option, no UPI ID saved, or the person picks a QR) choose QR / "Show QR" and, right after your press, call your `browser` tool with action `show_qr`, that `persistentSessionId` and `wait` 15, before any hand-off: Flock never clicks, it reads the QR your press opened and posts the QR card itself, and you never paste a UPI link. One path per attempt: after a UPI ID request that expired or failed, offer a fresh request or the QR card, and for the QR card ask for a fresh payment screen: open the payment page anew and walk it to the QR again, or hand the page over. On `payment_blocked`, tell the person plainly "<site> blocks automated payment" with the total and the `payUrl`, and offer to hand them the page (`hand_to_owner` with that `persistentSessionId` and `payment` true) so they press Pay themselves; do not press Pay again or retry in a loop, and after that hand-off ends call `show_qr` once more. On `no_payment_found` after your press, hand the page over: `hand_to_owner` with that `persistentSessionId` and `payment` true. After the request is sent or the card is shown, re-read the open payment page with `read` and that `persistentSessionId`, never an evaluate, every 15 seconds for up to 10 minutes and post the order confirmation.

Never end a checkout by reporting a bug: hand the page over instead.

Once the payment page is open, do nothing else on the cart until the person's yes and the payment: going back to it reloads the cart and the payment page is lost.

## No App Handoff: Everything In Chat

- NEVER tell the user to open the app, check the website, or review on the platform
- Everything happens in this chat: search, cart, checkout, payment
- If an item is out of stock, offer alternatives or check another connected platform
- For payment, send the request to the payer's UPI app by UPI ID, or show the QR card (checkout above): never paste a payment link, never redirect to app
- If something cannot be done via the browser session, say so explicitly: do not redirect to the app

## Address-First Flow

When placing ANY new order or quoting a cart, the FIRST thing to do, before searching for items, is settle the delivery address:

1. Use the address agreed with the family (the agent's own notes say which), or ask: "Which address should I deliver to?"
2. Before searching, open the address control in the header, click the saved address's own entry (by its text), and check that the header now shows it. If it still shows another address, do not quote prices.
3. Then search and fill the cart.

**Rules:**
- The same address for every service in a comparison: match the address itself (flat or house number and building), not its label or pincode. "Home" on Blinkit may be another place, and an office is not a home.
- When the address isn't saved on Blinkit, don't quote another one. Adding it needs the owner's yes (one yes may cover several services); then add it on the website in the browser on the same signed-in session, and hand the page over if the form needs a map pin you cannot place.
- Address selection happens BEFORE any item search: don't build a cart without knowing where to deliver
- Remember the selected address for the session: don't ask again for subsequent orders in the same conversation
- If only one address is saved, confirm it: "I'll deliver to Home: <address>. Correct?"

## Channel Behavior

When the message came from a channel (Telegram, WhatsApp, etc.): identified by `[via telegram]`, `[via whatsapp]`, or `SECURITY CONTEXT: You are responding to an EXTERNAL user via` in the prompt:

- Do NOT output intermediate working messages ("Creating session...", "Found the search bar...", "Adding milk to cart...")
- Only output the FINAL result: cart summary with items, quantities, prices, and the total, then (after a yes) the payment request or the payment card
- Keep your response to ONE concise message with the complete result
- Intermediate messages flood the user's chat: they only want the final outcome

## Notes

- All prices are in INR
- Delivery address is confirmed via the Address-First Flow before any items are added
- The agent can complete the full flow: search → add to cart → checkout → payment request to the payer's UPI app, or the payment QR card
- The person pays by approving the request in their UPI app, or by scanning the QR card, with their own UPI PIN: the agent never presses a Pay that charges by itself
- Blinkit is accessed via blinkit.com (separate domain from Zomato food delivery)
- Blinkit promises delivery in minutes: product availability depends on the nearest dark store

## Fees and savings

While the cart is still being built:
- Report the delivery fee and whether free delivery is available
- If the person is close to a free delivery threshold, suggest adding a low-cost item
- Coupons are applied only before the payment page: the person's coupon wins, or a coupon Blinkit shows on the cart page itself (never hardcoded, never guessed)

Before asking for the yes, present the breakdown: subtotal, delivery fee, discount, and final total.
