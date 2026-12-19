// The 5.6 upgrade (the simple cart, docs/2026-12-14-simple-cart-spec.md section 4), on the shape of a live family's data: an
// open cart with a line from days ago with no day, one at qty 0 waiting for a stock answer, and one for tomorrow; purchases of
// an app order that was never paid; the stock questions' state; an unpaid order still to be spoken of. Today is Monday 14 Dec.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { MODEL_UPGRADES, modelUpgradeDue, olderThan, runModelUpgrades, runUpgrades, UPGRADES } from "./upgrades";
import { askWith } from "./core/ask";
import { fakeModel, numbersAnswer } from "./core/fakeModel.fixture";
import { portionPeople } from "./core/numbers";
import { WHO_SCHEMA, WHO_SYSTEM } from "./core/whoIsWho";

/** The last version of all (sync and model steps); BEFORE_MODEL: the last sync step a home with no model call yet reaches (the model steps wait). */
const LAST = [...UPGRADES, ...MODEL_UPGRADES].map((u) => u.version).reduce((a, b) => (olderThan(a, b) ? b : a));
const BEFORE_MODEL = UPGRADES.filter((u) => olderThan(u.version, MODEL_UPGRADES[0].version)).at(-1)!.version;
const SYNC_BEFORE_MODEL = UPGRADES.filter((u) => olderThan(u.version, MODEL_UPGRADES[0].version)).length;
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
    // Done once: the version is kept, and a second run does nothing (the steps after the model's wait for it).
    expect(k.rows("house")[0].data_version).toBe(BEFORE_MODEL);
    // The sync steps before the model's, and 5.7.7 ahead of them (it needs no model).
    expect(logged).toHaveLength(SYNC_BEFORE_MODEL + 1);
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

