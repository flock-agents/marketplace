# Shop on any grocery app: design

Date: 2026-12-10 · Status: awaiting owner approval · Repos: marketplace (planner, new shared skill) and Flock (Flock
Assistant guide, order sync)

## Why

Families shop on the grocery app they like, and many of those are newer or local apps: FirstClub, Handpickd, 4AMFresh and
others. Today the Meal Planner knows five apps (Zepto, Swiggy Instamart, Blinkit, BigBasket, Amazon Fresh). Any other name is
dropped, so the family gets no pantry estimate, no cart and no ordering on the app they actually use. The owner wants a family
to be able to shop on its preferred app, whichever it is: read past orders, fill the cart and place the order, just as with
Zepto.

Flock already builds a reader for a site it has never seen (the school portal: the Flock Assistant proposes a skill with a
`login`, the family signs in from the chat, the skill is built and attached). This design reuses that path for grocery apps.

## Goals

1. A family can name any grocery app in setup or later, and the planner keeps it.
2. For an app with no connector, the Flock Assistant sets it up once per family: the family signs in from the chat and the
   app is connected.
3. Once connected, the app does everything the five do today:
   - past orders are read into the pantry estimate (after sign-in and at each reminder);
   - the planner's cart is copied into the app's cart and read back (`sync_cart`);
   - the order is placed with one payment confirmation.
4. In one family, the setup is reused: a second adult signs in with their own account; nothing is built again.
5. Test apps: FirstClub, Handpickd, 4AMFresh. All three have a website (owner, 2026-12-10).

## Acceptance (owner, 2026-12-10)

- On each test app, live, through WhatsApp: the app is named, set up through the Flock Assistant, signed in by the owner
  (the owner creates accounts where needed; 4AMFresh already has one with past orders).
- Past orders read into the planner where the account has orders (4AMFresh at least).
- A cart filled from the planner and read back with `sync_cart`.
- Checkout walked to the payment page and the payment card shown with the QR, then dropped: no real payment.

## Non-goals

- Sharing a site's profile between families through the marketplace (approach C; later).
- Apps with no usable website (phone-only). They are told apart and said plainly (below), not supported.
- New payment rails. Payment stays the shop's own UPI request shown as Flock's payment card.
- Changing how the five known apps work. They keep their own connectors.

## Anti-goals (a failure even if it works)

- Paying without the family's yes, or paying an amount other than the one confirmed.
- One family's sign-in, orders or cart reaching another person or another family.
- A setup that silently half-works: "connected" while orders or carts fail with nothing said.
- A build that needs the owner to approve code for every new app (it must be an instructions-only skill, "Simple" in the
  build-skill guide).

## Approaches considered

- **A. A site-specific skill per app, per family.** The Flock Assistant writes a full skill per site. Smallest change, but
  each family pays a full Opus build, and each copy breaks on its own when the site changes. The October Blinkit/Zepto
  failures came from exactly this kind of per-site script.
- **B. One shared "Grocery shop" skill plus a small per-site profile (chosen).** The shared skill knows how to shop on any
  grocery site with the agent's browser. The Flock Assistant only probes the new site and saves its profile. Cheap builds;
  one fix to the shared skill fixes every site.
- **C. B plus profiles shared across families via the marketplace.** Next step after B, not now.

The owner picked B on 2026-12-10.

## Decided

- Scope: read past orders, fill the cart and place the order (owner, 2026-12-10).
- B now; C later.
- Within a family, the profile is built once and reused; each planning adult connects their own account (owner, 2026-12-10).
- Logins to new websites go to the Flock Assistant, not a self-delegated child (owner, 2026-10-16).
- Payment: always one confirmation ("Pay ₹X at <shop>?"); the QR is fetched only after the yes; stuck anywhere in checkout →
  hand the page to the family; a shop's payment page on another host must work (owner, 2026-10-16).
- No code rejections in the planner; code only guides (owner, 2026-12-10, planner-wide).

## The design

### What the family sees

1. "Which apps do you order groceries on?" The family answers "FirstClub and Zepto". Both are saved.
2. Zepto connects as today. For FirstClub, on the family's yes to connecting it: "I'll set up FirstClub. Sign in when I send
   the link."
3. The Butler asks the Flock Assistant to set up FirstClub (the existing "set up <service> and connect it" handoff). The
   family gets the sign-in link in the same chat and signs in.
4. The Flock Assistant probes the site and saves FirstClub's profile. It proves the profile by reading one past order, and
   reports "FirstClub is connected." On failure it says what did not work in one plain line (see Failures).
5. From then on FirstClub behaves like Zepto: orders feed the pantry estimate, the evening reminder fills its cart, and
   placing the order asks "Pay ₹X at FirstClub?" and shows the payment card.
6. A second adult who wants their own FirstClub signs in; the same profile is used.

### Part 1: the shared skill "Grocery shop" (marketplace, new)

