import { describe, expect, it } from "bun:test";
import { addedText, addedToast, addEffect, addLabel, aimBars, aimPill, amountText, assumedText, changedToast, dayToOpen, everywhereText, kcalSub, kcalText,
  measureLine, notCounted, perIn, personDay, personSlotsOn, pronounOf, rowMeta, slotsEaten, times, whole } from "./personDay";
import type { NutritionTarget } from "../../server/core/nutrition";

const said = { quote: "" };
const kcalMax = (max: number): NutritionTarget => ({ id: "k", nutrient: "kcal", max, said });
const protMin = (min: number): NutritionTarget => ({ id: "p", nutrient: "protein_g", min, said });
const AIMS = [kcalMax(2000), protMin(60)];
const n = (kcal: number, protein_g: number, carbs_g = 0, fat_g = 0, fibre_g = 0) => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });

// Owner, 18 Dec: a bar only for a number the family stated; short amber, met green; no bar without one.
describe("the bars for the numbers they stated", () => {
  const ekta = { who: "wife", name: "Ekta", tracked: true, targets: [protMin(80)], stage: "woman" };
  it("short of an at-least: '6 g short of her 80 g'; met: 'Aim met · 82 of 80 g'", () => {
    expect(aimBars(ekta, n(1820, 74), true)).toEqual([{ nutrient: "protein_g", label: "Protein", value: 74, limit: 80, text: "74 / 80 g", state: "short", verdict: "6 g short of her 80 g" }]);
    expect(aimBars(ekta, n(1940, 82), true)[0]).toMatchObject({ state: "met", verdict: "Aim met · 82 of 80 g", text: "82 / 80 g" });
  });
  it("no number stated: no bar; an at-most over is amber, within is green; a day not judged has no verdict", () => {
    expect(aimBars({ ...ekta, targets: [] }, n(1820, 74), true)).toEqual([]);
    const viru = { who: "self", name: "Viru", tracked: true, targets: AIMS, stage: "man" };
    const [kcal, protein] = aimBars(viru, n(2158, 53), true);
    expect([kcal!.state, kcal!.verdict, kcal!.text]).toEqual(["over", "160 kcal over his 2,000 kcal", "2,160 / 2,000 kcal"]);
    expect([protein!.state, protein!.verdict]).toEqual(["short", "7 g short of his 60 g"]);
    expect(aimBars(viru, n(1375, 70), true).map((b) => [b.state, b.verdict])).toEqual([["within", "Within his 2,000 kcal · 630 kcal left"], ["met", "Aim met · 70 of 60 g"]]);
    expect(aimBars(viru, n(1375, 20), false).map((b) => b.state)).toEqual(["calm", "calm"]);
    // A zero is no number.
    expect(aimBars({ ...viru, targets: [{ id: "z", nutrient: "kcal", max: 0, said }] }, n(500, 0), true)).toEqual([]);
  });
  it("the header's pill, and the pronoun from the life stage", () => {
    expect(aimPill([protMin(80)])).toBe("Aim: 80 g protein");
    expect(aimPill(AIMS)).toBe("Aim: at most 2,000 kcal · 60 g protein");
    // No stated number: no pill (mockup: a pill only for an aim).
    expect(aimPill([])).toBe(null);
    expect([pronounOf("woman"), pronounOf("teen girl"), pronounOf("man"), pronounOf("teen boy"), pronounOf("child"), pronounOf(null)]).toEqual(["her", "her", "his", "his", "their", "their"]);
  });
});

