import { describe, expect, it } from "bun:test";
import { aimCell, aimOf, arcPath, dayToOpen, FULL_SWEEP, LAP_MAX, namesText, personDay, pointAt, ringOf, ringPaths, ringsLabel, slotsEaten, untrackedText, whole } from "./rings";
import type { NutritionTarget } from "../../server/core/nutrition";

const said = { quote: "" };
const kcalMax = (max: number): NutritionTarget => ({ id: "k", nutrient: "kcal", max, said });
const protMin = (min: number): NutritionTarget => ({ id: "p", nutrient: "protein_g", min, said });
const AIMS = [kcalMax(2000), protMin(60)];
const n = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 0, fat_g: 0, fibre_g: 0 });

describe("the rings' maths (one full turn = the aim)", () => {
  it("sweeps in proportion to the aim, a full turn at it, and laps past it", () => {
    expect(ringOf("kcal", 1000, AIMS, true).sweep).toBe(180);
    expect(ringOf("kcal", 1000, AIMS, true).lap).toBe(0);
    expect(ringOf("kcal", 2000, AIMS, true).sweep).toBe(FULL_SWEEP);
    expect(ringOf("kcal", 2000, AIMS, true).lap).toBe(0);
    const past = ringOf("kcal", 2500, AIMS, true);
    expect(past.sweep).toBe(FULL_SWEEP);
    expect(past.lap).toBe(90);
    // A lap never closes on itself.
    expect(ringOf("kcal", 9000, AIMS, true).lap).toBe(LAP_MAX);
    expect(ringOf("kcal", 0, AIMS, true).sweep).toBe(0);
  });
  it("red is over a max or short of an at-least aim; green is within or met", () => {
    const over = ringOf("kcal", 2158, AIMS, true);
    expect([over.state, over.lapRed, over.missingRed, over.status]).toEqual(["bad", true, false, "158 over"]);
    const left = ringOf("kcal", 1894, AIMS, true);
    expect([left.state, left.lapRed, left.status]).toEqual(["good", false, "106 left"]);
    const short = ringOf("protein_g", 53, AIMS, true);
    expect([short.state, short.missingRed, short.lapRed, short.status]).toEqual(["bad", true, false, "7 g short"]);
    const met = ringOf("protein_g", 72, AIMS, true);
    expect([met.state, met.missingRed, met.lapRed, met.status, Math.round(met.lap)]).toEqual(["good", false, false, "Met", 72]);
  });
  it("the readout's words: value, the aim with ≥ for an at-least aim, whole numbers", () => {
    expect([ringOf("kcal", 2157.6, AIMS, true).valueText, ringOf("kcal", 2157.6, AIMS, true).aimText]).toEqual(["2,158", "2,000"]);
    expect([ringOf("protein_g", 53.2, AIMS, true).valueText, ringOf("protein_g", 53.2, AIMS, true).aimText]).toEqual(["53", "≥60 g"]);
    const range = ringOf("kcal", 1700, [{ id: "r", nutrient: "kcal", min: 1800, max: 2200, said }], true);
    expect([range.aimText, range.status, range.missingRed]).toEqual(["1,800–2,200", "100 short", true]);
    expect(aimCell(aimOf(AIMS, "kcal"), "kcal")).toBe("max 2,000");
    expect(aimCell(aimOf(AIMS, "protein_g"), "protein_g")).toBe("min 60 g");
    expect(aimCell(null, "kcal")).toBe("—");
    // A zero aim is no aim: never "over" for any value.
    expect(aimOf([{ id: "z", nutrient: "kcal", max: 0, said }], "kcal")).toBeNull();
    expect(ringOf("kcal", 500, [{ id: "z", nutrient: "kcal", max: 0, said }], true).state).toBe("calm");
    expect(whole(12345.4)).toBe("12,345");
  });
  it("a day not judged (home meals only) shows no red and no green, and no status", () => {
    const r = ringOf("kcal", 2400, AIMS, false);
    expect([r.state, r.lapRed, r.status]).toEqual(["calm", false, ""]);
    expect(r.lap).toBeGreaterThan(0);
    const p = ringOf("protein_g", 20, AIMS, false);
    expect([p.state, p.missingRed]).toEqual(["calm", false]);
  });
  it("no aim: an empty track, no colour, no status", () => {
    const r = ringOf("kcal", 1800, [protMin(60)], true);
    expect([r.aim, r.sweep, r.lap, r.state, r.aimText, r.status]).toEqual([null, 0, 0, "calm", null, ""]);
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
  it("a ring's paths: the lap's shadow a little past its end; the missing track only when red", () => {
    const short = ringPaths(ringOf("protein_g", 30, AIMS, true), 40);
    expect(short.base).not.toBe("");
    expect(short.missing.startsWith(`M ${pointAt(40, 181).join(" ")}`)).toBe(true);
    expect([short.lap, short.shadow]).toEqual(["", null]);
    const lapped = ringPaths(ringOf("kcal", 2500, AIMS, true), 62);
    expect(lapped.shadow).toEqual(pointAt(62, 95));
    expect(lapped.missing).toBe("");
  });
});

describe("a tracked person's day", () => {
  const arjun = { who: "self", name: "Arjun", tracked: true, targets: AIMS };
  const plate = (meal: string, kcal: number, protein: number, unknown: string[] = []) => ({ who: "self", date: "2026-12-17", meal, numbers: n(kcal, protein), unknown });
  const meal = (slot: string, skip: string | null = null) => ({ slot, ordered_in: skip !== null, skip, dishes: skip ? [] : [{}] });
  const SLOTS = ["Breakfast", "Lunch", "Dinner"];

  it("adds the plates up and judges a day eaten all at home", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20), plate("lunch", 900, 25), plate("Dinner", 758, 8),
      { ...plate("Dinner", 999, 99), who: "wife" }, { ...plate("Dinner", 999, 99), date: "2026-12-18" }]);
    expect(d.total.kcal).toBe(2158);
    expect([d.homeOnly, d.partial, d.kcal.status, d.protein.status]).toEqual([false, false, "158 over", "7 g short"]);
    expect(d.meals.map((m) => [m.slot, m.numbers?.kcal ?? m.note])).toEqual([["Breakfast", 500], ["Lunch", 900], ["Dinner", 758]]);
    expect(ringsLabel(d)).toBe("Arjun: calories over aim, protein short of aim. Tap for the meal split.");
  });
  it("a meal eaten out, ordered in, or one they are away from: home meals only, no red or green", () => {
    for (const [meals, note] of [[[meal("Breakfast"), meal("Lunch"), meal("Dinner", "eaten_out")], "Eaten out"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner", "ordered_in")], "Ordered in"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner")], "Away"]] as const) {
      const d = personDay(arjun, "2026-12-17", SLOTS, meals, [plate("Breakfast", 500, 20), plate("Lunch", 1900, 25)]);
      expect([d.homeOnly, d.meals[2]!.note, d.kcal.state, d.kcal.status, d.protein.state]).toEqual([true, note, "calm", "", "calm"]);
      expect(ringsLabel(d)).toStartWith("Arjun: home meals only, ");
    }
  });
  it("a skipped meal or one not planned is not 'home meals only'; a dish with no numbers is partial", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped")], [plate("Breakfast", 500, 20)]);
    expect([d.homeOnly, d.meals.map((m) => m.note)]).toEqual([false, [null, "Skipped", "Not planned"]]);
    // Dinner not planned (a slot the family may rarely plan): the day is still judged on what is planned.
    expect([d.empty, d.kcal.state, d.protein.state, d.protein.missingRed]).toEqual([false, "good", "bad", true]);
    // A skipped meal alone is nothing eaten: the day is still judged.
    const s = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped"), meal("Dinner")], [plate("Breakfast", 500, 20), plate("Dinner", 900, 45)]);
    expect([s.homeOnly, s.kcal.state, s.protein.status]).toEqual([false, "good", "Met"]);
    const p = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20, ["Chutney"]), plate("Lunch", 500, 20), plate("Dinner", 500, 20)]);
    expect([p.partial, p.homeOnly, p.kcal.state]).toEqual([true, false, "calm"]);
  });
  it("a day with no meal planned is never judged: no red, no green, no \"2,000 left\", only Nothing planned", () => {
    for (const meals of [[], [meal("Breakfast", null), meal("Lunch", null)].map((m) => ({ ...m, dishes: [] }))]) {
      const d = personDay(arjun, "2026-12-19", SLOTS, meals, []);
      expect([d.empty, d.homeOnly, d.kcal.state, d.kcal.status, d.protein.state, d.protein.status, d.protein.missingRed, d.kcal.lapRed])
        .toEqual([true, false, "calm", "", "calm", "", false, false]);
      expect(d.meals.map((m) => m.note)).toEqual(["Not planned", "Not planned", "Not planned"]);
      expect(ringsLabel(d)).toBe("Arjun: nothing planned this day.");
    }
    // Another person's plates that day do not make it planned for this one.
    expect(personDay(arjun, "2026-12-19", SLOTS, [], [{ ...plate("Lunch", 500, 20), who: "wife", date: "2026-12-19" }]).empty).toBe(true);
  });
  it("nothing of the day counted yet: Numbers not ready yet, no 0 rings and no aim; partly counted shows the counted amount", () => {
    const none = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), SLOTS.map((s) => plate(s, 0, 0, ["Dal"])));
    expect([none.notReady, none.partial, none.empty, none.kcal.state, none.protein.missingRed, none.kcal.status]).toEqual([true, true, false, "calm", false, ""]);
    expect(none.meals.map((m) => [m.numbers, m.note])).toEqual(SLOTS.map(() => [null, "Not counted yet"]));
    expect(ringsLabel(none)).toBe("Arjun: numbers not ready yet.");
    const some = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 0, 0, ["Toast"]), plate("Lunch", 0, 0, ["Dal"]), plate("Dinner", 360, 8, ["Paratha"])]);
    expect([some.notReady, some.partial, some.kcal.value, some.protein.value, some.kcal.state]).toEqual([false, true, 360, 8, "calm"]);
    expect(some.protein.sweep).toBeGreaterThan(0);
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
    expect([d.meals[1]!.note, d.homeOnly, d.empty, d.kcal.state, d.kcal.status, d.protein.state]).toEqual(["Away", true, false, "calm", "", "calm"]);
    // Away from every meal: still home meals only (with nothing counted), never "Nothing planned".
    const all = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), []);
    expect([all.homeOnly, all.empty]).toEqual([true, false]);
  });
});

describe("the words around the rings", () => {
  it("names, the untracked line, and the day the page opens on", () => {
    expect(namesText(["Arjun"])).toBe("Arjun");
    expect(namesText(["Arjun", "Meera"])).toBe("Arjun and Meera");
    expect(namesText(["Arjun", "Meera", "Kabir"])).toBe("Arjun, Meera and Kabir");
    expect(untrackedText(["Kabir", "Anya"])).toBe("Kabir and Anya aren't tracked, so no numbers for them.");
    expect(untrackedText(["Kabir"])).toBe("Kabir isn't tracked, so no numbers for them.");
    expect(untrackedText([])).toBeNull();
    const week = ["2026-12-14", "2026-12-15", "2026-12-16"];
    expect(dayToOpen("2026-12-14", week, "2026-12-16")).toBe("2026-12-16");
    expect(dayToOpen("2026-12-14", week, "2026-12-30")).toBe("2026-12-14");
  });
});
