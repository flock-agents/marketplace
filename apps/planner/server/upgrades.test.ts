// The 5.6 upgrade (the simple cart, docs/2026-12-14-simple-cart-spec.md section 4), on the shape of a live family's data: an
// open cart with a line from days ago with no day, one at qty 0 waiting for a stock answer, and one for tomorrow; purchases of
// an app order that was never paid; the stock questions' state; an unpaid order still to be spoken of. Today is Monday 14 Dec.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { olderThan, runUpgrades } from "./upgrades";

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
    expect(k.rows("house")[0].data_version).toBe("5.7.1");
    expect(logged).toHaveLength(3);
    expect(logged[0]).toContain('"lines":3');
    expect(emitted).toContain("order_lines:l-pasta");
    k.kit.sqlite.run(`INSERT INTO order_lines (id, order_id, item, qty, source, for_date, created_at, updated_at) VALUES ('l-new', 'cart', 'rice', 0, 'added', NULL, '2026-12-14', '2026-12-14')`);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
    expect(k.rows("order_lines").map((l) => l.id)).toContain("l-new");
  });

  it("runs on a home with nothing in it", async () => {
    const k = await boot({ now: () => NOW });
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toHaveLength(3);
    expect(k.rows("house")[0].data_version).toBe("5.7.1");
  });

  it("versions compare by their numbers", () => {
    expect([olderThan(null, "5.6"), olderThan("4.6", "5.6"), olderThan("5.6", "5.6"), olderThan("5.10", "5.6"), olderThan("5.5.9", "5.6")]).toEqual([true, true, false, false, true]);
  });
});

describe("the 5.7 upgrade (review I1)", () => {
  it("a dish the plan step saved new and the family never kept becomes planner_made; their own dishes stay", async () => {
    const { library, house } = await import("./db/schema");
    const { libraryNames } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    k.kit.db.update(house).set({ data_version: "5.6" }).run();
    const plate = (dishes: string[]) => ({ date: "2026-12-10", meal: "Lunch", status: "cook" as const, dishes, plates: [{ who: "household", dishes }] });
    k.planner.week.plans.save([plate(["Soy paneer dosa", "Rajma", "Tofu bhurji"])], "app", new Set(["Soy paneer dosa", "Tofu bhurji"]));
    const row = (name: string, extra: object = {}) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Lunch", name, origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "app", ...extra }).run();
    row("Soy paneer dosa"); row("Rajma"); row("Tofu bhurji", { rating: "good" });
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7 (dishes the planner made up): {"rows":1}', 'data 5.7.1 (who first named each dish): {"theirs":0}']);
    expect(libraryNames(k.kit.db).sort()).toEqual(["Rajma", "Tofu bhurji"]);
  });
});

describe("the 5.7.1 upgrade (round 4 E)", () => {
  it("a planner_made dish the family named in their own words becomes theirs; older family_added rows stay as they are", async () => {
    const { library, house } = await import("./db/schema");
    const { libraryNames } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    k.kit.db.update(house).set({ data_version: "5.7" }).run();
    const stored = k.planner.week.households.load();
    const tree = [...stored.household.tree.map((n) => (n.id === "household" ? { ...n, needs: [{ id: "breakfast", text: "Breakfast is usually dhokla or poha", meals: ["Breakfast"], hard: false, said: { quote: "breakfast is usually dhokla or poha", by: "Asha" } }] } : n))];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never },
      setup: { ...stored.setup, chat: [{ who: "Asha", text: "we love methi thepla on Sundays" }, { who: "Assistant", text: "Want me to add Soy chunk soup?" }] } }, "test");
    const row = (name: string, origin: string) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Breakfast", name, origin, contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    row("Dhokla", "planner_made"); row("Poha", "planner_made"); row("Methi thepla", "planner_made"); row("Soy flour chilla", "planner_made");
    row("Soy chunk soup", "family_added");
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.1 (who first named each dish): {"theirs":3}']);
    // Their words name Dhokla, Poha (a need) and Methi thepla (a chat line of theirs); the Butler's line names no dish of theirs.
    expect(libraryNames(k.kit.db).sort()).toEqual(["Dhokla", "Methi thepla", "Poha", "Soy chunk soup"]);
  });
});
