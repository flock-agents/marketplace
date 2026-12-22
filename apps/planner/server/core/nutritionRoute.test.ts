// The nutrition read: with the family's tracking on (owner, 16 Dec: one switch), each person's day and plates for a range, read only.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { setFamilyNumbers } from "../dishBook";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...extra });
const AIM = { id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } };
/** Appa has a portion and a target; Amma neither (inform only); Kids is a group, never a person. */
const HOUSE = (tracked: boolean) => ({ tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...(tracked ? { nutrition: { on: true } } : {}) },
  person("appa", { portions: [{ dish: "Phulka", count: 2, by: "family" }], targets: [AIM] }),
  person("amma"), { id: "kids", kind: "group", name: "Kids", parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } });
const dinner = (date: string, dishes: string[]): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes, plates: [{ who: "household", dishes }] });

async function start(tracked: boolean) {
  const k = await boot({ now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE(tracked) as never }, "test");
  setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), unit: "piece" }, "test");
  k.planner.week.plans.save([dinner("2026-12-04", ["Phulka"]), dinner("2026-12-05", ["Phulka", "Mystery"])], "app");
  return k;
}
const get = async (k: Awaited<ReturnType<typeof start>>, q: string) => { const r = await k.hono.request(`/api/plan/nutrition${q}`); return { status: r.status, body: (await r.json()) as any }; };

