// Live run 2 (2026-11-24, issue #29): a member's rich past-week answers ended in an empty library and a week of invented,
// repeated dishes. Root cause: the setup never got her replies (the agent called apply_setup with one line of its own), the
// dishes read rightly found none, the setup saved with a quiet note, and make_plan invented 4 dishes a meal for 7 days.
// Here: her exact answers as Flock's transcript reach every reader; what a model answers is saved as her dishes; a setup
// with none of her replies is refused; a meal the planner knows no dish for is asked about, never planned from nothing.
import { describe, it, expect } from "bun:test";
import { catalogItem } from "./kinds";
import { boot } from "./testkit";
import { DISHES_ASK } from "./setup";
import type { ModelRequest, ModelResult } from "./model";

// Her household as Flock holds it (household.* facts, sent in full) and her replies word for word. The Q lines are the approved
// question texts (docs/2026-11-26-meal-questions-approved.md, placeholders filled): setup reads by content, never by id.
const HOUSEHOLD = {
  "household.people": [{ name: "Shiva", group: "adult", relation: "self" }, { name: "Ankita", group: "adult", relation: "wife" },
    { name: "Agastya", group: "child", relation: "kid", age: "6" }, { name: "Gowri Shankar", group: "elder", relation: "dad" }],
  "household.help": [{ role: "cook", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], times: ["twice a day"] }],
  "household.weekly": [{ person: "Ankita", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], lunch: null },
    { person: "Shiva", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], lunch: null },
    { person: "Agastya", where: "school", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], to: "15:00", lunch: null }],
  "household.speaker": "Ankita",
};
const ANSWERS = {
  cookTime: "yes, 1 hour she has",
  otherDays: "Sunday cook doesnt come. So dinner is ordered in. Sometimes, even lunch is ordered in",
  childSame: "breakfast is same as what we have - idli, dosa, poha, upma. Sometimes for his breakfast I make pancakes or sandwiches",
  familyBreakfast: "same as what I described - idli, poha, dosa, rava idli, upma, etc. Pancakes is just for agastya",
  familyLunch: "south indian based items. Rice + dry sabji + sambar/rasam/kerala style coconut sambar/vatha kozhambu. Somtimes we make biryani or pulao instead of full south indian.",
  familyDinner: "Same as what we eat - roti & some north indian sabji",
  childMeals: "he takes paratha & the dry sabji that we make in the house made into a roll, one fruit, 5 almonds",
  differently: "mostly vegetarian with eggs. Egg curry on weekends. Those days we make some dal or thogayal for appa.",
};
const TRANSCRIPT = [
  "Q: Is your cook short of time, so only a few dishes?", `A: ${ANSWERS.cookTime}`,
  "Q: On Sunday, when your cook doesn't come, who cooks, and is any meal eaten out or ordered in?", `A: ${ANSWERS.otherDays}`,
  "Q: For Agastya: the family's food, or something else at some meals? And a box for school?", `A: ${ANSWERS.childSame}`,
  "Q: What did the family have for breakfast over the past week? Tell me the dishes.", `A: ${ANSWERS.familyBreakfast}`,
  "Q: What did the family have for lunch over the past week? Tell me the dishes.", `A: ${ANSWERS.familyLunch}`,
  "Q: What did the family have for dinner over the past week? Tell me the dishes.", `A: ${ANSWERS.familyDinner}`,
  "Q: What's on the plate for Agastya at those meals, and what goes in the box?", `A: ${ANSWERS.childMeals}`,
  "Q: Does anyone eat differently: something they don't eat, an allergy, less spice or salt, a fasting day, or something extra on their plate?", `A: ${ANSWERS.differently}`,
];

// What a model answers for her (the shape the prompts ask for: rows [name, slot, quote]; quotes copied from her lines).
const HOME = { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" },
  { name: "Dinner", kind: "main", skip_days: [{ day: "Sun", skip: "ordered_in" }], quote: "So dinner is ordered in" },
  { name: "Agastya's tiffin", kind: "custom", after: "Breakfast", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], quote: "he takes paratha & the dry sabji" }] };