describe("the 5.7 upgrade (review I1)", () => {
  it("a dish the plan step saved new and the family never kept becomes planner_made; their own dishes stay", async () => {
    const { library, house } = await import("./db/schema");
    const { libraryNames } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    k.kit.db.update(house).set({ data_version: "5.6" }).run();
    const plate = (dishes: string[]) => ({ date: "2026-12-10", meal: "Lunch", status: "cook" as const, dishes, plates: [{ who: "household", dishes }] });
    k.planner.week.plans.save([plate(["Soy paneer dosa", "Rajma", "Tofu bhurji"])], "app", new Set(["Soy paneer dosa", "Tofu bhurji"]));
    const row = (name: string, extra: object = {}) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Lunch", name, origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "app", ...extra }).run();
    // Rajma the family said how often they have it: theirs. Tofu bhurji they rated: theirs.
    row("Soy paneer dosa"); row("Rajma", { frequency: "2/week", said: "rajma twice a week" }); row("Tofu bhurji", { rating: "good" });
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    // Stage's 5.6.1 and 5.6.1.1 steps run first on a home from before them (merged 5.7.0-beta.5).
    expect(logged.find((l) => l.startsWith("data 5.7 ("))).toBe('data 5.7 (dishes the planner made up): {"rows":1}');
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
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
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
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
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
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: [person("viru", { nutrition: { on: true }, portions: [OLD, MODEL, DISH] }), person("ekta", { nutrition: { on: false } })] as never } }, "app");
    // Measured already (5.7.7 ran ahead on the old home): this test is about 5.7.2's own rows.
    k.kit.db.update(house).set({ data_version: "5.7.1", measures_at: NOW.toISOString() }).run();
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
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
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

// Owner, 16 Dec (portions by life stage and sex): older homes get each person's age and sex from what the family already said, by
// one small model call over each person's saved notes and relation; the model judges, code stores. A failed call leaves the fields
// empty (portions as before) and is tried again on the next upgrade or plan run.
describe("the 5.7.5 upgrade: who is who from the notes", () => {
  const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  const VIRU = [person("household", "Household", { kind: "household", nutrition: { on: true } }), person("self", "Viru", { about: ["works in Pune"] }),
    person("wife", "Ekta", { needs: [{ id: "n1", text: "A light dinner", meals: ["Dinner"], hard: false, said: { quote: "Ekta keeps dinner light", by: "Viru" } }] }),
    person("son", "Anay", { about: ["goes to playschool"], said: [{ quote: "my son Anay is four" }] }), person("mother", "Kamla", { age: 70 })];
  const ANSWER = { people: [{ id: "self", age: null, sex: "man", adult: true, appetite: null }, { id: "wife", age: null, sex: "woman", adult: true, appetite: "a small eater" },
    { id: "son", age: 4, sex: "man", adult: null, appetite: null }, { id: "mother", age: 99, sex: "woman", adult: true, appetite: null }, { id: "ghost", age: 30, sex: "man" }] };
  async function home(answers: unknown[], tree: object[] = VIRU) {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    k.kit.db.update(house).set({ data_version: "5.7.4" }).run();
    const model = fakeModel({ people: answers });
    return { k, model, ask: askWith(model) };
  }
  const run = (k: Awaited<ReturnType<typeof boot>>, ask: ReturnType<typeof askWith>, logged: string[] = []) => runModelUpgrades(k.kit.db, () => {}, ask, NOW, (l) => logged.push(l));

  it("is the next version after 5.7.4, and waits for the model: the sync steps never pass it", () => {
    expect(MODEL_UPGRADES.map((u) => u.version)).toEqual(["5.7.5", "5.7.6", "5.7.8"]);
    // 5.7.7 (measures), 5.7.9 (a man's big bowl), 5.7.10 (one snack slot), stage's two steps again (5.7.11, 5.7.12) and the open
    // offers cleared (5.7.13) come after them and run once they are done.
    expect(UPGRADES.filter((u) => !olderThan(u.version, "5.7.5")).map((u) => u.version)).toEqual(["5.7.7", "5.7.9", "5.7.10", "5.7.11", "5.7.12", "5.7.13"]);
  });

  it("on Viru-like notes (a wife, a son aged four): one call; age and sex filled where missing; a kept age stays; stages follow", async () => {
    const { k, model, ask } = await home([ANSWER]);
    const logged: string[] = [];
    await run(k, ask, logged);
    expect(model.purposes()).toEqual(["people"]);
    const user = model.calls[0].user;
    // Each person's relation, notes and the words said of them; never the household node.
    for (const said of ['"id":"wife"', '"name":"Ekta"', "A light dinner", "my son Anay is four", "goes to playschool", '"id":"mother"']) expect(user).toContain(said);
    expect(user).not.toContain('"id":"household"');
    const tree = k.planner.week.households.load().household.tree;
    const of = (id: string) => tree.find((n) => n.id === id)! as any;
    expect([of("self").sex, of("self").adult, of("self").age]).toEqual(["man", true, undefined]);
    expect([of("wife").sex, of("wife").adult, of("wife").appetite]).toEqual(["woman", true, "a small eater"]);
    expect([of("son").age, of("son").sex]).toEqual([4, "man"]);
    expect([of("mother").age, of("mother").sex]).toEqual([70, "woman"]);
    expect(tree.some((n) => n.id === "ghost")).toBe(false);
    expect(Object.fromEntries(portionPeople(k.planner.week.households.load().household, null).map((p) => [p.id, p.stage]))).toEqual({ self: "man", wife: "woman", son: "child", mother: "elder" });
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(logged).toContain('data 5.7.5 (who is who from the notes): {"people":4}');
    // 5.7.6 runs the same step again: done with no second call in the same run.
    expect(logged).toContain('data 5.7.6 (who is who from the notes, again): {}');
    // Once: the next run asks nothing.
    await run(k, ask);
    expect(model.calls).toHaveLength(1);
  });

  it("a failed call leaves the fields empty and the version where it was; the next run tries again", async () => {
    const { k, ask: down } = await home([]);
    const logged: string[] = [];
    await run(k, down, logged);
    expect(k.rows("house")[0].data_version).toBe("5.7.4");
    expect(k.planner.week.households.load().household.tree.some((n) => (n as any).sex)).toBe(false);
    expect(logged.some((l) => l.startsWith("data 5.7.5 (who is who from the notes): not done"))).toBe(true);
    const model = fakeModel({ people: [ANSWER] });
    await run(k, askWith(model));
    expect(model.calls).toHaveLength(1);
    expect(k.rows("house")[0].data_version).toBe(LAST);
  });

  it("nobody missing anything and nothing said of anyone (no count to read): done with no call", async () => {
    const full = VIRU.map((n) => (n.kind === "person" ? { ...n, age: 40, sex: "woman", needs: [], said: [] } : n));
    const { k, model, ask } = await home([ANSWER], full);
    await run(k, ask);
    expect(model.calls).toHaveLength(0);
    expect(k.rows("house")[0].data_version).toBe(LAST);
  });

  it("due only on a home whose sync steps are done: a fresh test home (no version) is never asked", async () => {
    const k = await boot({ now: () => NOW });
    expect(modelUpgradeDue(k.kit.db)).toBeNull();
    const { k: old } = await home([ANSWER]);
    expect(modelUpgradeDue(old.kit.db)?.version).toBe("5.7.5");
  });

  // Live run 7: 5.7.5 left Viru's sex empty (he was only "self", with his name and quotes; nothing said Ekta was his wife), so he
  // got an adult's ⅞. The call is given how everyone relates to whoever set up the planner, and who said each quote.
  const LIVE7 = [person("household", "Household", { kind: "household", nutrition: { on: true } }),
    person("self", "Viru", { said: [{ quote: "Ekta and I cook ourselves.", by: "Viru" }] }),
    person("wife", "Ekta", { sex: "woman", adult: true, said: [{ quote: "Ekta and I cook ourselves.", by: "Viru" }] }),
    person("son", "Anay", { age: 4, sex: "man" }), person("father-in-law", "Appa"), person("meera", "Meera", { about: ["in class 8"] })];
  it("tells the call who set up the planner and each person's relation to them, and who said each quote", async () => {
    const { k, model, ask } = await home([{ people: [{ id: "self", age: null, sex: "man", adult: true, elder: null, appetite: null }] }], LIVE7);
    await run(k, ask);
    const user = model.calls[0].user;
    expect(user).toContain("Whoever set up the planner: Viru.");
    for (const said of ['"id":"self","name":"Viru","relation":"set up the planner"', '"id":"father-in-law","name":"Appa","relation":"father in law"',
      '"id":"meera","name":"Meera","relation":null', '{"quote":"Ekta and I cook ourselves.","by":"Viru"}']) expect(user).toContain(said);
    // The family line names everyone with their relation, those already known too (Ekta, Anay).
    for (const said of ["Ekta: wife", "Anay: son", "Appa: father in law"]) expect(user).toContain(said);
    expect(user).not.toContain('"id":"son"');
  });
  it("the prompt reads sex from relation words both ways, the planner's owner and anyone married as adults, a grandparent or parent-in-law with no age as an elder, a school year as an age", () => {
    for (const said of ["both ways", "whoever set up the planner", "married", "grandparent", "parent-in-law", "school year", "N + 5"]) expect(WHO_SYSTEM).toContain(said);
    expect(JSON.stringify(WHO_SCHEMA)).toContain('"elder":{"type":["boolean","null"]}');
    for (const name of ["Viru", "Ekta", "Priya", "Meera", "Appa"]) expect(WHO_SYSTEM).not.toContain(name);
  });
  it("a home already at 5.7.5 whose owner's sex is still empty is asked again (5.7.6) and filled; an elder with no age is an elder", async () => {
    const { house } = await import("./db/schema");
    const answer = { people: [{ id: "self", age: null, sex: "man", adult: true, elder: null, appetite: null },
      { id: "father-in-law", age: null, sex: "man", adult: true, elder: true, appetite: null }, { id: "meera", age: 13, sex: "woman", adult: null, elder: null, appetite: null }] };
    const { k, model, ask } = await home([answer], LIVE7);
    k.kit.db.update(house).set({ data_version: "5.7.5" }).run();
    const logged: string[] = [];
    await run(k, ask, logged);
    expect(model.purposes()).toEqual(["people"]);
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(logged).toContain('data 5.7.6 (who is who from the notes, again): {"people":3}');
    const h = k.planner.week.households.load().household;
    expect(Object.fromEntries(portionPeople(h, null).map((p) => [p.id, p.stage]))).toEqual({ self: "man", wife: "woman", son: "child", "father-in-law": "elder", meera: "teen girl" });
    await run(k, ask);
    expect(model.calls).toHaveLength(1);
  });

  // Portions leftover D (owner, 17 Dec): the owner's own parent with no age is an elder too; a person whose sex is known but who
  // has no age and no elder word yet is asked, so a home where 5.7.5 filled "man" for them gets the elder.
  it("the owner's own parent with no stated age is an elder: asked though their sex is known, and filled", async () => {
    const { house } = await import("./db/schema");
    expect(WHO_SYSTEM.replace(/\s+/g, " ")).toContain("an adult's own parent (the mother or father of whoever set up the planner or of their spouse)");
    const tree = [person("household", "Household", { kind: "household", nutrition: { on: true } }), person("self", "Viru", { sex: "man", adult: true }),
      person("mother", "Kamla", { sex: "woman", adult: true }), person("son", "Anay", { age: 4, sex: "man" })];
    const { k, model, ask } = await home([{ people: [{ id: "mother", age: null, sex: "woman", adult: true, elder: true, appetite: null }] }], tree);
    k.kit.db.update(house).set({ data_version: "5.7.5" }).run();
    await run(k, ask);
    expect(model.purposes()).toEqual(["people"]);
    const user = model.calls[0].user;
    expect(user).toContain('"id":"mother"');
    // Nothing to fill on the owner (sex and adult known, no notes) or the son (age and sex known).
    expect(user).not.toContain('"id":"son"');
    const h = k.planner.week.households.load().household;
    expect(Object.fromEntries(portionPeople(h, null).map((p) => [p.id, p.stage]))).toEqual({ self: "man", mother: "elder", son: "child" });
  });

  // Portions leftover A (live run 7, bug 7): a count the family stated before portions existed ("maybe one roti at dinner", saved
  // then only as a soft need) becomes that person's family portion row. The model reads it; code stores it, never over a family
  // row already there, and once.
  it("a count stated in a person's saved needs or quotes becomes their family portion row, never over one they have, once", async () => {
    const { house } = await import("./db/schema");
    const tree = [person("household", "Household", { kind: "household", nutrition: { on: true } }), person("self", "Viru", { sex: "man", adult: true }),
      person("wife", "Ekta", { sex: "woman", adult: true, needs: [{ id: "n1", text: "maybe one roti with some sabzi or salad at dinner", meals: ["Dinner"], hard: false, scope: "range", said: { quote: "Ekta has maybe one roti with some sabzi at dinner", by: "Viru" } }],
        portions: [{ dish: "Idli", meal: "Breakfast", count: 2, by: "family" }, { dish: "Roti", meal: "Dinner", count: 3, by: "model", stage: "woman" }] }),
      person("son", "Anay", { age: 4, sex: "man" })];
    const answer = { people: [{ id: "self", age: null, sex: null, adult: null, elder: null, appetite: null, counts: [] },
      { id: "wife", age: null, sex: null, adult: null, elder: null, appetite: null, counts: [
        { dish: "Roti", meal: "Dinner", count: 1, unit: "piece", quote: "maybe one roti with some sabzi at dinner" },
        // A family row for idli at breakfast is there: never overwritten.
        { dish: "Idli", meal: "Breakfast", count: 4, unit: "piece", quote: "four idlis" },
        { dish: "", meal: null, count: 2, unit: "piece", quote: "x" }, { dish: "Dal", meal: null, count: 0, unit: "bowl", quote: "y" }] }] };
    const { k, model, ask } = await home([answer, answer], tree);
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...stored.household, routine: { ...stored.household.routine, meals: [{ name: "Breakfast" }, { name: "Dinner" }] } as never } }, "app");
    k.kit.db.update(house).set({ data_version: "5.7.5" }).run();
    await run(k, ask);
    expect(model.purposes()).toEqual(["people"]);
    expect(WHO_SYSTEM).toContain("counts:");
    expect(JSON.stringify(WHO_SCHEMA)).toContain('"counts"');
    // The family's meals are named, so a count's meal is one of them.
    expect(model.calls[0].user).toContain("The family's meals: Breakfast, Dinner.");
    const ekta = k.planner.week.households.load().household.tree.find((n) => n.id === "wife")!;
    const family = (ekta.portions ?? []).filter((r) => r.by === "family");
    expect(family).toEqual([{ dish: "Idli", meal: "Breakfast", count: 2, by: "family" },
      { dish: "Roti", meal: "Dinner", count: 1, unit: "piece", by: "family", said: { quote: "maybe one roti with some sabzi at dinner", by: "Viru" } }]);
    // Run again (a later step reading the same notes): nothing added twice.
    k.kit.db.update(house).set({ data_version: "5.7.5" }).run();
    await run(k, ask);
    const again = k.planner.week.households.load().household.tree.find((n) => n.id === "wife")!;
    expect((again.portions ?? []).filter((r) => r.by === "family")).toHaveLength(2);
  });

  // Portions leftover B (live run 7: Viru adult → man): a stage the step changes sizes the model rows again at the new stage.
  it("a stage the step changes: model rows of another stage sized again (a catalog dish from the catalog, the rest cleared); family rows stay", async () => {
    const { house } = await import("./db/schema");
    const { catalogNumbers } = await import("./core/catalog");
    const tree = [person("household", "Household", { kind: "household", nutrition: { on: true } }),
      person("self", "Viru", { adult: true, portions: [{ dish: "Idli", count: 3.5, unit: "piece", by: "model", stage: "adult" }, { dish: "Mushroom soup", count: 1, unit: "bowl", by: "model", stage: "adult" },
        { dish: "Phulka", count: 2, by: "family" }] }),
      person("wife", "Ekta", { sex: "woman", adult: true, said: [{ quote: "Ekta and I cook ourselves.", by: "Viru" }] })];
    const { k, ask } = await home([{ people: [{ id: "self", age: null, sex: "man", adult: true, elder: null, appetite: null, counts: [] }] }], tree);
    k.kit.db.update(house).set({ data_version: "5.7.5" }).run();
    await run(k, ask);
    const viru = k.planner.week.households.load().household.tree.find((n) => n.id === "self")!;
    expect(viru.sex).toBe("man");
    expect(viru.portions).toEqual([{ dish: "Idli", count: catalogNumbers("Idli")!.man, unit: "piece", by: "model", stage: "man" }, { dish: "Phulka", count: 2, by: "family" }]);
  });

  it("before a plan turn (set_tracking here) on a home where it is due: filled first, so the read-back has the new stage words", async () => {
    const { house } = await import("./db/schema");
    // Ekta's appetite words would send her portions to the numbers read: left out here, so no other call is made.
    const model = fakeModel({ people: [{ people: ANSWER.people.map((p) => ({ ...p, appetite: null })) }] });
    const k = await boot({ model, now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    const stored = k.planner.week.households.load();
    const off = VIRU.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: false } } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: off as never, routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] } as never },
      setup: { ...stored.setup, firstPlan: { from: "2026-12-10", to: "2026-12-12" }, settledAt: "2026-12-11T10:00:00.000Z" } }, "test");
    k.kit.db.update(house).set({ data_version: "5.7.4" }).run();
    k.planner.week.plans.save([{ date: TOMORROW, meal: "Lunch", status: "cook", dishes: ["Besan chilla"], plates: [{ who: "household", dishes: ["Besan chilla"] }] }], "app");
    const r = await k.op("set_tracking", { on: true });
    expect(model.purposes()).toEqual(["people"]);
    // After the first plan the read-back is facts (5.7.0-beta.7): the stage words as a note; each plate stays on the Week page.
    expect(r.facts.notes).toContain("I have assumed man portion sizes for Viru, woman for Ekta, child for Anay, and elder for Kamla, correct me if I am wrong.");
    expect(r.facts.nutrition.map((x: any) => x.person)).toEqual(["Viru", "Ekta", "Anay", "Kamla"]);
  });
});

