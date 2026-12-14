// Prep habits (owner, 11 Dec): six kinds of work ahead, each with a default and a lead time fixed in code; the family's own
// habit per prep item (home or buy, newest answer wins) heard in the interview, in any chat, or in reply to the Sunday line;
// home prep said at 19:00 as many evenings ahead as it needs (sprouts two), bought prep on the cart only when it may be low
// within three days; the dish book's word on a dish (the plan step's tag kept the first time, the family's "none" over all).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { habitFor, nightsAhead, PREP_RULES, prepKindOf, prepMode, prepTonightLine, weekPrepLine, withHabit, type PrepHabit } from "./prep";
import { catalogPrep } from "./catalog";
import { bookPrep, prepHabits, prepOpenOf, resolvePrep, setPrepHabit } from "./prepBook";
import { prepHabitAsk } from "./setup";
import { READ_SYSTEM } from "./read";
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
    expect(catalogPrep("Sprouts salad")).toEqual(["sprout"]);
    expect(catalogPrep("Moong usal")).toEqual(["sprout"]);
    expect(catalogPrep("Bhatura")).toEqual(["dough"]);
    expect(catalogPrep("Chicken curry")).toEqual(["marinate"]);
    expect(catalogPrep("Rogan josh")).toEqual(["marinate"]);
    expect(catalogPrep("Cucumber raita")).toEqual(["set_curd"]);
    expect(catalogPrep("Curd")).toEqual(["set_curd"]);
    expect(catalogPrep("Overnight oats")).toEqual(["soak_overnight"]);
    for (const d of ["Oats porridge", "Oats upma", "Oats chilla", "Ven pongal", "Rava idli", "Dahi vada", "Chicken stew"]) expect(catalogPrep(d), d).toEqual([]);
    // A dish can need several (owner, 11 Dec): chole bhature is soaked chole and bhatura dough; rajma chawal stays a soak.
    expect(catalogPrep("Chole bhature")).toEqual(["soak_overnight", "dough"]);
    expect(catalogPrep("Rajma chawal")).toEqual(["soak_overnight"]);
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

describe("reminders: home prep at its lead, bought prep on tomorrow's cart for its meal", () => {
  const start = async () => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 19) });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const save = (date: string, slot: string, dishes: string[]) => k.planner.week.plans.save([{ date, meal: slot, status: "cook", dishes, plates: [{ who: "household", dishes }] }], "app");
    /** The cart lines the reminders put on for a meal: [item, for_date, for_note]. */
    const mealLines = () => k.rows("order_lines").filter((l) => l.source === "meal").map((l) => [l.item, l.for_date, l.for_note]);
    return Object.assign(k, { save, mealLines, evening: async (): Promise<any> => k.op("get_reminder", { which: "evening" }) });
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
    expect(prepTonightLine("Bhatura", "dough", "Lunch", "2026-11-24", "2026-11-23")).toBe("Bhatura dough: make it tomorrow morning, or tonight.");
    expect(prepTonightLine("Chole bhature", "soak_overnight", "Dinner", "2026-11-24", "2026-11-23")).toBe("Tonight: soak the chole for tomorrow's dinner (Chole bhature).");
    expect(prepTonightLine("Masala dosa", "ferment_overnight", "Breakfast", "2026-11-24", "2026-11-23")).toBe("Tonight: set the masala dosa batter to ferment for tomorrow's breakfast.");
    expect(prepTonightLine("Chicken curry", "marinate", "Dinner", "2026-11-24", "2026-11-23")).toBe("Tonight: marinate the chicken for tomorrow's dinner (Chicken curry).");
  });

  it("dosa batter bought: on tomorrow's cart, noted for the meal it is for, no stock question", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, { kind: "batter", value: "buy", from: "interview", at: "2026-11-20T10:00:00Z" }, "test");
    k.save("2026-11-24", "Breakfast", ["Masala dosa", "Coconut chutney"]);
    const r = await k.evening();
    expect(r.prep).toEqual([]);
    expect(k.mealLines()).toEqual([["Idli dosa batter", "2026-11-24", "for tomorrow's breakfast"]]);
    const said = r.messages.join("\n\n");
    expect(said).toContain("Tomorrow's cart on");
    expect(said).toContain("Remove any, or say order.");
    expect(said).not.toContain("Is it in stock");
    expect(said).not.toContain("Tonight: set");
  });

  it("put on for a meal within three days, not beyond; not while its stock lasts past the meal", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, { kind: "batter", value: "buy", from: "interview", at: "2026-11-20T10:00:00Z" }, "test");
    k.save("2026-11-28", "Breakfast", ["Masala dosa"]);
    await k.evening();
    expect(k.mealLines()).toEqual([]);
    k.save("2026-11-25", "Breakfast", ["Idli"]);
    await k.evening();
    expect(k.mealLines()).toEqual([["Idli dosa batter", "2026-11-24", "for Wednesday's breakfast"]]);
    // Its stock lasts past Wednesday: taken off, not put on again.
    k.kit.sqlite.run("DELETE FROM order_lines");
    k.kit.sqlite.run("UPDATE items SET confident = 1, run_out = '2026-11-27' WHERE item = 'idli dosa batter'");
    await k.evening();
    expect(k.mealLines()).toEqual([]);
    k.kit.sqlite.run("UPDATE items SET run_out = '2026-11-24' WHERE item = 'idli dosa batter'");
    await k.evening();
    expect(k.mealLines().map((l) => l[0])).toEqual(["Idli dosa batter"]);
  });

  it("a meal's need leaves the cart without a word when the plan no longer needs it; it was never said again", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, { kind: "batter", value: "buy", from: "interview", at: "2026-11-20T10:00:00Z" }, "test");
    k.save("2026-11-25", "Breakfast", ["Idli"]);
    await k.evening();
    expect(k.rows("order_lines").filter((l) => l.source === "meal").map((l) => [l.item, l.meal_date])).toEqual([["Idli dosa batter", "2026-11-25"]]);
    // Wednesday's breakfast becomes poha: the batter is not needed, and goes.
    k.save("2026-11-25", "Breakfast", ["Poha"]);
    const r = await k.evening();
    expect(k.mealLines()).toEqual([]);
    expect(k.rows("item_events")).toEqual([]);
    expect(r.messages.join("\n\n")).not.toContain("batter");
  });

  it("curd is bought by default: a raita meal puts curd on tomorrow's cart; set at home, it is a Tonight line", async () => {
    const k = await start();
    k.save("2026-11-24", "Lunch", ["Steamed rice", "Cucumber raita"]);
    const r = await k.evening();
    expect(k.mealLines()).toEqual([["Curd", "2026-11-24", "for tomorrow's lunch"]]);
    expect(r.prep).toEqual([]);
    setPrepHabit(k.kit.db as never, { kind: "set_curd", value: "home", from: "chat", at: "2026-11-23T10:00:00Z" }, "test");
    expect((await k.evening()).prep).toEqual(["Tonight: set the curd for tomorrow's lunch (Cucumber raita)."]);
  });
});

