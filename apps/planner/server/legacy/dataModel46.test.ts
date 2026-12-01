// 4.6 (owner, round 15): the data model made upgradable (versioned migrations, ids as keys, unknown fields kept, typed plate
// rules), the household's catalog layer with its checked add, and a dish type never planned as a dish. A fake model only;
// neutral households of several shapes.
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { boot } from "./testkit";
import { people as people_t } from "./db/schema";
import { addRule, commit, listLibrary, listRules, listSlotDays, listSlots, upsertLibrary, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import { isDishType, migrateTypeRows, typeHint } from "./dishType";
import { DATA_VERSION, MIGRATIONS, olderThan, runMigrations } from "./migrations";
import { addHouseholdDish, listHouseholdDishes, updateHouseholdDish, useHouseholdCatalog } from "./householdCatalog";
import { catalogIngredients, catalogItem, matchDish } from "./kinds";
import { migratePlates, plateRuleOf } from "./plates";
import { listExceptions, profileAt, saveExceptions, type Exception } from "./exceptions";
import { DEFAULT_PROFILE } from "./score/profile";
import { getHouse } from "./family";
import type { ModelRequest, ModelResult } from "./model";
import type { WeekView } from "./meals";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
type Shape = { people: string[]; meals: { name: string; order: number; templates: unknown[] }[]; library: { name: string; slot: string; kind?: string; sub?: string }[] };

/** Three household shapes: a north Indian vegetarian home, a south Indian one, and a western home that eats meat. */
const SHAPES: Record<string, Shape> = {
  north: { people: ["Arun", "Nisha"], meals: [
    { name: "Lunch", order: 30, templates: [{ parts: [{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }, { kind: "Dal", sub: "Dal", words: "dal" }] }] },
    { name: "Dinner", order: 50, templates: [{ parts: [{ kind: "Roti", words: "roti" }, { items: ["Sabzi"] }] }] }],
    library: [{ name: "Lauki sabzi", slot: "Lunch", kind: "Sabzi", sub: "Sabzi" }, { name: "Dal", slot: "Lunch", kind: "Dal", sub: "Dal" }, { name: "Dal tadka", slot: "Lunch", kind: "Dal", sub: "Dal" }] },
  south: { people: ["Lena", "Omar", "Sam"], meals: [
    { name: "Lunch", order: 30, templates: [{ parts: [{ kind: "Rice", words: "rice" }, { kind: "Rice curry", sub: "Sambar", words: "sambar" }, { kind: "Sabzi", sub: "Poriyal/Thoran", words: "poriyal" }] }] },
    { name: "Dinner", order: 50, templates: [{ parts: [{ kind: "Dosa", words: "dosa" }, { kind: "Chutney", words: "chutney" }] }] }],
    library: [{ name: "Curry", slot: "Lunch", kind: "Gravy" }, { name: "Beans poriyal", slot: "Lunch", kind: "Sabzi", sub: "Poriyal/Thoran" }] },
  western: { people: ["Mia", "Leo"], meals: [
    { name: "Lunch", order: 30, templates: [{ parts: [{ kind: "Pasta", words: "pasta" }, { kind: "Salad", words: "salad" }] }] },
    { name: "Dinner", order: 50, templates: [{ parts: [{ kind: "Chicken", words: "chicken" }, { kind: "Salad", words: "salad" }] }] }],
    library: [{ name: "Salad", slot: "Lunch", kind: "Salad" }, { name: "Pesto pasta", slot: "Lunch", kind: "Pasta", sub: "Pasta" }] },
};

async function home(shape: Shape, model: (req: ModelRequest) => ModelResult = () => ok({})) {
  const calls: ModelRequest[] = [];
  const k = await boot({ model: async (req) => { calls.push(req); return model(req); }, now: NOW });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of shape.people) savePerson(tx, { name: n }, "t", ch);
    for (const m of shape.meals) upsertSlot(tx, { name: m.name, kind: "main", order: m.order, templates: m.templates as never }, "t", ch);
    for (const d of shape.library) upsertLibrary(tx, { name: d.name, slot: d.slot, kind: d.kind ?? null, sub: d.sub ?? null, origin: "setup_named", untried: false }, "t", ch);
  });
  return { k, calls };
}
const planned = (k: Awaited<ReturnType<typeof home>>["k"]) => listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).flatMap((d) => d.dishes.map((x) => x.dish));

