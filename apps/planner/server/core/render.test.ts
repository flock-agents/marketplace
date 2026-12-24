// How a meal reads to the family: its dishes, and what is made especially for someone. Plates are internal: never listed, never
// "X's plate", never "(not for X and Y)"; a packed copy the same as the meal is not repeated.
import { describe, expect, it } from "bun:test";
import { addedShown, daysText, linkLast, MAX_CHAT_DAYS, mealFacts, mealText, messageText, nutritionLines, ownerName, planDaysText, REST_ON_WEEK_PAGE } from "./render";
import type { DishNumbers } from "./nutrition";
import { factsSay } from "./routes";
import type { Household, PlannedMeal, TreeNode } from "./types";

const node = (id: string, name: string): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
const TREE = [node("yogesh", "Yogesh"), node("kritika", "Kritika"), node("evani", "Evani"), node("appa", "Appa")];
const meal = (dishes: string[], plates: PlannedMeal["plates"], m = "Dinner"): PlannedMeal => ({ date: "2026-12-03", meal: m, status: "cook", dishes, plates });

describe("a meal as the family reads it", () => {
  it("dishes everyone eats show plainly; a dish made for some shows as made for them", () => {
    const m = meal(["Phulka", "Lauki sabzi", "Missi roti"], [
      { who: "yogesh", dishes: ["Phulka", "Lauki sabzi"] }, { who: "kritika", dishes: ["Phulka", "Lauki sabzi"] }, { who: "evani", dishes: ["Missi roti", "Lauki sabzi"] }]);
    expect(mealText(m, TREE)).toBe("Dinner: Phulka, Lauki sabzi, Missi roti for Evani");
  });

  it("everyone's same plate reads as the dishes alone; no plate, no 'not for' list", () => {
    const m = meal(["Phulka", "Dal fry"], TREE.map((n) => ({ who: n.id, dishes: ["Phulka", "Dal fry"] })));
    const text = mealText(m, TREE);
    expect(text).toBe("Dinner: Phulka, Dal fry");
    expect(text).not.toMatch(/plate|not for/i);
  });

  it("boxes never show: packed copies of the meal read as the meal; a packed plate that differs is only a dish for that person", () => {
    const lunch = ["Chapati", "Bhindi sabzi"];
    const same = meal(lunch, [{ who: "appa", dishes: lunch }, { who: "yogesh", dishes: lunch, packed: true }, { who: "kritika", dishes: lunch, packed: true }], "Lunch");
    expect(mealText(same, TREE)).toBe("Lunch: Chapati, Bhindi sabzi");
    const m = meal([...lunch, "Curd rice"], [{ who: "appa", dishes: lunch }, { who: "yogesh", dishes: lunch, packed: true }, { who: "evani", dishes: ["Curd rice"], packed: true }], "Lunch");
    const text = mealText(m, TREE);
    expect(text).toBe("Lunch: Chapati, Bhindi sabzi, Curd rice for Evani");
    expect(text).not.toMatch(/box|tiffin|pack/i);
  });


  it("a kitchen note on a plate that differs says whom it is for", () => {
    const all = ["Steamed rice", "Phulka", "Toor dal tadka"];
    const m = meal(all, [{ who: "yogesh", dishes: all }, { who: "kritika", dishes: all }, { who: "appa", dishes: ["Phulka", "Toor dal tadka"], note: "two phulkas, no rice" }]);
    expect(mealText(m, TREE)).toBe("Dinner: Steamed rice, Phulka, Toor dal tadka. two phulkas, no rice for Appa");
    const ended = meal(all, [{ who: "yogesh", dishes: all }, { who: "kritika", dishes: all }, { who: "appa", dishes: ["Phulka", "Toor dal tadka"], note: "Two phulkas, no rice." }]);
    expect(mealText(ended, TREE)).toBe("Dinner: Steamed rice, Phulka, Toor dal tadka. Two phulkas, no rice for Appa");
  });
});

