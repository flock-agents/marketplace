// The nutrition read: each tracked person's day and plates for a range, read only.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { setFamilyNumbers } from "../dishBook";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...extra });
const AIM = { id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } };
const HOUSE = (tracked: boolean) => ({ tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] },
  person("appa", tracked ? { nutrition: { on: true }, portions: [{ kind: "bread", count: 2, by: "family" }], targets: [AIM] } : {}),
  person("amma"), { id: "kids", kind: "group", name: "Kids", parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } });
const dinner = (date: string, dishes: string[]): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes, plates: [{ who: "household", dishes }] });

async function start(tracked: boolean) {
  const k = await boot({ now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE(tracked) as never }, "test");
  setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), kind: "bread", unit: "piece" }, "test");
  k.planner.week.plans.save([dinner("2026-12-04", ["Phulka"]), dinner("2026-12-05", ["Phulka", "Mystery"])], "app");
  return k;
}
const get = async (k: Awaited<ReturnType<typeof start>>, q: string) => { const r = await k.hono.request(`/api/plan/nutrition${q}`); return { status: r.status, body: (await r.json()) as any }; };

describe("nutrition route", () => {
  it("returns per person per day", async () => {
    const k = await start(true);
    const r = await get(k, "?from=2026-12-04&to=2026-12-06");
    expect(r.status).toBe(200);
    expect(r.body.days.map((d: any) => [d.who, d.date, d.numbers.kcal, d.partial])).toEqual([["appa", "2026-12-04", 140, false], ["appa", "2026-12-05", 140, true]]);
    expect(r.body.plates).toHaveLength(2);
    expect(r.body.plates[1].unknown).toEqual(["Mystery"]);
    // The house's people for the Week page's rings: who is tracked, with their targets; a group is not a person.
    expect(r.body.people).toEqual([{ who: "appa", name: "appa", tracked: true, targets: [AIM] }, { who: "amma", name: "amma", tracked: false, targets: [] }]);
    const week = (await (await k.hono.request("/api/weeks/2026-11-30")).json()) as any;
    expect(week.days.find((d: any) => d.date === "2026-12-04").nutrition).toMatchObject([{ who: "appa", name: "appa", partial: false, numbers: { kcal: 140 } }]);
  });

  it("is empty with nobody tracked, and the week carries no nutrition", async () => {
    const k = await start(false);
    expect((await get(k, "?from=2026-12-04&to=2026-12-06")).body).toEqual({ days: [], plates: [], people: [] });
    const week = (await (await k.hono.request("/api/weeks/2026-11-30")).json()) as any;
    expect(week.days.every((d: any) => !("nutrition" in d))).toBe(true);
  });

  it("names the owner as the week does, and lists a tracked person with no targets", async () => {
    const k = await start(true);
    const stored = k.planner.week.households.load();
    const tree = [...HOUSE(true).tree, person("self", { name: "self", nutrition: { on: true } })];
    k.planner.week.households.save({ ...stored, household: { ...HOUSE(true), tree } as never,
      setup: { ...stored.setup, chat: [{ who: "Shiva", text: "track me too", relation: "self" }] } }, "test");
    const people = (await get(k, "?from=2026-12-04&to=2026-12-06")).body.people;
    expect(people.find((p: any) => p.who === "self")).toEqual({ who: "self", name: "Shiva", tracked: true, targets: [] });
  });

  it("refuses a bad range", async () => {
    const k = await start(true);
    for (const q of ["", "?from=2026-12-04", "?from=nope&to=2026-12-06", "?from=2026-12-06&to=2026-12-04", "?from=2026-01-01&to=2026-12-31"]) expect((await get(k, q)).status).toBe(400);
  });
});
