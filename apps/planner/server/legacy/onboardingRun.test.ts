// Live run 2 (2026-11-24, issue #29): a member's rich past-week answers ended in an empty library and a week of invented,
// repeated dishes. Root cause: the setup never got her replies (the agent called apply_setup with one line of its own), the
// dishes read rightly found none, the setup saved with a quiet note, and make_plan invented 4 dishes a meal for 7 days.
// Here: her exact answers reach the one read (apply_setup through it, planner 4.5); what it answers is saved as her dishes; a
// setup with none of her replies is refused; a meal the planner knows no dish for is asked about, never planned from nothing.
import { describe, it, expect } from "bun:test";
import { catalogItem, isBaseDish } from "./kinds";
import { boot } from "./testkit";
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

// What the one read answers for her (readPrompt.ts's change set; quotes copied from her lines).
const SCHOOL = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const plate = (meal: string, quote: string, ...parts: { kind: string; sub?: string; dishes?: string[]; words?: string }[]) => ({ op: "add", meal, quote, parts });
const dish = (name: string, meal: string, kind: string, quote: string, sub?: string) => ({ op: "add", name, meal, kind, ...(sub ? { sub } : {}), quote });
const READ = {
  profiles: [{ who: "house", diet: "veg_egg", quote: "mostly vegetarian with eggs" }],
  meals: [{ op: "change", name: "Dinner", skip_days: [{ day: "Sun", skip: "ordered_in" }], quote: "So dinner is ordered in" },
    { op: "add", name: "Agastya's tiffin", kind: "custom", after: "Breakfast", usual_people: ["Agastya"], days: SCHOOL, quote: "he takes paratha & the dry sabji" }],
  plates: [...["Idli", "Dosa", "Poha", "Upma"].map((k) => plate("Breakfast", "idli, dosa, poha, upma", { kind: k, dishes: [k] })),
    plate("Lunch", "Rice + dry sabji + sambar/rasam", { kind: "Rice" }, { kind: "Sabzi", words: "dry sabji" }, { kind: "Rice curry", sub: "Sambar", dishes: ["Sambar"] }),
    plate("Lunch", "Rice + dry sabji + sambar/rasam", { kind: "Rice" }, { kind: "Sabzi", words: "dry sabji" }, { kind: "Rice curry", sub: "Rasam", dishes: ["Rasam"] }),
    plate("Lunch", "Somtimes we make biryani or pulao", { kind: "Biryani", words: "biryani" }),
    plate("Dinner", "roti & some north indian sabji", { kind: "Roti", dishes: ["Roti"] }, { kind: "Sabzi", words: "some north indian sabji" }),
    plate("Agastya's tiffin", "paratha & the dry sabji that we make in the house made into a roll", { kind: "own", dishes: ["Paratha roll"] })],
  dishes: [dish("Rava idli", "Breakfast", "Idli", "rava idli"), dish("Pancakes", "Breakfast", "own", "I make pancakes or sandwiches"),
    dish("Kerala coconut sambar", "Lunch", "Rice curry", "kerala style coconut sambar", "Sambar"), dish("Vatha kozhambu", "Lunch", "Rice curry", "vatha kozhambu", "Kuzhambu/Pulusu"),
    dish("North Indian sabji", "Dinner", "own", "some north indian sabji"), dish("Egg curry", "Dinner", "Egg", "Egg curry on weekends")],
};

function fake(read: unknown = READ) {
  const asked: ModelRequest[] = [];
  const model = async (r: ModelRequest): Promise<ModelResult> => {
    asked.push(r);
    const json = r.purpose === "update: read the new lines" ? read
      : /contains/.test(r.purpose ?? "") ? (() => { const { dishes, tags } = JSON.parse(r.user); return Object.fromEntries(dishes.map((d: string) => [d, Object.fromEntries(tags.map((t: string) => [t, d === "Egg curry" && t === "egg"]))])); })()
      : { days: {} };
    return json && typeof json === "object" && "ok" in json ? json as ModelResult : { ok: true, json, model: "fake" };
  };
  return { model, asked, reads: () => asked.filter((r) => r.purpose === "update: read the new lines") };
}
const NOW = () => new Date(2026, 10, 29, 11, 0);

