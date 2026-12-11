// Prep habits (owner, 11 Dec): six kinds of work ahead, each with a default and a lead time fixed in code; the family's own
// habit per prep item (home or buy, newest answer wins) heard in the interview, in any chat, or in reply to the Sunday line;
// home prep said at 19:00 as many evenings ahead as it needs (sprouts two), bought prep on the cart only when it may be low
// within three days; the dish book's word on a dish (the plan step's tag kept the first time, the family's "none" over all).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { habitFor, nightsAhead, PREP_RULES, prepKindOf, prepMode, prepTonightLine, weekPrepLine, withHabit, type PrepHabit } from "./prep";
import { catalogPrep } from "./catalog";
import { bookPrep, prepHabits, prepOpenOf, resolvePrep, setFamilyPrep, setPrepHabit } from "./prepBook";
import { prepHabitAsk } from "./setup";
import type { PlannedMeal } from "./types";

const habit = (kind: PrepHabit["kind"], value: PrepHabit["value"], at: string, item?: string): PrepHabit => ({ kind, value, at, from: "chat", ...(item ? { item } : {}) });

describe("each kind's default and lead time, fixed in code", () => {
  it("the owner's table: soak, dough, marinate at home; batter and sprouts asked (home until answered); curd bought", () => {
    expect(PREP_RULES).toEqual({
      soak: { default: "home", nights: 1 }, dough: { default: "home", nights: 1 }, marinate: { default: "home", nights: 1 },
      batter: { default: "ask", nights: 1 }, sprout: { default: "ask", nights: 2 }, set_curd: { default: "buy", nights: 1 },
    });
    expect(prepMode([], "soak_overnight", "Rajma")).toBe("home");
    expect(prepMode([], "dough", "Bhatura")).toBe("home");
    expect(prepMode([], "marinate", "Chicken curry")).toBe("home");
    expect(prepMode([], "ferment_overnight", "Idli")).toBe("home");
    expect(prepMode([], "sprout", "Sprouts salad")).toBe("home");
    expect(prepMode([], "set_curd", "Cucumber raita")).toBe("buy");
    expect(nightsAhead([], "sprout", "Sprouts salad")).toBe(2);
    expect(nightsAhead([], "soak_overnight", "Rajma")).toBe(1);
    expect(nightsAhead([], "set_curd", "Curd")).toBe(0);
    expect(nightsAhead([habit("set_curd", "home", "2026-12-01")], "set_curd", "Curd")).toBe(1);
  });

  it("the stored words from before stay readable: ferment_overnight is batter, soak_overnight is soak", () => {
    expect(prepKindOf("ferment_overnight")).toBe("batter");
    expect(prepKindOf("soak_overnight")).toBe("soak");
    expect(prepKindOf("ferment")).toBe("batter");
    expect(prepKindOf("sprouts")).toBe("sprout");
    expect(prepKindOf("fry")).toBeNull();
  });

  it("the catalog: sprouts, bhatura dough, marinated meat curries, curd only where it is the dish; oats porridge and upma untagged", () => {
    expect(catalogPrep("Sprouts salad")).toBe("sprout");
    expect(catalogPrep("Moong usal")).toBe("sprout");
    expect(catalogPrep("Bhatura")).toBe("dough");
    expect(catalogPrep("Chicken curry")).toBe("marinate");
    expect(catalogPrep("Rogan josh")).toBe("marinate");
    expect(catalogPrep("Cucumber raita")).toBe("set_curd");
    expect(catalogPrep("Curd")).toBe("set_curd");
    expect(catalogPrep("Overnight oats")).toBe("soak_overnight");
    for (const d of ["Oats porridge", "Oats upma", "Oats chilla", "Ven pongal", "Rava idli", "Dahi vada", "Chicken stew"]) expect(catalogPrep(d), d).toBeNull();
  });
});