// 5.7.7 (owner, 18 Dec): the 150 ml bowl is gone; each dish takes the measure of its type. Rice from the catalog is a big bowl
// (300 ml), dal a katori (150 ml), chaas a glass (250 ml); a dish the catalog does not know stays at 150 ml, as a katori.
describe("the 5.7.7 upgrade (measures by the type of food)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  it("the book's numbers and every portion row move to the new measure by millilitres; the family's counts kept as the same amount", async () => {
    const { library, house } = await import("./db/schema");
    const { dishNumbers } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    // A home from before 5.7.7 (a fresh test home ran it ahead of the model steps).
    k.kit.db.update(house).set({ data_version: "5.7.6", measures_at: null }).run();
    const per = (kcal: number) => ({ kcal, protein_g: 4, carbs_g: 30, fat_g: 2, fibre_g: 1 });
    const row = (name: string, nutrition: object) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Lunch", name, origin: "family_added", contains: "[]",
      nutrition: JSON.stringify(nutrition), updated_by: "app" }).run();
    row("Steamed rice", { unit: "bowl", per: per(200), from: "family", ingredients: [{ name: "rice", grams: 45 }] });
    row("Nani's dal", { unit: "bowl", per: per(150), from: "model", ingredients: [{ name: "toor dal", grams: 25 }] });
    row("Chaas", { unit: "cup", per: per(60), from: "model", ingredients: [{ name: "curd", grams: 80 }] });
    row("Masala chai", { unit: "cup", per: per(90), from: "model", ingredients: [{ name: "milk", grams: 100 }] });
    const stored = k.planner.week.households.load();
    const tree = [person("household", { kind: "household", nutrition: { on: true } }), person("ekta", { portions: [
      { dish: "Steamed rice", count: 1, unit: "bowl", by: "family" }, { dish: "Steamed rice", meal: "Dinner", count: 1.5, by: "family" },
      { dish: "Jeera rice", count: 1.25, unit: "bowl", by: "model", stage: "woman" }, { dish: "Nani's dal", count: 0.75, by: "family" },
      { dish: "Chaas", count: 1, by: "model" }, { dish: "Masala chai", count: 1, by: "family" }, { dish: "Phulka", count: 2, unit: "piece", by: "family" },
      { dish: "Mystery stew", count: 2, unit: "bowl", by: "family" }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.7 (measures by the type of food): {"numbers":3,"rows":6,"homes":1}']);
    expect(k.rows("house")[0].data_version).toBe("5.7.7");
    // Rice per big bowl: twice the bowl's numbers and grams; dal per katori as it was; chaas per glass (250/200); chai stays a cup.
    expect(dishNumbers(k.kit.db, "Steamed rice")).toEqual({ unit: "big bowl", per: { kcal: 400, protein_g: 8, carbs_g: 60, fat_g: 4, fibre_g: 2 }, from: "family", ingredients: [{ name: "rice", grams: 90 }] });
    expect(dishNumbers(k.kit.db, "Nani's dal")).toMatchObject({ unit: "katori", per: per(150) });
    expect(dishNumbers(k.kit.db, "Chaas")).toMatchObject({ unit: "glass", per: { kcal: 75 } });
    expect(dishNumbers(k.kit.db, "Masala chai")).toMatchObject({ unit: "cup", per: per(90) });
    expect(k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!.portions).toEqual([
      // 1 bowl of rice is ½ big bowl; 1½ bowls ¾; 1¼ bowls is ⅝, a tie, down to ½.
      { dish: "Steamed rice", count: 0.5, unit: "big bowl", by: "family" }, { dish: "Steamed rice", meal: "Dinner", count: 0.75, unit: "big bowl", by: "family" },
      { dish: "Jeera rice", count: 0.5, unit: "big bowl", by: "model", stage: "woman" }, { dish: "Nani's dal", count: 0.75, unit: "katori", by: "family" },
      // A count with no unit for a dish that moved from a cup to a glass: 1 cup is 0.8 glass, on the step ¾ (review M4: shown as
      // counted); chai's cup is still a cup.
      { dish: "Chaas", count: 0.75, unit: "glass", by: "model" }, { dish: "Masala chai", count: 1, by: "family" }, { dish: "Phulka", count: 2, unit: "piece", by: "family" },
      { dish: "Mystery stew", count: 2, unit: "katori", by: "family" }]);
    // Twice: nothing is in a bowl any more.
    k.kit.db.update(house).set({ data_version: "5.7.6" }).run();
    const again: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => again.push(l));
    expect(again).toEqual(['data 5.7.7 (measures by the type of food): {"numbers":0,"rows":0,"homes":0}']);
  });

  // Review C1, I1, M1: a row with no unit is read in the unit its food's numbers are in. An extra's is the extra's own (2 tsp of
  // ghee on the dal), never the dish's; a dish's is the one its book row held (a family's numbers per cup or per piece), and the
  // catalog's old one only when the book has none (Chocos was a cup). Each keeps the amount it meant, on its measure's step.
  it("a row with no unit keeps the amount it meant: an extra in its own measure, a dish in its book's measure, Chocos from its cup", async () => {
    const { library, house } = await import("./db/schema");
    const { dishNumbers } = await import("./dishBook");
    const { servingsOf } = await import("./core/nutrition");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    // A home from before 5.7.7 (a fresh test home ran it ahead of the model steps).
    k.kit.db.update(house).set({ data_version: "5.7.6", measures_at: null }).run();
    const per = { kcal: 100, protein_g: 4, carbs_g: 30, fat_g: 2, fibre_g: 1 };
    const row = (name: string, nutrition: object) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Breakfast", name, origin: "family_added", contains: "[]",
      nutrition: JSON.stringify(nutrition), updated_by: "app" }).run();
    row("Kanda poha", { unit: "cup", per, from: "family" });
    row("Paneer tikka", { unit: "piece", per, from: "family" });
    row("Ghee", { unit: "tsp", per: { ...per, kcal: 45 }, from: "family" });
    const rows = [
      { dish: "Dal tadka", extra: "Ghee", count: 2, by: "family" }, { dish: "Steamed rice", extra: "Ghee", count: 1, by: "family" },
      { dish: "Dal tadka", extra: "Curd", count: 1, by: "family" }, { dish: "Kanda poha", count: 1, by: "family" },
      { dish: "Paneer tikka", count: 4, by: "family" }, { dish: "Chocos", count: 1, by: "family" }];
    const stored = k.planner.week.households.load();
    const tree = [person("household", { kind: "household", nutrition: { on: true } }), person("ekta", { portions: rows })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    const ekta = k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!;
    expect(ekta.portions).toEqual([
      // Ghee is in tsp: 2 tsp and 1 tsp stay, on the dal and on the rice alike.
      rows[0], rows[1],
      // Curd was in a bowl, now a katori: the same amount, said in it.
      { ...rows[2], unit: "katori" },
      // The family's poha per cup and tikka per piece: their book is unchanged, so the rows are too.
      rows[3], rows[4],
      // Chocos was a cup and is a katori now: 1 cup is 1⅓ katori, on the step 1¼.
      { ...rows[5], count: 1.25, unit: "katori" }]);
    const serves = (dish: string) => servingsOf(dish, dishNumbers(k.kit.db, dish), "Breakfast", ekta as never, []);
    expect([serves("Kanda poha"), serves("Paneer tikka"), serves("Chocos")]).toEqual([1, 4, 1.25]);
  });

  // Review M2: the step needs no model, so it never waits for one. A home whose model step keeps failing still has its bowls moved
  // at once (the version stays where it was, the step is marked done on the house); when the model steps are done and the version
  // reaches 5.7.7, nothing is moved again, so a row the new measures wrote meanwhile keeps its meaning.
  it("runs ahead of a model step not done yet, and not again when the version reaches it", async () => {
    const { library, house } = await import("./db/schema");
    const { dishNumbers } = await import("./dishBook");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    k.kit.db.update(house).set({ data_version: "5.7.4", measures_at: null }).run();
    k.kit.db.insert(library).values({ key: "nani's dal", slot: "Lunch", name: "Nani's dal", origin: "family_added", contains: "[]",
      nutrition: JSON.stringify({ unit: "bowl", per: { kcal: 150, protein_g: 6, carbs_g: 20, fat_g: 4, fibre_g: 3 }, from: "family" }), updated_by: "app" }).run();
    const stored = k.planner.week.households.load();
    const full = { age: 40, sex: "woman" };
    const tree = [person("household", { kind: "household", nutrition: { on: true } }), person("ekta", { ...full, portions: [{ dish: "Steamed rice", count: 1, by: "family" }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.7 (measures by the type of food), ahead of 5.7.5: {"numbers":1,"rows":1,"homes":1}']);
    expect(k.rows("house")[0].data_version).toBe("5.7.4");
    expect(dishNumbers(k.kit.db, "Nani's dal")).toMatchObject({ unit: "katori" });
    expect(k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!.portions).toEqual([{ dish: "Steamed rice", count: 0.5, unit: "big bowl", by: "family" }]);
    // Meanwhile the new measures write a row with no unit: one big bowl of jeera rice.
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: [...(n.portions ?? []), { dish: "Jeera rice", count: 1, by: "family" as const }] } : n)) } }, "app");
    // A boot again: not run twice ahead.
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
    const after: string[] = [];
    await runModelUpgrades(k.kit.db, () => {}, askWith(fakeModel({ people: [] })), NOW, (l) => after.push(l));
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(after).toContain('data 5.7.7 (measures by the type of food): {"numbers":0,"rows":0,"homes":0}');
    expect(k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!.portions).toEqual([
      { dish: "Steamed rice", count: 0.5, unit: "big bowl", by: "family" }, { dish: "Jeera rice", count: 1, by: "family" }]);
  });
});

