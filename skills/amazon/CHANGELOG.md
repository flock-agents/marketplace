# Changelog

## 1.1.15

- `view-order-history` `{ since?: "YYYY-MM-DD", maxResults? }`: every order back to a start date (default 3 months back), newest first, from Amazon.in's orders list (`your-orders/orders`, `timeFilter` `months-3` or `year-YYYY` back to since's year, `startIndex` 0, 10, 20…), until an order older than `since` shows, the list ends, or 25 pages / 250 orders. Each order: number, date ("YYYY-MM-DD"), total, status and its items (name, ASIN and link, picture, quantity when shown), with `reachedSince`, `oldestDate` and `stopReason`. No grocery filter.
- `order-details` `{ orderId }`: one order's page, every item: for an order whose list card shows only some (`itemsPartial`).
- Dates are read from the card's text by the same page code as the grocery skills (`_order_dates.ts`). Tested on stand-in pages of Amazon.in's known markup (`tests/amazon/order-history.test.ts`), not yet on the live site.

## 1.1.14

- `read-products` and `read-variants` run with the run_skill tool, not `skill-exec.sh`; photos for groceries are read with the browser tool's `readText` and `readImages` steps (the browsing guide), not `authenticated-crawl`.
- When the skill fails, the pages are read by hand with the browser tool (`open` with the Amazon.in `session`, then one `read` with `pages`), and checkout from product cards adds each ASIN in that session; payment follows the payments guide. No text describes memory.
- A script run outside Flock says to use the run_skill tool, not `_shared/skill-exec.sh`.
