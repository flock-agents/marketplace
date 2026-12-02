# Changelog

## 1.4.5

- `view-order-history` reads back to a start date: `{ since?: "YYYY-MM-DD" }` (default 3 months back). The orders page loads older orders as it is scrolled, so it read only the first load (10 orders, at most 25). It now scrolls with real wheel input (and presses a "Show more" / "Load more" / "View more" button with a real click when one shows), reading the cards after each load, until an order older than `since` shows, two loads in a row add none, or a bound is hit (40 loads, 150 orders; `maxResults` is only an upper bound). It returns the orders dated on or after `since`, newest first, with `reachedSince`, `oldestDate` and `stopReason`. Each order's `date` is "YYYY-MM-DD", read from the card's text ("29 Nov 2026, 7:41 pm", "Delivered on 29 Nov", "Nov 29, 2026", "29/11/2026", "Today, 7:41 pm"); `dateText` (also `placedAt`, as before) is the date as written; `itemSummary` falls back to the item pictures' names, with `itemImages`. Cards are found by their shape (repeated blocks with a date and an amount or picture), the old class names as a fallback. Tested on stand-in pages (`tests/grocery/order-history.test.ts`), not yet on the live site.
- `view-order-history` may run 3 minutes (the manifest's `functions`).

## 1.4.4

- Every script reads BigBasket's address from one place (`scripts/_bigbasket.ts`). An isolated test Flock can point it at a stand-in shop with `FLOCK_CONNECTOR_BASE_URL` (a bare http(s) address; anything else is ignored); without it, nothing changes: the real site, and the same sign-in page check (`bigbasket.com/signin`, `bigbasket.com/login`).

## 1.4.3

- Page scripts never click, focus or type: add-to-cart, remove-from-cart, search and the shared shop flow only find and mark their element (`data-flock-target`), and Flock's own click, type and press actions do the input. Search scrolls with real wheel input. Which element is found, the waits, error codes and JSON outputs are unchanged.
- The unused shell scripts (`add-to-cart.sh`, `keep-alive.sh`, `remove-from-cart.sh`, `search-products.sh`, `track-order.sh`, `view-order-history.sh`, `_helpers.sh`, `_health-check.sh`) are removed; the `.ts` scripts were always the ones that ran.

## 1.4.2

- After adding, `view-cart` is compared line by line with what was meant (an add's `success` is not proof), and every mismatch is reported before asking for the yes. Moved here from the Meal Planner app's guide.
- Every `search-products` call failed with "evaluate: SyntaxError: Unexpected token 'const'": its page script was a plain template string, so its regexes lost their backslashes. It is `String.raw` now, and the rating in a card's heading ("4.2", "5122 Ratings") is no longer read as the pack size. Checked on the live search page; `tests/grocery/page-scripts.test.ts` keeps every page script's backslashes.
- A search with no product cards (BigBasket sells nothing that matches) returns no products and a `note`, instead of failing on a 10-second wait for cards: the page script waits for the cards itself.
- The instructions name Flock's own tools instead of the hidden private-browser and authenticated-crawl skills and the show-payment-qr script: the `browser` tool on the signed-in session for what the functions cannot do (`open` with `session`, then `act` and `read` with its `persistentSessionId`), `show_qr` and `hand_to_owner` with the checkout's `persistentSessionId`, and the `api` tool for the saved payment preference. The rules are unchanged.
- `add-to-cart` takes `query` (the search the product came from) and adds from those search results: the card's Add (found by its text), then its "+" for each more unit, without opening the product page; it returns `quantityAdded`. Without `query`, the product page as before.
- `set-delivery-location` finds the saved addresses by their text where the picker has no address classes (a picker of utility classes, as Blinkit's pages now are), picks the address by its own text, never its position, and presses its entry with a full pointer sequence; tested on stand-in pickers (`tests/grocery`), not yet on the live site. The instructions use `list-addresses` and `set-delivery-location` with `run_skill` before any browser use.
- `list-addresses` and `set-delivery-location` returned `NO_SAVED_ADDRESSES` on the live site, where addresses are saved: the address menu sits in the page header, which the generic reader skipped. They now use the markup captured live: the header's "Delivery in …" menu button opens the menu, each `li[role="menuitem"]` is a saved address (label, then the address). `list-addresses` opens the menu, reads every entry and closes it; `NO_SAVED_ADDRESSES` only when the opened menu has none (`PICKER_NOT_OPENED` when it does not open). `set-delivery-location` presses the matching entry, presses a "change address?" confirm if one shows (not captured live), then reads the header. Tested on stand-in pages of the captured shapes (`tests/grocery`).
- Address matching (shared by the grocery skills) goes by the address's own distinctive parts: its flat or house number together with its building or complex name. A different or missing pincode no longer rejects a match (one home is stored with different pincodes, or none, by different shops), another flat number never matches, and a label alone ("Home") never matches. Two equally good matches are still `AMBIGUOUS_ADDRESS`, none `ADDRESS_NOT_SAVED`. `confirmed` is true only when the header shows the address: its flat number or building, or a part of it the header did not show before; a header showing another flat number is not it.
- `set-delivery-location` succeeds only once the header shows the chosen address; otherwise it fails `ADDRESS_NOT_SWITCHED` with the header's `currentLocation` (it returned `success` with `confirmed: false` while the header still showed another address, and the cart was priced there). When the header already shows the address (its flat number or building, or its label then its area), nothing is clicked and it returns `alreadySet: true`. The picker is closed after picking. A press that does not switch the address is followed by one on the next element out: the nearest element with a click handler, the entry's outer container, a control or pointer-cursor element, then the outermost element holding that entry alone; never an edit icon. Tested on stand-in pages (`tests/grocery`).
- The header's "Delivery in 6 minsHome: …" (its spans run together) is read as "Home: …": the delivery time no longer swallows the label.

## 1.4.1

- `search-products` reads today's product cards (`SKUDeck___StyledDiv`: brand, name and pack from the heading, the id from `/pd/<id>/`, selling price and MRP); the old selectors timed out on every search. Checked live 2026-11-10.
- `add-to-cart` finds the product page's button by its text ("Add to basket"), checked live 2026-11-10.

## 1.4.0

- `list-addresses`: the delivery addresses saved on BigBasket, and the location the site shows now.
- `set-delivery-location` `{ address }`: selects the saved address that is the given one (matched by the address itself, never across pincodes; a label only when one address carries it) before searching. A missing or ambiguous address fails without clicking, with the saved addresses.
- `empty-cart`: removes every line, so a quote counts only the items asked for, and succeeds only once the cart itself shows empty; it reports what it removed.
- `view-cart` reads only the `/basket` page and fails `NOT_CART_PAGE` on any other page, never a guessed total. It returns the full total to pay with every fee (`fees`, `feeTotal`, `discount`, `total`, `totalSource`): the page's own grand total, else subtotal + fees − discount.
- The instructions call the functions with the `run_skill` tool (no `curl` to Flock's API) and settle the delivery address with the new functions; a missing address is added on the website after the owner's yes.
- The address picker, the bill rows and emptying the cart use generic page reads tested on stand-in pages (`tests/grocery`), not yet confirmed on the live site.
