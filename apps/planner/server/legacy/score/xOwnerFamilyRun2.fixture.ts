// The owner's family, second live run (setup e2e x-owner-family, 27 Nov 20:15; its planner database /tmp/sfe2e-x-YXeRpO) as
// test rows, as its setup saved them before the first plan: Yogesh (eats out on weekdays), Kritika (home) and Evani (5, school
// lunch), vegetarian with eggs, low oil and more protein for the two adults, more calories for Evani, the cook (Kritika's
// kitchen) morning and evening, and the parents who visit and eat no eggs. Breakfast: uttapam or dosa once a week, omelets or
// boiled eggs, sometimes scrambled; lunch and dinner: roti and sabzi mostly, sometimes with paneer or dal, rice and dal once a
// week; lunch and dinner were learned as "comes with roti and sabzi". RUN_PLAN is the week that run showed (Sun 29 Nov to Sat
// 5 Dec, its two plan messages), RUN_STAY the parents' visit it was told about and never saved.
import { getHouse, type Db, type Emit } from "../family";
import type { MealTemplate } from "../kinds";
import { commit, upsertLibrary, upsertSlot } from "../slotStore";
import { fixtureWrite } from "../route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { saveCook, savePerson, saveProfile, saveStay } from "../profiles";
import { applyProfileChanges } from "./profileStore";

export const R2_FROM = "2026-11-29", R2_TO = "2026-12-05";
export const R2_TODAY = new Date(2026, 10, 28, 1, 50);
const said = (quote: string) => ({ quote, said_by: "Yogesh", said_at: "2026-11-27T20:19:00.588Z", source: "chat" as const, confirmed: true });

export const R2_HOUSEHOLD = {
  "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" }, { name: "Evani", relation: "daughter", age: 5, group: "child" }],
  "household.speaker": "Yogesh",
};

const T = (parts: MealTemplate["parts"], share: MealTemplate["share"] = null, quote: string | null = null): MealTemplate => ({ parts, share, said: quote });
const EGGS = "eggs we can have for breakfast, like omelets or boiled eggs, or sometimes scrambled";
const MOSTLY = "lunch and dinner we stick to roti sabzi mostly";
const EXTRA = "kritika just cooks the main sabzi and roti for everyone, we just take less oil when we serve ourselves, and sometimes she'll add paneer or dal or something for extra protein";
const ROTI = { kind: "Roti", words: "roti" }, SABZI = { kind: "Sabzi", sub: "Sabzi", words: "sabzi" };
/** The meals as the run's setup saved them. */
export const R2_MEALS: Record<string, MealTemplate[]> = {
  Breakfast: [T([{ kind: "Dosa", words: "uttapam or dosa", dish: "Uttapam" }], "1/week", "uttapam or dosa every week"),
    T([{ kind: "Egg", sub: "Eggs", words: "omelets or boiled eggs", dish: "Boiled eggs" }]),
    T([{ kind: "Egg", sub: "Eggs", words: "scrambled", dish: "Scrambled eggs" }], "sometimes", EGGS)],
  Lunch: [T([ROTI, { kind: "Sabzi", words: "sabzi" }], "usually", "Mostly roti sabzi"), T([{ kind: "Rice", words: "rice" }, { kind: "Dal", words: "dal" }], "1/week", "rice maybe once a week"),
    T([ROTI, SABZI], "usually", MOSTLY), T([ROTI, SABZI, { kind: "Gravy", sub: "Paneer", words: "paneer" }], "sometimes", EXTRA), T([ROTI, SABZI, { kind: "Dal", words: "dal" }], "sometimes", EXTRA)],
  Dinner: [T([ROTI, { kind: "Sabzi", words: "sabzi" }], "usually", "Mostly roti sabzi"), T([ROTI, SABZI], "usually", MOSTLY),
    T([ROTI, SABZI, { kind: "Gravy", sub: "Paneer", words: "paneer" }], "sometimes", EXTRA), T([ROTI, SABZI, { kind: "Dal", words: "dal" }], "sometimes", EXTRA)],
};
/** The family's own dishes the run's setup saved. */
const LIBRARY: [string, string, string, string, string | null][] = [
  ["Uttapam", "Breakfast", "Dosa", "Dosa", "Plain uttapam"], ["Plain dosa", "Breakfast", "Dosa", "Dosa", "Plain dosa"], ["Omelet", "Breakfast", "Egg", "Eggs", null],
  ["Boiled eggs", "Breakfast", "Egg", "Eggs", "Boiled eggs"], ["Scrambled eggs", "Breakfast", "Egg", "Eggs", "Scrambled eggs"],
  ["Roti", "Lunch", "Roti", "Roti", null], ["Roti", "Dinner", "Roti", "Roti", null],
];

/** The parents' visit as the family said it ("my parents are coming next friday for like 10 days"), Fri 4 to Sun 13 Dec. */
export const RUN_STAY = { who: ["Parents"], from: "2026-12-04", to: "2026-12-13" };