// Live run 10: 5.7.7 left Milk in a cup (the catalog had no Milk, the old home's book kept a model's cup). Milk is the catalog's
// now (a glass), and a dish neither the catalog nor the family gave numbers for, still in a cup or a bowl, is read again by the
// numbers read every such dish takes: the measure the model gives it now is the one its rows move to, by millilitres.
describe("the 5.7.8 upgrade (measures the numbers read gives)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  const per = (kcal: number) => ({ kcal, protein_g: 4, carbs_g: 20, fat_g: 3, fibre_g: 0 });
  async function home(answers: Record<string, unknown[]>) {
    const { library, house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    // A home past 5.7.7 (live run 10's).
    k.kit.db.update(house).set({ data_version: "5.7.7" }).run();
    const row = (name: string, nutrition: object) => k.kit.db.insert(library).values({ key: name.toLowerCase(), slot: "Breakfast", name, origin: "planner_made", contains: "[]",
      nutrition: JSON.stringify(nutrition), updated_by: "app" }).run();
    row("Milk", { unit: "cup", per: per(146), from: "model", ingredients: [{ name: "milk", grams: 200 }] });
    row("Badam shake", { unit: "cup", per: per(200), from: "model", ingredients: [{ name: "milk", grams: 180 }] });
    row("Nimbu soda", { unit: "cup", per: per(40), from: "model", ingredients: [{ name: "lemon juice", grams: 20 }] });
    row("Kashayam", { unit: "cup", per: per(20), from: "family" });
    row("Masala chai", { unit: "cup", per: per(90), from: "model", ingredients: [{ name: "milk", grams: 100 }] });
    const stored = k.planner.week.households.load();
    const tree = [person("household", { kind: "household", nutrition: { on: true } }), person("ekta", { portions: [
      { dish: "Milk", count: 1, unit: "cup", by: "model", stage: "woman" }, { dish: "Milk", meal: "Dinner", count: 1.5, by: "family" },
      { dish: "Badam shake", count: 1, by: "family" }, { dish: "Nimbu soda", count: 1, by: "family" }, { dish: "Kashayam", count: 0.5, by: "family" },
      { dish: "Masala chai", count: 1, by: "family" }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    const model = fakeModel(answers);
    return { k, model, ask: askWith(model) };
  }
  const shake = numbersAnswer((dish) => (dish === "Badam shake" ? { unit: "glass", kcal: 250, protein_g: 9, carbs_g: 25, fat_g: 12, fibre_g: 1 }
    : { unit: "cup", kcal: 40, protein_g: 0, carbs_g: 10, fat_g: 0, fibre_g: 0 }));
  const portions = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!.portions;

  it("Milk moves to the catalog's glass with no call; a dish only a model knew is read again in one call and follows the measure it gives", async () => {
    const { dishNumbers } = await import("./dishBook");
    const { k, model, ask } = await home({ numbers: [shake] });
    const logged: string[] = [];
    await runModelUpgrades(k.kit.db, () => {}, ask, NOW, (l) => logged.push(l));
    // 5.7.9 runs right after it (no catalog big-bowl rows here).
    expect(logged).toEqual(['data 5.7.8 (measures the numbers read gives): {"numbers":2,"rows":3,"homes":1}', 'data 5.7.9 (a man\'s big bowl): {"rows":0,"cleared":0,"homes":0}',
      'data 5.7.10 (one snack slot and portions on their step): {"slots":0,"rows":0,"homes":0}', 'data 5.7.11 (refill reminders kept for connected homes, for homes on a 5.7 beta): {"kept":0}', 'data 5.7.12 (the two daily messages, for homes on a 5.7 beta): {"own":0,"together":0,"note":0}', 'data 5.7.13 (open snack and dish offers cleared): {"offers":0,"homes":0}']);
    expect(k.rows("house")[0].data_version).toBe(LAST);
    // One call, for the two dishes no catalog and no family gave numbers for (the catalog's Milk and chai need none).
    expect(model.purposes()).toEqual(["numbers"]);
    expect(model.calls[0].user).toContain("Badam shake");
    expect(model.calls[0].user).toContain("Nimbu soda");
    expect(model.calls[0].user).not.toContain("Kashayam");
    expect(dishNumbers(k.kit.db, "Milk")).toMatchObject({ unit: "glass", per: { kcal: 188.3, protein_g: 8.5 } });
    expect(dishNumbers(k.kit.db, "Badam shake")).toMatchObject({ unit: "glass" });
    // The family's own numbers, and a dish whose measure is the same, are kept as they were.
    expect(dishNumbers(k.kit.db, "Kashayam")).toMatchObject({ unit: "cup", per: per(20), from: "family" });
    expect(dishNumbers(k.kit.db, "Nimbu soda")).toMatchObject({ unit: "cup", per: per(40) });
    expect(dishNumbers(k.kit.db, "Masala chai")).toMatchObject({ unit: "cup", per: per(90) });
    expect(portions(k)).toEqual([
      // 1 cup is 0.8 glass, on the step ¾; 1½ cups 1.2, on the step 1¼.
      { dish: "Milk", count: 0.75, unit: "glass", by: "model", stage: "woman" }, { dish: "Milk", meal: "Dinner", count: 1.25, unit: "glass", by: "family" },
      { dish: "Badam shake", count: 0.75, unit: "glass", by: "family" }, { dish: "Nimbu soda", count: 1, by: "family" }, { dish: "Kashayam", count: 0.5, by: "family" },
      { dish: "Masala chai", count: 1, by: "family" }]);
    // Done: never run again.
    expect(modelUpgradeDue(k.kit.db)).toBeNull();
  });

  it("a failed read moves nothing and leaves the version where it was; the next run tries again", async () => {
    const { dishNumbers } = await import("./dishBook");
    const { k, ask } = await home({});
    const logged: string[] = [];
    await runModelUpgrades(k.kit.db, () => {}, ask, NOW, (l) => logged.push(l));
    expect(logged).toEqual(["data 5.7.8 (measures the numbers read gives): not done, tried again next time"]);
    expect(k.rows("house")[0].data_version).toBe("5.7.7");
    expect(dishNumbers(k.kit.db, "Milk")).toMatchObject({ unit: "cup" });
    expect(portions(k)![0]).toEqual({ dish: "Milk", count: 1, unit: "cup", by: "model", stage: "woman" });
    await runModelUpgrades(k.kit.db, () => {}, askWith(fakeModel({ numbers: [shake] })), NOW, () => {});
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(portions(k)![0]).toEqual({ dish: "Milk", count: 0.75, unit: "glass", by: "model", stage: "woman" });
  });

  // Review round 4, R4-6: never a model call on every boot and plan turn without end.
  it("a call that answered is done, even when it left every dish out (never asked again)", async () => {
    const { dishNumbers } = await import("./dishBook");
    const { k, model, ask } = await home({ numbers: [{ dishes: [] }] });
    await runModelUpgrades(k.kit.db, () => {}, ask, NOW, () => {});
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(dishNumbers(k.kit.db, "Badam shake")).toMatchObject({ unit: "cup" });
    expect(dishNumbers(k.kit.db, "Nimbu soda")).toMatchObject({ unit: "cup", per: per(40) });
    // The catalog's Milk still moves.
    expect(dishNumbers(k.kit.db, "Milk")).toMatchObject({ unit: "glass" });
    const calls = model.calls.length;
    await runModelUpgrades(k.kit.db, () => {}, ask, NOW, () => {});
    expect(model.calls.length).toBe(calls);
  });
  it("a call that keeps failing is given up after 3 tries: the catalog's dishes still move, the version is set, no more calls", async () => {
    const { dishNumbers } = await import("./dishBook");
    const { k, model, ask } = await home({});
    const logged: string[] = [];
    const calls: number[] = [];
    for (let i = 0; i < 5; i++) { await runModelUpgrades(k.kit.db, () => {}, ask, NOW, (l) => logged.push(l)); calls.push(model.calls.length); }
    // Each run's read (its own retry included) on the first three; none after.
    expect(calls[0]).toBeGreaterThan(0);
    expect(calls[2]).toBe(calls[0] * 3);
    expect(calls[4]).toBe(calls[2]);
    expect(new Set(model.purposes())).toEqual(new Set(["numbers"]));
    expect(logged.filter((l) => l.includes("not done"))).toHaveLength(2);
    expect(k.rows("house")[0].data_version).toBe(LAST);
    expect(dishNumbers(k.kit.db, "Milk")).toMatchObject({ unit: "glass" });
    expect(dishNumbers(k.kit.db, "Badam shake")).toMatchObject({ unit: "cup" });
  });
});

// I2 (owner, 18 Dec, option B): a man's portion of a big-bowl dish (rice, biryani, pulao, khichdi, noodles, pasta) is 1 big bowl
// (300 ml), not half of one. The stage shares stay (woman ¾, elder ⅔ → ¾, child ½, toddler ⅓ → ¼, on the ¼ step). Each model row
// for a catalog big-bowl dish is sized again from it by stage; the family's rows, a revise's one-meal rows and extras are kept; a
// person whose appetite the family described has theirs cleared, for the next numbers read to judge from the new usual.
describe("the 5.7.9 upgrade (a man's big bowl)", () => {
  const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  async function home() {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    // A home past 5.7.8 (live run 11's).
    k.kit.db.update(house).set({ data_version: "5.7.8" }).run();
    const stored = k.planner.week.households.load();
    const tree = [person("household", { kind: "household", nutrition: { on: true } }),
      person("viru", { sex: "man", adult: true, portions: [
        { dish: "Steamed rice", count: 0.5, by: "model", stage: "man" },
        { dish: "Veg biryani", count: 0.5, by: "model" },
        { dish: "Moong dal", count: 1, by: "model", stage: "man" },
        { dish: "Steamed rice", meal: "Dinner", count: 0.5, by: "family" },
        { dish: "Steamed rice", date: "2026-12-20", meal: "Lunch", count: 0.25, by: "model", stage: "man" },
        { dish: "Steamed rice", extra: "ghee", count: 1, unit: "tsp", by: "model", stage: "man" },
        { dish: "Grandma's pulao", count: 0.5, unit: "big bowl", by: "model", stage: "man" }] }),
      person("ekta", { sex: "woman", adult: true, appetite: "a small eater", portions: [
        { dish: "Steamed rice", count: 0.25, by: "model", stage: "woman" }, { dish: "Moong dal", count: 0.75, by: "model", stage: "woman" }] }),
      person("anay", { age: 4, sex: "man", portions: [
        { dish: "Lemon rice", count: 0.25, by: "model", stage: "child" }, { dish: "Jeera rice", count: 0.5, unit: "katori", by: "model", stage: "child" }] }),
      person("mia", { age: 2, sex: "woman", portions: [{ dish: "Hakka noodles", count: 0.25, by: "model", stage: "toddler" }] }),
      person("mother", { age: 70, sex: "woman", portions: [{ dish: "Vegetable khichdi", count: 0.25, by: "model", stage: "elder" }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never } }, "app");
    return k;
  }
  const of = (k: Awaited<ReturnType<typeof boot>>, id: string) => k.planner.week.households.load().household.tree.find((n) => n.id === id)!.portions;

  it("sizes each model row of a catalog big-bowl dish from the man's 1 big bowl, by stage; keeps the rest", async () => {
    const k = await home();
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.9 (a man\'s big bowl): {"rows":5,"cleared":1,"homes":1}', 'data 5.7.10 (one snack slot and portions on their step): {"slots":0,"rows":0,"homes":0}', 'data 5.7.11 (refill reminders kept for connected homes, for homes on a 5.7 beta): {"kept":0}', 'data 5.7.12 (the two daily messages, for homes on a 5.7 beta): {"own":0,"together":0,"note":0}', 'data 5.7.13 (open snack and dish offers cleared): {"offers":0,"homes":0}']);
    expect(k.rows("house")[0].data_version).toBe("5.7.13");
    expect(of(k, "viru")).toEqual([
      { dish: "Steamed rice", count: 1, by: "model", stage: "man" },
      // A row from before stages were kept: sized for the stage the person has now.
      { dish: "Veg biryani", count: 1, by: "model", stage: "man" },
      { dish: "Moong dal", count: 1, by: "model", stage: "man" },
      { dish: "Steamed rice", meal: "Dinner", count: 0.5, by: "family" },
      { dish: "Steamed rice", date: "2026-12-20", meal: "Lunch", count: 0.25, by: "model", stage: "man" },
      { dish: "Steamed rice", extra: "ghee", count: 1, unit: "tsp", by: "model", stage: "man" },
      // A dish the catalog does not know: the model's own man, kept.
      { dish: "Grandma's pulao", count: 0.5, unit: "big bowl", by: "model", stage: "man" }]);
    // Her appetite words: the rice row cleared for the next numbers read; the dal (a katori dish) kept.
    expect(of(k, "ekta")).toEqual([{ dish: "Moong dal", count: 0.75, by: "model", stage: "woman" }]);
    // A child's half of a big bowl is 150 ml: ½ big bowl, or 1 katori in the katori their row is in.
    expect(of(k, "anay")).toEqual([{ dish: "Lemon rice", count: 0.5, by: "model", stage: "child" }, { dish: "Jeera rice", count: 1, unit: "katori", by: "model", stage: "child" }]);
    expect(of(k, "mia")).toEqual([{ dish: "Hakka noodles", count: 0.25, by: "model", stage: "toddler" }]);
    expect(of(k, "mother")).toEqual([{ dish: "Vegetable khichdi", count: 0.75, by: "model", stage: "elder" }]);
    // Once: nothing runs again.
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
  });

  it("runs after 5.7.8, once that model step is done", async () => {
    expect(UPGRADES.map((u) => u.version)).toContain("5.7.9");
    expect(olderThan(MODEL_UPGRADES.at(-1)!.version, "5.7.9")).toBe(true);
  });
});

// Round 15 (live run 14): the snack yes added "Evening snack for Ekta" while the same reply's read saved "Evening snack" for her,
// never planned: an empty row every day. And a revise's 0.9 big bowl showed as 1.
describe("the 5.7.10 upgrade (one snack slot and portions on their step)", () => {
  it("drops the never-planned twin slot (its time kept on the other), and puts a revise's off-step one-meal rows on the step", async () => {
    const { house } = await import("./db/schema");
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db); // a home row at the newest version (runUpgrades makes none for a new home, stage 5.6.2)
    k.kit.db.update(house).set({ data_version: "5.7.9" }).run();
    const stored = k.planner.week.households.load();
    const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
    const tree = [person("household", { kind: "household", nutrition: { on: true } }), person("ekta"), person("anay"),
      person("viru", { portions: [{ dish: "Steamed rice", count: 1, by: "model", stage: "man" }, { dish: "Steamed rice", date: "2026-12-21", meal: "Lunch", count: 0.9, by: "model" },
        { dish: "Phulka", date: "2026-12-21", meal: "Dinner", count: 3.5, by: "model" }, { dish: "Steamed rice", date: "2026-12-22", meal: "Lunch", count: 0.6, by: "model" }] })];
    const meals = [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Evening snack", for: ["ekta"], time: "17:00" }, { name: "Evening snack for Ekta", for: ["ekta"], usual: "A light, healthy snack" },
      { name: "Snack", for: ["anay"] }, { name: "Snack for Anay", for: ["anay"] }, { name: "Dinner" }];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: tree as never, routine: { ...stored.household.routine, meals } as never } }, "app");
    // The twin with " for Ekta" was planned; both of Anay's were (nothing goes there).
    k.planner.week.plans.save([{ date: "2026-12-21", meal: "Evening snack for Ekta", status: "cook", dishes: ["Roasted chana"], plates: [{ who: "ekta", dishes: ["Roasted chana"] }] },
      { date: "2026-12-21", meal: "Snack", status: "cook", dishes: ["Apple"], plates: [{ who: "anay", dishes: ["Apple"] }] },
      { date: "2026-12-22", meal: "Snack for Anay", status: "cook", dishes: ["Banana"], plates: [{ who: "anay", dishes: ["Banana"] }] }] as never, "app");
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.10 (one snack slot and portions on their step): {"slots":1,"rows":2,"homes":1}', 'data 5.7.11 (refill reminders kept for connected homes, for homes on a 5.7 beta): {"kept":0}', 'data 5.7.12 (the two daily messages, for homes on a 5.7 beta): {"own":0,"together":0,"note":0}', 'data 5.7.13 (open snack and dish offers cleared): {"offers":0,"homes":0}']);
    const after = k.planner.week.households.load().household;
    expect(after.routine.meals.map((m) => [m.name, m.time ?? null])).toEqual([["Breakfast", null], ["Lunch", null], ["Evening snack for Ekta", "17:00"], ["Snack", null], ["Snack for Anay", null], ["Dinner", null]]);
    // 0.9 of a big bowl against his usual 1: one step under (¾); 0.6: the nearest (½); 3.5 phulka is on its step.
    expect(after.tree.find((n) => n.id === "viru")!.portions!.filter((r) => r.date).map((r) => r.count)).toEqual([0.75, 3.5, 0.5]);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
  });

  it("is the last step before 5.7.13", () => {
    expect(UPGRADES.at(-2)!.version).toBe("5.7.12");
    expect(LAST).toBe("5.7.13");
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

// Merged from stage (5.6.2): a home on a 5.7 beta is past 5.6.1 and 5.6.1.1, so 5.7.11 and 5.7.12 run those steps once more,
// guarded so a home that had them changes nothing.
describe("the 5.7.11 and 5.7.12 upgrades", () => {
  it("a 5.7 beta home gets the two daily messages from its old evening time; a home that had them keeps its morning time", async () => {
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db);
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.7.10', evening_time = '20:00', morning_time = NULL`);
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    const h = k.rows("house")[0];
    expect([h.data_version, h.morning_time, h.prep_time]).toEqual([DATA_VERSION, "20:00", "20:00"]);
    const had = await boot({ now: () => NOW });
    getHouse(had.kit.db);
    had.kit.sqlite.run(`UPDATE house SET data_version = '5.7.10', evening_time = '20:00', morning_time = '08:00', prep_time = '19:00', moved_note = NULL`);
    runUpgrades(had.kit.db, () => {}, NOW, () => {});
    const g = had.rows("house")[0];
    expect([g.morning_time, g.prep_time, g.moved_note]).toEqual(["08:00", "19:00", null]);
  });

  it("refill reminders are kept on for a connected 5.7 beta home, never for one already asked", async () => {
    const k = await boot({ now: () => NOW });
    await k.op("set_shopping_apps", { main: "zepto", connected: ["zepto"] });
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.7.10'`);
    runUpgrades(k.kit.db, () => {}, NOW, () => {});
    expect(k.planner.week.households.load().setup.grocery?.refill).toBe(true);
    const asked = await boot({ now: () => NOW });
    await asked.op("set_shopping_apps", { main: "zepto", connected: ["zepto"] });
    const cur = asked.planner.week.households.load();
    asked.planner.week.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery, refillAskedAt: NOW.toISOString() } } }, "app");
    asked.kit.sqlite.run(`UPDATE house SET data_version = '5.7.10'`);
    runUpgrades(asked.kit.db, () => {}, NOW, () => {});
    expect(asked.planner.week.households.load().setup.grocery?.refill).toBeUndefined();
  });
});