describe("the Sunday prep line", () => {
  it("next week's home prep by the evening it is done; bought prep left out", () => {
    const meals = [
      { date: "2026-12-17", dishes: [{ name: "Rajma", prep: ["soak_overnight" as const] }, { name: "Steamed rice", prep: [] }] },
      { date: "2026-12-19", dishes: [{ name: "Sprouts salad", prep: ["sprout" as const] }] },
      { date: "2026-12-19", dishes: [{ name: "Chole bhature", prep: ["soak_overnight" as const, "dough" as const] }] },
      { date: "2026-12-16", dishes: [{ name: "Cucumber raita", prep: ["set_curd" as const] }] },
    ];
    const line = weekPrepLine(meals, [], "2026-12-13");
    expect(line).toBe("Night-before prep: soak rajma Wed · soak moong for sprouts Thu · bhatura dough Fri · soak chole Fri");
    expect(weekPrepLine(meals, [habit("sprout", "buy", "2026-12-01"), habit("soak", "buy", "2026-12-01")], "2026-12-13")).toBe("Night-before prep: bhatura dough Fri");
    expect(weekPrepLine([], [], "2026-12-13")).toBeNull();
  });

  it("the Sunday message carries it", async () => {
    const k = await boot({ now: () => new Date("2026-12-13T09:30:00Z") });
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, household: { ...st.household, routine: { ...st.household.routine, meals: [{ name: "Lunch", usual: "rice, dal" }] } } }, "test");
    k.planner.week.plans.save([{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Rajma", "Steamed rice"], plates: [{ who: "household", dishes: ["Rajma", "Steamed rice"] }] }], "app");
    const sunday = k.planner.cycle.savedMessage("2026-12-14", 7)!;
    expect(sunday).toContain("Night-before prep: soak rajma Wed");
    // The Sunday post is a summary only (owner, 14 Dec): planned + Week page link, the question, the prep line. No meals.
    expect(sunday).toMatch(/^Next week is planned: \[Week page\]\([^)]*week=2026-12-14[^)]*\)\n\nWant to change anything\?\n\nNight-before prep: /);
    expect(sunday).not.toContain("Steamed rice");
  });
});