const RULES = { rules: [{ hard: true, what: "egg", quote: "mostly vegetarian with eggs" }] };
const row = (name: string, slot: string, quote: string) => [name, slot, quote];
const DISHES = {
  library: [row("Idli", "Breakfast", "idli, dosa, poha, upma"), row("Dosa", "Breakfast", "idli, dosa, poha, upma"), row("Poha", "Breakfast", "idli, dosa, poha, upma"),
    row("Upma", "Breakfast", "idli, dosa, poha, upma"), row("Rava idli", "Breakfast", "rava idli"), row("Pancakes", "Breakfast", "I make pancakes or sandwiches"),
    row("Sandwich", "Breakfast", "I make pancakes or sandwiches"), row("Paratha roll", "Agastya's tiffin", "paratha & the dry sabji that we make in the house made into a roll"),
    row("Rice", "Lunch", "Rice + dry sabji"), row("Dry sabji", "Lunch", "Rice + dry sabji"), row("Sambar", "Lunch", "sambar/rasam"), row("Rasam", "Lunch", "sambar/rasam"),
    row("Kerala coconut sambar", "Lunch", "kerala style coconut sambar"), row("Vatha kozhambu", "Lunch", "vatha kozhambu"), row("Biryani", "Lunch", "biryani or pulao"),
    row("Pulao", "Lunch", "biryani or pulao"), row("Roti", "Dinner", "roti & some north indian sabji"), row("North Indian sabji", "Dinner", "roti & some north indian sabji"),
    row("Egg curry", "Dinner", "Egg curry on weekends")],
};
const meal = (slot: string, quote: string, ...plate: { kind: string; sub?: string; dishes?: string[]; words?: string }[]) => ({ slot, quote, plate });
const MEALS = { meals: [
  ...["Idli", "Dosa", "Poha", "Upma"].map((k) => meal("Breakfast", "idli, dosa, poha, upma", { kind: k, dishes: [k] })),
  meal("Lunch", "Rice + dry sabji + sambar/rasam", { kind: "Rice" }, { kind: "Sabzi", words: "dry sabji" }, { kind: "Rice curry", sub: "Sambar", dishes: ["Sambar"] }),
  meal("Lunch", "Rice + dry sabji + sambar/rasam", { kind: "Rice" }, { kind: "Sabzi", words: "dry sabji" }, { kind: "Rice curry", sub: "Rasam", dishes: ["Rasam"] }),
  meal("Dinner", "roti & some north indian sabji", { kind: "Roti", dishes: ["Roti"] }, { kind: "Sabzi", words: "some north indian sabji" }),
  meal("Agastya's tiffin", "paratha & the dry sabji that we make in the house made into a roll", { kind: "Roll", dishes: ["Paratha roll"] })] };

type Part = "home" | "rules" | "dishes" | "often" | "meals" | "contains" | "lint" | "kinds" | "plan";
const partOf = (r: ModelRequest): Part => {
  const p = r.purpose ?? "";
  return /kinds/.test(p) ? "kinds" : /contains/.test(p) ? "contains" : /lint/.test(p) ? "lint" : /often/.test(p) ? "often" : /rules/.test(p) ? "rules" : /dishes/.test(p) ? "dishes"
    : /the meals/.test(p) ? "meals" : /setup/.test(p) ? "home" : "plan";
};
function fake(over: Partial<Record<Part, unknown>> = {}) {
  // The kinds read places every dish code could not as a kind of its own: a word no answer placed is asked, never saved (H4).
  const answers: Record<Part, unknown> = { home: HOME, rules: RULES, dishes: DISHES, meals: MEALS, often: { often: [] }, lint: { dishes: [] }, plan: { days: {} },
    kinds: (r: ModelRequest) => ({ dishes: JSON.parse(r.user).dishes.map((d: { name: string; meal: string }) => ({ name: d.name, meal: d.meal, own: true, named: "dish" })) }),
    contains: (r: ModelRequest) => { const { dishes, tags } = JSON.parse(r.user); return Object.fromEntries(dishes.map((d: string) => [d, Object.fromEntries(tags.map((t: string) => [t, d === "Egg curry" && t === "egg"]))])); },
    ...over };
  const asked: ModelRequest[] = [];
  const model = async (r: ModelRequest): Promise<ModelResult> => {
    asked.push(r);
    const a = answers[partOf(r)];
    const v = typeof a === "function" ? a(r) : a;
    return v && typeof v === "object" && "ok" in v ? v as ModelResult : { ok: true, json: v, model: "fake" };
  };
  return { model, asked, of: (p: Part) => asked.filter((r) => partOf(r) === p) };
}
const NOW = () => new Date(2026, 10, 29, 11, 0);