describe("a person's day", () => {
  const arjun = { who: "self", name: "Arjun", tracked: true, targets: AIMS, stage: "man" };
  const plate = (meal: string, kcal: number, protein: number, unknown: string[] = []) => ({ who: "self", date: "2026-12-17", meal, numbers: n(kcal, protein), unknown });
  const meal = (slot: string, skip: string | null = null) => ({ slot, ordered_in: skip !== null, skip, dishes: skip ? [] : [{}] });
  const SLOTS = ["Breakfast", "Lunch", "Dinner"];

  it("adds the plates up and judges a day eaten all at home", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 500, 20), plate("lunch", 900, 25), plate("Dinner", 758, 8),
      { ...plate("Dinner", 999, 99), who: "wife" }, { ...plate("Dinner", 999, 99), date: "2026-12-18" }]);
    expect(d.total.kcal).toBe(2158);
    expect([d.homeOnly, d.partial, d.bars.map((b) => b.verdict)]).toEqual([false, false, ["160 kcal over his 2,000 kcal", "7 g short of his 60 g"]]);
    expect(d.meals.map((m) => [m.slot, m.numbers?.kcal ?? m.note])).toEqual([["Breakfast", 500], ["Lunch", 900], ["Dinner", 758]]);
    expect(d.dot).toBe("off");
    expect(kcalSub(d)).toBe("3 meals");
  });
  it("a meal eaten out, ordered in, or one they are away from: home meals only, no verdict", () => {
    for (const [meals, note] of [[[meal("Breakfast"), meal("Lunch"), meal("Dinner", "eaten_out")], "Eaten out"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner", "ordered_in")], "Ordered in"],
      [[meal("Breakfast"), meal("Lunch"), meal("Dinner")], "Away"]] as const) {
      const d = personDay(arjun, "2026-12-17", SLOTS, meals, [plate("Breakfast", 500, 20), plate("Lunch", 1900, 25)]);
      expect([d.homeOnly, d.meals[2]!.note, d.bars.map((b) => b.state), d.dot, kcalSub(d)]).toEqual([true, note, ["calm", "calm"], null, "home meals only"]);
    }
  });
  it("a skipped meal or one not planned is not 'home meals only'; a dish with no numbers is partial", () => {
    const d = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped")], [plate("Breakfast", 500, 20)]);
    expect([d.homeOnly, d.meals.map((m) => m.note)]).toEqual([false, [null, "Skipped", "Not planned"]]);
    expect([d.empty, d.bars.map((b) => b.state)]).toEqual([false, ["within", "short"]]);
    const s = personDay(arjun, "2026-12-17", SLOTS, [meal("Breakfast"), meal("Lunch", "skipped"), meal("Dinner")], [plate("Breakfast", 500, 20), plate("Dinner", 900, 45)]);
    expect([s.homeOnly, s.bars.map((b) => b.state), s.dot]).toEqual([false, ["within", "met"], "ok"]);
    const p = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((x) => meal(x)), [plate("Breakfast", 500, 20, ["Chutney"]), plate("Lunch", 500, 20), plate("Dinner", 500, 20)]);
    expect([p.partial, p.homeOnly, p.bars.map((b) => b.state), kcalSub(p)]).toEqual([true, false, ["calm", "calm"], "some dishes not counted"]);
  });
  it("a day with no meal planned is never judged: no bars, only Nothing planned", () => {
    for (const meals of [[], [meal("Breakfast", null), meal("Lunch", null)].map((m) => ({ ...m, dishes: [] }))]) {
      const d = personDay(arjun, "2026-12-19", SLOTS, meals, []);
      expect([d.empty, d.homeOnly, d.bars, d.dot]).toEqual([true, false, [], null]);
      expect(d.meals.map((m) => m.note)).toEqual(["Not planned", "Not planned", "Not planned"]);
    }
    expect(personDay(arjun, "2026-12-19", SLOTS, [], [{ ...plate("Lunch", 500, 20), who: "wife", date: "2026-12-19" }]).empty).toBe(true);
  });
  it("nothing of the day counted yet: Numbers not ready yet, no 0s; partly counted shows the counted amount", () => {
    const none = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), SLOTS.map((s) => plate(s, 0, 0, ["Dal"])));
    expect([none.notReady, none.partial, none.empty, none.bars]).toEqual([true, true, false, []]);
    expect(none.meals.map((m) => [m.numbers, m.note])).toEqual(SLOTS.map(() => [null, "Not counted yet"]));
    const some = personDay(arjun, "2026-12-17", SLOTS, SLOTS.map((s) => meal(s)), [plate("Breakfast", 0, 0, ["Toast"]), plate("Lunch", 0, 0, ["Dal"]), plate("Dinner", 360, 8, ["Paratha"])]);
    expect([some.notReady, some.partial, some.total.kcal, some.total.protein_g]).toEqual([false, true, 360, 8]);
    expect(some.meals.map((m) => m.note)).toEqual(["Not counted yet", "Not counted yet", null]);
  });
  it("rows only for the slots a person eats at: no Snack box (and no Away) for someone with no snack", () => {
    const slots = ["Breakfast", "Snack box", "Lunch", "Dinner"];
    const week = [{ ...meal("Snack box"), people: ["Anay"] }, { ...meal("Breakfast"), people: ["Arjun", "Anay"] }, { ...meal("Lunch"), people: [] }];
    const plates = [plate("Lunch", 500, 20)];
    expect(slotsEaten(arjun, slots, week, plates)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(slotsEaten({ ...arjun, who: "kid", name: "Anay" }, slots, week, [])).toEqual(["Breakfast", "Snack box", "Dinner"]);
  });
  it("each meal carries the plate's dishes with portions and own dishes; a box slot or a packed plate is drawn as a box", () => {
    const dishes = [{ dish: "Phulka", count: 3, unit: "piece" as const, numbers: n(210, 7.5) }];
    const d = personDay(arjun, "2026-12-17", ["Breakfast", "Snack box", "Lunch"], [meal("Breakfast"), meal("Snack box"), meal("Lunch")],
      [{ ...plate("Lunch", 210, 7.5), dishes, own: [{ dish: "Pulao", instead: "Soup" }] }, { ...plate("Breakfast", 100, 3), packed: true }, plate("Snack box", 90, 2)]);
    expect(d.meals.map((m) => [m.slot, m.box, m.dishes.length, m.own.length])).toEqual([["Breakfast", true, 0, 0], ["Snack box", true, 0, 0], ["Lunch", false, 1, 1]]);
  });
});

