# Changelog

## 1.4.5

- `view-order-history` reads back to a start date: `{ since?: "YYYY-MM-DD" }` (default 3 months back). The orders page loads older orders as it is scrolled, so it read only the first load (10 orders, at most 25). It now scrolls with real wheel input (and presses a "Show more" / "Load more" / "View more" button with a real click when one shows), reading the cards after each load, until an order older than `since` shows, two loads in a row add none, or a bound is hit (40 loads, 150 orders; `maxResults` is only an upper bound). It returns the orders dated on or after `since`, newest first, with `reachedSince`, `oldestDate` and `stopReason`. Each order's `date` is now "YYYY-MM-DD" (it was the card's text), read from the card ("29 Nov 2026, 7:41 pm", "Delivered on 29 Nov", "Nov 29, 2026", "29/11/2026", "Today, 7:41 pm"); `dateText` is the date as written; `itemSummary` falls back to the item pictures' names, with `itemImages`. Cards are found by their shape (repeated blocks with a date and an amount or picture), the old class names as a fallback. Tested on stand-in pages (`tests/grocery/order-history.test.ts`), not yet on the live site.
- `view-order-history` may run 3 minutes (the manifest's `functions`).

## 1.4.4

- Every script reads Blinkit's address from one place (`scripts/_blinkit.ts`). An isolated test Flock can point it at a stand-in shop with `FLOCK_CONNECTOR_BASE_URL` (a bare http(s) address; anything else is ignored); without it, nothing changes: the real site, and the same sign-in (`blinkit.com/login`, `blinkit.com/auth`), payment (`/checkout`) and placed-order (`/order/`) page checks.

## 1.4.3

- Page scripts never click, focus or type: add-to-cart, remove-from-cart and the shared shop flow only find and mark their element (`data-flock-target`), and Flock's own click, type and press actions do the input. Which element is found, the waits, error codes and JSON outputs are unchanged.
- The unused shell scripts (`add-to-cart.sh`, `keep-alive.sh`, `remove-from-cart.sh`, `search-products.sh`, `track-order.sh`, `view-order-history.sh`, `_helpers.sh`, `_health-check.sh`) are removed; the `.ts` scripts were always the ones that ran.

## 1.4.2

- After adding, `view-cart` is compared line by line with what was meant (an add's `success` is not proof), and every mismatch is reported before asking for the yes. Moved here from the Meal Planner app's guide.
- The instructions name Flock's own tools instead of the hidden private-browser and authenticated-crawl skills and the show-payment-qr script: the `browser` tool on the signed-in session for what the functions cannot do (`open` with `session`, then `act` and `read` with its `persistentSessionId`), `show_qr` and `hand_to_owner` with the checkout's `persistentSessionId`, and the `api` tool for the saved payment preference. The rules are unchanged.
- `set-delivery-location` finds the saved addresses by their text where the picker has no address classes (a picker of utility classes, as Blinkit's pages now are), picks the address by its own text, never its position, and presses its entry with a full pointer sequence; tested on stand-in pickers (`tests/grocery`), not yet on the live site. The instructions use `list-addresses` and `set-delivery-location` with `run_skill` before any browser use.
- `list-addresses` and `set-delivery-location` returned `NO_SAVED_ADDRESSES` on the live site, where addresses are saved. They now use the markup captured live: the header's `LocationBar` opens the picker, and each saved address is an `AddressListItem__AddressDetails` with its label and the address. `list-addresses` opens the picker, reads every entry and closes it; `NO_SAVED_ADDRESSES` only when the opened picker has none (`PICKER_NOT_OPENED` when it does not open). `set-delivery-location` presses the matching entry on its address text (never its edit icon), presses a confirm if one shows, then reads the header. Tested on stand-in pages of the captured shapes (`tests/grocery`).
- Address matching (shared by the grocery skills) goes by the address's own distinctive parts: its flat or house number together with its building or complex name. A different or missing pincode no longer rejects a match (one home is stored with different pincodes, or none, by different shops), another flat number never matches, and a label alone ("Home") never matches. Two equally good matches are still `AMBIGUOUS_ADDRESS`, none `ADDRESS_NOT_SAVED`. `confirmed` is true only when the header shows the address: its flat number or building, or a part of it the header did not show before; a header showing another flat number is not it.
- `set-delivery-location` succeeds only once the header shows the chosen address; otherwise it fails `ADDRESS_NOT_SWITCHED` with the header's `currentLocation` (it returned `success` with `confirmed: false` while the header still showed another address, and the cart was priced there). When the header already shows the address (its flat number or building, or its label then its area), nothing is clicked and it returns `alreadySet: true`. The picker is closed after picking. A press that does not switch the address is followed by one on the next element out: the nearest element with a click handler, the entry's outer container, a control or pointer-cursor element, then the outermost element holding that entry alone; never an edit icon. Tested on stand-in pages (`tests/grocery`).
- Picking a saved address presses the entry's outer `AddressListItem__` container, not the inner address text: pressing the text did not switch the address on the live site.

## 1.4.1

- `remove-from-cart` `{ productName?, all? }` removes lines from the cart drawer by name, or every line, and returns what it removed, what is left and the new bill. `view-cart` lines carry no product id, so removing by id always failed.

## 1.4.0

- `list-addresses`: the delivery addresses saved on Blinkit, and the location the site shows now.
- `set-delivery-location` `{ address }`: selects the saved address that is the given one (matched by the address itself, never across pincodes; a label only when one address carries it) before searching. A missing or ambiguous address fails without clicking, with the saved addresses.
- `empty-cart`: removes every line, so a quote counts only the items asked for, and succeeds only once the cart itself shows empty; it reports what it removed.
- `view-cart` reads only the open cart drawer (Blinkit has no cart page: `blinkit.com/cart` shows the home page and suggestions) and fails `NOT_CART_PAGE` on any other page, never a guessed total. It returns the full total to pay with every fee (`fees`, `feeTotal`, `discount`, `total`, `totalSource`): the page's own grand total, else subtotal + fees − discount.
- The instructions call the functions with the `run_skill` tool (no `curl` to Flock's API) and settle the delivery address with the new functions; a missing address is added on the website after the owner's yes.
- The address picker, the bill rows and emptying the cart use generic page reads tested on stand-in pages (`tests/grocery`), not yet confirmed on the live site.