describe("the family's habit per prep item: newest wins", () => {
  it("the same kind answered again replaces the older answer; a narrower item holds for its dishes only", () => {
    let hs = withHabit([], habit("batter", "home", "2026-12-01T10:00:00Z"));
    hs = withHabit(hs, habit("batter", "buy", "2026-12-08T10:00:00Z"));
    expect(hs).toHaveLength(1);
    expect(prepMode(hs, "ferment_overnight", "Masala dosa")).toBe("buy");
    hs = withHabit(hs, habit("marinate", "buy", "2026-12-09T10:00:00Z", "chicken"));
    expect(prepMode(hs, "marinate", "Chicken curry")).toBe("buy");
    expect(prepMode(hs, "marinate", "Mutton curry")).toBe("home");
    expect(habitFor(hs, "marinate", "Chicken curry")?.item).toBe("chicken");
  });

  it("read from their words in the chat, kept with where it was heard; a later word wins", async () => {
    const model = fakeModel({ read: [
      { touches: [], answered: [], saved: [], prep_habits: [{ kind: "batter", item: null, value: "home", quote: "I grind the batter at home" }] },
      { touches: [], answered: [], saved: [], prep_habits: [{ kind: "batter", item: null, value: "buy", quote: "we buy batter from the shop now" }] },
    ] });
    const k = await boot({ model, now: () => new Date("2026-12-11T09:30:00Z") });
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    const first = await k.op("tell", { lines: [{ id: "a", text: "I grind the batter at home", who: "Asha" }] });
    expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "batter", value: "home", from: "chat" }]);
    expect(JSON.stringify(first)).toContain("Saved: you make batter at home.");
    await k.op("tell", { lines: [{ id: "b", text: "we buy batter from the shop now", who: "Asha" }] });
    expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "batter", value: "buy", from: "chat", quote: "we buy batter from the shop now" }]);
  });

  it("a reply to the Sunday prep line is heard there", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], prep_habits: [{ kind: "sprout", item: null, value: "buy", quote: "we buy sprouts now" }] }] });
    const k = await boot({ model, now: () => new Date("2026-12-13T09:30:00Z") });
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    await k.op("tell", { lines: [
      { id: "s", text: "Next week's plan...\nNight-before prep: Wed soak rajma · Thu soak moong for Saturday's sprouts", who: "Butler" },
      { id: "r", text: "we buy sprouts now", who: "Asha" }] });
    expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "sprout", value: "buy", from: "sunday" }]);
  });
});

describe("the interview asks only about batter and sprouts, in the cook's time's place", () => {
  it("names only what their dishes have", () => {
    expect(prepHabitAsk([{ kind: "batter", word: "dosa batter" }, { kind: "sprout", word: "sprouts" }]))
      .toBe("Some dishes need work the night before. Dosa batter and sprouts: do you make them at home or buy them ready?");
    expect(prepHabitAsk([{ kind: "sprout", word: "sprouts" }])).toBe("Some dishes need work the night before. Sprouts: do you make them at home or buy them ready?");
    expect(prepHabitAsk([{ kind: "soak", word: "rajma" }, { kind: "set_curd", word: "curd" }])).toBeNull();
    expect(prepHabitAsk([])).toBeNull();
  });

  it("open only when their dishes (said, in the dish book or planned) need batter or sprouts and the habit is not known", async () => {
    const k = await boot({ now: () => new Date("2026-12-11T09:30:00Z") });
    const db = k.kit.db as never;
    const st = k.planner.week.households.load();
    const said = (usual: string) => ({ ...st, household: { ...st.household, routine: { ...st.household.routine, meals: [{ name: "Breakfast", usual }] } } });
    // Rajma, chole, raita, chicken: never asked about.
    expect(prepOpenOf(db, said("rajma chawal, chicken curry, raita, bhatura"))).toEqual([]);
    expect(prepOpenOf(db, said("idli or dosa, sometimes poha"))).toEqual([{ kind: "batter", word: "dosa batter" }]);
    // A planned sprouts dish.
    const meal: PlannedMeal = { date: "2026-12-12", meal: "Lunch", status: "cook", dishes: ["Sprouts salad"], plates: [{ who: "household", dishes: ["Sprouts salad"] }] };
    k.planner.week.plans.save([meal], "app");
    expect(prepOpenOf(db, said("idli or dosa"))).toEqual([{ kind: "batter", word: "dosa batter" }, { kind: "sprout", word: "sprouts" }]);
    setPrepHabit(db, { kind: "batter", value: "buy", from: "interview", at: "2026-12-11T10:00:00Z" }, "test");
    expect(prepOpenOf(db, said("idli or dosa"))).toEqual([{ kind: "sprout", word: "sprouts" }]);
  });
});

