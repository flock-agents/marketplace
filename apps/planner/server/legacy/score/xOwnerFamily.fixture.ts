// The owner's family as they really talk (setup e2e run x-owner-family, 27 Nov; its planner database /tmp/sfe2e-x-gqFfEF) as
// test rows: Yogesh (carries his lunch on weekdays), Kritika and Evani (5), vegetarian with eggs, low oil and more protein for
// the two of them, more ghee for Evani, the cook morning and evening, and Yogesh's parents (no eggs, and none at the table
// while they stay) from 4 to 14 Dec. Its meals are as the fixed meals read saves them: uttapam or dosa once a week, roti and
// sabzi most days, rice once a week. RUN_PLAN is the plan that run saved (Sunday 29 Nov to Saturday 5 Dec).
import { getHouse, type Db, type Emit } from "../family";
import type { MealTemplate } from "../kinds";
import { addRule, commit, upsertLibrary, upsertSlot } from "../slotStore";
import { fixtureWrite } from "../route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { saveCook, savePerson, saveProfile, saveStay } from "../profiles";

export const X_FROM = "2026-11-29", X_TO = "2026-12-05";
export const X_TODAY = new Date(2026, 10, 28, 19);
const said = (quote: string) => ({ quote, said_by: "Yogesh", said_at: "2026-11-27T18:49:02.000Z", source: "chat" as const, confirmed: true });

export const X_HOUSEHOLD = {
  "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" }, { name: "Evani", relation: "daughter", age: 5, group: "child" }],
  "household.speaker": "Yogesh",
};

const T = (parts: MealTemplate["parts"], share: MealTemplate["share"] = null, quote: string | null = null): MealTemplate => ({ parts, share, said: quote });
const ROTI_SABZI = "Mostly roti sabzi, North Indian, rice maybe once a week, and uttapam or dosa every week";
export const X_MEALS: Record<string, MealTemplate[]> = {
  Breakfast: [T([{ kind: "Dosa", words: "uttapam or dosa", dish: "Uttapam" }], "1/week", "uttapam or dosa every week")],
  Lunch: [T([{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }], "usually", ROTI_SABZI),
    T([{ kind: "Rice", words: "rice" }, { kind: "Dal", sub: "Dal" }], "1/week", "rice maybe once a week")],
  Dinner: [T([{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }], "usually", "we eat a lot of roti and sabzi")],
};

/** The run's own notes that say more than the profiles do, as the read gives them now (planner 4.5): its words, a few, and the
 *  goal each keeps (the 8 the run saved are tested apart, in standingNotes). */
const NOTES: [string, string, string, string][] = [["Yogesh", "extra protein like paneer or dal on the side", "extra protein like paneer or dal on the side", "high_protein"],
  ["Kritika", "extra protein like paneer or dal on the side", "extra protein like paneer or dal on the side", "high_protein"], ["Evani", "more ghee and all that", "more ghee", "high_calorie"]];

