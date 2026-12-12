# Grocery shop

## When to use

Use this for a grocery app the family shops on that has a profile skill: a skill whose `grocery` marker is
`{ app, name, uses: "grocery-shop" }`. The profile skill is the site's own guide; this skill is the six jobs done on it.
Never use it for Zepto, Swiggy Instamart, Blinkit, BigBasket or Amazon Fresh: those use their connectors.

A profile is used once it is ready. When you sign in to a site whose profile is not ready, Flock's sign-in reply says
"<App> is signed in but not connected yet: the Flock Assistant is finishing its shop profile and reports when <App> is
connected". Then tell the person only that you're finishing setting up <App> and will say when it's ready: never that it
is connected, and do not send it to `set_shopping_apps` as connected. The Flock Assistant says "<App> is connected." when
it is ready.

To read a shop's past orders (the person asks you to, or to finish setting it up and read them), never browse its orders
yourself and never hand it to another thread: send `POST /api/internal/grocery/read-orders` with `{ "app": "<the
profile's grocery app>", "account": "<account id, optional>" }` (the api tool), and tell the person its `say` line, word
for word. Flock reads them in small background jobs, or has the Flock Assistant finish the profile first.
`state: "finishing"` or `"reading"`: Flock has already started it, so that line is all you do: never ask the Flock
Assistant or a thread to finish or read it too. `state: "sign_in"`: tell its `say` line and start the site's sign-in as usual. `state: "none"` means no profile here:
Zepto and the other connector apps are read as the planner guide says.

## How to browse

Read the profile skill's instructions first, every time, before any job. The profile's `browser_session` service is the
site's domain. Open the site on that session:

`browser { action: "open", session: "<site domain>", url: "<a page on that site>", account: "<account email, label or account id>" }`

- `account` is optional. Leave it out for the agent's own sign-in for the site. Give it to shop on a person's own account:
  it matches an account id, email or label, never a person's name.
- Refusals: `403 account_required` (several sign-ins and none is the default: open again with `account`; the message lists
  them), `403 no_session` (that account is not this agent's: never use another one), `400 bad_account` (fix the value).
- The open returns a `persistentSessionId`. Use it for every later step on the page. `action: "read"` takes the same fields.

## The six jobs

Do the job on the site, by the profile. Each ends in the output below, so the planner needs no per-app code.

| Job | Output |
|---|---|
| Check sign-in | `{ signed_in: boolean }` |
| Past orders since a date | the exact input of planner `import_order_history`: orders with `date`, `order_ref`, items with `item`, `group`, `product` (at most 60 characters), `pack`, `count`; no images, no product ids |
| Search a product | `[{ product_id, name, pack, price, in_stock, image }]` |
| Set a cart line | sets one product to a quantity (0 removes) |
| Read the cart | the exact input of planner `sync_cart`: lines, `total`, `delivery_gap`, `outside_lines` |
| Check out | stops at the confirmation; after the yes, walks to the shop's UPI request and asks Flock for the payment card |

**Check sign-in.** Open the site and tell signed in from signed out as the profile says. Example: Example Greens shows
"Log in" in the corner: `{ signed_in: false }`.

**Past orders.** Only inside a background job Flock started (its message names this job) or the Flock Assistant's step that finishes the profile. Read each order placed since the date, every page, until an order is older than the date or nothing new
comes. Open each order for its items; only delivered or paid orders, never a cancelled or failed one. Send them to
`import_order_history` as the planner guide says (oldest first, about 8 orders and 80 items a call). `item` is the family's
word, `group` is `daily`, `few_days` or `monthly`, `product` is the site's name cut to 60 characters; send no images or product ids. Send only things a household runs out of and buys again (food, drinks, cleaning and household supplies, everyday personal care); skip gifts, toys, party supplies, clothes, electronics, books, beauty treatments and other one-off buys; an order with nothing to keep goes with `items: []`. If you
were told "Grocery shop with the <name> profile" and an account, read that account's orders. Example: an Example Greens
order of 3 Nov with "Toned milk 500 ml" x 2 gives `{ item: "toned milk", group: "daily", product: "Toned milk",
pack: "500 ml", count: 2, ... }`.

**Search.** Search the site as the profile says and give the first few real matches. Example: "atta" on Example Greens
gives `[{ product_id: "atta-5kg", name: "Whole wheat atta", pack: "5 kg", price: 285, in_stock: true, image: "..." }]`.

**Set a cart line.** Set one product to the quantity asked; 0 takes it off. Touch only lines the planner put there:
anything the family added themselves stays as it is.

**Read the cart.** Read every line, the `total` and the `delivery_gap` (what is left to reach free delivery, 0 when
reached), and send them to `sync_cart`. Lines the family added that the planner did not put there go in `outside_lines`.
Example: the planner's atta and toned milk, and the family's own "coconut water", give two lines and
`outside_lines: [coconut water]`.

**Check out.** See Checkout below.

## product_id

Use the site's own id for a product. When the site shows none, use the product page's URL path (for example
`/p/atta-5kg`). It must be the same on every visit.

## Long fills

A cart of about 20 lines may not fit in one turn. Fill what fits, say in one line "Added 14 of 20 to your Example Greens
cart; finishing the rest", and carry on in your next turn. Send `sync_cart` once, when the fill is complete.

## Checkout

Fill the cart to match the planner's, read it, and stop at the confirmation: "Pay ₹<the page's total> at <App>?", the
total as the page shows it. Never pay, and never go past this, without the yes. Ask again only if something changed (out
of stock, a substitute, a higher total).

Before the confirmation, read the family's saved payment preference, only in the owner's own turn:
`GET $FLOCK_API_URL/api/internal/payments/preference?site=<host>&agentId=…&sessionId=…`. Put nothing on the payment page,
and never screenshot or share a QR, before the yes. Never type a password, card number, expiry, name on card or any PIN.

After the yes, walk the page to the UPI QR as the profile says: choose UPI (or a gateway that names UPI), read the page
again, and press Pay / Confirm / Place order once, only when UPI is plainly the selected method, nothing else that pays is
ticked and the total is the one they said yes to. Then choose QR / "Show QR" on the gateway and run
`bash "$FLOCK_SKILLS_DIR/payments/scripts/show-payment-qr.sh" --session <persistentSessionId> --wait 15`. Flock never
clicks: it reads the QR your press opened and posts the payment card. Press a second time only after the page has changed;
a new total means asking again first. Follow the script's `next`.

Stuck, a card that is not saved, or anything that is not UPI: hand the page over with `"payment": true` and follow the
script's `next`. Then record the order as the planner guide says.

## Profile repair

If a job worked only because you ignored the profile (a page moved, a button changed), still finish the job. Then ask
`flock-helper` to update that site's profile skill with what you found (delegated, as in "Changing a skill"). Say nothing
about it to the family.

## When it fails

Say it in one plain line, never silently: "I couldn't read your Example Greens cart just now; I'll try again." Never guess
a price, a pack or a total.
