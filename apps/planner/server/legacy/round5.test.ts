// Round 5 (Shiva on exp2, 30 Nov; /tmp/loop-findings.md Z1-Z4): his words as the run's Butler passed them on, a fake model
// answering the one read as the run's saved rows show it did (or as the prompt now asks), and what code enforces of it.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { markConfirmed } from "./setupRanges";
import { listRules, listSlotDays } from "./slotStore";
import { INSTEAD, packedOn, platesOf } from "./plates";
import { catalogItem } from "./kinds";
import { readSystem } from "./readPrompt";
import { fillFood } from "./score/context";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 30, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", group: "elder", age: 63 }], "household.speaker": "Shiva" };
const BREAKFAST = "breakfast is usually idli, dosa, poha, upma, that kind of thing, sometimes sandwich on weekdays. weekends we do parathas.";
const APPA = "appa has ragi dosa or oats most days.";
const LUNCH = "for the lunch boxes, ankita and i carry rice with sambar and some sabji, sometimes rajma chawal.";
const TIFFIN = "agastya's school tiffin is similar but less spicy, we keep it mild for him. and curd on the side.";
const DINNER = "dinner is pretty straightforward, we do chapati with dal or some kind of gravy, like palak dal, bhindi, aloo gobi, that sort of thing. we do chole once a week.";
const TIRED = "for agastya when he's tired we just give him curd rice, keeps it mild and easy on him.";
const NIGHT = "appa obviously different, he gets two phulkas and no rice at night because of the diabetes thing.";
const SATURDAY = "saturday we order from swiggy so no cooking that night.";
const COOK = "lakshmi comes in the mornings at 7, she does breakfast and lunch, takes about an hour. then she comes back at 6 in the evening for dinner.";
const SCHOOL = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const part = (kind: string, more: Record<string, unknown> = {}) => ({ kind, words: kind.toLowerCase(), ...more });

/** The one read of his setup, as the run's rows show it (its slips kept where code now catches them: the "no rice at night"
 *  read for Saturday, the house's "no paneer" also per person, curd rice as a meal in place of his dinner, a box with no plate). */
const READ = {
  people: [{ op: "change", name: "Gowri Shankar", was: "appa", relationship: "father", quote: "appa" }],
  profiles: [{ who: "Agastya", spice: "mild", quote: "we keep it mild for him" }, { who: "Gowri Shankar", health: ["diabetic"], quote: "the diabetes thing" }],
  cooks: [{ op: "add", name: "Lakshmi", visits: [{ days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], at: "07:00", meals: ["Breakfast", "Lunch"] }, { days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], at: "18:00", meals: ["Dinner"] }],
    quote: "lakshmi comes in the mornings at 7, she does breakfast and lunch" }],
  meals: [{ op: "add", name: "Agastya's tiffin", kind: "custom", instead_of: "Lunch", usual_people: ["Agastya"], days: SCHOOL, quote: "agastya's school tiffin" },
    { op: "add", name: "Agastya's dinner", kind: "custom", instead_of: "Dinner", usual_people: ["Agastya"], quote: "for agastya when he's tired" },
    { op: "add", name: "Gowri Shankar's breakfast", kind: "addon", addon_of: "Breakfast", usual_people: ["Gowri Shankar"], quote: "appa has ragi dosa or oats most days" },
    { op: "change", name: "Dinner", skip_days: [{ day: "Sat", skip: "ordered_in" }], quote: "saturday we order from swiggy" }],
  plates: [...["Idli", "Dosa", "Poha", "Upma"].map((k) => ({ op: "add", meal: "Breakfast", parts: [part(k)], frequency: "usually", quote: "breakfast is usually idli, dosa, poha, upma" })),
    { op: "add", meal: "Breakfast", parts: [part("Sandwich")], frequency: "sometimes", days: SCHOOL, quote: "sometimes sandwich on weekdays" },
    { op: "add", meal: "Breakfast", parts: [part("Paratha")], frequency: "usually", days: ["Sat", "Sun"], quote: "weekends we do parathas" },
    { op: "add", meal: "Gowri Shankar's breakfast", parts: [part("Dosa", { dishes: ["Ragi dosa"] })], frequency: "usually", quote: "appa has ragi dosa or oats most days" },
    { op: "add", meal: "Gowri Shankar's breakfast", parts: [part("Porridge", { dishes: ["Oats porridge"] })], frequency: "usually", quote: "appa has ragi dosa or oats most days" },
    { op: "add", meal: "Lunch", parts: [part("Rice"), part("Rice curry", { sub: "Sambar" }), part("Sabzi")], frequency: "usually", quote: "rice with sambar and some sabji" },
    { op: "add", meal: "Lunch", parts: [part("Rice"), part("Dal", { sub: "Rajma/Chole", dishes: ["Rajma"] })], frequency: "sometimes", quote: "sometimes rajma chawal" },
    ...["Dal", "Gravy", "Sabzi"].map((k) => ({ op: "add", meal: "Dinner", parts: [part("Roti"), part(k)], frequency: "usually", quote: "we do chapati with dal or some kind of gravy" })),
    { op: "add", meal: "Agastya's dinner", parts: [part("Flavoured rice", { dishes: ["Curd rice"] })], frequency: "sometimes", often: "when he's tired", quote: "when he's tired we just give him curd rice" },
    { op: "add", meal: "Agastya's dinner", parts: [part("Flavoured rice", { dishes: ["Curd rice"] }), part("Pickle")], frequency: "sometimes", often: "when he's tired", quote: "when he's tired we just give him curd rice" }],
  rules: [{ op: "add", hard: true, what: "avoid", who: "Gowri Shankar", items: ["rice"], meals: ["Dinner"], days: ["Sat"], quote: "no rice at night" },
    { op: "add", hard: false, what: "note", who: "Gowri Shankar", meals: ["Dinner"], items: ["phulka"], words: "two phulkas", quote: "he gets two phulkas" },
    { op: "add", hard: true, what: "avoid", items: ["paneer"], quote: "no paneer" }, { op: "add", hard: true, what: "avoid", who: "Shiva", items: ["paneer"], quote: "no paneer" },
    { op: "add", hard: true, what: "avoid", who: "Ankita", items: ["paneer"], quote: "no paneer" }],
};
const LINES = [BREAKFAST, APPA, LUNCH, TIFFIN, DINNER, TIRED, NIGHT, SATURDAY, COOK, "no paneer at home, appa"].join(" ");

