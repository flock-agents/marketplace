// A meal line's note (notes.ts mealAside): each person's needs at that meal in a few words, from the rules that hold there.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { mealAside } from "./notes";
import type { ModelRequest, ModelResult } from "./model";
import type { Rule } from "./slotStore";
import { loadYShivaFamily, Y_FROM, Y_HOUSEHOLD, Y_TODAY } from "./yShivaFamily.fixture";

const rule = (o: Partial<Rule>) => ({ id: o.quote, hard: false, what: "note", who: null, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null,
  fasting_food: null, quote: "", targets: null, gives: null, ...o }) as Rule;
const named = (who: string) => who.charAt(0).toUpperCase() + who.slice(1);

// The rules Shiva's round 4 run (y-shiva-family, 27 Nov) saved for appa's lunch and dinner, as saved:
//   note appa [Lunch, Dinner] "lunch and dinner he needs less rice"
//   avoid (hard) appa [Dinner] items [rice] "no rice"
//   note appa [Dinner] "appa at night just two phulkas"
//   note appa [Dinner] days [Thu] "then just a light dinner"
// Its plan said "Dinner: Chapati, Palak dal (Appa: lunch and dinner he needs less rice, no rice, appa at night just two phulkas)".
const LESS_RICE = rule({ who: "appa", slots: ["Lunch", "Dinner"], quote: "lunch and dinner he needs less rice" });
const NO_RICE = rule({ hard: true, what: "avoid", who: "appa", slots: ["Dinner"], items: ["rice"], targets: [{ type: "kind", kind: "Rice" }], quote: "no rice" });
const PHULKAS = rule({ who: "appa", slots: ["Dinner"], quote: "appa at night just two phulkas" });
const LIGHT = rule({ who: "appa", slots: ["Dinner"], days: ["Thu"], quote: "then just a light dinner" });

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

  it("an amount with its food or need, a short note as it is, and a sentence with neither left out", () => {
    expect(mealAside([rule({ who: "Kabir", slots: ["Lunch"], quote: "Kabir: not too spicy, 2 rotis and extra ghee" })], named)).toBe("Kabir: not too spicy, 2 rotis, extra ghee");
    expect(mealAside([rule({ who: "Kabir", slots: ["Lunch"], quote: "soft food" })], named)).toBe("Kabir: soft food");
    expect(mealAside([rule({ who: "Kabir", slots: ["Lunch"], quote: "the school is nut-free so we have to be careful about that" })], named)).toBeNull();
  });

  it("one note per person, each need once, people apart", () => {
    expect(mealAside([PHULKAS, rule({ who: "appa", slots: ["Dinner"], quote: "two phulkas" }), rule({ who: "Kabir", slots: ["Dinner"], quote: "less spicy" })], named))
      .toBe("Appa: two phulkas; Kabir: less spicy");
  });
});

async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("carefully")) return ok({ dishes: user.dishes.map((d: string) => ({ dish: d, has: [] })) });
  if (p.includes("contain")) return ok({});
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}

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
    expect(week.map((d) => notes[`${d} Lunch`])).toEqual([null, "Appa: less rice", "Appa: less rice", "Appa: less rice", null, "Appa: less rice", "Appa: less rice"]);
    expect(week.map((d) => notes[`${d} Dinner`])).toEqual(["Appa: two phulkas, no rice", "Appa: two phulkas, no rice", "Appa: two phulkas, no rice",
      "Appa: two phulkas, no rice", "Appa: two phulkas, light dinner, no rice", "Appa: two phulkas, no rice", null]);
    expect(r.message).not.toMatch(/he needs|at night|nut-free/);
  });
});