// Live run 8 bug 11: Anay's tab showed "Snack box · Not planned" on Saturday, a day the box never happens.
describe("a person's tab on one day", () => {
  const anay = { who: "son", name: "Anay", tracked: true, targets: [] };
  const SL = ["Breakfast", "Snack box", "Lunch", "Dinner"];
  const wk = [{ slot: "Snack box", ordered_in: false, skip: null, dishes: ["Fruit"], people: ["Anay"] }];
  const pl = (date: string, meal: string) => ({ who: "son", date, meal, numbers: n(100, 2), unknown: [] });
  it("hides a slot on a day it does not happen; shows it where it does, or where the person has a plate that day", () => {
    expect(personSlotsOn(anay, "2026-12-19", SL, ["Breakfast", "Lunch", "Dinner"], wk, [pl("2026-12-18", "Snack box")])).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(personSlotsOn(anay, "2026-12-18", SL, SL, wk, [pl("2026-12-18", "Snack box")])).toEqual(SL);
    expect(personSlotsOn(anay, "2026-12-19", SL, ["Breakfast", "Lunch", "Dinner"], wk, [pl("2026-12-19", "Snack box")])).toEqual(SL);
    expect(personSlotsOn(anay, "2026-12-19", SL, null, wk, [])).toEqual(SL);
  });
});

