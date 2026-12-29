# Changelog

## 1.1.16

Needs Flock 0.37.2.

- Much faster: `read-products` and `read-variants` fetch the product pages from the open, signed-in Amazon page, 5 at a time, and read them there, instead of opening each one in a tab. A page that is refused, does not come in time, or gives no title or no price (unless it says the product is sold out) is opened as before.
- A hidden block's script code no longer lands in a card's stock line, and an empty Amazon's Choice block no longer hides a Best Seller badge.
- The instructions say one or two searches usually give enough to answer.

## 1.1.15

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.1.14

- `read-products` and `read-variants` run with the run_skill tool, not `skill-exec.sh`; photos for groceries are read with the browser tool's `readText` and `readImages` steps (the browsing guide), not `authenticated-crawl`.
- When the skill fails, the pages are read by hand with the browser tool (`open` with the Amazon.in `session`, then one `read` with `pages`), and checkout from product cards adds each ASIN in that session; payment follows the payments guide. No text describes memory.
- A script run outside Flock says to use the run_skill tool, not `_shared/skill-exec.sh`.