describe("notes", () => {
  it("a note on a plate with a dish of its own never shows in the chat (the dish says it); a meal note never shows", () => {
    const m: PlannedMeal = { ...meal(["Phulka", "Toor dal tadka", "Plain khichdi"], [{ who: "yogesh", dishes: ["Phulka", "Toor dal tadka"] },
      { who: "kritika", dishes: ["Phulka", "Toor dal tadka"] }, { who: "evani", dishes: ["Plain khichdi"], note: "soft, less salt today" }]), note: "soak the dal the night before" };
    const text = mealText(m, TREE);
    expect(text).toBe("Dinner: Phulka, Toor dal tadka, Plain khichdi for Evani");
    expect(text).not.toContain("soak");
  });

  it("a note restating a person's own dish is not shown twice (the live run's eggs and parathas)", () => {
    const shared = ["Steamed rice", "Toor dal tadka"];
    const m = meal([...shared, "Boiled eggs", "Plain paratha"], [{ who: "kritika", dishes: shared },
      { who: "yogesh", dishes: [...shared, "Boiled eggs"], note: "Four boiled eggs" }, { who: "appa", dishes: ["Plain paratha", "Toor dal tadka"], note: "Two parathas" }], "Lunch");
    expect(mealText(m, TREE)).toBe("Lunch: Steamed rice, Toor dal tadka, Boiled eggs for Yogesh, Plain paratha for Appa");
  });

  it("a note still shows for a plate that only leaves out a shared dish, beside another person's own dish", () => {
    const all = ["Steamed rice", "Phulka", "Toor dal tadka"];
    const m = meal([...all, "Curd rice"], [{ who: "yogesh", dishes: all }, { who: "kritika", dishes: all },
      { who: "evani", dishes: [...all, "Curd rice"], note: "a small bowl of curd rice" }, { who: "appa", dishes: ["Phulka", "Toor dal tadka"], note: "no rice" }]);
    expect(mealText(m, TREE)).toBe("Dinner: Steamed rice, Phulka, Toor dal tadka, Curd rice for Evani. no rice for Appa");
  });

  it("standing needs written as notes on plates like everyone's never show (the owner run's 'less oil' on every meal)", () => {
    const d = ["Phulka", "Beans sabzi"];
    const m = meal(d, [{ who: "yogesh", dishes: d, note: "less oil" }, { who: "kritika", dishes: d, note: "less oil" }, { who: "evani", dishes: d, note: "extra ghee on her phulka" }], "Lunch");
    expect(mealText(m, TREE)).toBe("Lunch: Phulka, Beans sabzi");
  });
});

describe("the message and the Week page", () => {
  it("list the same dishes in the same order, a dish for someone said the same way", async () => {
    const { boot } = await import("../testkit");
    const k = await boot({ now: () => new Date("2026-12-01T10:00:00") });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree: [...s.household.tree, ...TREE] } }, "test");
    const m = meal(["Phulka", "Missi roti", "Moong dal"], [{ who: "yogesh", dishes: ["Phulka", "Moong dal"] }, { who: "kritika", dishes: ["Phulka", "Moong dal"] },
      { who: "evani", dishes: ["Missi roti", "Moong dal"], packed: true }]);
    k.planner.week.plans.save([m], "app");
    const week = (await k.owner("GET", "/api/weeks/2026-11-30")).body;
    const view = week.days.find((d: { date: string }) => d.date === "2026-12-03").meals[0];
    const page = view.dishes.map((d: { name: string; for_people: string[] | null }) => (d.for_people ? `${d.name} for ${d.for_people.join(" and ")}` : d.name));
    expect(`Dinner: ${page.join(", ")}`).toBe(mealText(m, TREE));
    expect(view.notes).toEqual([]);
  });
});