describe("reminders: home prep at its lead, bought prep on the cart only when low", () => {
  const start = async () => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 19) });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const save = (date: string, slot: string, dishes: string[]) => k.planner.week.plans.save([{ date, meal: slot, status: "cook", dishes, plates: [{ who: "household", dishes }] }], "app");
    return Object.assign(k, { save, evening: async (): Promise<any> => k.op("get_reminder", { which: "evening" }) });
  };

  it("sprouts made at home: said two evenings ahead, not the evening before; bought ready, never said", async () => {
    const k = await start();
    k.save("2026-11-25", "Lunch", ["Sprouts salad", "Phulka"]);
    k.save("2026-11-24", "Dinner", ["Moong usal", "Phulka"]);
    const r = await k.evening();
    expect(r.prep).toEqual(["Tonight: soak the moong for Wednesday's sprouts."]);
    expect(r.messages[0]).toContain("Tonight: soak the moong for Wednesday's sprouts.");
    setPrepHabit(k.kit.db as never, { kind: "sprout", value: "buy", from: "chat", at: "2026-11-23T10:00:00Z" }, "test");
    expect((await k.evening()).prep).toEqual([]);
  });

  it("the line for each kind at home", () => {
    expect(prepTonightLine("Rajma chawal", "soak_overnight", "Lunch", "2026-11-24", "2026-11-23")).toBe("Tonight: soak the rajma for tomorrow's lunch (Rajma chawal).");
    expect(prepTonightLine("Bhatura", "dough", "Lunch", "2026-11-24", "2026-11-23")).toBe("Make the bhatura dough tomorrow morning, or tonight, for tomorrow's lunch.");
    expect(prepTonightLine("Masala dosa", "ferment_overnight", "Breakfast", "2026-11-24", "2026-11-23")).toBe("Tonight: set the masala dosa batter to ferment for tomorrow's breakfast.");
    expect(prepTonightLine("Chicken curry", "marinate", "Dinner", "2026-11-24", "2026-11-23")).toBe("Tonight: marinate the chicken for tomorrow's dinner (Chicken curry).");
  });

  it("dosa batter bought: on the cart's ask by the meal it is for, within three days, unless its stock lasts past that meal", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, { kind: "batter", value: "buy", from: "interview", at: "2026-11-20T10:00:00Z" }, "test");
    k.save("2026-11-24", "Breakfast", ["Masala dosa", "Coconut chutney"]);
    const r = await k.evening();
    expect(r.prep).toEqual([]);
    expect(r.asks).toEqual([{ n: 1, item: "Idli dosa batter", days_ago: 0, for: "tomorrow's breakfast" }]);
    expect(r.messages.join("\n\n")).toContain("Idli dosa batter is needed for tomorrow's breakfast. Is it in stock or should I add it to the cart?");
    expect(r.messages.join("\n\n")).not.toContain("Tonight: set");
  });

  it("not asked when its stock lasts past the meal, or when the meal is beyond three days", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, { kind: "batter", value: "buy", from: "interview", at: "2026-11-20T10:00:00Z" }, "test");
    k.save("2026-11-28", "Breakfast", ["Masala dosa"]);
    expect((await k.evening()).asks).toEqual([]);
    k.save("2026-11-25", "Breakfast", ["Idli"]);
    expect((await k.evening()).asks.map((a: any) => a.for)).toEqual(["Wednesday's breakfast"]);
    k.kit.sqlite.run("UPDATE items SET confident = 1, run_out = '2026-11-27' WHERE item = 'idli dosa batter'");
    expect((await k.evening()).asks).toEqual([]);
    k.kit.sqlite.run("UPDATE items SET run_out = '2026-11-24' WHERE item = 'idli dosa batter'");
    expect((await k.evening()).asks.map((a: any) => a.item)).toEqual(["Idli dosa batter"]);
  });

  it("curd is bought by default: a raita meal asks for curd when it may be low; set at home, it is a Tonight line", async () => {
    const k = await start();
    k.save("2026-11-24", "Lunch", ["Steamed rice", "Cucumber raita"]);
    const r = await k.evening();
    expect(r.asks.map((a: any) => a.item)).toEqual(["Curd"]);
    expect(r.prep).toEqual([]);
    setPrepHabit(k.kit.db as never, { kind: "set_curd", value: "home", from: "chat", at: "2026-11-23T10:00:00Z" }, "test");
    expect((await k.evening()).prep).toEqual(["Tonight: set the curd for tomorrow's lunch (Cucumber raita)."]);
  });
});

