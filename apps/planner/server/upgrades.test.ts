// The 5.6 upgrade (the simple cart, docs/2026-12-14-simple-cart-spec.md section 4), on the shape of a live family's data: an
// open cart with a line from days ago with no day, one at qty 0 waiting for a stock answer, and one for tomorrow; purchases of
// an app order that was never paid; the stock questions' state; an unpaid order still to be spoken of. Today is Monday 14 Dec.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { olderThan, runUpgrades, UPGRADES } from "./upgrades";

const LAST = UPGRADES[UPGRADES.length - 1].version;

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
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(logged).toHaveLength(UPGRADES.length);
    expect(logged[0]).toContain('"lines":3');
    expect(emitted).toContain("order_lines:l-pasta");
    k.kit.sqlite.run(`INSERT INTO order_lines (id, order_id, item, qty, source, for_date, created_at, updated_at) VALUES ('l-new', 'cart', 'rice', 0, 'added', NULL, '2026-12-14', '2026-12-14')`);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
    expect(k.rows("order_lines").map((l) => l.id)).toContain("l-new");
  });

  it("runs on a home with nothing in it", async () => {
    const k = await boot({ now: () => NOW });
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toHaveLength(UPGRADES.length);
    expect(k.rows("house")[0].data_version).toBe(LAST);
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
    // Rajma the family said how often they have it: theirs. Tofu bhurji they rated: theirs.
    row("Soy paneer dosa"); row("Rajma", { frequency: "2/week", said: "rajma twice a week" }); row("Tofu bhurji", { rating: "good" });
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged[0]).toBe('data 5.7 (dishes the planner made up): {"rows":1}');
    expect(libraryNames(k.kit.db).sort()).toEqual(["Rajma", "Tofu bhurji"]);
  });
});

// Live run 6: 5.7 marked one of three made-up soups. The marker was the plan step's new_to_family word (slot_dishes.new), which
// the 5.6 model gave to "One bowl mushroom soup" only, the other two read as the family's "soup". A row a planner read wrote is the
// planner's until the family keeps it (rates it, adds a video, says how often, says what it contains or its numbers).
describe("the 5.7.4 upgrade (live run 6: 5.7 missed the planner's own rows)", () => {
  it("every row only a planner read wrote becomes planner_made, saved new or not; a row the family kept stays", async () => {
    const { library, house } = await import("./db/schema");
    const { libraryNames } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    k.kit.db.update(house).set({ data_version: "5.7.3" }).run();
    const dishes = ["One bowl tomato soup", "One bowl mixed vegetable soup", "One bowl mushroom soup"];
    k.planner.week.plans.save([{ date: "2026-12-10", meal: "Dinner", status: "cook" as const, dishes, plates: [{ who: "household", dishes }] }], "app", new Set(["One bowl mushroom soup"]));
    const row = (name: string, extra: object = {}) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Dinner", name, origin: "family_added", contains: "[]",
      contains_read: JSON.stringify({ from: "model" }), updated_by: "app", ...extra }).run();
    for (const d of dishes) row(d);
    row("Moong dal", { contains_read: JSON.stringify({ from: "family", quote: "no onion in it" }) });
    row("Palak paneer", { nutrition: JSON.stringify({ unit: "bowl", per: { kcal: 250 }, from: "family" }) });
    row("Khichdi", { video_url: "https://example.com/v" });
    row("Dal fry", { ratings: JSON.stringify([{ rating: "good", date: "2026-12-09" }]) });
    row("Bhindi sabzi", { disliked: 1 });
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged[0]).toBe('data 5.7.4 (dishes the planner made up, again): {"rows":3}');
    expect(libraryNames(k.kit.db).sort()).toEqual(["Bhindi sabzi", "Dal fry", "Khichdi", "Moong dal", "Palak paneer"]);
  });
});