// Live run 10 Dec: the first plan's Thursday repeated Augustu's lunch box on the family's Lunch line and named Manish "self".
describe("a plan's days as the chat reads them (owner, 10 Dec)", () => {
  const D = "2026-12-10";
  const tree = [node("father", "Dad"), node("son", "Augustu"), node("wife", "Lata"), node("self", "self")];
  const routine = { meals: [{ name: "Dinner" }, { name: "Breakfast" }, { name: "Lunch" },
    { name: "Augustu's breakfast box", for: ["son"] }, { name: "Augustu's lunch box", for: ["son"] }], where: [], cooks: [], words: [] };
  const box = ["2 paratha rolls with beans sabzi and cheese", "Banana"];
  const plan: PlannedMeal[] = [
    { date: D, meal: "Augustu's lunch box", status: "cook", dishes: box, plates: [{ who: "son", dishes: box }] },
    { date: D, meal: "Dinner", status: "cook", dishes: ["Phulka", "Bhindi sabzi"], plates: [] },
    { date: D, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Sambar", ...box, "Four boiled eggs", "Cucumber and carrot salad"], plates: [
      { who: "father", dishes: ["Steamed rice", "Sambar"] }, { who: "wife", dishes: ["Steamed rice", "Sambar"] },
      { who: "son", dishes: box }, { who: "self", dishes: ["Steamed rice", "Sambar", "Four boiled eggs", "Cucumber and carrot salad"] }] },
    { date: D, meal: "Augustu's breakfast box", status: "cook", dishes: ["Pancakes"], plates: [{ who: "son", dishes: ["Pancakes"] }] },
    { date: D, meal: "Breakfast", status: "cook", dishes: ["Idli"], plates: [] },
  ];
  const chat = [{ who: "Manish", text: "my dad eats the lunch at home" }, { who: "Assistant", text: "Who cooks?" }];

  // Owner, 10 Dec (second round): each box right after the main meal its name says; every meal line a bullet.
  it("each box right after the main meal its name says, every meal line a bullet; a box's dishes only on the box's line; the owner by their name", () => {
    expect(planDaysText(plan, { tree, routine } as never, chat)).toBe([
      "*Thursday*",
      "• Breakfast: Idli",
      "• Augustu's breakfast box: Pancakes",
      "• Lunch: Steamed rice, Sambar, Four boiled eggs for Manish, Cucumber and carrot salad for Manish",
      "• Augustu's lunch box: 2 paratha rolls with beans sabzi and cheese, Banana",
      "• Dinner: Phulka, Bhindi sabzi",
    ].join("\n"));
  });

  it("matches the meal word, never a person's name; a box naming no main meal goes where its name or time puts it, else with breakfast; days by date", () => {
    const named = [node("lunchy", "Lunchy")];
    const slots = { meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }, { name: "Evening snack", time: "17:00" },
      { name: "Lunchy's tiffin", for: ["lunchy"] }, { name: "School Dinner box" }], where: [], cooks: [], words: [] };
    const at = (date: string, m: string): PlannedMeal => ({ date, meal: m, status: "cook", dishes: [m.toUpperCase()], plates: [] });
    const D2 = "2026-12-11";
    const text = planDaysText([at(D2, "Lunch"), at(D, "Lunchy's tiffin"), at(D, "School Dinner box"), at(D, "Dinner"), at(D, "Evening snack"), at(D, "Lunch"), at(D, "Breakfast")],
      { tree: named, routine: slots } as never, []);
    expect(text).toBe([
      "*Thursday*",
      "• Breakfast: BREAKFAST",
      "• Lunchy's tiffin: LUNCHY'S TIFFIN",
      "• Lunch: LUNCH",
      "• Evening snack: EVENING SNACK",
      "• Dinner: DINNER",
      "• School Dinner box: SCHOOL DINNER BOX",
      "",
      "*Friday*",
      "• Lunch: LUNCH",
    ].join("\n"));
  });

  it("a dish for someone that is not in their box stays on the family meal's line", () => {
    const lunch = { ...plan[2]!, dishes: [...plan[2]!.dishes, "Curd"], plates: plan[2]!.plates.map((p) => (p.who === "son" ? { ...p, dishes: [...p.dishes, "Curd"] } : p)) };
    expect(planDaysText([lunch, plan[0]!], { tree, routine } as never, chat)).toContain("• Lunch: Steamed rice, Sambar, Four boiled eggs for Manish, Cucumber and carrot salad for Manish, Curd for Augustu\n");
  });

  it("the owner's name: their node's own name, else the speaker relayed as the owner, else the one speaker with no relation, else the quotes", () => {
    expect(ownerName([node("self", "Manish")])).toBe("Manish");
    expect(ownerName([node("self", "Me")], [{ who: "Lata", relation: "wife" }, { who: "Manish", relation: "self" }])).toBe("Manish");
    expect(ownerName([node("wife", "Lata")], [{ who: "Lata", relation: "wife" }, { who: "Manish" }])).toBe("Manish");
    // Two speakers with no relation: not clear from the chat; the quotes are by one person.
    const quoted = [{ ...node("son", "Augustu"), said: [{ quote: "Augustu doesn't like", by: "Manish" }] }];
    expect(ownerName(quoted, [{ who: "Manish" }, { who: "Ravi" }])).toBe("Manish");
    expect(ownerName([node("son", "Augustu")], [])).toBeNull();
  });

  it("with no name known, a plate of \"self\" still reads as it did", () => {
    expect(planDaysText([plan[2]!], { tree, routine } as never, [])).toContain("Four boiled eggs for self");
  });
});