describe("the Sunday prep line", () => {
  it("next week's home prep by the evening it is done; bought prep left out", () => {
    const meals = [
      { date: "2026-12-17", dishes: [{ name: "Rajma", prep: "soak_overnight" as const }, { name: "Steamed rice", prep: null }] },
      { date: "2026-12-19", dishes: [{ name: "Sprouts salad", prep: "sprout" as const }] },
      { date: "2026-12-19", dishes: [{ name: "Chole", prep: "soak_overnight" as const }, { name: "Bhatura", prep: "dough" as const }] },
      { date: "2026-12-16", dishes: [{ name: "Cucumber raita", prep: "set_curd" as const }] },
    ];
    const line = weekPrepLine(meals, [], "2026-12-13");
    expect(line).toBe(`Night-before prep: Wed soak rajma · Thu soak moong for Saturday's sprouts · Fri soak ${prepWord("Chole")} + bhatura dough`);
    expect(weekPrepLine(meals, [habit("sprout", "buy", "2026-12-01"), habit("soak", "buy", "2026-12-01")], "2026-12-13")).toBe("Night-before prep: Fri bhatura dough");
    expect(weekPrepLine([], [], "2026-12-13")).toBeNull();
  });

  it("the Sunday message carries it", async () => {
    const k = await boot({ now: () => new Date("2026-12-13T09:30:00Z") });
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, household: { ...st.household, routine: { ...st.household.routine, meals: [{ name: "Lunch", usual: "rice, dal" }] } } }, "test");
    k.planner.week.plans.save([{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Rajma", "Steamed rice"], plates: [{ who: "household", dishes: ["Rajma", "Steamed rice"] }] }], "app");
    expect(k.planner.cycle.savedMessage("2026-12-14", 7)).toContain("Night-before prep: Wed soak rajma");
  });
});

describe("the dish book: the plan step's tag kept the first time, the family's word over all", () => {
  it("a tag for a dish the catalog does not know is saved to the dish book; a catalog dish's is not", async () => {
    const k = await boot({ now: () => new Date("2026-12-11T09:30:00Z") });
    const db = k.kit.db as never;
    k.planner.week.plans.save([{ date: "2026-12-12", meal: "Lunch", status: "cook", dishes: ["Ajji's kadale usli", "Phulka"], plates: [{ who: "household", dishes: ["Ajji's kadale usli", "Phulka"] }],
      prep: { "Ajji's kadale usli": "sprout", Phulka: "marinate" } }], "app");
    expect(bookPrep(db, "Ajji's kadale usli")).toBe("sprout");
    expect(bookPrep(db, "Phulka")).toBeNull();
    // Kept: a later plan with no tag still knows it, before the catalog and the tag.
    k.planner.week.plans.save([{ date: "2026-12-14", meal: "Lunch", status: "cook", dishes: ["Ajji's kadale usli"], plates: [{ who: "household", dishes: ["Ajji's kadale usli"] }] }], "app");
    expect(k.rows("slot_dishes").filter((d: any) => d.dish === "Ajji's kadale usli").map((d: any) => d.prep)).toEqual(["sprout", "sprout"]);
  });

  it("their correction (canned chole, no soaking) is kept as none, distinct from not known, and wins over the catalog", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], dish_prep: [{ dish: "Chole", meal: "Dinner", prep: "none", quote: "we use canned chole, no soaking" }] }] });
    const k = await boot({ model, now: () => new Date(2026, 10, 23, 19) });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const db = k.kit.db as never;
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    k.planner.week.plans.save([{ date: "2026-11-24", meal: "Dinner", status: "cook", dishes: ["Chole", "Phulka"], plates: [{ who: "household", dishes: ["Chole", "Phulka"] }] }], "app");
    expect(bookPrep(db, "Chole")).toBeNull();
    expect((await k.op("get_reminder", { which: "evening" })).prep).toEqual(["Tonight: soak the chickpeas for tomorrow's dinner (Chole)."]);
    const told = await k.op("tell", { lines: [{ id: "a", text: "we use canned chole, no soaking", who: "Asha" }] });
    expect(JSON.stringify(told)).toContain("Saved: Chole needs nothing done ahead.");
    expect(bookPrep(db, "Chole")).toBe("none");
    expect(resolvePrep(db, "Chole")).toBeNull();
    expect((await k.op("get_reminder", { which: "evening" })).prep).toEqual([]);
    // A family word on a dish with no row and no meal is not kept.
    expect(setFamilyPrep(db, "Something new", null, "none", "test")).toBe(false);
  });
});

/** What the catalog soaks for a dish (its main legume), as the lines say it. */
function prepWord(dish: string): string {
  return prepTonightLine(dish, "soak_overnight", "Lunch", "2026-12-14", "2026-12-13").replace(/^Tonight: soak the (.+?) for .*$/, "$1");
}