describe("nutrition route", () => {
  it("returns per person per day", async () => {
    const k = await start(true);
    const r = await get(k, "?from=2026-12-04&to=2026-12-06");
    expect(r.status).toBe(200);
    // Everyone present is counted; Amma has no portion yet, so her days are partial and count nothing.
    expect(r.body.days.map((d: any) => [d.who, d.date, d.numbers.kcal, d.partial])).toEqual([["appa", "2026-12-04", 140, false], ["amma", "2026-12-04", 0, true],
      ["appa", "2026-12-05", 140, true], ["amma", "2026-12-05", 0, true]]);
    expect(r.body.plates).toHaveLength(4);
    expect(r.body.plates.find((p: any) => p.who === "appa" && p.date === "2026-12-05").unknown).toEqual(["Mystery"]);
    // The house's people for the Week page's rings: everyone, with the targets each stated; a group is not a person.
    expect(r.body.people).toEqual([{ who: "appa", name: "appa", tracked: true, targets: [AIM], stage: null }, { who: "amma", name: "amma", tracked: true, targets: [], stage: null }]);
    const week = (await (await k.hono.request("/api/weeks/2026-11-30")).json()) as any;
    expect(week.days.find((d: any) => d.date === "2026-12-04").nutrition).toMatchObject([{ who: "appa", name: "appa", partial: false, numbers: { kcal: 140 } }]);
  });

  it("is empty with tracking off, and the week carries no nutrition", async () => {
    const k = await start(false);
    expect((await get(k, "?from=2026-12-04&to=2026-12-06")).body).toEqual({ days: [], plates: [], people: [] });
    const week = (await (await k.hono.request("/api/weeks/2026-11-30")).json()) as any;
    expect(week.days.every((d: any) => !("nutrition" in d))).toBe(true);
  });

  it("names the owner as the week does, and lists a person with no targets", async () => {
    const k = await start(true);
    const stored = k.planner.week.households.load();
    const tree = [...HOUSE(true).tree, person("self", { name: "self" })];
    k.planner.week.households.save({ ...stored, household: { ...HOUSE(true), tree } as never,
      setup: { ...stored.setup, chat: [{ who: "Shiva", text: "track me too", relation: "self" }] } }, "test");
    const people = (await get(k, "?from=2026-12-04&to=2026-12-06")).body.people;
    expect(people.find((p: any) => p.who === "self")).toEqual({ who: "self", name: "Shiva", tracked: true, targets: [], stage: null });
  });

  it("gives each plate dish by dish with the person's portions, their own dishes, and each person's life stage", async () => {
    const k = await boot({ now: NOW, household: async () => ({ "household.people": [{ name: "appa", age: 40 }] }) });
    const stored = k.planner.week.households.load();
    const house = HOUSE(true);
    // Amma's portions were sized by the numbers read for a child; Appa's stage is Flock's age. Amma has her own dish at dinner.
    const tree = house.tree.map((n) => (n.id === "amma" ? { ...n, portions: [{ dish: "Phulka", count: 1, by: "model", stage: "child" }, { dish: "Phulka", meal: "Dinner", date: "2026-12-04", count: 2, by: "model" }, { dish: "Nani's khichdi", count: 1.5, by: "model", stage: "child" }] } : n));
    k.planner.week.households.save({ ...stored, household: { ...house, tree } as never }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), unit: "piece" }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Dal", meal: "Dinner", numbers: per(150, 9), unit: "katori" }, "test");
    k.planner.week.plans.save([{ date: "2026-12-04", meal: "Dinner", status: "cook", dishes: ["Phulka", "Dal"],
      plates: [{ who: "household", dishes: ["Phulka", "Dal"] }, { who: "amma", dishes: ["Phulka", "Nani's khichdi"] }] }], "app");
    const r = (await get(k, "?from=2026-12-04&to=2026-12-04")).body;
    const appa = r.plates.find((p: any) => p.who === "appa"), amma = r.plates.find((p: any) => p.who === "amma");
    // Appa: 2 phulka counted, dal has no portion of his yet (not counted, as `unknown` says).
    expect(appa.dishes).toEqual([{ dish: "Phulka", count: 2, unit: "piece", numbers: { kcal: 140, protein_g: 5, carbs_g: 20, fat_g: 4, fibre_g: 2 } }, { dish: "Dal", count: null, unit: "katori", numbers: null }]);
    expect(appa.unknown).toEqual(["Dal"]);
    expect(appa.own).toEqual([]);
    // Amma: khichdi in place of the dal; its numbers are not read, so its measure is unknown.
    // Her phulka at this one meal was changed by a revise round (a dated row): the dish and the plate's numbers both count 2.
    expect(amma.dishes).toEqual([{ dish: "Phulka", count: 2, unit: "piece", numbers: { kcal: 140, protein_g: 5, carbs_g: 20, fat_g: 4, fibre_g: 2 } }, { dish: "Nani's khichdi", count: 1.5, unit: null, numbers: null }]);
    expect(amma.numbers.kcal).toBe(140);
    expect(amma.own).toEqual([{ dish: "Nani's khichdi", instead: "Dal" }]);
    expect(amma.packed).toBe(false);
    expect(r.people.map((p: any) => [p.who, p.stage])).toEqual([["appa", "adult"], ["amma", "child"]]);
  });

  it("an own dish is \"instead of\" a meal dish only when it is one for one, never paired by list order (review M7)", async () => {
    const { plateDishes, plateKey } = await import("./plateDishes");
    const own = (plates: PlannedMeal["plates"]) => plateDishes([{ ...dinner("2026-12-04", ["Phulka", "Dal", "Rice"]), plates }], HOUSE(true) as never, () => null).get(plateKey("amma", "2026-12-04", "Dinner"))!.own;
    const all = { who: "household", dishes: ["Phulka", "Dal", "Rice"] };
    expect(own([all, { who: "amma", dishes: ["Phulka", "Rice", "Khichdi"] }])).toEqual([{ dish: "Khichdi", instead: "Dal" }]);
    // Two of the meal's dishes left out for one of her own: which one it replaces is not known.
    expect(own([all, { who: "amma", dishes: ["Phulka", "Pulao"] }])).toEqual([{ dish: "Pulao", instead: null }]);
  });

  it("refuses a bad range", async () => {
    const k = await start(true);
    for (const q of ["", "?from=2026-12-04", "?from=nope&to=2026-12-06", "?from=2026-12-06&to=2026-12-04", "?from=2026-01-01&to=2026-12-31"]) expect((await get(k, q)).status).toBe(400);
  });

  describe("portions", () => {
    const post = async (k: Awaited<ReturnType<typeof start>>, body: object) => {
      const r = await k.hono.request("/api/plan/portions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any };
    };
    const appa = (k: Awaited<ReturnType<typeof start>>) => k.planner.week.households.load().household.tree.find((n) => n.id === "appa")!;

    it("keeps the family's row with no date and no meal, in place of every row for the dish, and every later meal reads it", async () => {
      const k = await start(true);
      // A model row at Dinner would be read first at Dinner over a no-meal row: it goes too; another dish's row and an extra stay.
      const stored = k.planner.week.households.load();
      const others = [{ dish: "Phulka", meal: "Dinner", count: 3, by: "model" }, { dish: "Dal", count: 1, by: "family" }, { dish: "Phulka", extra: "Ghee", count: 1, unit: "tsp", by: "family" }];
      k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: stored.household.tree.map((n) => (n.id === "appa" ? { ...n, portions: [...n.portions!, ...others] } : n)) } as never }, "test");
      const r = await post(k, { who: "appa", dish: "Phulka", count: 2.5, unit: "katori" });
      expect(r.status).toBe(200);
      // The dish's own unit wins over the one sent (its numbers are per piece).
      expect(r.body).toEqual({ ok: true, who: "appa", portion: { dish: "Phulka", count: 2.5, unit: "piece", by: "family" },
        was: [{ dish: "Phulka", count: 2, by: "family" }, { dish: "Phulka", meal: "Dinner", count: 3, by: "model" }] });
      const rows = appa(k).portions!;
      expect(rows.filter((x) => x.dish === "Phulka" && !x.extra)).toEqual([{ dish: "Phulka", count: 2.5, unit: "piece", by: "family" }]);
      expect(rows.some((x) => x.dish === "Dal") && rows.some((x) => x.extra === "Ghee")).toBe(true);
      expect(rows.every((x) => !("date" in x) && !x.meal)).toBe(true);
      // Saved again: the same row, updated, never a second.
      await post(k, { who: "appa", dish: "phulka", count: 3 });
      expect(appa(k).portions!.filter((x) => x.dish.toLowerCase() === "phulka" && !x.extra).map((x) => x.count)).toEqual([3]);
      // Another day's meal with the dish is counted with it: 3 × 70 kcal.
      const days = (await get(k, "?from=2026-12-04&to=2026-12-05")).body.days.filter((x: any) => x.who === "appa");
      expect(days.map((x: any) => x.numbers.kcal)).toEqual([210, 210]);
    });

    it("Undo puts the dish's rows back exactly as they were: an assumed portion stays the model's, no row stays none (live run 5)", async () => {
      const k = await start(true);
      const stored = k.planner.week.households.load();
      const assumed = { dish: "Banana", count: 1, unit: "piece", by: "model", stage: "child" };
      k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: stored.household.tree.map((n) => (n.id === "appa" ? { ...n, portions: [...n.portions!, assumed] } : n)) } as never }, "test");
      const before = appa(k).portions;
      const r = await post(k, { who: "appa", dish: "Banana", count: 2 });
      expect(r.body.was).toEqual([assumed]);
      await post(k, { who: "appa", dish: "Banana", count: 3 });
      expect((await post(k, { who: "appa", dish: "Banana", restore: r.body.was })).status).toBe(200);
      expect(appa(k).portions).toEqual(before);
      // A dish with no row before: Undo leaves none, never a family row.
      const none = await post(k, { who: "appa", dish: "Idli", count: 2 });
      expect(none.body.was).toEqual([]);
      await post(k, { who: "appa", dish: "Idli", restore: none.body.was });
      expect(appa(k).portions).toEqual(before);
      // Rows of another dish, or not rows, are refused.
      for (const restore of [[{ dish: "Phulka", count: 1, by: "family" }], "x", [{ dish: "Idli", count: 0, by: "family" }]]) expect((await post(k, { who: "appa", dish: "Idli", restore })).status).toBe(400);
    });

    it("refuses with tracking off, someone not a person of the family, a count not above 0, and a unit that is not a measure", async () => {
      const off = await start(false);
      expect((await post(off, { who: "appa", dish: "Phulka", count: 1 })).status).toBe(400);
      expect(appa(off).portions).toEqual([{ dish: "Phulka", count: 2, by: "family" }]);
      const k = await start(true);
      for (const body of [{ who: "kids", dish: "Phulka", count: 1 }, { who: "nobody", dish: "Phulka", count: 1 }, { who: "appa", dish: "Phulka", count: 0 }, { who: "appa", dish: "Phulka", count: 51 },
        { who: "appa", dish: "Phulka", count: "2" }, { who: "appa", dish: "", count: 1 }, { who: "appa", dish: "Phulka", count: 1, unit: "plate" }])
        expect((await post(k, body)).status).toBe(400);
      expect(appa(k).portions).toEqual([{ dish: "Phulka", count: 2, by: "family" }]);
      // With tracking on, anyone of the family's portion can be set, with no target of their own.
      expect((await post(k, { who: "amma", dish: "Phulka", count: 1 })).status).toBe(200);
    });

    it("an Undo back to a count that is not a half (¾ from the numbers read) is saved (review I4)", async () => {
      const k = await start(true);
      expect((await post(k, { who: "appa", dish: "Phulka", count: 1.5 })).status).toBe(200);
      const r = await post(k, { who: "appa", dish: "Phulka", count: 0.75 });
      expect(r.status).toBe(200);
      expect(appa(k).portions!.filter((x) => x.dish === "Phulka").map((x) => x.count)).toEqual([0.75]);
    });

    it("keeps the sent measure for a dish whose numbers are not read yet", async () => {
      const k = await start(true);
      expect((await post(k, { who: "appa", dish: "Mystery", count: 1.5, unit: "katori" })).body.portion).toEqual({ dish: "Mystery", count: 1.5, unit: "katori", by: "family" });
    });
  });
});
