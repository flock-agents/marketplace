import { describe, expect, it } from "bun:test";
import { aimOf, arcPath, assumedText, dayToOpen, NO_AIM, NOT_JUDGED, notCounted, personDay, personSlotsOn, pointAt, ringOf, ringsLabel, slotsEaten, toneOf, whole } from "./rings";
import type { NutritionTarget } from "../../server/core/nutrition";

const said = { quote: "" };
const kcalMax = (max: number): NutritionTarget => ({ id: "k", nutrient: "kcal", max, said });
const protMin = (min: number): NutritionTarget => ({ id: "p", nutrient: "protein_g", min, said });
const AIMS = [kcalMax(2000), protMin(60)];
const n = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 0, fat_g: 0, fibre_g: 0 });

describe("a ring split by meal", () => {
  it("no aim: the meal arcs close the circle, the day's total split by meal, never red or green", () => {
    const r = ringOf("kcal", [455, 180, 480, 260], [], true);
    expect([r.value, r.valueText, r.unitText, r.sub, r.state, r.track, r.missing, r.past]).toEqual([1375, "1,375", "kcal", NO_AIM, "calm", false, null, null]);
    expect(r.arcs).toHaveLength(4);
    // Clockwise from the top with a 4° gap between meals; the last ends 2° short of the full turn.
    expect(r.arcs[0]!.from).toBe(2);
    expect(r.arcs[3]!.to).toBeCloseTo(358, 6);
    expect(r.arcs.map((a) => a.tone)).toEqual([1, 0.8, 0.62, 0.46]);
    // A meal with nothing (eaten out, not counted) has no arc, and the next keeps its own tone.
    const gap = ringOf("protein_g", [23, 0, 20], [], true);
    expect(gap.arcs.map((a) => a.tone)).toEqual([1, 0.62]);
    expect(gap.unitText).toBe("g");
  });
  it("short of an at-least aim: a pale track, the arcs fill toward the aim, the rest red; '13 g short'", () => {
    const r = ringOf("protein_g", [23, 6, 20, 18], [protMin(80)], true);
    expect([r.valueText, r.unitText, r.sub, r.state, r.track]).toEqual(["67", "g of ≥80 g", "13 g short", "bad", true]);
    // 67 of 80: the arcs end at 67/80 of the turn, the missing part runs from there to the top.
    expect(r.missing![0]).toBeCloseTo((67 / 80) * 360 + 3, 6);
    expect(r.missing![1]).toBe(357);
    expect(r.past).toBeNull();
  });
  it("over a max: the scale is the total, the part past the aim red; within a max: what is left; at least met: Aim met", () => {
    const over = ringOf("kcal", [1000, 1158], [kcalMax(2000)], true);
    expect([over.sub, over.state, over.unitText]).toEqual(["158 over", "bad", "kcal of max 2,000"]);
    expect(over.past![0]).toBeCloseTo((2000 / 2158) * 360, 6);
    expect(ringOf("kcal", [1375], [kcalMax(2000)], true).sub).toBe("625 left");
    const met = ringOf("protein_g", [50, 40], AIMS, true);
    expect([met.sub, met.state, met.missing]).toEqual(["Aim met", "good", null]);
    const range = ringOf("kcal", [1700], [{ id: "r", nutrient: "kcal", min: 1800, max: 2200, said }], true);
    expect([range.unitText, range.sub, range.state]).toEqual(["kcal of 1,800–2,200", "100 short", "bad"]);
  });
  it("a day not judged: no red, no green, no verdict, only why", () => {
    const r = ringOf("protein_g", [20], AIMS, false);
    expect([r.state, r.sub, r.missing, r.past, r.track]).toEqual(["calm", NOT_JUDGED, null, null, true]);
    // A zero aim is no aim.
    expect(aimOf([{ id: "z", nutrient: "kcal", max: 0, said }], "kcal")).toBeNull();
    expect(ringOf("kcal", [500], [{ id: "z", nutrient: "kcal", max: 0, said }], true).sub).toBe(NO_AIM);
    expect(whole(12345.4)).toBe("12,345");
    expect(toneOf(9)).toBe(0.34);
  });
});

describe("the rings' geometry", () => {
  it("0° is the top, clockwise", () => {
    expect(pointAt(62, 0)).toEqual([80, 18]);
    expect(pointAt(62, 90)).toEqual([142, 80]);
    expect(arcPath(62, 0, 90)).toBe("M 80 18 A 62 62 0 0 1 142 80");
    expect(arcPath(62, 0, 270)).toContain(" 0 1 1 ");
    expect(arcPath(62, 10, 10)).toBe("");
  });
});