describe("the 5.7.1 upgrade (owner, 16 Dec: nutrition tracking is one family switch)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  const HOUSE = { id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] };
  const TARGET = { id: "dad:protein_g", nutrient: "protein_g", min: 60, said: { quote: "60 g protein for me" } };
  const PORTION = { dish: "Phulka", count: 3, by: "family" };
  async function home(tree: object[]) {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    k.kit.db.update(house).set({ data_version: "5.7" }).run();
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    return k;
  }

  it("anyone tracked before turns the family's switch on; the people's own field goes, their targets and portions stay", async () => {
    const k = await home([HOUSE, person("dad", { nutrition: { on: true }, targets: [TARGET], portions: [PORTION] }), person("mom", { nutrition: { on: false } }), person("kabir")]);
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged.slice(0, 2)).toEqual(['data 5.7.1 (nutrition tracking for the family): {"rows":1,"on":1}',
      'data 5.7.2 (nutrition tracking for the family, again, and old kind portions): {"tracking":0,"on":0,"kindRows":0}']);
    const tree = k.planner.week.households.load().household.tree;
    expect(tree.map((n) => [n.id, n.nutrition ?? null])).toEqual([["household", { on: true }], ["dad", null], ["mom", null], ["kabir", null]]);
    expect(tree.find((n) => n.id === "dad")).toMatchObject({ targets: [TARGET], portions: [PORTION] });
  });

  it("nobody tracked: the switch is written off, so turning it on later is no first time (review M2)", async () => {
    const off = await home([HOUSE, person("dad", { nutrition: { on: false }, portions: [PORTION] })]);
    runUpgrades(off.kit.db, () => {}, NOW, () => {});
    expect(off.planner.week.households.load().household.tree.map((n) => [n.id, n.nutrition ?? null])).toEqual([["household", { on: false }], ["dad", null]]);
    const bare = await home([person("dad", { nutrition: { on: true } })]);
    runUpgrades(bare.kit.db, () => {}, NOW, () => {});
    expect(bare.planner.week.households.load().household.tree.map((n) => [n.id, n.nutrition ?? null])).toEqual([["household", { on: true }], ["dad", null]]);
  });
});

describe("the 5.7.2 upgrade (live run 5: 5.7.1 was reused)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  // Exactly Viru's rows: an old family kind row and an old model one, next to a dish row.
  const OLD = { kind: "bread", meal: "Dinner", count: 3, unit: "piece", by: "family", said: { quote: "I eat 3 rotis at dinner" } };
  const MODEL = { kind: "rice", count: 1, unit: "bowl", by: "model" };
  const DISH = { dish: "Phulka", count: 2, by: "model" };
  it("a home already at 5.7.1 from the old step gets the family switch and its kind row named; a second run changes nothing", async () => {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: [person("viru", { nutrition: { on: true }, portions: [OLD, MODEL, DISH] }), person("ekta", { nutrition: { on: false } })] as never } }, "app");
    k.kit.db.update(house).set({ data_version: "5.7.1" }).run();
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged[0]).toEqual('data 5.7.2 (nutrition tracking for the family, again, and old kind portions): {"tracking":1,"on":1,"kindRows":1}');
    const tree = k.planner.week.households.load().household.tree;
    expect(tree.map((n) => [n.id, n.nutrition ?? null])).toEqual([["household", { on: true }], ["viru", null], ["ekta", null]]);
    expect(tree.find((n) => n.id === "viru")!.portions).toEqual([{ ...OLD, kind: "Roti" }, MODEL, DISH] as never);
    // Run the step again (as a home that ran the new 5.7.1 would): nothing to do.
    k.kit.db.update(house).set({ data_version: "5.7.1" }).run();
    const again: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => again.push(l));
    expect(again[0]).toEqual('data 5.7.2 (nutrition tracking for the family, again, and old kind portions): {"tracking":0,"on":0,"kindRows":0}');
    expect(k.planner.week.households.load().household.tree).toEqual(tree);
  });
});

describe("the 5.7.3 upgrade (live run 6: a person's age was only in their notes)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  it("an age said as \"N years old\" in a person's own notes becomes their age; an age kept, or none said, stays as it is", async () => {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: [person("household", { kind: "household" }),
      person("son", { about: ["4 years old"] }), person("daughter", { about: ["goes to school", "11 yrs old"] }), person("gran", { about: ["72 years old"], age: 70 }),
      person("baby", { about: ["8 months old"] }), person("self", { about: ["works from home"] })] as never } }, "app");
    k.kit.db.update(house).set({ data_version: "5.7.2" }).run();
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged[0]).toBe('data 5.7.3 (ages from the notes): {"people":2}');
    const tree = k.planner.week.households.load().household.tree;
    expect(tree.map((n) => [n.id, n.age ?? null])).toEqual([["household", null], ["son", 4], ["daughter", 11], ["gran", 70], ["baby", null], ["self", null]]);
    expect(tree.find((n) => n.id === "son")!.about).toEqual(["4 years old"]);
  });
});