describe("the words on the page", () => {
  it("the portions line says the change holds every time, with the person's pronoun; an infant is not counted", () => {
    expect(assumedText("woman")).toBe("Woman portions assumed · − and + change her portion every time she has that dish.");
    expect(assumedText("man")).toBe("Man portions assumed · − and + change his portion every time he has that dish.");
    expect(assumedText(null)).toBe("Portions assumed · − and + change their portion every time they have that dish.");
    expect(assumedText("infant")).toBe("Not counted (infant)");
    expect(notCounted({ who: "baby", name: "Mia", tracked: true, targets: [], stage: "infant" })).toBe(true);
    expect(dayToOpen("2026-12-14", ["2026-12-14", "2026-12-15"], "2026-12-15")).toBe("2026-12-15");
    expect(dayToOpen("2026-12-14", ["2026-12-14", "2026-12-15"], "2026-12-30")).toBe("2026-12-14");
  });
  it("a dish row, the change line and its toast, the add button, an added dish", () => {
    expect([amountText(1, "katori"), amountText(0.75, "big bowl"), amountText(2, "piece"), amountText(1, "piece"), amountText(1.5, "glass"), amountText(2, "tbsp")])
      .toEqual(["1 katori", "¾ big bowl", "2 pieces", "1 piece", "1½ glasses", "2 tbsp"]);
    expect(rowMeta(n(243, 12.4))).toBe("240 kcal · 12 g protein");
    expect(everywhereText("Ekta", "Rice", 0.75, "big bowl")).toBe("Ekta’s rice is now ¾ big bowl everywhere");
    expect(changedToast("Ekta", "Rice", 0.75, "big bowl")).toBe("Rice: ¾ big bowl for Ekta from now on");
    expect(addLabel("Ekta", "Dinner")).toBe("Add to Ekta’s dinner");
    // A slot named for the person (live run 14: "Add to Ekta’s evening snack for ekta").
    expect(addLabel("Ekta", "Evening snack for Ekta")).toBe("Add to Ekta’s evening snack");
    expect(addLabel("Ekta", "Snack for Anay")).toBe("Add to Ekta’s snack for anay");
    // Live run 10: the page does not know who is looking, so it never names who added it: added from the list, or typed in.
    expect(addedText(false, "Dinner")).toBe("Added · this dinner");
    expect(addedText(true, "Evening snack")).toBe("Typed · this evening snack");
    expect(addedToast("Sprouts salad", "Ekta", "Dinner")).toBe("Sprouts salad added to Ekta’s dinner");
    expect(addedToast("Sprouts salad", "Ekta", "Dinner", true)).toBe("Sprouts salad taken off Ekta’s dinner");
    expect([kcalText(1824), whole(12345.4)]).toEqual(["1,820", "12,345"]);
  });
});

describe("the add sheet's detail", () => {
  const ekta = { who: "wife", name: "Ekta", tracked: true, targets: [protMin(80)], stage: "woman" };
  it("a measure changed keeps the count and the numbers follow the new size; a piece does not become a katori", () => {
    expect(perIn(n(120, 8), "katori", "glass")).toEqual(n(200, 8 * 250 / 150));
    expect(perIn(n(120, 8), "katori", "katori")).toEqual(n(120, 8));
    expect(perIn(n(120, 8), "piece", "katori")).toBeNull();
    expect(times(n(120, 8), 1.5)).toEqual(n(180, 12));
    expect(measureLine("katori", "katori", 1)).toBe("Set for this food. Change it if you serve it differently.");
    expect(measureLine("katori", "glass", 1)).toBe("Changed from katori. The amount stays 1, the numbers follow the new size.");
  });
  it("what the add does to her day: reaching her stated number, or how far it gets her; no number: what it adds", () => {
    expect(addEffect(ekta, n(120, 8), n(1820, 74), n(380, 24), "Dinner")).toEqual({ title: "Adds 8 g protein — Ekta reaches her 80 g", sub: "Her day: 1,940 kcal. Dinner: 500 kcal.", reaches: true });
    expect(addEffect(ekta, n(60, 3), n(1820, 74), n(380, 24), "Dinner").title).toBe("Adds 3 g protein — Ekta gets to 77 of 80 g");
    expect(addEffect({ ...ekta, targets: [], stage: "man", name: "Viru" }, n(120, 8), n(1820, 74), null, "Lunch"))
      .toEqual({ title: "Adds 120 kcal and 8 g protein", sub: "His day: 1,940 kcal. Lunch: 120 kcal.", reaches: false });
  });
});