describe("a person's day", () => {
  const arjun = { who: "self", name: "Arjun", tracked: true, targets: AIMS };
  const plate = (meal: string, kcal: number, protein: number, unknown: string[] = []) => ({ who: "self", date: "2026-12-17", meal, numbers: n(kcal, protein), unknown });
  const meal = (slot: string, skip: string | null = null) => ({ slot, ordered_in: skip !== null, skip, dishes: skip ? [] : [{}] });
  const SLOTS = ["Breakfast", "Lunch", "Dinner"];

  it("adds the plates up and judges a day eaten all at home", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20), plate("lunch", 900, 25), plate("Dinner", 758, 8),
      { ...plate("Dinner", 999, 99), who: "wife" }, { ...plate("Dinner", 999, 99), date: "2026-12-18" }]);
    expect(d.total.kcal).toBe(2158);
    expect([d.homeOnly, d.partial, d.kcal.sub, d.protein.sub]).toEqual([false, false, "158 over", "7 g short"]);
    expect(d.meals.map((m) => [m.slot, m.numbers?.kcal ?? m.note])).toEqual([["Breakfast", 500], ["Lunch", 900], ["Dinner", 758]]);
    expect(ringsLabel(d)).toBe("Arjun: calories 2,158 kcal of max 2,000, 158 over; protein 53 g of ≥60 g, 7 g short.");
    expect(d.dot).toBe("off");
  });
  it("a meal eaten out, ordered in, or one they are away from: home meals only, no red or green", () => {
    for (const [meals, note] of [[[meal("Breakfast"), meal("Lunch"), meal("Dinner", "eaten_out")], "Eaten out"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner", "ordered_in")], "Ordered in"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner")], "Away"]] as const) {
      const d = personDay(arjun, "2026-12-17", SLOTS, meals, [plate("Breakfast", 500, 20), plate("Lunch", 1900, 25)]);
      expect([d.homeOnly, d.meals[2]!.note, d.kcal.state, d.kcal.sub, d.protein.state, d.dot]).toEqual([true, note, "calm", NOT_JUDGED, "calm", null]);
    }
  });
  it("a skipped meal or one not planned is not 'home meals only'; a dish with no numbers is partial", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped")], [plate("Breakfast", 500, 20)]);
    expect([d.homeOnly, d.meals.map((m) => m.note)]).toEqual([false, [null, "Skipped", "Not planned"]]);
    // Dinner not planned (a slot the family may rarely plan): the day is still judged on what is planned.
    expect([d.empty, d.kcal.state, d.protein.state, d.protein.missing !== null]).toEqual([false, "good", "bad", true]);
    // A skipped meal alone is nothing eaten: the day is still judged.
    const s = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped"), meal("Dinner")], [plate("Breakfast", 500, 20), plate("Dinner", 900, 45)]);
    expect([s.homeOnly, s.kcal.state, s.protein.sub, s.dot]).toEqual([false, "good", "Aim met", "ok"]);
    const p = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20, ["Chutney"]), plate("Lunch", 500, 20), plate("Dinner", 500, 20)]);
    expect([p.partial, p.homeOnly, p.kcal.state]).toEqual([true, false, "calm"]);
  });
  it("a day with no meal planned is never judged: no red, no green, no \"2,000 left\", only Nothing planned", () => {
    for (const meals of [[], [meal("Breakfast", null), meal("Lunch", null)].map((m) => ({ ...m, dishes: [] }))]) {
      const d = personDay(arjun, "2026-12-19", SLOTS, meals, []);
      expect([d.empty, d.homeOnly, d.kcal.state, d.protein.state, d.protein.missing, d.kcal.past, d.dot])
        .toEqual([true, false, "calm", "calm", null, null, null]);
      expect(d.meals.map((m) => m.note)).toEqual(["Not planned", "Not planned", "Not planned"]);
      expect(ringsLabel(d)).toBe("Arjun: nothing planned this day.");
    }
    // Another person's plates that day do not make it planned for this one.
    expect(personDay(arjun, "2026-12-19", SLOTS, [], [{ ...plate("Lunch", 500, 20), who: "wife", date: "2026-12-19" }]).empty).toBe(true);
  });
  it("nothing of the day counted yet: Numbers not ready yet, no 0 rings and no aim; partly counted shows the counted amount", () => {
    const none = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), SLOTS.map((s) => plate(s, 0, 0, ["Dal"])));
    expect([none.notReady, none.partial, none.empty, none.kcal.state, none.protein.missing]).toEqual([true, true, false, "calm", null]);
    expect(none.meals.map((m) => [m.numbers, m.note])).toEqual(SLOTS.map(() => [null, "Not counted yet"]));
    expect(ringsLabel(none)).toBe("Arjun: numbers not ready yet.");
    const some = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 0, 0, ["Toast"]), plate("Lunch", 0, 0, ["Dal"]), plate("Dinner", 360, 8, ["Paratha"])]);
    expect([some.notReady, some.partial, some.kcal.value, some.protein.value, some.kcal.state]).toEqual([false, true, 360, 8, "calm"]);
    expect(some.protein.arcs).toHaveLength(1);
    expect(some.meals.map((m) => m.note)).toEqual(["Not counted yet", "Not counted yet", null]);
  });
  it("rows only for the slots a person eats at: no Snack box (and no Away) for someone with no snack", () => {
    const slots = ["Breakfast", "Snack box", "Lunch", "Dinner"];
    const week = [
      { ...meal("Snack box"), people: ["Anay"] }, { ...meal("Breakfast"), people: ["Arjun", "Anay"] },
      { ...meal("Lunch"), people: [] }, // Lunch: Arjun is at it by his plate below
    ];
    const plates = [plate("Lunch", 500, 20)];
    expect(slotsEaten(arjun, slots, week, plates)).toEqual(["Breakfast", "Lunch", "Dinner"]); // Dinner planned nowhere: kept
    expect(slotsEaten({ ...arjun, who: "kid", name: "Anay" }, slots, week, [])).toEqual(["Breakfast", "Snack box", "Dinner"]);
    const d = personDay(arjun, "2026-12-17", slotsEaten(arjun, slots, week, plates), [meal("Breakfast"), meal("Snack box"), meal("Lunch"), meal("Dinner")],
      [plate("Breakfast", 500, 20), plate("Lunch", 700, 30), plate("Dinner", 700, 30)]);
    expect([d.meals.map((m) => m.slot), d.homeOnly, d.kcal.state]).toEqual([["Breakfast", "Lunch", "Dinner"], false, "good"]);
  });
  it("a person away from a meal eats away from home: home meals only, not judged (owner: meals away from home are not tracked)", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20), plate("Dinner", 1700, 70)]);
    expect([d.meals[1]!.note, d.homeOnly, d.empty, d.kcal.state, d.kcal.sub, d.protein.state]).toEqual(["Away", true, false, "calm", NOT_JUDGED, "calm"]);
    // Away from every meal: still home meals only (with nothing counted), never "Nothing planned".
    const all = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), []);
    expect([all.homeOnly, all.empty]).toEqual([true, false]);
  });
  it("each meal carries the plate's dishes with portions and own dishes; a box slot or a packed plate is drawn as a box", () => {
    const dishes = [{ dish: "Phulka", count: 3, unit: "piece" as const, numbers: n(210, 7.5) }];
    const d = personDay(arjun, "2026-12-17", ["Breakfast", "Snack box", "Lunch"], [meal("Breakfast"), meal("Snack box"), meal("Lunch")],
      [{ ...plate("Lunch", 210, 7.5), dishes, own: [{ dish: "Pulao", instead: "Soup" }] }, { ...plate("Breakfast", 100, 3), packed: true }, plate("Snack box", 90, 2)]);
    expect(d.meals.map((m) => [m.slot, m.box, m.dishes.length, m.own.length])).toEqual([["Breakfast", true, 0, 0], ["Snack box", true, 0, 0], ["Lunch", false, 1, 1]]);
    // Each meal's arc is in the meals' order, so its tone matches the dot beside its numbers.
    expect(d.kcal.arcs.map((a) => a.tone)).toEqual([1, 0.8, 0.62]);
  });
});