// Owner, 10 Dec: a chat message lists at most 5 days; the rest are on the Week page.
describe("at most five days in a message", () => {
  const day = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Moong dal"], plates: [], cook: null, note: null } as unknown as PlannedMeal);
  const week = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"].map(day);
  it("shows the first five days, says the rest are on the Week page and links it", () => {
    const t = messageText({ title: "Thursday to Wednesday is planned.", meals: week, tree: [], link: null, weekLink: "http://x/w/1" });
    expect(MAX_CHAT_DAYS).toBe(5);
    expect(t).toContain("*Monday*");
    expect(t).not.toContain("*Tuesday*");
    expect(t).not.toContain("*Wednesday*");
    expect(t).toContain(REST_ON_WEEK_PAGE);
    expect(t).toEndWith("[Week page](http://x/w/1)");
  });
  it("five days or fewer: all shown, no rest line, no link unless given", () => {
    const t = messageText({ title: "t", meals: week.slice(0, 5), tree: [], link: null, weekLink: "http://x/w/1" });
    expect(t).toContain("*Monday*");
    expect(t).not.toContain(REST_ON_WEEK_PAGE);
    expect(t).not.toContain("Week page](");
  });
});

describe("linkLast", () => {
  it("moves the Week page link under lines added after the plan, and leaves a message without one alone", () => {
    expect(linkLast("PLAN\n\n[Week page](/w)\n\nSaved: no egg for Asha.")).toBe("PLAN\n\nSaved: no egg for Asha.\n\n[Week page](/w)");
    expect(linkLast("PLAN\n\n[Week page](/w)")).toBe("PLAN\n\n[Week page](/w)");
    expect(linkLast("Saved: no egg.")).toBe("Saved: no egg.");
  });
});

describe("nutrition lines in the plan message", () => {
  const per = (kcal: number, protein_g: number, carbs_g: number, fat_g: number, fibre_g: number) => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });
  const book: Record<string, DishNumbers> = {
    phulka: { unit: "piece", per: per(70, 2.5, 15, 0.4, 2), from: "model" },
    dal: { unit: "katori", per: per(150, 9, 22, 3, 4), from: "model" },
  };
  const numbersOf = (d: string) => book[d.toLowerCase()] ?? null;
  // Tracking is the family's switch (owner, 16 Dec): `nutrition` goes on the household node. Yogesh has no portions: nothing known, no line.
  const house = ({ nutrition, ...appa }: Partial<TreeNode> = {}): Household => ({ tree: [{ ...node("household", "Household"), kind: "household", ...(nutrition ? { nutrition } : {}) }, node("yogesh", "Yogesh"), { ...node("appa", "Appa"), ...appa }],
    routine: { meals: [], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] } });
  const dinner = (dishes: string[]): PlannedMeal => ({ date: "2026-12-03", meal: "Dinner", status: "cook", dishes, plates: [{ who: "household", dishes }] });
  const tracked = { nutrition: { on: true }, portions: [{ dish: "Phulka", count: 2, by: "family" as const }, { dish: "Dal", count: 1, by: "model" as const }] };
  const lines = (h: Household, plan: PlannedMeal[]) => nutritionLines(h, h.tree, numbersOf, () => plan);

  it("daysText adds a line per person with anything known, after the day's meals, fat left to the page, targets beside their nutrient", () => {
    const plan = [dinner(["Phulka", "Dal"])];
    const h = house({ ...tracked, targets: [{ id: "t1", nutrient: "protein_g", min: 60, level: "firm", said: { by: "x", quote: "q" } as never }, { id: "t2", nutrient: "carbs_g", max: 150, level: "guidance", said: { by: "x", quote: "q" } as never },
      { id: "t3", nutrient: "kcal", min: 1800, max: 2000, level: "guidance", said: { by: "x", quote: "q" } as never }] });
    const text = daysText(plan, h.tree, undefined, lines(h, plan));
    expect(text).toBe(`*Thursday*\n• Dinner: Phulka, Dal\nAppa's day: 290 kcal (aim 1800–2000 kcal) · 14 g protein (aim ≥60 g protein) · 52 g carbs (aim ≤150 g carbs) · 8 g fibre`);
    expect(text).not.toMatch(/fat|✓|✗|over|under|missed/i);
  });

  it("a partial day says so and sums what is known; a day with nothing known shows no line", () => {
    const h = house(tracked);
    const some = [dinner(["Phulka", "Mystery stew"])];
    expect(daysText(some, h.tree, undefined, lines(h, some))).toContain("Appa's day (partial): 140 kcal · 5 g protein · 30 g carbs · 4 g fibre");
    const none = [dinner(["Mystery stew"])];
    expect(daysText(none, h.tree, undefined, lines(h, none))).toBe("*Thursday*\n• Dinner: Mystery stew");
  });

  // Live run 10: the view left out the dishes the family added to a meal while the day's line counted them. Each is listed with its
  // meal, for whom, marked added, exactly where the numbers count it (a tracked person at a cooked meal they have a plate at).
  it("a dish the family added to a meal is on that meal's line, for whom, marked added, as the day's numbers count it", () => {
    const curd = (date: string, meal: string) => ({ id: `a-${date}-${meal}`, dish: "Curd", date, meal, count: 1, unit: "katori" as const, per: per(90, 5, 7, 4, 0), by: "Appa", at: "2026-12-02T10:00:00Z" });
    const h = house({ ...tracked, added: [curd("2026-12-03", "Dinner"), curd("2026-12-03", "Lunch"), curd("2026-12-04", "Dinner")] });
    const plan = [dinner(["Phulka", "Dal"])];
    const text = messageText({ title: "t", meals: plan, tree: h.tree, nutrition: lines(h, plan), added: addedShown(h) });
    // Only Thursday's dinner (no lunch is planned; Friday is not shown); the day's line counts it (290 + 90 kcal).
    expect(text).toContain("• Dinner: Phulka, Dal, Curd for Appa (added)\nAppa's day: 380 kcal");
    expect(text.match(/Curd/g)).toHaveLength(1);
    // Eaten out: no plate, not listed, not counted.
    const out: PlannedMeal[] = [{ ...plan[0]!, status: "eat_out", dishes: [], plates: [] }];
    expect(daysText(out, h.tree, undefined, undefined, addedShown(h))).toBe("*Thursday*\n• Dinner: not planned (eating out)");
    // Tracking off: added dishes are not counted, nor listed.
    const off = house({ ...tracked, nutrition: undefined, added: [curd("2026-12-03", "Dinner")] });
    expect(daysText(plan, off.tree, undefined, undefined, addedShown(off))).toBe("*Thursday*\n• Dinner: Phulka, Dal");
  });

  it("daysText unchanged when tracking is off", () => {
    const plan = [dinner(["Phulka", "Dal"])];
    const h = house();
    expect(daysText(plan, h.tree, undefined, lines(h, plan))).toBe(daysText(plan, h.tree));
    expect(messageText({ title: "t", meals: plan, tree: h.tree, nutrition: lines(h, plan) })).toBe(messageText({ title: "t", meals: plan, tree: h.tree }));
  });
});

