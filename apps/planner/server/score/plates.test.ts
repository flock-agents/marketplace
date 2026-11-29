// What a complete plate is, learned (score/plates.ts, design 07 "A complete plate is learned"), on hand-made meals, no database
// and no model: Appa's dinner of the family's dal with his phulkas and no rice, the owner's North Indian roti and sabzi, a pasta
// dinner asked about once and then kept as said.
import { describe, expect, it } from "bun:test";
import { dishKey } from "../dishText";
import { slotFacts, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import type { DishView, Meal } from "./types";
import { styleSaid } from "./feedback";
import { scoreMeal } from "./mealScore";
import { DEFAULT_PROFILE, profileErrors, stepProfile, type PlateShape, type ScoreProfile } from "./profile";
import { describedPlates, isPlateGapId, plateFullness, plateGap, shapeFor } from "./plates";
import { readPlanStyle } from "./setupStyle";
import { mealViews, type PlannedDish } from "./views";

const slot = (name: string, order: number, templates: Slot["templates"] = null): Slot => ({ id: name, name, kind: "main", addon_of: null, usual_people: [], days: [],
  skip_days: [], order, active: true, extras: false, templates });
const SLOTS = [slot("Lunch", 30), slot("Dinner", 50)];
const lib = (name: string, slotName: string, kind: string): LibraryDish => ({ id: `${slotName}|${name}`, key: dishKey(name), slot: slotName, name, frequency: null,
  days: null, said: null, contains: [], contains_read: ["egg", "meat", "fish", "onion_garlic", "white_rice"], origin: "setup_named", suggested: false, untried: false, offers: 0,
  disliked: false, prep: null, video_url: null, video_title: null, video_thumbnail: null, rating: null, rating_note: null, rated_on: null, rated_by: null, ratings: [],
  kind, sub: null, catalog_item: null });
const LIBRARY = [lib("Chapati", "Dinner", "Roti"), lib("Palak dal", "Dinner", "Dal"), lib("Rice", "Dinner", "Rice"), lib("Khichdi", "Dinner", "Khichdi"),
  lib("Pasta", "Dinner", "Pasta"), lib("Salad", "Dinner", "Salad"), lib("Phulka", "Lunch", "Roti"), lib("Aloo gobi", "Lunch", "Sabzi"), lib("Moong dal", "Lunch", "Dal"),
  lib("Rice", "Lunch", "Rice"), lib("Sambar", "Lunch", "Rice curry"), lib("Beans poriyal", "Lunch", "Sabzi"), lib("Curd", "Lunch", "Curd")];
const NO_RICE: Rule = { id: "r", hard: true, what: "avoid", who: "Gowri Shankar", slots: ["Dinner"], days: null, items: ["rice"], to: null, frequency: null, per_meal: null,
  fasting_food: null, quote: "no rice", targets: null, gives: null };
const APPA: PlateShape = { meal: "dinner", who: "Gowri Shankar", kind: null, needs: ["main", "Roti"] };
const planned = (name: string, notFor: string[] = []): PlannedDish => ({ name, new: false, not_for: notFor, for_people: [] });

/** One meal of these people, scored with these rules and plates: its full-plate gate and each eater's plate. */
function meal(slotName: string, people: string[], dishes: PlannedDish[], o: { rules?: Rule[]; plates?: PlateShape[]; cuisines?: string[] } = {}) {
  const d: PlanDay = { date: "2026-12-01", slot: slotName, people, guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false, fixed: true, why: [],
    fasting: [], dishes: dishes.map((x) => x.name), note: null };
  const w: Week = { days: [d], slots: new Map(SLOTS.map((s) => [s.name.toLowerCase(), slotFacts(s, LIBRARY, [])])), rules: o.rules ?? [], library: LIBRARY, facts: new Map(),
    done: new Set(), newDishes: new Map() };
  const profile: ScoreProfile = { ...DEFAULT_PROFILE, plates: o.plates ?? [] };
  const [view] = mealViews({ w, meals: [{ day: d, dishes }], past: [], people: people.map((name) => ({ name, age: 40 })), profiles: [],
    kitchen: { cooks: [], weekly: null, slots: SLOTS }, profile, cuisines: o.cuisines ?? ["north", "south"], today: null });
  const score = scoreMeal(view, profile);
  return { gate: score.gates.find((g) => g.gate === "full_plate")!, plate: (e: string) => view.eaters.find((x) => x.name === e)!.plate.map((x) => x.name),
    person: (e: string) => score.scores.person[e], reasons: score.reasons };
}
const SHIVA = ["Shiva", "Ankita", "Gowri Shankar"];

describe("Appa's dinner: the family's dal with his phulkas, no rice (Shiva's run)", () => {
  it("chapati and palak dal, the rice not for him: his plate is dal and roti, a full plate by his own", () => {
    const m = meal("Dinner", SHIVA, [planned("Chapati"), planned("Palak dal"), planned("Rice", ["Gowri Shankar"])], { rules: [NO_RICE], plates: [APPA] });
    expect(m.plate("Gowri Shankar")).toEqual(["Chapati", "Palak dal"]);
    expect(m.gate.ok).toBe(true);
  });
  it("a khichdi dinner is a meal by itself for the others, not for him: his plate needs roti", () => {
    const m = meal("Dinner", SHIVA, [planned("Khichdi")], { rules: [NO_RICE], plates: [APPA] });
    expect(m.gate).toMatchObject({ ok: false, who: ["Gowri Shankar"], reason: "Gowri Shankar: no roti" });
    expect(meal("Dinner", SHIVA, [planned("Khichdi")], { rules: [NO_RICE] }).gate.ok).toBe(true);
  });
  it("his plate is his: it never holds at lunch, nor for anyone else", () => {
    expect(meal("Lunch", SHIVA, [planned("Aloo gobi"), planned("Phulka")], { plates: [{ ...APPA, needs: ["main", "Dal"] }] }).gate.ok).toBe(true);
    expect(meal("Dinner", SHIVA, [planned("Khichdi")], { plates: [{ ...APPA, who: "Ankita" }] }).gate).toMatchObject({ ok: false, who: ["Ankita"] });
  });
});

describe("the owner's family: a North Indian lunch of roti and sabzi is complete, with dal or without", () => {
  it("no plate learned: the usual rule, a main and their bread", () => {
    const family = ["Yogesh", "Kritika", "Evani"];
    expect(meal("Lunch", family, [planned("Phulka"), planned("Aloo gobi")]).gate.ok).toBe(true);
    expect(meal("Lunch", family, [planned("Phulka"), planned("Aloo gobi"), planned("Moong dal")]).gate.ok).toBe(true);
    expect(meal("Lunch", family, [planned("Phulka")]).gate).toMatchObject({ ok: false, reason: expect.stringContaining("no main dish") });
  });
  it("\"lunch comes with roti and sabzi\" holds for the roti plates; rice and moong dal is another of their ways, a full plate (live run 27 Nov)", () => {
    const ROTI_SABZI: PlateShape = { meal: "lunch", who: null, kind: null, needs: ["Roti", "Sabzi"] };
    expect(meal("Lunch", ["Kritika"], [planned("Rice"), planned("Moong dal")], { plates: [ROTI_SABZI] }).gate.ok).toBe(true);
    expect(meal("Lunch", ["Kritika"], [planned("Rice"), planned("Moong dal")], { plates: [ROTI_SABZI], cuisines: ["north"] }).reasons.some((r) => r.includes("plate_full"))).toBe(false);
    expect(meal("Lunch", ["Kritika"], [planned("Phulka"), planned("Moong dal")], { plates: [ROTI_SABZI] }).gate).toMatchObject({ ok: false, reason: "Kritika: no sabzi" });
    expect(meal("Lunch", ["Kritika"], [planned("Phulka"), planned("Aloo gobi")], { plates: [ROTI_SABZI] }).gate.ok).toBe(true);
    // A person's own plate is theirs whatever the staple: Appa's phulkas are not rice.
    expect(meal("Dinner", SHIVA, [planned("Rice"), planned("Palak dal")], { plates: [APPA] }).gate).toMatchObject({ ok: false, who: ["Gowri Shankar"] });
  });
  it("their meals as described ask nothing: each is more than one dish", () => {
    const lunch = slot("Lunch", 30, [{ parts: [{ kind: "Roti", words: "roti" }, { kind: "Sabzi", words: "sabzi" }] }, { parts: [{ kind: "Rice" }, { kind: "Dal" }] }]);
    expect(plateGap(describedPlates([lunch]), [], [])).toBeNull();
  });
});

describe("a pasta dinner: asked about once, the answer kept", () => {
  const PASTA_DINNER = describedPlates([slot("Dinner", 50, [{ parts: [{ kind: "Pasta", words: "pasta" }] }, { parts: [{ kind: "Roti" }, { kind: "Dal" }] }])]);
  const step = (plates: unknown) => readPlanStyle({ plates }, SLOTS, SHIVA).reduce((p, c) => stepProfile(p, c).profile, DEFAULT_PROFILE);

  it("a dinner of one whole dish nobody said about is asked, in plain words", () => {
    expect(plateGap(PASTA_DINNER, [], [])).toEqual({ id: "plate:dinner|Pasta", ask: "Is pasta the whole dinner, or do you have something with it?",
      why: "pasta alone at dinner: a full plate or not", topic: "meals" });
  });
  it("\"that's the whole dinner\": kept, never asked again, and pasta alone is a full plate", () => {
    const p = step([{ meal: "dinner", dish: "pasta", needs: [], quote: "pasta is enough on its own" }]);
    expect(p.plates).toEqual([{ meal: "dinner", who: null, kind: "Pasta", needs: [] }]);
    expect(plateGap(PASTA_DINNER, p.plates, [])).toBeNull();
    expect(meal("Dinner", SHIVA, [planned("Pasta")], { plates: p.plates }).gate.ok).toBe(true);
  });
  it("\"we have a salad with it\": kept, never asked again, and pasta alone is not a full plate", () => {
    const p = step([{ meal: "dinner", dish: "pasta", needs: ["side"], quote: "we have a salad with it" }]);
    expect(plateGap(PASTA_DINNER, p.plates, [])).toBeNull();
    expect(meal("Dinner", SHIVA, [planned("Pasta")], { plates: p.plates }).gate).toMatchObject({ ok: false, reason: expect.stringContaining("nothing on the side") });
    expect(meal("Dinner", SHIVA, [planned("Pasta"), planned("Salad")], { plates: p.plates }).gate.ok).toBe(true);
    expect(styleSaid({ change: "plate", plate: p.plates[0] })).toBe("Noted: pasta at dinner comes with something on the side");
  });
  it("\"dinner is incomplete without dal\": the meal's own plate; a pasta dinner without dal is still asked about", () => {
    const p = step([{ meal: "dinner", needs: ["dal"], quote: "dinner is incomplete without dal" }]);
    expect(p.plates).toEqual([{ meal: "dinner", who: null, kind: null, needs: ["Dal"] }]);
    expect(meal("Dinner", SHIVA, [planned("Chapati"), planned("Palak dal")], { plates: p.plates }).gate.ok).toBe(true);
    expect(plateGap(PASTA_DINNER, p.plates, [])?.ask).toBe("Is pasta the whole dinner, or do you have something with it?");
  });
});

describe("how full a plate is by the home's usual plate (the Person score's plate_full)", () => {
  const d = (name: string, kind: string | null, role: DishView["role"]) => ({ name, kind, role }) as DishView;
  const full = (meal: Meal, cuisines: string[], plate: DishView[], plates: PlateShape[] = [], name = "Gowri Shankar") => plateFullness({ meal, cuisines }, { name, plate }, plates);
  const RICE = d("Rice", "Rice", "staple"), SAMBAR = d("Sambar", "Rice curry", "main"), PORIYAL = d("Beans poriyal", "Sabzi", "main"), CURD = d("Curd", "Curd", "side");
  const PHULKA = d("Phulka", "Roti", "staple"), SABZI = d("Aloo gobi", "Sabzi", "main"), DAL = d("Moong dal", "Dal", "main"), KHICHDI = d("Khichdi", "Khichdi", "complete");

  it("a South Indian lunch: rice, sambar, poriyal and curd is full; without the curd and poriyal, half", () => {
    expect(full("lunch", ["tamil"], [RICE, SAMBAR, PORIYAL, CURD])).toEqual({ value: 10, reason: "Gowri Shankar: the usual plate" });
    expect(full("lunch", ["tamil"], [RICE, SAMBAR])).toEqual({ value: 5, reason: "Gowri Shankar: no sabzi, no curd" });
  });
  it("a North Indian lunch: roti and sabzi is full, with dal or without; a home of both cuisines is read by its closest way", () => {
    expect(full("lunch", ["north"], [PHULKA, SABZI])?.value).toBe(10);
    expect(full("lunch", ["north"], [PHULKA, SABZI, DAL])?.value).toBe(10);
    expect(full("lunch", ["south", "north"], [PHULKA, SABZI])?.value).toBe(10);
    expect(full("breakfast", ["north"], [d("Poha", "Poha", "complete")])?.value).toBe(10);
  });
  it("in the Person score: a South Indian lunch short of its curd and poriyal scores lower, never failing the gate; a full one says nothing", () => {
    const short = meal("Lunch", SHIVA, [planned("Rice"), planned("Sambar")], { cuisines: ["tamil"] });
    const whole = meal("Lunch", SHIVA, [planned("Rice"), planned("Sambar"), planned("Beans poriyal"), planned("Curd")], { cuisines: ["tamil"] });
    expect(short.gate.ok).toBe(true);
    expect(short.person("Shiva")).toBeLessThan(whole.person("Shiva"));
    expect(short.reasons).toContain("person Shiva plate_full 5: Shiva: no sabzi, no curd");
    expect(whole.reasons.some((r) => r.includes("plate_full"))).toBe(false);
  });
  it("a plate learned replaces the catalog's, and a person's replaces the house's for them; no cuisine and nothing learned says nothing", () => {
    expect(full("dinner", ["north"], [KHICHDI])?.value).toBe(5);
    expect(full("dinner", ["north"], [KHICHDI], [{ meal: "dinner", who: null, kind: "Khichdi", needs: [] }])?.value).toBe(10);
    expect(full("dinner", ["north"], [KHICHDI], [{ meal: "dinner", who: null, kind: "Khichdi", needs: [] }, APPA])).toEqual({ value: 5, reason: "Gowri Shankar: no roti" });
    expect(full("dinner", [], [KHICHDI])).toBeNull();
  });
});

describe("plates as read and kept", () => {
  it("a person's plate by their name, its words as catalog kinds (phulka is Roti); a word or person not known leaves it out", () => {
    expect(readPlanStyle({ plates: [{ meal: "dinner", who: "gowri shankar", needs: ["main", "phulka"], quote: "at night he has two phulkas with the dal" },
      { meal: "dinner", who: "Ravi", needs: ["side"], quote: "x" }, { meal: "dinner", needs: ["zzz"], quote: "y" }, { meal: "brunch", needs: ["side"], quote: "z" }] }, SLOTS, SHIVA))
      .toEqual([{ change: "plate", meal: "dinner", plate: APPA, quote: "at night he has two phulkas with the dal" }]);
  });
  it("a question's id is a lunch or dinner and a catalog kind", () => {
    expect(["plate:dinner|Pasta", "plate:lunch|Biryani", "plate:brunch|Pasta", "plate:dinner|Spaghetti", "plate", "pain"].map(isPlateGapId)).toEqual([true, true, false, false, false, false]);
  });
  it("the checks: a meal, a catalog kind, each need once, one plate per meal, person and kind; a reset keeps them", () => {
    const ok: ScoreProfile = { ...DEFAULT_PROFILE, plates: [APPA, { meal: "dinner", who: null, kind: "Pasta", needs: [] }] };
    expect(profileErrors(ok)).toEqual([]);
    for (const bad of [[{ ...APPA, kind: "Spaghetti" }], [{ ...APPA, needs: ["main", "main"] }], [APPA, APPA], [{ ...APPA, needs: [] }], [{ ...APPA, meal: "brunch" }]])
      expect(profileErrors({ ...DEFAULT_PROFILE, plates: bad })).toHaveLength(1);
    expect(stepProfile(ok, { change: "reset" }).profile.plates).toEqual(ok.plates);
    expect(stepProfile(ok, { change: "plate", plate: APPA }).moved).toEqual([]);
  });
});

describe("a whole dish that is the meal by itself is a full plate as said (manual test, 30 Nov)", () => {
  it("dinner's dal is the roti-sabzi plate's: idli with sambar, or pav bhaji, lacks nothing", () => {
    const dal = [{ meal: "dinner" as const, who: null, kind: null, needs: ["Dal"] }];
    expect(shapeFor(dal, "dinner", "Yogesh", [{ kind: "Idli", role: "complete" }, { kind: "Rice curry", role: "main" }])).toBeNull();
    expect(shapeFor(dal, "dinner", "Yogesh", [{ kind: "Pav meal", role: "complete" }])).toBeNull();
    expect(shapeFor(dal, "dinner", "Yogesh", [{ kind: "Roti", role: "staple" }, { kind: "Sabzi", role: "main" }])).not.toBeNull();
  });
});