- **Ships inside the planner (my call):** `apps/planner/skills/grocery-shop/`, a published skill like `planner` and
  `planner-setup`, so every agent with the planner has it and no install change is needed.
- **Instructions only, no scripts.** The agent does each job with its `browser` tool on the site's saved session, guided by
  the site's profile. Rationale: per-site scripts broke on selector changes; an instructions skill is "Simple" (no owner
  approval to build or update).
- It covers six jobs, each with a fixed output so the planner needs no per-app code:

| Job | Output |
|---|---|
| Check sign-in | `{ signed_in: boolean }` |
| Past orders since a date | the exact input of planner `import_order_history`: orders with `date`, `order_ref`, items with `item`, `group`, `product`, `product_id`, `pack`, `count`, `image` (the site's own image link) |
| Search a product | `[{ product_id, name, pack, price, in_stock, image }]` |
| Set a cart line | sets one product to a quantity (0 removes) |
| Read the cart | the exact input of planner `sync_cart`: lines, `total`, `delivery_gap`, `outside_lines` |
| Check out | stops at the confirmation; after the yes, walks to the shop's UPI request and asks Flock for the payment card |

- `product_id` for a site with no visible id: the product page's URL path. It must be stable between visits.
- **Browsing as the right sign-in (my call):** the jobs use the plain `browser` tool on the profile skill's saved session
  for the chosen account. If Flock's browser tool cannot open a skill's session for a given account today (the lookup lives
  on the skill-run path), Flock gets that small change. No per-site scripts.
- **The family's own cart lines (my call):** a cart fill only touches lines the planner put there; anything the family
  added is left alone and reported as `outside_lines`.
- **Long fills (my call):** when a cart of ~20 lines does not fit in one turn, the agent fills what it can, says so in one
  line ("Added 14 of 20 to your FirstClub cart; finishing the rest"), and finishes in its next turn. The planner keeps which
  lines are done (`sync_cart` with the lines so far).
- It reads the site's **profile** before every job and follows it. When the profile is wrong (a page moved), it does the
  job by looking at the site anyway, and says the profile needs a fix (see Profile repair).
- Checkout follows the commerce spec (`flock-app/server/src/commerce.SPEC.md`): the confirmation names the shop and the
  page's total, the QR is fetched after the yes, the card is Flock's, and a stuck checkout hands the page over.

### Part 2: the site profile (one per site, per family)

- A custom skill the Flock Assistant builds with the existing website sign-in kind:
  `requires: [{ type: "browser_session", service: "<site domain>", loginUrl: "<site's sign-in page>" }]`.
  So sign-in, per-person accounts, the Sign-ins step and connection status all work unchanged.
- Marked as a grocery shop so Flock and the planner can find it: a `grocery` field on the skill,
  `{ app: "<id>", name: "<display name>", uses: "grocery-shop" }`, where `<id>` is the planner's app id (lowercase,
  hyphenated name: `firstclub`).
- Its `instructions` are the profile, in a fixed outline (the same order as Flock's grocery-app guide):
  - Orders, first: the direct orders URL; how to open one order; how the list pages (next button, page URL, load more or
    scroll); where items, packs, counts and images are; how far back it goes.
  - Sign-in page, and how to tell signed in from signed out.
  - Delivery address: where it is chosen, and whether it must be set before search.
  - Search: the URL pattern or the search box.
  - Product: what serves as `product_id`; how to add and change quantity.
  - Cart: the page or drawer; where the total and delivery fee are; minimum order for free delivery.
  - Checkout: the steps to the payment page; which payment option gives a UPI request.
  - Quirks: pop-ups, slot pickers, membership prompts (FirstClub-type), anything the probe met.
  - Probed on: date, and what was proven (one order read, one search).
- Built once in the family's Flock and attached (`associateWith`) to every agent that runs the family's planner: the family
  group's Butler and each person's own Butler.
- **Whose account (my call, same as the five apps today):** a person's own Butler shops on that person's sign-in; the
  family group's Butler uses the account of whoever's app is the household's main app (the first planning adult who signed
  in to it). Order sync reads every signed-in account of the site, as it does for the five; if it counts accounts only for
  MCP connections today, it is extended to browser sign-ins.

### Part 3: the Flock Assistant's build (Flock)

- New guide section, "A grocery app", in the build-connector guide (or a short guide it points to):
  1. Look up first (existing step). A known app is set up as today.
  2. Unknown grocery app: find its website. None, or ordering only in the phone app → say "<App> has no website I can use
     yet" and stop; nothing is built.
  3. Build the profile skill shell with its `login` and `grocery` marker; the family signs in (plan-sign-in / delegated
     sign-in, unchanged).
  4. Probe signed in: orders page, one order, one search, the cart page, the checkout steps up to (never past) the payment
     choice. To prove the cart it may add one item and remove it again (my call); it never touches lines the family put there, and
     nothing is paid.
  5. Write the profile in the fixed outline. Prove it: read one past order through the Grocery shop jobs and check it has
     items. Then activate and report connected.