// Review 2 M7 (b): the snack offer and the found-dishes offer are gone, so one a 5.7 beta left open is cleared: a "yes" to it would
// do nothing. The number part of an open nutrition question stays.
describe("the 5.7.13 upgrade (open snack and dish offers cleared)", () => {
  it("clears an open dish offer and its record, and the snack part of an open nutrition question, keeping its number part", async () => {
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db);
    const cur = k.planner.week.households.load();
    const number = [{ who: "self", need: "self:protein", nutrients: ["protein_g"] }];
    k.planner.week.households.save({ ...cur, setup: { ...cur.setup,
      dishOffer: { dishes: ["Dish A"], at: NOW.toISOString() }, dishesOffered: ["Dish A"],
      nutritionAsk: { text: "q", at: NOW.toISOString(), number, snack: ["son"] },
      nutritionLeft: { number: [], snack: ["son"] } } as never }, "app");
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.7.12'`);
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.13 (open snack and dish offers cleared): {"offers":3,"homes":1}']);
    const setup = k.planner.week.households.load().setup as Record<string, unknown>;
    expect(setup.dishOffer).toBeUndefined();
    expect(setup.dishesOffered).toBeUndefined();
    expect(setup.nutritionAsk).toEqual({ text: "q", at: NOW.toISOString(), number });
    expect(setup.nutritionLeft).toBeNull();
    expect(k.rows("house")[0].data_version).toBe(DATA_VERSION);
    expect(runUpgrades(k.kit.db, () => {}, NOW, () => {})).toEqual([]);
  });

  it("changes nothing on a home with no offer open", async () => {
    const k = await boot({ now: () => NOW });
    getHouse(k.kit.db);
    const before = k.planner.week.households.load().setup;
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.7.12'`);
    const logged: string[] = [];
    runUpgrades(k.kit.db, () => {}, NOW, (l) => logged.push(l));
    expect(logged).toEqual(['data 5.7.13 (open snack and dish offers cleared): {"offers":0,"homes":0}']);
    expect(k.planner.week.households.load().setup).toEqual(before);
  });
});