function model(read: unknown) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: read the new lines") return ok(read);
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
async function setup() {
  const k = await boot({ model: model(READ), now: NOW, household: async () => HOUSEHOLD });
  await k.op("update", { chat: [{ id: "m1", who: "Shiva", text: LINES }] });
  return k;
}

describe("Z1: the cook said is saved", () => {
  it("Lakshmi, breakfast and lunch at 7, dinner at 6, Mon-Sat", async () => {
    const k = await setup();
    expect(k.rows("cooks").map((c) => c.name)).toEqual(["Lakshmi"]);
    expect(k.rows("house")[0].cook_name).toBe("Lakshmi");
    expect(JSON.parse(k.rows("house")[0].cook_arrival)).toEqual([{ at: "07:00", meals: ["Breakfast", "Lunch"] }, { at: "18:00", meals: ["Dinner"] }]);
  });
});

describe("Z3: the box and his occasional dinner, by structure", () => {
  it("the school tiffin \"similar to lunch\" with no plate of its own is lunch as made; curd rice \"when he's tired\" is beside his dinner, not in its place", async () => {
    const k = await setup();
    // 4.6: the box is his packed lunch plate (lunch as made: no plate of its own); curd rice his own dish of dinner.
    const rules = listRules(k.kit.db);
    expect(rules.find((r) => r.what === "packed")).toMatchObject({ who: "Agastya", slots: ["Lunch"], words: "Agastya's tiffin" });
    expect(rules.some((r) => r.what === "own" && r.words === "Agastya's tiffin")).toBe(false);
    const dinner = rules.find((r) => r.what === "own" && r.words === "Agastya's dinner")!;
    expect(dinner).toMatchObject({ who: "Agastya", slots: ["Dinner"] });
    expect(dinner.to).not.toBe(INSTEAD);
    expect(platesOf(dinner).length).toBeGreaterThan(0);
  });
  it("a planned week: the tiffin on every school day; curd rice on a day or two; his mild food never a very hot pickle", async () => {
    const k = await setup();
    const p = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(p.ok).toBe(true);
    const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    const rules = listRules(k.kit.db);
    const lunches = week.filter((d) => d.slot === "Lunch" && d.dishes.length);
    expect(lunches.filter((d) => packedOn(rules, d.date!, "Lunch").some((x) => x.who === "Agastya")).length).toBe(5);
    expect(week.filter((d) => d.slot === "Dinner" && d.dishes.some((x) => x.for_people.includes("Agastya"))).length).toBeLessThanOrEqual(2);
    expect(week.flatMap((d) => d.dishes.map((x) => x.dish))).not.toContain("Green chilli pickle");
    expect(catalogItem("Green chilli pickle")!.item.kids).toBe(false);
    expect(fillFood({ people: [{ name: "Ankita", age: 35, group: "adult" } as any], profiles: [{ who: "Ankita", spice: "mild" }] }).children).toEqual(["Ankita"]);
  });
});

describe("Z2: how often they have each breakfast holds across the week", () => {
  it("idli, dosa, poha and upma usually, sandwich sometimes on weekdays: at most two sandwiches, planned as 3 days then the rest; appa's own breakfast most days", async () => {
    expect(readSystem()).toContain("frequency (every plate has one)");
    const k = await setup();
    expect((await k.op("plan", { from: "2026-11-30", days: 3 })).ok).toBe(true);
    // The family confirms the first days (setupRanges.ts): the rest is planned then.
    markConfirmed(k.kit.db, "looks good");
    expect((await k.op("plan", { from: "2026-12-03", days: 4 })).ok).toBe(true);
    const breakfasts = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.slot === "Breakfast").map((d) => d.dishes.map((x) => x.dish).join(" "));
    expect(breakfasts.filter((b) => /sandwich/i.test(b)).length).toBeLessThanOrEqual(2);
    const his = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.slot === "Breakfast" && d.dishes.some((x) => x.for_people.includes("Gowri Shankar")));
    expect(his.length).toBeGreaterThanOrEqual(5);
  });
});

describe("Z4: one rule per meaning, scoped as said", () => {
  it("\"no rice at night\" is his every dinner (never only Saturday); \"no paneer\" is the house's once", async () => {
    const k = await setup();
    const own = listRules(k.kit.db).filter((r) => !r.source);
    const rice = own.find((r) => r.who === "Gowri Shankar" && r.what === "avoid")!;
    // Round 15 (audit): a rule's days are the read's field, never re-judged by a weekday word list; this fake read gave Sat.
    expect([rice.slots, rice.days]).toEqual([["Dinner"], ["Sat"]]);
    // Round 15 (audit): a person's own copy of a house rule stays theirs (lost before when the house rule changed).
    expect(own.filter((r) => (r.items ?? []).includes("paneer")).map((r) => r.who)).toContain(null);
    expect(own.filter((r) => r.what === "avoid" && !(r.items ?? []).length)).toEqual([]);
  });
});

