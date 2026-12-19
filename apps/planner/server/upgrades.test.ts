// The 5.6 upgrade (the simple cart, docs/2026-12-14-simple-cart-spec.md section 4), on the shape of a live family's data: an
// open cart with a line from days ago with no day, one at qty 0 waiting for a stock answer, and one for tomorrow; purchases of
// an app order that was never paid; the stock questions' state; an unpaid order still to be spoken of. Today is Monday 14 Dec.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { olderThan, runUpgrades, UPGRADES } from "./upgrades";
import { getHouse } from "./family";
import { DATA_VERSION } from "./db/constants";

const NOW = new Date(2026, 11, 14, 10);
const TODAY = "2026-12-14", TOMORROW = "2026-12-15";

async function oldHome() {
  const k = await boot({ now: () => NOW });
  const run = (sql: string) => k.kit.sqlite.run(sql);
  const stamp = "'2026-12-07', '2026-12-07'";
  // The items: pasta, curd, berries (asked about every day, snoozed by the last unanswered ask), milk.
  run(`INSERT INTO items (id, item, name, unit, asks_unanswered, last_ask_key, snoozed_until, created_at, updated_at) VALUES
    ('i-pasta', 'pasta', 'pasta', 'g', 0, NULL, NULL, ${stamp}),
    ('i-curd', 'curd', 'curd', 'g', 1, '2026-12-13:evening', NULL, ${stamp}),
    ('i-berries', 'mixed berries', 'mixed berries', 'g', 2, '2026-12-13:evening', '2026-12-15', ${stamp}),
    ('i-milk', 'milk', 'milk', 'ml', 0, NULL, '2026-12-20', ${stamp})`);
  // The open Zepto cart: pasta from 7 Dec with no day, berries at 0 waiting for an answer, curd for tomorrow.
  run(`INSERT INTO orders (id, app, status, created_at, updated_at) VALUES ('cart', 'zepto', 'open', ${stamp})`);
  run(`INSERT INTO order_lines (id, order_id, item_id, item, qty, source, for_date, created_at, updated_at) VALUES
    ('l-pasta', 'cart', 'i-pasta', 'pasta', 1, 'added', NULL, ${stamp}),
    ('l-old', 'cart', 'i-curd', 'curd', 1, 'everyday', '2026-12-10', ${stamp}),
    ('l-berries', 'cart', 'i-berries', 'mixed berries', 0, 'low', NULL, ${stamp}),
    ('l-milk', 'cart', 'i-milk', 'milk', 2, 'everyday', '${TOMORROW}', ${stamp})`);
  // An order placed and never paid (its purchases counted when it was placed, voided when it was not paid), a paid one, and
  // a placed one still waiting: purchases of the two unpaid ones go; the paid one's and the history's stay.
  run(`INSERT INTO orders (id, app, status, unpaid_notice, placed_at, created_at, updated_at) VALUES
    ('o-unpaid', 'zepto', 'not_paid', 'pending', '2026-12-05T10:00:00.000Z', ${stamp}),
    ('o-placed', 'zepto', 'placed', NULL, '2026-12-13T10:00:00.000Z', ${stamp}),
    ('o-paid', 'zepto', 'paid', NULL, '2026-12-01T10:00:00.000Z', ${stamp})`);
  run(`INSERT INTO item_events (id, item_id, date, kind, app, amount, order_id, order_ref, void, created_at, updated_at) VALUES
    ('e-unpaid', 'i-curd', '2026-12-05', 'purchase', 'zepto', 400, 'o-unpaid', NULL, 1, ${stamp}),
    ('e-placed', 'i-curd', '2026-12-13', 'purchase', 'zepto', 400, 'o-placed', NULL, 0, ${stamp}),
    ('e-paid', 'i-curd', '2026-12-01', 'purchase', 'zepto', 400, 'o-paid', NULL, 0, ${stamp}),
    ('e-history', 'i-curd', '2026-11-29', 'purchase', 'zepto', 400, NULL, 'Z1', 0, ${stamp}),
    ('e-ask', 'i-berries', '2026-12-13', 'ask', NULL, NULL, NULL, NULL, 0, ${stamp}),
    ('e-unanswered', 'i-berries', '2026-12-14', 'unanswered', NULL, NULL, NULL, NULL, 0, ${stamp})`);
  return k;
}