- The Butler's handoff is the existing `SET_UP_THROUGH_ASSISTANT` path ("set up FirstClub and connect it"). No new route.

### Part 4: planner changes (marketplace)

- **Open app list.** `SHOP_APPS` stays as the five with their own connectors; any other app is kept by id and name.
  `appOf` returns a known id, else the cleaned name as an id; `APP_NAMES` falls back to the name as the family wrote it.
  `CART_SYNC` is true for any app connected through Grocery shop. `cartRoutes` accepts any saved app.
- **Reading the answer.** `namesShopApp` and the read take app names they don't know ("we use FirstClub") when the line is
  about where they buy groceries. A food-delivery app ("we order dinner on Zomato") is still not a grocery app.
- **The question** keeps naming the five as examples and adds "or any other".
- **Connect offer for an unknown app**: the Butler's instructions say: a yes → have it set up through the Flock Assistant
  (same chat, same turn), then `set_shopping_apps` with `signed_in` once it reports connected.
- **Butler guide (`skills/planner/instructions.md`)**: reading orders, copying carts and checking out say "with the app's
  connector, or, for an app set up through Grocery shop, with Grocery shop and that app's profile".
- The `sync-cart` intent and the reminder steps are unchanged otherwise.
- Manifest: `setupOptions.connectors` keeps the five; an unknown app is not a catalog connector.

### Part 5: Flock order sync (Flock)

- `grocery-order-sync.ts`: `groceryShopOf` also recognises a connected skill carrying the `grocery` marker, with its `app`
  and `name`. Then a new sign-in to FirstClub reads past orders at once, as Zepto does.
- `connectedGrocerySkill` finds the profile skill by its marker.
- No other Flock change is expected; the browser session, site guard and payment card already work for any site. The
  payment-page exception (a shop's payment frame on another host) is the one already decided in October.

### Failures

- **No website / phone-only**: said at setup; the app stays saved as the family's app, with no connection, and is not
  offered again.
- **Sign-in not finished**: the existing Sign-ins step and its one reminder.
- **Probe can't prove an order**: "FirstClub is signed in, but I couldn't read your orders yet." The app is connected for
  cart and ordering only if search and cart worked; the order read is retried at the next reminder.
- **A job fails later**: the agent says it in one plain line in the reminder or reply ("Couldn't fill your FirstClub cart
  tonight: <reason>"), never silently. Checkout stuck → page handed over.
- **Profile repair**: when a job succeeded only by ignoring the profile, the agent asks the Flock Assistant to update that
  site's profile (delegated build, "Changing a skill"). No family message.

## Constraints

- Public marketplace repo: no real family names in code, tests, fixtures or examples.
- Planner tests: single files only; never the full suite or a whole-project `tsc`.
- Flock version: the `grocery` marker and order-sync change need a Flock release; the planner must still work on an older
  Flock (unknown apps then stay saved with no connection offered). The planner's `minFlockVersion` rises only when the Flock
  release exists.
- Model cost: the probe runs on the Flock Assistant's model once per site per family; the jobs run on the shopping agent's
  model with the browser, which is slower than scripts. A cart fill of ~20 lines must finish inside the reminder's turn.

## Left to the builder

- Where exactly the `grocery` marker lives in the skill record (field vs tag), as long as Flock and the planner read the same
  one.
- How the shared skill phrases each job's steps and examples.
- Whether the probe's "one search" uses a staple ("milk") or an item from the past order.
- Test fixtures (made-up shop pages) for the shared skill's output shapes.

## Calls made in writing this (owner to check)

- Whose account each job uses (Part 2).
- A small Flock change is acceptable if the browser tool can't use a skill's session by account (Part 1).
- The probe may add and remove one cart item (Part 3).
- Long cart fills finish over two turns and say so (Part 1).
- Grocery shop ships inside the planner (Part 1).

## Amendment after the live test (2026-12-11)

- **Profile ready flag.** A profile is used only once the Flock Assistant marks it ready (`grocery.ready: true`), after it
  proved one past order. Until then the app is signed in but not connected: Flock's sign-in reply says so, the Butler says
  only that it is finishing setting up the app, and the Flock Assistant says "<App> is connected." when it is ready.
- **Built signed in.** The stub is created before the sign-in and probed only after it; nothing is probed signed out.
- **Small silent order jobs.** Flock reads a site's past orders in small background jobs, one list page or one batch of
  orders at a time, silent to the family, and stops at the first failed batch.
- **`read_until` op.** The planner's read-only `read_until { app, account? }` answers how far the caller has read that app
  (or that account of it), keyed as `import_order_history` keys it, so Flock starts each read where the last one stopped and
  checks each batch landed. It records nothing.
