# One item per food, across shops — plan

Owner go 2026-12-11: orders from any shop are filed under the house's item for the same food, whatever the brand,
variety, size or shop calls it (Yelakki and Robusta banana are banana; Tata and Rajdhani toor dal are toor dal; toor and
moong dal, garam and chaat masala stay apart). The app decides, not each agent. Product ids alone are per shop, so they
cannot be the answer across shops.

**Spec:** this file, from the owner's go on the chat design (app-side match + merge op).

## Tasks

1. **`server/itemMatch.ts` + `items.aka`** — `matchItems(db, app, lines, model)` maps each sent name to an item:
   exact name → a remembered other name (`items.aka`, JSON list) → same product_id on the app → the same product name
   already bought under exactly one item → else one model call (task shopping, tier balanced) over the house's items
   and the new names with their product names; answer `{ same: [{ name, as }] }`, `as` a known item or another new
   name, anything else ignored. A failed call merges nothing and never blocks the import. `itemFor` also finds an
   item by its `aka`. Tests: `server/itemMatch.test.ts` with a fake model.
2. **Import uses it** — `/api/order-history` rewrites each line's item (and its remembered product's item) to the
   match before merging lines; a sent name filed under another item is added to that item's `aka`. Tests in
   `items.test.ts`: cross-shop banana, imli/tamarind in one batch, model failure keeps names, no model call when all
   names are known.
3. **`merge_items` op** — `{ items: [2+ names], into? }`: events, cart lines and products move to the kept item
   (default: most purchases); the same order (app + order_ref) is kept once; the kept item takes the others' names
   as `aka` and fills its empty settings from them; the others are deleted; the item is recomputed. Manifest entry,
   agentOps route + fields, `import_order_history` description says the app files names itself.
4. **Live** — merge the test stack's imli/tamarind, tori/ridge gourd, methi/methi leaves; owner connects Zepto and
   the cross-shop import is checked.