/** The run's setup as rows in a fresh planner; `withStay`: the parents' visit saved too, as it should have been. */
export function loadRun2(db: Db, emit: Emit, sqlite: { query: (q: string) => { run: (...a: any[]) => unknown } }, o: { withStay?: boolean } = {}): void {
  commit(db, emit, (tx, ch) => {
    savePerson(tx, { name: "Yogesh", group: "adult", relationship: "self" }, "t", ch);
    savePerson(tx, { name: "Kritika", relationship: "wife" }, "t", ch);
    savePerson(tx, { name: "Evani", group: "child", age: 5, relationship: "daughter" }, "t", ch);
    savePerson(tx, { name: "Parents", label: "Parents", relationship: "parents", home: "visits" }, "t", ch);
    saveProfile(tx, { who: "house", diet: "veg_egg", said: said("We are vegetarian but we eat eggs.") }, "t", ch);
    for (const who of ["Yogesh", "Kritika"]) saveProfile(tx, { who, health: ["low_oil"], goals: ["high_protein"], said: said("For me and Kritika low oil and high protein") }, "t", ch);
    saveProfile(tx, { who: "Evani", goals: ["high_calorie"], said: said("Evani needs more fat and calories") }, "t", ch);
    saveProfile(tx, { who: "Parents", never: ["egg"], said: said("they don't eat eggs") }, "t", ch);
    saveCook(tx, { name: "Kritika", visits: [{ days: [], at: "06:00", meals: [] }, { days: [], at: "17:00", meals: [] }], makes: ["main sabzi", "roti", "paneer", "dal"],
      words: "The cook comes in the morning around six and in the evening around five to six thirty, we help sometimes." }, "t", ch);
    for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: R2_MEALS[name] }, "t", ch);
    for (const [name, slot, kind, sub, item] of LIBRARY) upsertLibrary(tx, { name, slot, origin: "setup_named", kind, sub, catalog_item: item }, "t", ch);
    if (o.withStay) saveStay(tx, { ...RUN_STAY, meals: null, said: said("my parents are coming next friday for like 10 days") }, "t", ch);
  });
  getHouse(db);
  sqlite.query("UPDATE house SET cuisines = ?, setup_state = ?").run(JSON.stringify(["continental", "south", "north"]), JSON.stringify({ weekday_lunch: [
    { person: "Yogesh", lunch: "away", quote: "i eat out at office usually" }, { person: "Evani", lunch: "away", quote: "evani goes to school and has lunch there" },
    { person: "Kritika", lunch: "home", quote: "kritika is at home" }] }));
  // "Noted: lunch comes with roti and sabzi", "Noted: dinner comes with roti and sabzi": the plates the run's profile read learned.
  applyProfileChanges(db, emit, (["lunch", "dinner"] as const).map((meal) => ({ change: "plate" as const, meal, plate: { meal, who: null, kind: null, needs: ["Roti", "Sabzi"] },
    quote: MOSTLY })), "t");
}

/** The week the run showed in its two plan messages, by date: breakfast, lunch, dinner. */
const RUN_PLAN: [string, string[], string[], string[]][] = [
  ["2026-11-29", ["Uttapam"], ["Roti", "Bhindi sabzi"], ["Roti", "Lauki sabzi", "Palak paneer"]],
  ["2026-11-30", ["Boiled eggs"], ["Roti", "Cabbage sabzi"], ["Roti", "Beans sabzi"]],
  ["2026-12-01", ["Omelet"], ["Steamed rice", "Moong dal"], ["Roti", "Mixed vegetable sabzi", "Matar paneer"]],
  ["2026-12-02", ["Uttapam"], ["Roti", "Kaddu sabzi"], ["Roti", "Aloo gobi"]],
  ["2026-12-03", ["Scrambled eggs"], ["Roti", "Gajar matar"], ["Roti", "Paneer bhurji"]],
  ["2026-12-04", ["Bread omelette"], ["Roti", "Jeera aloo", "Kadai paneer"], ["Roti", "Methi bhaji"]],
  ["2026-12-05", ["Masala omelette"], ["Steamed rice", "Moong dal"], ["Roti", "Bhindi sabzi", "Achari paneer"]],
];
const OWN = new Set(["Uttapam", "Boiled eggs", "Omelet", "Scrambled eggs", "Roti"]);
const WEEKEND = new Set(["2026-11-29", "2026-12-05"]);

/** The run's week as its plan messages showed it, before any feedback (weekday lunch is Kritika's alone). */
export function loadRun2Plan(db: Db, emit: Emit): void {
  commit(db, emit, (tx, ch) => {
    for (const [date, ...meals] of RUN_PLAN) ["Breakfast", "Lunch", "Dinner"].forEach((slot, i) => {
      const people = slot === "Lunch" && !WEEKEND.has(date) ? ["Kritika"] : ["Yogesh", "Kritika", "Evani"];
      saveSlotDay(tx, { date, slot, people, status: "planned", dishes: meals[i].map((dish) => ({ dish, new: !OWN.has(dish) })) }, "t", ch);
    });
  });
}
