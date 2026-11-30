// A meal line's note (notes.ts mealAside): each person's needs at that meal in a few words, from the rules that hold there.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { mealAside } from "./notes";
import type { Rule } from "./slotStore";
import { loadYShivaFamily, yPlanModel as model, Y_FROM, Y_HOUSEHOLD, Y_TODAY } from "./yShivaFamily.fixture";

const rule = (o: Partial<Rule>) => ({ id: o.quote, hard: false, what: "note", who: null, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null,
  fasting_food: null, quote: "", targets: null, gives: null, ...o }) as Rule;
const named = (who: string) => who.charAt(0).toUpperCase() + who.slice(1);

// The rules Shiva's round 4 run (y-shiva-family, 27 Nov) saved for appa's lunch and dinner, with the few words and the dish each
// is about as the read gives them now (planner 4.5):
//   note appa [Lunch, Dinner] "lunch and dinner he needs less rice"
//   avoid (hard) appa [Dinner] items [rice] "no rice"
//   note appa [Dinner] "appa at night just two phulkas"
//   note appa [Dinner] days [Thu] "then just a light dinner"
// Its plan said "Dinner: Chapati, Palak dal (Appa: lunch and dinner he needs less rice, no rice, appa at night just two phulkas)".
const LESS_RICE = rule({ who: "appa", slots: ["Lunch", "Dinner"], items: ["rice"], quote: "lunch and dinner he needs less rice", words: "less rice" });
const NO_RICE = rule({ hard: true, what: "avoid", who: "appa", slots: ["Dinner"], items: ["rice"], targets: [{ type: "kind", kind: "Rice" }], quote: "no rice" });
const PHULKAS = rule({ who: "appa", slots: ["Dinner"], items: ["phulka"], quote: "appa at night just two phulkas", words: "two phulkas" });
const LIGHT = rule({ who: "appa", slots: ["Dinner"], days: ["Thu"], quote: "then just a light dinner", words: "light dinner" });

describe("a meal line's note: each person's needs there in a few words", () => {
  it("Shiva's run: dinner is two phulkas and no rice (no rice over less rice), lunch is less rice, never the family's sentence", () => {
    expect(mealAside([LESS_RICE, NO_RICE, PHULKAS], named)).toBe("Appa: two phulkas, no rice");
    expect(mealAside([LESS_RICE], named)).toBe("Appa: less rice");
    expect(mealAside([LESS_RICE, NO_RICE, PHULKAS, LIGHT], named)).toBe("Appa: two phulkas, light dinner, no rice");
  });

  it("a hard avoid is said from its items (or its targets), never its quote", () => {
    expect(mealAside([rule({ hard: true, what: "avoid", who: "Meera", slots: ["Dinner"], items: ["onion", "garlic"], quote: "she won't touch onion or garlic at night, ever" })], named))
      .toBe("Meera: no onion, garlic");
    expect(mealAside([rule({ hard: true, what: "avoid", who: "Meera", slots: ["Dinner"], targets: [{ type: "ingredient", tag: "white_rice" }], quote: "rice is out for her at night" })], named))
      .toBe("Meera: no white rice");
  });

  it("a note in the read's few words; a short note as it is", () => {
    expect(mealAside([rule({ who: "Kabir", slots: ["Lunch"], quote: "Kabir: not too spicy, 2 rotis and extra ghee", words: "not too spicy, 2 rotis, extra ghee" })], named)).toBe("Kabir: not too spicy, 2 rotis, extra ghee");
    expect(mealAside([rule({ who: "Kabir", slots: ["Lunch"], quote: "soft food" })], named)).toBe("Kabir: soft food");
  });

  it("one note per person, each said once, people apart", () => {
    expect(mealAside([PHULKAS, rule({ who: "appa", slots: ["Dinner"], quote: "two phulkas" }), rule({ who: "Kabir", slots: ["Dinner"], quote: "less spicy" })], named))
      .toBe("Appa: two phulkas; Kabir: less spicy");
  });
});

/** Each meal line's note in parentheses at its end, by "<weekday> <meal>"; a line without one: null. */
function notesByMeal(message: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  let day = "";
  for (const l of message.split("\n")) {
    const head = /^\*(\w+)\*$/.exec(l);
    if (head) { day = head[1]; continue; }
    const m = /^([^:]+): (.+)$/.exec(l);
    if (day && m) out[`${day} ${m[1]}`] = /\(([^()]*)\)$/.exec(m[2])?.[1] ?? null;
  }
  return out;
}

describe("Shiva's run planned again (yShivaFamily.fixture.ts): the meal lines' notes", () => {
  it("lunch says less rice, dinner two phulkas and no rice (Thursday's a light dinner too), each in a few words, no school note on lunch", async () => {
    const k = await boot({ model, now: () => Y_TODAY });
    loadYShivaFamily(k.kit.db, k.kit.emitChange, k.kit.sqlite);
    const r = await k.op("make_plan", { from: Y_FROM, days: 7, household: Y_HOUSEHOLD });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const notes = notesByMeal(r.message);
    const week = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    // Sunday's lunch is eaten out, Saturday's dinner ordered in; on Thursday appa fasts till evening.
    // "less rice" is about the rice (the read ties it to it): said on a lunch with rice on the plate, never on one without.
    for (const d of week.filter((x) => !["Sunday", "Thursday"].includes(x))) {
      const line = r.message.split(`*${d}*`)[1].split("\n").find((l: string) => l.startsWith("Lunch: "))!;
      if (/\brice\b/i.test(line.replace(/\(.*\)$/, ""))) expect(line, d).toContain("Appa: less rice");
      else expect(line, d).not.toContain("less rice");
    }
    expect(week.filter((d) => notes[`${d} Lunch`]?.includes("Appa: less rice")).length).toBeGreaterThan(0);
    // "two phulkas" counts an item: said only on a dinner with phulka (or another roti like it) on the plate (setup-order spec
    // D1), never on Monday's curd rice or Thursday's upma.
    const dinners = week.map((d) => notes[`${d} Dinner`]);
    expect(dinners.filter((x) => x?.includes("two phulkas")).length).toBeGreaterThan(0);
    for (const d of week.filter((x) => x !== "Saturday")) {
      const line = r.message.split(`*${d}*`)[1].split("\n").find((l: string) => l.startsWith("Dinner: "))!;
      expect(line, d).toContain("no rice)");
      if (/Chapati|Phulka|Roti/.test(line)) expect(line, d).toContain("(Appa: two phulkas, ");
      else expect(line, d).not.toContain("phulkas");
    }
    expect(notes["Thursday Dinner"]).toContain("light dinner");
    expect(dinners[6]).toBeNull();
    expect(r.message).not.toMatch(/he needs|at night|nut-free/);
  });
});