describe("the 5.6 upgrade", () => {
  it("drops the old cart lines and the unpaid orders' purchases, clears the ask state, works every item out again, silently", async () => {
    const k = await oldHome();
    const emitted: string[] = [];
    const logged: string[] = [];
    runUpgrades(k.kit.db, (table: string, id: string) => { emitted.push(`${table}:${id}`); }, NOW, (l) => logged.push(l));
    // 1. Only tomorrow's line is left on the open cart.
    expect(k.rows("order_lines").map((l) => [l.item, l.for_date])).toEqual([["milk", TOMORROW]]);
    // 2. Only purchases of a paid order, or from the history, are left.
    expect(k.rows("item_events").filter((e) => e.kind === "purchase").map((e) => e.id).sort()).toEqual(["e-history", "e-paid"]);
    // 3. No ask state; the snooze an ask set is cleared, the family's own (milk, never asked) is kept.
    expect(k.rows("items").map((i) => [i.item, i.asks_unanswered, i.last_ask_key, i.snoozed_until])).toEqual([
      ["pasta", 0, null, null], ["curd", 0, null, null], ["mixed berries", 0, null, null], ["milk", 0, null, "2026-12-20"]]);
    // The old ask rows stay, and are read as nothing.
    expect(k.rows("item_events").filter((e) => e.kind !== "purchase").map((e) => [e.kind, e.tag])).toEqual([["ask", null], ["unanswered", null]]);
    // 4. Every item worked out again: curd from its two purchases left (one cycle: not sure enough to be put on by itself).
    expect(k.rows("items").find((i) => i.item === "curd")).toMatchObject({ last_bought: "2026-12-01", lasts_days: 2, confident: 0 });
    // 5. The unpaid order is not spoken of.
    expect(k.rows("orders").find((o) => o.id === "o-unpaid").unpaid_notice).toBe("sent");
    // Done once: the version is kept, and a second run does nothing.
    // (and the 5.6.1 and 5.6.1.1 ones after it: upgrades run in order)
    expect(k.rows("house")[0].data_version).toBe("5.6.1.1");
    expect(logged).toHaveLength(3);
    expect(logged[0]).toContain('"lines":3');
    expect(emitted).toContain("order_lines:l-pasta");
    k.kit.sqlite.run(`INSERT INTO order_lines (id, order_id, item, qty, source, for_date, created_at, updated_at) VALUES ('l-new', 'cart', 'rice', 0, 'added', NULL, '2026-12-14', '2026-12-14')`);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
    expect(k.rows("order_lines").map((l) => l.id)).toContain("l-new");
  });

  it("leaves a new home empty: no household row is made, and the row made later starts at the newest version", async () => {
    const k = await boot({ now: () => NOW });
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
    expect(k.rows("house")).toEqual([]);
    expect(getHouse(k.kit.db).data_version).toBe(DATA_VERSION);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
  });

  it("names the newest upgrade as the data version a new household row starts at", () => {
    expect(UPGRADES[UPGRADES.length - 1].version).toBe(DATA_VERSION);
  });

  it("versions compare by their numbers", () => {
    expect(olderThan("5.6", "5.6.1")).toBe(true);
    expect([olderThan("5.6.1", "5.6.1.1"), olderThan("5.6.1.1", "5.6.2")]).toEqual([true, true]);
    expect([olderThan(null, "5.6"), olderThan("4.6", "5.6"), olderThan("5.6", "5.6"), olderThan("5.10", "5.6"), olderThan("5.5.9", "5.6")]).toEqual([true, true, false, false, true]);
  });
});

// Refill reminders are off until the family says yes (5.6.1, refill.ts): a home that connected a shop before keeps them on, as
// if it had said yes (never asked); a home with none connected starts off, and is asked after its first read.
describe("the 5.6.1 upgrade", () => {
  it("a home with a shop connected keeps refill reminders on and is never asked; one with none stays off", async () => {
    const k = await boot({ now: () => NOW });
    await k.op("set_shopping_apps", { main: "zepto", connected: ["zepto"] });
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.6'`);
    expect(k.planner.week.households.load().setup.grocery?.refill).toBeUndefined();
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})[0]).toContain('"kept":1');
    const g = k.planner.week.households.load().setup.grocery;
    expect(g?.refill).toBe(true);
    expect(g?.refillAskedAt).toBeTruthy();
    const none = await boot({ now: () => NOW });
    getHouse(none.kit.db);
    none.kit.sqlite.run(`UPDATE house SET data_version = '5.6'`);
    expect(runUpgrades(none.kit.db, () => {}, NOW, () => {})[0]).toContain('"kept":0');
    expect(none.planner.week.households.load().setup.grocery?.refill).toBeUndefined();
  });
});