// Fix round 5 (live 15 t11): "what's for dinner" called a dish on two of three plates one person's and left the boy out. A meal's
// facts list every person's plate when the plates differ, a dish on more than one plate marked shared; facts_say answers for
// everyone eating unless they asked about one person.
describe("mealFacts plates", () => {
  const person = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true } }) as unknown as TreeNode;
  const tree = [person("viru", "Viru"), person("ekta", "Ekta"), person("anay", "Anay")];
  const slots = [{ name: "Dinner" }] as never;
  it("each person's plate, shared dishes marked, when the plates differ", () => {
    const m: PlannedMeal = { date: "2026-12-20", meal: "Dinner", status: "cook", dishes: ["Tomato soup", "Paneer pulao", "Cucumber salad"],
      plates: [{ who: "viru", dishes: ["Tomato soup"] }, { who: "ekta", dishes: ["Paneer pulao", "Cucumber salad"] }, { who: "anay", dishes: ["Paneer pulao"] }] };
    expect(mealFacts([m], tree, slots)[0]!.plates).toEqual(["Viru: Tomato soup", "Ekta: Paneer pulao (shared), Cucumber salad", "Anay: Paneer pulao (shared)"]);
  });
  it("no plates when every plate is alike", () => {
    const m: PlannedMeal = { date: "2026-12-20", meal: "Dinner", status: "cook", dishes: ["Rice", "Dal"],
      plates: [{ who: "viru", dishes: ["Rice", "Dal"] }, { who: "ekta", dishes: ["Rice", "Dal"] }] };
    expect(mealFacts([m], tree, slots)[0]!.plates).toBeUndefined();
  });
  it("facts_say answers for everyone eating, and never repeats a shortfall said before", () => {
    expect(factsSay()).toContain("answer for everyone eating it unless they asked about one person");
    expect(factsSay()).toContain("was said before and is not in `still_short` now is never said again");
  });
});
