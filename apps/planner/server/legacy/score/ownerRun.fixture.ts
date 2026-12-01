// The owner's manual run of 27 Nov (its planner database, /tmp/sfe2e-manual-24CduZ) as test rows: Yogesh, Kritika (carries her
// lunch) and Evaani (7, takes her breakfast), veg with eggs, pure veg when the parents visit, a cook in the morning for breakfast
// and lunch and in the evening for dinner, Sunday dinner ordered in. Its meals are as design 06 reads them (mealsSetup.test.ts
// A): the run's own saved templates were the pre-06 read that put three dishes on every breakfast.
import { getHouse, type Db, type Emit } from "../family";
import type { MealTemplate } from "../kinds";
import { addRule, commit, upsertLibrary, upsertSlot } from "../slotStore";
import { saveCook, savePerson, saveProfile } from "../profiles";

const T = (parts: MealTemplate["parts"], share: MealTemplate["share"] = null, said: string | null = null): MealTemplate => ({ parts, share, said });
const L1 = "Lunch is usually roti and sabji", L2 = "sometimes rice and rajma type item";
const D1 = "Dinner is usually paratha, roti sabji, dal", D2 = "variety of other interesting things like pasta, dosa, shakshuka, noodles";

export const OWNER_HOUSEHOLD = {
  "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" }, { name: "Evaani", relation: "daughter", age: 7, group: "child" }],
  "household.speaker": "Yogesh",
};

export const OWNER_MEALS: Record<string, MealTemplate[]> = {
  Breakfast: [T([{ kind: "Dosa", words: "dosa, uttapam", dish: "Plain dosa" }]), T([{ kind: "Poha", words: "poha" }]), T([{ kind: "Sandwich", words: "sandwich" }]),
    T([{ kind: "Egg", sub: "Eggs", words: "egg omelette", dish: "Egg omelette" }]), T([{ kind: "Chilla", words: "chilla type things" }])],
  Lunch: [T([{ kind: "Roti", words: "roti" }, { kind: "Sabzi", words: "sabji" }], "usually", L1), T([{ kind: "Rice", words: "rice" }, { kind: "Dal", sub: "Rajma/Chole", words: "rajma type item", dish: "Rajma" }], "sometimes", L2)],
  Dinner: [T([{ kind: "Paratha", words: "paratha", dish: "Plain paratha" }], "usually", D1), T([{ kind: "Roti", words: "roti" }, { kind: "Sabzi", words: "sabji" }, { kind: "Dal", sub: "Dal", words: "dal" }], "usually", D1),
    T([{ kind: "Pasta", words: "pasta" }], "sometimes", D2), T([{ kind: "Dosa", words: "dosa", dish: "Plain dosa" }], "sometimes", D2), T([{ kind: "Noodles", words: "noodles" }], "sometimes", D2),
    T([{ kind: "Egg", sub: "Egg curry", words: "shakshuka", dish: "Shakshuka" }], "sometimes", D2)],
};
/** The run's library rows of the family's own dishes, with the kinds it saved. */
const LIBRARY: [string, string, string, string | null, string | null][] = [
  ["Plain dosa", "Breakfast", "Dosa", "Dosa", "Plain dosa"], ["Uttapam", "Breakfast", "Dosa", "Dosa", "Plain uttapam"], ["Egg omelette", "Breakfast", "Egg", "Eggs", null],
  ["Roti", "Lunch", "Roti", "Roti", null], ["Rice", "Lunch", "Rice", "Rice", null], ["Rajma", "Lunch", "Dal", "Rajma/Chole", "Rajma"],
  ["Plain paratha", "Dinner", "Paratha", "Paratha", "Plain paratha"], ["Roti", "Dinner", "Roti", "Roti", null], ["Plain dosa", "Dinner", "Dosa", "Dosa", "Plain dosa"],
  ["Shakshuka", "Dinner", "Egg", "Egg curry", null],
];
const DIET = "Everyone eats everything except meat. We are veg + egg. Our parents don't know that we eat egg and they are veg.";

/** The owner's run as rows in a fresh planner. */
export function loadOwnerRun(db: Db, emit: Emit, sqlite: { query: (q: string) => { run: (...a: any[]) => unknown } }): void {
  commit(db, emit, (tx, ch) => {
    savePerson(tx, { name: "Yogesh", group: "adult", relationship: "self" }, "t", ch);
    savePerson(tx, { name: "Kritika", group: "adult", relationship: "wife" }, "t", ch);
    savePerson(tx, { name: "Evaani", group: "child", age: 7, relationship: "daughter" }, "t", ch);
    savePerson(tx, { name: "Parents", label: "Parents", group: "adult", home: "visits" }, "t", ch);
    saveProfile(tx, { who: "house", diet: "veg_egg" }, "t", ch);
    saveCook(tx, { name: null, visits: [{ days: [], meals: ["breakfast", "lunch"] }, { days: [], meals: ["dinner"] }], makes: [], words: "comes in the morning and evening" }, "t", ch);
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: OWNER_MEALS.Breakfast }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: OWNER_MEALS.Lunch }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, skip_days: [{ day: "Sun", skip: "ordered_in" }], templates: OWNER_MEALS.Dinner }, "t", ch);
    for (const [name, slot, kind, sub, item] of LIBRARY) upsertLibrary(tx, { name, slot, origin: "setup_named", kind, sub, catalog_item: item }, "t", ch);
    addRule(tx, { hard: true, what: "avoid", who: null, targets: [{ type: "ingredient", tag: "meat" }, { type: "ingredient", tag: "fish" }], quote: DIET }, "t", ch);
    addRule(tx, { hard: true, what: "avoid", who: null, items: ["eggs"], targets: [{ type: "ingredient", tag: "egg" }], when_present: ["Parents"], quote: "When parents are visiting, it's pure veg in the house" }, "t", ch);
  });
  getHouse(db);
  sqlite.query(`UPDATE house SET setup_state = ?`).run(JSON.stringify({ weekday_lunch: [{ person: "Kritika", lunch: "carries", quote: "Kritika takes her lunch" }] }));
}