describe("a dish type is never a dish, by the catalog's own kinds", () => {
  it("a kind's word alone is a type; a dish of it, a staple, a complete dish or one bare dish is a dish", () => {
    for (const t of ["Sabzi", "Dal", "Curry", "Salad", "Fruit", "Gravy", "Snack"]) expect(isDishType(t), t).toBe(true);
    for (const d of ["Lauki sabzi", "Dal tadka", "Rice", "Roti", "Curd rice", "Poha", "Upma", "Dosa", "Sambar", "Rasam rice", "Pesto pasta", "Boiled chicken", "Garlic bread"]) expect(isDishType(d), d).toBe(false);
  });
  it("one food alone is no dish to cook, unless the family keeps it as theirs", () => {
    expect(isDishType("Bread")).toBe(true);
    expect(isDishType("Bread", true)).toBe(false);
  });
  it("a kind's word with words the catalog does not know is only a hint: the model decides", () => {
    for (const h of ["Usual sabji", "Rice dish", "Chilla type things", "Shepu sabzi"]) { expect(typeHint(h), h).toBeDefined(); expect(isDishType(h, true), h).toBe(false); }
    expect(typeHint("Methi sabzi")).toBeUndefined();
  });
  for (const [name, shape] of Object.entries(SHAPES)) {
    it(`${name} home: the week names real dishes only, the saved type rows on their meals' plates and nothing of theirs dropped`, async () => {
      const { k } = await home(shape);
      const before = listLibrary(k.kit.db).filter((r) => !isDishType(r.name, true)).map((r) => r.name);
      expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
      const dishes = planned(k);
      expect(dishes.length).toBeGreaterThan(0);
      expect(dishes.filter((d) => isDishType(d, true))).toEqual([]);
      // Every real dish of theirs is still theirs; a type row's word sits on its meal's plates.
      expect(listLibrary(k.kit.db).map((r) => r.name)).toEqual(expect.arrayContaining(before));
      for (const r of shape.library.filter((x) => isDishType(x.name, true))) {
        // On its meal's plates as their words, or (no plate of its kind there) kept as it was, never planned.
        const words = JSON.stringify(listSlots(k.kit.db).find((s) => s.name === r.slot)!.templates).toLowerCase();
        const kept = listLibrary(k.kit.db).some((x) => x.name === r.name);
        expect(words.includes(`"${r.name.toLowerCase()}`) || kept, r.name).toBe(true);
      }
    });
  }
  it("a saved \"usual sabji\": the model calls it a kind, it is filled from its meal's plate; a family's \"shepu sabzi\" stays theirs, asked once", async () => {
    const shape: Shape = { ...SHAPES.north, library: [...SHAPES.north.library, { name: "Usual sabji", slot: "Dinner", kind: "Sabzi" }, { name: "Shepu sabzi", slot: "Lunch", kind: "Sabzi" }] };
    shape.meals = [shape.meals[0], { name: "Dinner", order: 50, templates: [{ parts: [{ kind: "Roti", words: "roti" }, { items: ["Usual sabji"] }] }] }];
    const { k, calls } = await home(shape, (req) => (req.purpose === "meal plan: dish or kind of dish" ? ok({ names: [{ name: "Usual sabji", is: "kind" }, { name: "Shepu sabzi", is: "dish" }] }) : ok({})));
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    expect(planned(k)).not.toContain("Usual sabji");
    expect(listLibrary(k.kit.db).map((r) => r.name)).not.toContain("Usual sabji");
    expect(JSON.stringify(listSlots(k.kit.db).find((s) => s.name === "Dinner")!.templates)).toContain('"kind":"Sabzi"');
    expect(listHouseholdDishes(k.kit.db).map((d) => [d.name, d.status])).toEqual([["Shepu sabzi", "active"]]);
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(calls.filter((c) => c.purpose === "meal plan: dish or kind of dish")).toHaveLength(1);
  });
  it("the migration moves a type row and a plate's type item onto its plates; a type no plate can hold stays, logged", async () => {
    const { k } = await home({ ...SHAPES.north, library: [...SHAPES.north.library, { name: "Fruit", slot: "Dinner", kind: "Fruit" }] });
    const log = commit(k.kit.db, k.kit.emitChange, (tx, ch) => migrateTypeRows(tx, "t", ch));
    expect(log).toMatchObject({ rows: 2, held: 1, parts: 1, kept: ["Dinner: Fruit"] });
    const dinner = listSlots(k.kit.db).find((s) => s.name === "Dinner")!.templates!;
    expect(dinner[0].parts).toEqual([{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }]);
    expect(listLibrary(k.kit.db).map((r) => r.name).sort()).toEqual(["Dal tadka", "Fruit", "Lauki sabzi"]);
  });
});