/** The run's setup as rows in a fresh planner. */
export function loadXOwnerFamily(db: Db, emit: Emit, sqlite: { query: (q: string) => { run: (...a: any[]) => unknown } }): void {
  commit(db, emit, (tx, ch) => {
    savePerson(tx, { name: "Yogesh", group: "adult", relationship: "self" }, "t", ch);
    savePerson(tx, { name: "Kritika", relationship: "wife" }, "t", ch);
    savePerson(tx, { name: "Evani", group: "child", age: 5, relationship: "daughter" }, "t", ch);
    savePerson(tx, { name: "my parents", label: "my parents", relationship: "parents", home: "visits" }, "t", ch);
    saveProfile(tx, { who: "house", diet: "veg_egg", health: ["low_oil"], said: said("We are vegetarian but we eat eggs") }, "t", ch);
    for (const who of ["Yogesh", "Kritika"]) saveProfile(tx, { who, health: ["low_oil"], goals: ["high_protein"], said: said("For me and Kritika low oil and high protein") }, "t", ch);
    saveProfile(tx, { who: "Evani", goals: ["high_calorie"], said: said("Evani needs more fat and calories") }, "t", ch);
    saveProfile(tx, { who: "my parents", never: ["eggs"], said: said("they don't eat eggs and they don't know we eat eggs, so no eggs when they are here") }, "t", ch);
    saveStay(tx, { who: ["my parents"], from: "2026-12-04", to: "2026-12-14", meals: null, said: said("my parents are coming next Friday for 10 days") }, "t", ch);
    saveCook(tx, { name: null, visits: [{ days: [], at: "06:00", meals: [] }, { days: [], at: "17:00", meals: [] }], makes: [], words: "we help sometimes" }, "t", ch);
    for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: X_MEALS[name] }, "t", ch);
    upsertLibrary(tx, { name: "Uttapam", slot: "Breakfast", origin: "setup_named", kind: "Dosa", sub: "Dosa", catalog_item: "Plain uttapam" }, "t", ch);
    upsertLibrary(tx, { name: "Plain dosa", slot: "Breakfast", origin: "setup_named", kind: "Dosa", sub: "Dosa", catalog_item: "Plain dosa" }, "t", ch);
    addRule(tx, { hard: true, strength: "must", what: "avoid", who: null, items: ["eggs"], targets: [{ type: "ingredient", tag: "egg" }], when_present: ["my parents"],
      quote: "they don't know we eat eggs so when they're here we can't have any egg dishes" }, "t", ch);
    for (const [who, quote, words, goal] of NOTES) addRule(tx, { hard: false, strength: "should", what: "note", who, quote, words, ...(goal === "high_calorie" ? { keeps: [goal] } : {}) }, "t", ch);
  });
  getHouse(db);
  sqlite.query("UPDATE house SET cuisines = ?, setup_state = ?").run(JSON.stringify(["south", "north"]),
    JSON.stringify({ weekday_lunch: [{ person: "Yogesh", lunch: "carries", quote: "i work from office so i carry lunch" }] }));
}

/** The plan the run saved, by date: breakfast, lunch, dinner (its new dishes were all the planner's suggestions). */
const RUN_PLAN: [string, string[], string[], string[]][] = [
  ["2026-11-29", ["Uttapam"], ["Phulka", "Lauki sabzi"], ["Phulka", "Tinda sabzi"]],
  ["2026-11-30", ["Plain dosa"], ["Phulka", "Turai sabzi"], ["Phulka", "Parwal sabzi"]],
  ["2026-12-01", ["Uttapam"], ["Phulka", "Karela sabzi"], ["Phulka", "Cabbage sabzi"]],
  ["2026-12-02", ["Onion uttapam"], ["Phulka", "Beans sabzi"], ["Phulka", "Kaddu sabzi"]],
  ["2026-12-03", ["Tomato uttapam"], ["Phulka", "Arbi sabzi"], ["Phulka", "Kundru sabzi"]],
  ["2026-12-04", ["Plain dosa"], ["Phulka", "Mixed vegetable sabzi"], ["Phulka", "Suran sabzi"]],
  ["2026-12-05", ["Uttapam"], ["Phulka", "Bhindi sabzi"], ["Phulka", "Gajar matar"]],
];
const OWN = new Set(["Uttapam", "Plain dosa", "Phulka"]);

/** The run's saved plan, as it was saved. */
export function loadRunPlan(db: Db, emit: Emit): void {
  commit(db, emit, (tx, ch) => {
    for (const [date, ...meals] of RUN_PLAN) ["Breakfast", "Lunch", "Dinner"].forEach((slot, i) => {
      const people = ["Yogesh", "Kritika", "Evani", ...(date >= "2026-12-04" ? ["my parents"] : [])];
      saveSlotDay(tx, { date, slot, people, status: "planned", dishes: meals[i].map((dish) => ({ dish, new: !OWN.has(dish) })) }, "t", ch);
    });
  });
}
