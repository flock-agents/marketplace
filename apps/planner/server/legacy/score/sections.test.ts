// The plan's four score sections (score/sections.ts) with a fake model: one request holds them all; each answer lands on the
// meal it is about (a plate whose dishes do not go together, a requirement broken, a variety problem, a session's effort); a meal
// that did not change is never asked again; an item left unanswered is asked once more, then is unknown.
import { describe, expect, it } from "bun:test";
import { partsOf } from "../jointCall";
import type { ModelRequest, ModelResult } from "../model";
import type { Requirement } from "../requirements";
import { judgedOf, scoreCache, scoreSections, SECTION_PURPOSE, SECTION_SYSTEMS, type SectionContext } from "./sections";
import type { DishView, MealView } from "./types";

const dish = (name: string, kind: string | null = null): DishView => ({ name, key: name.toLowerCase(), kind, role: "main", isNew: false, forPeople: [], notFor: [], prep: null, cuisines: [], made: false, note: null });
const view = (date: string, slot: string, dishes: DishView[], people = ["A", "B"]): MealView => ({ date, weekday: "Mon", slot, meal: "lunch", dishes, cuisines: [], today: null,
  sinceSame: null, sinceKind: null, frequency: [], window: { minutes: 60, busy: false, group: "morning", groupPrep: 50, reason: "the cook's morning visit", cook: "the cook" },
  eaters: people.map((name) => ({ name, plate: dishes, breaks: [], portionForm: null, likes: [], dislikes: [], goals: [], shoulds: [], relaxedBefore: false })) }) as MealView;
const REQS: Requirement[] = [{ id: "r1", quote: "dosa once a week", asks: "dosa on one day a week", scope: "frequency" }];
const ctx = (requirements = REQS): SectionContext => ({ wordsOf: () => [], howOften: () => null, plates: () => ["Roti + Sabzi"], requirements });
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });

/** A fake model that answers a joint call section by section: the plate with pasta and dal does not go together, the second
 *  meal repeats the first, dosa never comes. */
function fake(o: { silentPlates?: boolean } = {}) {
  const calls: ModelRequest[] = [], sections: string[][] = [];
  const answer = (p: ModelRequest) => {
    const u = JSON.parse(p.user);
    if (p.purpose === SECTION_PURPOSE.plates) return o.silentPlates ? { items: [] } : { items: u.items.map((x: any) => {
      const odd = x.plate.some((d: string) => /pasta/i.test(d)) && x.plate.some((d: string) => /dal/i.test(d));
      return { id: x.id, score: odd ? 3 : 8, complete: odd ? 3 : 9, compatible: !odd, rules: 10, breaks: [], why: odd ? "pasta and dal do not make one plate" : "fine" }; }) };
    if (p.purpose === SECTION_PURPOSE.activities) return { items: u.items.map((x: any) => ({ id: x.id, score: 7, why: "fits" })) };
    if (p.purpose === SECTION_PURPOSE.variety) return { score: 5, why: "repeats", issues: [{ meals: [u.meals[0].id, u.meals[1].id], score: 3, why: "the same sabzi two days running" }] };
    if (p.purpose === SECTION_PURPOSE.requirements) return { items: [{ id: "r1", met: false, why: "no dosa this week", meals: [u.meals[1].id] }] };
    return {};
  };
  const ask = async (req: ModelRequest): Promise<ModelResult> => {
    calls.push(req);
    const parts = partsOf(req);
    sections.push(parts ? parts.map((p) => p.id) : [req.purpose ?? ""]);
    return ok(parts ? { sections: Object.fromEntries(parts.map((p) => [p.id, answer(p.req)])) } : answer(req));
  };
  return { ask, calls, sections };
}

describe("one request, four sections", () => {
  const week = () => [view("2026-12-07", "Lunch", [dish("Roti"), dish("Bhindi sabzi")]), view("2026-12-08", "Lunch", [dish("Pasta"), dish("Dal tadka")])];
  it("plates, sessions, variety and requirements are asked together, and each answer lands on its meal", async () => {
    const f = fake(), cache = scoreCache({}), views = week();
    const r = await scoreSections({ views, context: ctx(), cache, ask: f.ask, retry: true });
    expect(f.calls).toHaveLength(1);
    expect([...f.sections[0]].sort()).toEqual(Object.values(SECTION_PURPOSE).sort());
    expect(r.verdict.variety!.score).toBe(5);
    const pasta = judgedOf(views[1], views, cache), roti = judgedOf(views[0], views, cache);
    expect(pasta.incompatible).toEqual([{ who: "A", why: "pasta and dal do not make one plate" }, { who: "B", why: "pasta and dal do not make one plate" }]);
    expect(pasta.breaks).toEqual(["r1"]);
    expect(roti.incompatible).toBeUndefined();
    expect(roti.meal.dish_repeat!.value).toBe(3);
    expect(roti.meal.prep_fit!.value).toBe(7);
    expect(roti.person.A!.plate_full!.value).toBe(9);
  });
  it("a plan that did not change is never asked again; one meal changed: only its plates, with the whole plan's sections", async () => {
    const f = fake(), cache = scoreCache({}), views = week();
    await scoreSections({ views, context: ctx(), cache, ask: f.ask, retry: true });
    await scoreSections({ views, context: ctx(), cache, ask: f.ask, retry: true });
    expect(f.calls).toHaveLength(1);
    const changed = [views[0], view("2026-12-08", "Lunch", [dish("Rice"), dish("Dal tadka")])];
    await scoreSections({ views: changed, only: new Set(["2026-12-08|lunch"]), context: ctx(), cache, ask: f.ask, retry: true });
    expect(f.calls).toHaveLength(2);
    const plates = partsOf(f.calls[1])!.find((p) => p.id === SECTION_PURPOSE.plates)!;
    expect(JSON.parse(plates.req.user).items.map((x: any) => x.plate)).toEqual([["Rice", "Dal tadka"], ["Rice", "Dal tadka"]]);
    expect(f.sections[1]).toContain(SECTION_PURPOSE.variety);
  });
  it("a plate left unanswered is asked once more, then unknown: no gate, no failure", async () => {
    const f = fake({ silentPlates: true }), cache = scoreCache({}), views = week();
    const r = await scoreSections({ views, context: ctx([]), cache, ask: f.ask, retry: true });
    expect(f.calls).toHaveLength(2);
    expect(r.answered).toBe(2);
    expect(judgedOf(views[1], views, cache).rules).toEqual({ A: "unknown", B: "unknown" });
  });
  it("the plate prompt says completeness and going together are the model's judgement, in neutral words", () => {
    expect(SECTION_SYSTEMS.plates).toContain("compatible");
    expect(SECTION_SYSTEMS.plates).not.toMatch(/pasta|dal|roti|rice/i);
  });
});