describe("live run 2, #29: her past week's dishes reach the setup and the plan", () => {
  it("every reader gets her replies word for word; her dishes are saved as her library, her category words on her meals' parts, with Sunday dinner ordered in", async () => {
    const f = fake();
    const k = await boot({ model: f.model, now: NOW });
    const r = await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    expect(r.ok).toBe(true);
    const user = JSON.parse(f.reads()[0].user);
    expect(user.household).toEqual(HOUSEHOLD);
    for (const a of Object.values(ANSWERS)) expect(user.new.join("\n")).toContain(a);
    const lib = k.rows("library").map((x) => `${x.name}@${x.slot}`);
    for (const n of ["Idli@Breakfast", "Rava idli@Breakfast", "Pancakes@Breakfast", "Paratha roll@Agastya's tiffin", "Vatha kozhambu@Lunch",
      "Kerala coconut sambar@Lunch", "Roti@Dinner", "North Indian sabji@Dinner"]) expect(lib).toContain(n);
    // A bare "dosa" is her Plain dosa (§5.1); "biryani" is a category word: on Lunch's parts in her words, never a library row (§5.3).
    expect(k.rows("library").find((x) => x.name === "Dosa" && x.slot === "Breakfast").catalog_item).toBe("Plain dosa");
    expect(lib).not.toContain("Biryani@Lunch");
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

  it("no dishes read: make_plan asks instead of planning from an empty library", async () => {
    const f = fake({ meals: READ.meals, profiles: READ.profiles });
    const k = await boot({ model: f.model, now: NOW });
    const s = await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    expect(s.ok).toBe(true);
    const p = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(p).toMatchObject({ ok: false, reason: "no_dishes" });
    expect(p.say).toContain("breakfast, Agastya's tiffin, lunch and dinner");
    expect(f.asked.filter((r) => /meal plan: the week/.test(r.purpose ?? ""))).toHaveLength(0);
    expect(k.rows("slot_days").filter((x) => x.date)).toHaveLength(0);
  });

  it("\"suggest some\": every meal is planned with new dishes where none of theirs is known, by code, with no budget", async () => {
    const f = fake({ meals: READ.meals, profiles: READ.profiles });
    const k = await boot({ model: f.model, now: NOW });
    await k.op("apply_setup", { household: HOUSEHOLD, transcript: TRANSCRIPT });
    const p = await k.op("make_plan", { week_start: "2026-11-30", suggest_new: true });
    // The week is filled by code (kinds model): no model call plans a meal; every meal cooked at home has new dishes.
    expect(f.asked.filter((r) => /meal plan: the week/.test(r.purpose ?? ""))).toHaveLength(0);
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
  /** The read of lunch and dinner: roti, dal and sabzi every day; rice with the dal and sabzi as often as said. */
  const readOf = (o: { breakfast: string | null; riceWords: string; rice: string[] }) => ({ plates: [
    ...(o.breakfast ? ["Poha", "Upma"].map((k) => ({ op: "add", meal: "Breakfast", parts: [{ kind: k, dishes: [k] }], quote: "poha or upma" })) : []),
    ...["Lunch", "Dinner"].flatMap((meal) => [{ op: "add", meal, parts: [{ kind: "Roti" }, { kind: "Dal" }, { kind: "Sabzi" }], frequency: "daily", often: "every day", quote: "Roti every day" },
      { op: "add", meal, parts: [{ kind: "Roti" }, { kind: "Rice" }, { kind: "Dal" }, { kind: "Sabzi" }], frequency: o.rice[0], often: o.riceWords, days: o.rice[1] ? [o.rice[1]] : [], quote: `rice ${o.riceWords}` }])] });
  const plan = async (o: { breakfast: string | null; riceWords: string; rice: string[] }) => {
    const transcript = [...(o.breakfast ? [Q("breakfast"), `A: ${o.breakfast}`] : []), Q("lunch"), `A: Lunch and dinner is roti, dal and sabzi. Roti every day, rice ${o.riceWords}.`];
    const f = fake(readOf(o));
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
  const rice = <T extends { dishes: { dish: string }[] }>(week: T[]) => week.filter((d) => d.dishes.some((x) => /\brice\b/i.test(x.dish)));

  it("\"rice once a week\" told on one plate with roti: rice on one lunch, roti every day, each lunch with its dal and sabzi", async () => {
    const { at } = await plan({ breakfast: "Breakfast is poha or upma.", riceWords: "once a week", rice: ["1/week", ""] });
    const lunch = at("Lunch");
    expect(lunch).toHaveLength(7);
    expect(rice(lunch)).toHaveLength(1);
    // Their roti every day (the catalog's everyday one: Phulka), with its dal and sabzi.
    for (const d of lunch) { expect(d.dishes.some((x) => isBaseDish(x.dish) && !/rice/i.test(x.dish))).toBe(true); expect(d.dishes.length).toBeGreaterThanOrEqual(3); }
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