describe("the dish book: the plan step's tag kept the first time, the catalog over it", () => {
  it("a tag for a dish the catalog does not know is saved to the dish book; a catalog dish's is not", async () => {
    const k = await boot({ now: () => new Date("2026-12-11T09:30:00Z") });
    const db = k.kit.db as never;
    k.planner.week.plans.save([{ date: "2026-12-12", meal: "Lunch", status: "cook", dishes: ["Ajji's kadale usli", "Phulka"], plates: [{ who: "household", dishes: ["Ajji's kadale usli", "Phulka"] }],
      prep: { "Ajji's kadale usli": ["soak_overnight", "sprout"], Phulka: ["marinate"] } }], "app");
    expect(bookPrep(db, "Ajji's kadale usli")).toEqual(["soak_overnight", "sprout"]);
    expect(bookPrep(db, "Phulka")).toBeNull();
    // A tag kept before the catalog knew the dish (the 11 Dec run: "Chole bhature|dough") never overrides the catalog.
    k.kit.sqlite.run("INSERT INTO library (id, key, slot, name, origin, contains, contains_read, prep, updated_by, created_at, updated_at) VALUES ('old', 'chole bhature', 'Dinner', 'Chole bhature', 'family_added', '[]', '[]', 'dough', 'test', 'x', 'x')");
    expect(resolvePrep(db, "Chole bhature")).toEqual(["soak_overnight", "dough"]);
    // Kept: a later plan with no tag still knows it, before the catalog and the tag.
    k.planner.week.plans.save([{ date: "2026-12-14", meal: "Lunch", status: "cook", dishes: ["Ajji's kadale usli"], plates: [{ who: "household", dishes: ["Ajji's kadale usli"] }] }], "app");
    expect(k.rows("slot_dishes").filter((d: any) => d.dish === "Ajji's kadale usli").map((d: any) => d.prep)).toEqual(["soak_overnight,sprout", "soak_overnight,sprout"]);
  });

  it("\"we use canned chole, no soaking\" is a soak habit for chole: only the soak of Chole bhature goes, its dough line stays", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], prep_habits: [{ kind: "soak", item: "chole", value: "buy", quote: "we use canned chole, no soaking needed" }] }] });
    const k = await boot({ model, now: () => new Date(2026, 10, 23, 19) });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    k.planner.week.plans.save([{ date: "2026-11-24", meal: "Dinner", status: "cook", dishes: ["Chole bhature"], plates: [{ who: "household", dishes: ["Chole bhature"] }] }], "app");
    expect((await k.op("get_reminder", { which: "evening" })).prep).toEqual(["Tonight: soak the chole for tomorrow's dinner (Chole bhature).", "Bhatura dough: make it tomorrow morning, or tonight."]);
    const told = await k.op("tell", { lines: [{ id: "a", text: "By the way we use canned chole, no soaking needed", who: "Asha" }] });
    expect(JSON.stringify(told)).toContain("Saved: you use chole ready, no soaking.");
    expect(prepHabits(k.kit.db as never)).toMatchObject([{ kind: "soak", item: "chole", value: "buy" }]);
    const r = await k.op("get_reminder", { which: "evening" });
    expect(r.prep).toEqual(["Bhatura dough: make it tomorrow morning, or tonight."]);
    // A soak bought ready is nothing to buy ahead: nothing goes on the cart for it.
    expect(k.rows("order_lines").filter((l) => l.source === "meal")).toEqual([]);
    // The dish book is untouched: what the dish needs is the catalog's, how they make it is their habit.
    expect(bookPrep(k.kit.db as never, "Chole bhature")).toBeNull();
    expect(resolvePrep(k.kit.db as never, "Chole bhature")).toEqual(["soak_overnight", "dough"]);
  });

  it("the read is told to save canned or ready chole as a soak habit", () => {
    expect(READ_SYSTEM).toContain('"by the way we use canned chole, no soaking needed": { kind:\n  "soak", item: "chole", value: "buy" }');
  });
});

describe("a bought batter is one item whatever the dish is called (run 2, 11 Dec)", () => {
  it("plain Idli and Dosa, and masala dosa, are all the one idli dosa batter", async () => {
    const { boughtItem } = await import("./prep");
    for (const d of ["Idli", "Dosa", "dosa", "Masala dosa", "Plain dosa"]) expect(boughtItem(d, "ferment_overnight")).toBe("Idli dosa batter");
  });
});

describe("the Sunday prep line, one entry per task (owner, 11 Dec: a line per night ran long)", () => {
  it("each task once, with its evenings: three or more in a row as a span", () => {
    const day = (date: string, name: string, prep: "sprout" | "marinate" | "dough") => ({ date, dishes: [{ name, prep: [prep] }] });
    const meals = [...["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((d) => day(d, "Sprouted moong salad", "sprout")),
      day("2026-12-15", "Chicken curry", "marinate"), day("2026-12-17", "Chicken curry", "marinate"), day("2026-12-20", "Chicken curry", "marinate")];
    expect(weekPrepLine(meals, [], "2026-12-13")).toBe("Night-before prep: soak moong for sprouts Sun–Wed · marinate chicken Mon, Wed, Sat");
  });
});