describe("live run 2, #29: her past week's dishes reach the setup and the plan", () => {
  it("every reader gets her replies word for word; her dishes are saved as her library, her category words on her meals' parts, with Sunday dinner ordered in", async () => {
    const f = fake();
    const k = await boot({ model: f.model, now: NOW });
    const r = await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    expect(r.ok).toBe(true);
    const d = f.of("dishes")[0];
    const user = JSON.parse(d.user);
    expect(user.household).toEqual(HOUSEHOLD);
    for (const a of Object.values(ANSWERS)) expect(user.transcript).toContain(a);
    expect(user.transcript).toMatch(/^A\d+: /m);
    expect(d.system).toContain("library");
    const lib = k.rows("library").map((x) => `${x.name}@${x.slot}`);
    for (const n of ["Idli@Breakfast", "Rava idli@Breakfast", "Pancakes@Breakfast", "Paratha roll@Agastya's tiffin", "Vatha kozhambu@Lunch",
      "Kerala coconut sambar@Lunch", "Roti@Dinner", "North Indian sabji@Dinner"]) expect(lib).toContain(n);
    // A bare "dosa" is her Plain dosa (§5.1); "biryani" is a category word: on Lunch's parts in her words, never a library row (§5.3).
    expect(lib).toContain("Plain dosa@Breakfast");
    expect(lib).not.toContain("Biryani@Lunch");
    expect(r.asks).not.toContain(DISHES_ASK);
    const fam = (await k.owner("GET", "/api/family")).body;
    expect(fam.slots.find((s: any) => s.name === "Dinner").skip_days).toEqual([{ day: "Sun", skip: "ordered_in" }]);
    expect(fam.slots.map((s: any) => s.name)).toContain("Agastya's tiffin");
    expect(fam.slots.find((s: any) => s.name === "Lunch").templates.flatMap((t: any) => t.parts)).toContainEqual({ kind: "Biryani", words: "biryani" });
  });

  it("the agent's own one-line summary (what the live run sent) is refused before any model call", async () => {
    const f = fake();
    const k = await boot({ model: f.model, now: NOW });
    const r = await k.op("apply_setup", { transcript: "Ankita is the only person eating at home.", household: { people: [{ name: "Ankita", group: "adult", relationship: "self" }] } });
    expect(r.ok).not.toBe(true);
    expect(JSON.stringify(r)).toContain("no family replies");
    expect(f.asked).toHaveLength(0);
  });

  it("dishes not read: the setup asks for them, and make_plan asks too instead of planning from an empty library", async () => {
    const f = fake({ dishes: { ok: false, code: "invalid_output", message: "no dishes in the answer" }, meals: { meals: [] } });
    const k = await boot({ model: f.model, now: NOW });
    const s = await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    expect(s.ok).toBe(true);
    expect(s.asks).toContain(DISHES_ASK);
    expect(s.said).toContain(DISHES_ASK);
    const p = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(p).toMatchObject({ ok: false, reason: "no_dishes" });
    expect(p.say).toContain("breakfast, Agastya's tiffin, lunch and dinner");
    expect(f.of("plan").filter((r) => /meal plan: the week/.test(r.purpose ?? ""))).toHaveLength(0);
    expect(k.rows("slot_days").filter((x) => x.date)).toHaveLength(0);
  });

  it("\"suggest some\": every meal is planned with new dishes where none of theirs is known, by code, with no budget", async () => {
    const f = fake({ dishes: { ok: false, code: "invalid_output", message: "no dishes in the answer" }, meals: { meals: [] } });
    const k = await boot({ model: f.model, now: NOW });
    await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    const p = await k.op("make_plan", { week_start: "2026-11-30", suggest_new: true });
    // The week is filled by code (kinds model): no model call plans a meal; every meal cooked at home has new dishes.
    expect(f.of("plan").filter((r) => /meal plan: the week/.test(r.purpose ?? ""))).toHaveLength(0);
    expect(p.ok).toBe(true);
    const days = k.rows("slot_days").filter((x) => x.date && !x.skip);
    expect(days.length).toBeGreaterThan(0);
    const dishes = k.rows("slot_dishes");
    for (const d of days) expect(dishes.filter((x) => x.slot_day_id === d.id).length).toBeGreaterThan(0);
    expect(dishes.filter((x) => x.new === 1).length).toBeGreaterThan(dishes.length / 2);
  });

});