describe("the data model's versions", () => {
  it("each migration once, in order: a 4.5 home is moved to the current version, then nothing runs again", async () => {
    expect(MIGRATIONS.every((m, i) => i === 0 || olderThan(MIGRATIONS[i - 1].version, m.version))).toBe(true);
    expect([olderThan(null, "4.6"), olderThan("4.5", "4.6"), olderThan("4.6", "4.10"), olderThan("4.6", "4.6")]).toEqual([true, true, true, false]);
    const { k } = await home(SHAPES.north);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Nisha's tiffin", kind: "custom", order: 35, usual_people: ["Nisha"], days: ["Mon", "Tue"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch); });
    const lines: string[] = [];
    runMigrations(k.kit.db, k.kit.emitChange, (l) => lines.push(l));
    expect(getHouse(k.kit.db).data_version).toBe(DATA_VERSION);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("before {\"slots\":3");
    expect(listRules(k.kit.db).filter((r) => r.what === "packed").map((r) => [r.who, r.slots, r.days])).toEqual([["Nisha", ["Lunch"], ["Mon", "Tue"]]]);
    expect(runMigrations(k.kit.db, k.kit.emitChange, () => {})).toEqual([]);
  });
  it("a plate rule is keyed by ids: a person renamed keeps their plate, healed at the next plan; unknown ref keys stay", async () => {
    const { k } = await home(SHAPES.north);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Nisha's tiffin", kind: "custom", order: 35, usual_people: ["Nisha"], days: ["Mon"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch); migratePlates(tx, "t", ch); });
    const rule = listRules(k.kit.db).find((r) => r.what === "packed")!;
    const typed = plateRuleOf(rule)!;
    expect(typed).toMatchObject({ kind: "packed", who: "Nisha", meal: "Lunch" });
    expect(typed.whoId).toBeTruthy();
    expect(typed.mealId).toBe(listSlots(k.kit.db).find((s) => s.name === "Lunch")!.id);
    k.kit.db.update(people_t).set({ name: "Nisha R" }).where(eq(people_t.id, typed.whoId!)).run();
    k.kit.sqlite.run(`UPDATE rules SET refs = json_set(refs, '$.later', 'kept') WHERE id = '${rule.id}'`);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => migratePlates(tx, "t", ch));
    const healed = listRules(k.kit.db).find((r) => r.id === rule.id)!;
    expect(healed.who).toBe("Nisha R");
    expect(healed.refs?.later).toBe("kept");
  });
  it("an exception of a kind or with a field a later version adds is kept as it is, and read safely", async () => {
    const { k } = await home(SHAPES.north);
    const later = { id: "x1", kind: "holiday_trip", from: "2026-12-01", to: "2026-12-02", quote: "trip", note_v5: "kept" } as unknown as Exception;
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveExceptions(tx, [later, { id: "x2", kind: "rushed", from: "2026-12-01", quote: "busy day" }], "t", ch as never));
    expect(listExceptions(k.kit.db).find((e) => e.id === "x1")).toMatchObject({ kind: "holiday_trip", note_v5: "kept" });
    expect(() => profileAt(DEFAULT_PROFILE, listExceptions(k.kit.db), "2026-12-01", "Lunch")).not.toThrow();
  });
});