describe("the words around the rings", () => {
  it("the portions line and the day the page opens on", () => {
    expect(assumedText("adult")).toBe("Adult portions assumed · tap a dish to change");
    expect(assumedText("child")).toBe("Child portions assumed · tap a dish to change");
    expect(assumedText(null)).toBe("Portions assumed · tap a dish to change");
    // Owner, 16 Dec: the stage words by age and sex; an infant is not counted.
    expect(assumedText("woman")).toBe("Woman portions assumed · tap a dish to change");
    expect(assumedText("teen girl")).toBe("Teen girl portions assumed · tap a dish to change");
    expect(assumedText("infant")).toBe("Not counted (infant)");
    expect(notCounted({ who: "baby", name: "Mia", tracked: true, targets: [], stage: "infant" })).toBe(true);
    expect(notCounted({ who: "wife", name: "Ekta", tracked: true, targets: [], stage: "woman" })).toBe(false);
    const week = ["2026-12-14", "2026-12-15", "2026-12-16"];
    expect(dayToOpen("2026-12-14", week, "2026-12-16")).toBe("2026-12-16");
    expect(dayToOpen("2026-12-14", week, "2026-12-30")).toBe("2026-12-14");
  });
});

// Live run 8 bug 11: Anay's tab showed "Snack box · Not planned" on Saturday, a day the box never happens.
describe("a person's tab on one day", () => {
  const anay = { who: "son", name: "Anay", tracked: true, targets: [] };
  const SL = ["Breakfast", "Snack box", "Lunch", "Dinner"];
  const wk = [{ slot: "Snack box", ordered_in: false, skip: null, dishes: ["Fruit"], people: ["Anay"] }];
  const pl = (date: string, meal: string) => ({ who: "son", date, meal, numbers: n(100, 2), unknown: [] });
  it("hides a slot on a day it does not happen; shows it where it does, or where the person has a plate that day", () => {
    const plates = [pl("2026-12-18", "Snack box")];
    expect(personSlotsOn(anay, "2026-12-19", SL, ["Breakfast", "Lunch", "Dinner"], wk, plates)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(personSlotsOn(anay, "2026-12-18", SL, SL, wk, plates)).toEqual(SL);
    expect(personSlotsOn(anay, "2026-12-19", SL, ["Breakfast", "Lunch", "Dinner"], wk, [pl("2026-12-19", "Snack box")])).toEqual(SL);
    // No routine yet (the day names no slots): every slot the person eats at.
    expect(personSlotsOn(anay, "2026-12-19", SL, null, wk, plates)).toEqual(SL);
  });
});