// Staging (owner, 27 Nov): a breakfast left empty, and "roti every day, rice once a week" planned with rice every day. Her
// replies read by the fake model, through setup, to the planned week.
describe("staging, 27 Nov: a breakfast never empty; a staple only as often as said", () => {
  const PEOPLE = { "household.people": [{ name: "Meera", group: "adult", relation: "self" }, { name: "Ravi", group: "adult", relation: "husband" }], "household.speaker": "Meera" };
  const Q = (meal: string) => `Q: What did the family have for ${meal} over the past week? Tell me the dishes.`;
  const home3 = { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" }] };
  /** Lunch and dinner as told, rice said `riceWords` ("once a week"); the often read's row for rice: [words, frequency, days]. */
  const ld = (s: string, riceWords: string) => [row("Roti", s, "roti, dal and sabzi"), row("Dal", s, "roti, dal and sabzi"), row("Sabzi", s, "roti, dal and sabzi"), row("Rice", s, `rice ${riceWords}`)];
  const oftenOf = (riceWords: string, rice: string[]) => ({ often: [["Roti", "Lunch", "Roti every day", "every day", "daily", ""], ["Rice", "Lunch", `rice ${riceWords}`, riceWords, ...rice]] });
  /** The meals read for lunch and dinner: roti, dal and sabzi every day; rice with the dal and sabzi as often as said. */
  const mealsOf = (o: { breakfast: string | null; riceWords: string; rice: string[] }) => ({ meals: [
    // Roti every day: the rice plate has it too.
    ...(o.breakfast ? ["Poha", "Upma"].map((k) => ({ slot: "Breakfast", plate: [{ kind: k, dishes: [k] }], quote: "poha or upma" })) : []),
    ...["Lunch", "Dinner"].flatMap((slot) => [{ slot, plate: [{ kind: "Roti" }, { kind: "Dal" }, { kind: "Sabzi" }], frequency: "daily", often: "every day", quote: "Roti every day" },
      { slot, plate: [{ kind: "Roti" }, { kind: "Rice" }, { kind: "Dal" }, { kind: "Sabzi" }], frequency: o.rice[0], often: o.riceWords, days: o.rice[1] ? [o.rice[1]] : [], quote: `rice ${o.riceWords}` }])] });
  const plan = async (o: { breakfast: string | null; riceWords: string; rice: string[] }) => {
    const transcript = [...(o.breakfast ? [Q("breakfast"), `A: ${o.breakfast}`] : []), Q("lunch"), `A: Lunch and dinner is roti, dal and sabzi. Roti every day, rice ${o.riceWords}.`];
    const lib = [...(o.breakfast ? [row("Poha", "Breakfast", "poha or upma"), row("Upma", "Breakfast", "poha or upma")] : []), ...ld("Lunch", o.riceWords), ...ld("Dinner", o.riceWords)];
    const f = fake({ home: home3, rules: { rules: [] }, dishes: { library: lib }, meals: mealsOf(o), often: oftenOf(o.riceWords, o.rice) });
    const k = await boot({ model: f.model, now: NOW });
    const s = await k.op("apply_setup", { household: PEOPLE, transcript });
    expect(s.ok).toBe(true);
    const p = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(p.ok).toBe(true);
    const days = k.rows("slot_days").filter((x) => x.date && !x.skip);
    const dishes = k.rows("slot_dishes");
    const at = (slot: string) => days.filter((d) => d.slot === slot).sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ date: d.date, dishes: dishes.filter((x) => x.slot_day_id === d.id) }));
    return { p, at };
  };
  const rice = <T extends { dishes: { dish: string }[] }>(week: T[]) => week.filter((d) => d.dishes.some((x) => x.dish === "Rice"));

  it("\"rice once a week\" told on one plate with roti: rice on one lunch, roti every day, each lunch with its dal and sabzi", async () => {
    const { at } = await plan({ breakfast: "Breakfast is poha or upma.", riceWords: "once a week", rice: ["1/week", ""] });
    const lunch = at("Lunch");
    expect(lunch).toHaveLength(7);
    expect(rice(lunch)).toHaveLength(1);
    for (const d of lunch) { expect(d.dishes.map((x) => x.dish)).toContain("Roti"); expect(d.dishes.length).toBeGreaterThanOrEqual(3); }
  });

  it("\"rice twice a week\": rice on two lunches, never two days running", async () => {
    const { at } = await plan({ breakfast: "Breakfast is poha or upma.", riceWords: "twice a week", rice: ["2/week", ""] });
    const days = rice(at("Lunch")).map((d) => new Date(d.date).getTime() / 86_400_000);
    expect(days).toHaveLength(2);
    expect(days[1] - days[0]).toBeGreaterThan(1);
  });

  it("\"rice on Sundays\": rice only on Sunday's lunch", async () => {
    const { at } = await plan({ breakfast: "Breakfast is poha or upma.", riceWords: "on Sundays", rice: ["", "Sun"] });
    expect(rice(at("Lunch")).map((d) => d.date)).toEqual(["2026-12-06"]);
  });

  it("no breakfast dishes told: every breakfast has a real breakfast dish, new, and the plan asks about breakfast", async () => {
    const { p, at } = await plan({ breakfast: null, riceWords: "once a week", rice: ["1/week", ""] });
    const breakfast = at("Breakfast");
    expect(breakfast).toHaveLength(7);
    for (const d of breakfast) {
      expect(d.dishes.length).toBeGreaterThan(0);
      // A real dish, never a bare kind word ("Idli" is the catalog's plain idli).
      for (const x of d.dishes) { expect(x.new).toBe(1); expect(["Poha", "Upma", "Idli", "Paratha", "Breakfast"].includes(x.dish) && !catalogItem(x.dish), x.dish).toBe(false); }
    }
    expect(p.asked?.[0]).toContain("breakfast");
    // Said once, in the question: never the seven breakfasts listed as new as well.
    expect(p.message).toContain("so I've added some new ones");
    expect(p.message).not.toContain("New this week:");
  });
});