describe("the household's catalog layer", () => {
  const facts = { name: "Shepu bhaji", kind: "Sabzi", sub: "Sabzi", tags: ["onion_garlic"], contents: ["dill"], ingredients: [{ name: "dill", main: true }] };
  it("a dish the catalog lacks is added, checked, and read through the merged catalog", async () => {
    const { k } = await home(SHAPES.north);
    const r = commit(k.kit.db, k.kit.emitChange, (tx, ch) => addHouseholdDish(tx, { ...facts, region_v5: "konkan" }, "t", ch));
    expect(r.dish).toMatchObject({ status: "active", reason: null, data: { region_v5: "konkan" } });
    expect(catalogItem("Shepu bhaji")).toBeNull();
    useHouseholdCatalog(k.kit.db);
    expect(catalogItem("Shepu bhaji")?.item.contains).toEqual(["onion_garlic"]);
    expect(matchDish("shepu bhaji")).toMatchObject({ kind: "Sabzi", item: "Shepu bhaji", by: "item" });
    const changed = commit(k.kit.db, k.kit.emitChange, (tx, ch) => updateHouseholdDish(tx, r.dish!.id, { tags: ["onion_garlic", "dairy"], later_field: 1 }, "t", ch));
    expect(changed!.data).toEqual({ region_v5: "konkan", later_field: 1 });
    useHouseholdCatalog((await boot()).kit.db);
    expect(catalogItem("Shepu bhaji")).toBeNull();
  });
  it("one that fails a check is pending, used nowhere: a type, a kind or sub-kind the catalog lacks, a near spelling, contents against the family's words", async () => {
    const { k } = await home(SHAPES.north);
    const add = (f: typeof facts, said = {}) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => addHouseholdDish(tx, f, "t", ch, said)).dish!;
    expect(add({ ...facts, name: "Sabzi" }).reason).toContain("dish_type");
    expect(add({ ...facts, name: "Ghost dish", kind: "Spacefood" }).reason).toContain("unknown_kind");
    expect(add({ ...facts, name: "Ghost sabzi two", sub: "Nonesuch" }).reason).toContain("unknown_sub");
    expect(add({ ...facts, name: "Kanda pohe" }).reason).toContain("close_to: Kanda poha");
    expect(add({ ...facts, name: "Garden bhaji" }, { without: ["onion_garlic"] }).reason).toContain("contents");
    useHouseholdCatalog(k.kit.db);
    for (const n of ["Ghost dish", "Kanda pohe", "Garden bhaji"]) expect(catalogItem(n), n).toBeNull();
  });
  it("a dish the catalog has is that dish, nothing added; their own recipe of a shared dish is read over it", async () => {
    const { k } = await home(SHAPES.north);
    expect(commit(k.kit.db, k.kit.emitChange, (tx, ch) => addHouseholdDish(tx, { ...facts, name: "Kanda poha" }, "t", ch)).same).toBe("Kanda poha");
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => addHouseholdDish(tx, { name: "Kanda poha", base: "Kanda poha", kind: "Poha", ingredients: [{ name: "poha", main: true }, { name: "peanuts", main: false }] }, "t", ch));
    useHouseholdCatalog(k.kit.db);
    expect(catalogIngredients("Kanda poha")!.map((x) => x.name)).toEqual(["poha", "peanuts"]);
    expect(listHouseholdDishes(k.kit.db)).toHaveLength(1);
  });
});

describe("the Week page and the chat say the same notes", () => {
  it("a packed box on its days, a person's variation and a dish for one person: the page's notes are the message's lines", async () => {
    const { k } = await home(SHAPES.north);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Nisha's tiffin", kind: "custom", order: 35, usual_people: ["Nisha"], days: ["Mon", "Wed"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Arun's dinner", kind: "addon", addon_of: "Dinner", order: 51, usual_people: ["Arun"], templates: [{ parts: [{ kind: "Khichdi", dish: "Moong dal khichdi" }], share: "sometimes" }] }, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "Arun", slots: ["Lunch"], quote: "less salt for Arun at lunch", words: "less salt" }, "t", ch);
    });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(r.ok).toBe(true);
    const week = (await (await k.hono.request("/api/weeks/2026-11-30")).json()) as WeekView;
    const notes = week.days.flatMap((d) => d.meals.flatMap((m) => m.notes ?? []));
    const packed = notes.filter((n) => n.startsWith("Nisha's tiffin:"));
    expect(packed).toHaveLength(2);
    for (const n of notes) expect(r.message, n).toContain(n);
    expect(notes.some((n) => n.includes("Arun: less salt"))).toBe(true);
    const own = week.days.flatMap((d) => d.meals.flatMap((m) => m.dishes)).filter((x) => x.for_people?.includes("Arun"));
    for (const x of own) expect(r.message.toLowerCase()).toContain(`arun: ${x.name.toLowerCase()}`);
  });
});

describe("a home saved by an older build", () => {
  it("4.2's house roles and feedback action are moved before the kit checks the tables; nothing is lost, and twice is a no-op", async () => {
    const { Database } = await import("bun:sqlite");
    const { migrateBeforeKit } = await import("./preKit");
    const db = new Database(":memory:");
    db.run(`CREATE TABLE house (id text primary key, menu_by text, cooking_by text, shopping_by text)`);
    db.run(`INSERT INTO house VALUES ('h1', 'Nisha', 'Arun', NULL)`);
    db.run(`CREATE TABLE plan_feedback (id text primary key, dish text not null, action text not null)`);
    db.run(`INSERT INTO plan_feedback VALUES ('f1', 'Poha', 'swapped_to'), ('f2', 'Upma', 'liked')`);
    expect(migrateBeforeKit(db, () => {})).toHaveLength(2);
    expect(JSON.parse((db.query(`SELECT roles FROM house`).get() as { roles: string }).roles)).toEqual({ decides: ["Nisha"], shops: [], cooks: "Arun" });
    expect(db.query(`SELECT id, kind FROM plan_feedback ORDER BY id`).all()).toEqual([{ id: "f1", kind: "swapped" }, { id: "f2", kind: "liked" }]);
    expect(migrateBeforeKit(db, () => {})).toEqual([]);
  });
});
