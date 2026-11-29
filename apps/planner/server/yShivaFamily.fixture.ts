// Shiva's family as the setup e2e run y-shiva-family saved it (round 4, 27 Nov; its planner database /tmp/sfe2e-y-skTYQd) as
// test rows: Shiva, Ankita, Agastya (school tiffin, no nuts) and appa (diabetic: less rice at lunch and dinner, two phulkas and
// no rice at night, a fast on Thursdays till evening, his own breakfast of ragi dosa or oats). The meals, dishes and rules are
// the run's own, word for word; the profiles are saved as the run saved them, so their rules are made the way the run's were.
// Lakshmi cooks breakfast and lunch at 7:30 and dinner at 6. Two rows differ from the run's: the tiffin is in place of lunch, where
// setup now saves it (the run kept it as a snack, as first read), and her limit is two lunch dishes beside breakfast, as her
// words say (the run read 2 over breakfast and lunch together, which no week can keep: the setup prompt's reading, still open).
import { getHouse, type Db, type Emit } from "./family";
import type { ModelRequest, ModelResult } from "./model";
import type { MealTemplate } from "./kinds";
import { addRule, commit, upsertLibrary, upsertSlot, type LibraryInput, type RuleInput, type SlotInput } from "./slotStore";
import { savePerson, saveProfile } from "./profiles";

export const Y_FROM = "2026-11-29", Y_TO = "2026-12-05";
export const Y_TODAY = new Date(2026, 10, 28, 19);
export const Y_HOUSEHOLD = {
  "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", group: "adult" }, { name: "Agastya", group: "child" }, { name: "appa", relation: "father" }],
  "household.speaker": "Shiva",
};

type Part = MealTemplate["parts"][number];
const P = (kind: string, words: string, more: Partial<Part> = {}): Part => ({ kind, words, ...more });
const T = (parts: Part[], share: MealTemplate["share"] = null, said: string | null = null, days?: MealTemplate["days"]): MealTemplate =>
  ({ parts, share, said, ...(days ? { days } : {}) });
const BREAKFASTS = "breakfast we usually do idli, dosa, poha, upma, sandwich";
const LUNCH = "lunch is mostly south indian stuff - rice, sambar, sabji, curd";
const DINNER = "dinner is chapati with dal or some gravy or dry sabji - like palak dal, bhindi, aloo gobi. we do chole once a week";
const THURSDAY = "appa's thursday fast is every thursday yeah, and after that he just has something light - like upma or khichdi";
const SCHOOL: MealTemplate["days"] = ["Mon", "Tue", "Wed", "Thu", "Fri"];

const SLOTS: SlotInput[] = [
  { name: "Breakfast", kind: "main", order: 10, templates: [T([P("Idli", "idli", { dish: "Idli" })], "usually", BREAKFASTS), T([P("Dosa", "dosa", { dish: "Plain dosa" })], "usually", BREAKFASTS),
    T([P("Poha", "poha")], "usually", BREAKFASTS), T([P("Upma", "upma")], "usually", BREAKFASTS), T([P("Sandwich", "sandwich")], "usually", BREAKFASTS),
    T([P("Paratha", "parathas", { dish: "Plain paratha" })], null, "weekends we do parathas", ["Sat", "Sun"])] },
  { name: "Lunch", kind: "main", order: 30, skip_days: [{ day: "Sun", skip: "eaten_out" }], templates: [
    T([P("Rice", "rice"), P("Rice curry", "sambar", { sub: "Sambar" }), P("Sabzi", "sabji", { sub: "Sabzi" }), P("Curd", "curd")], "usually", LUNCH),
    T([P("Dal", "rajma", { sub: "Rajma/Chole", dish: "Rajma" }), P("Rice", "chawal")], "2/week", "we do rajma chawal twice a week"),
    T([P("Flavoured rice", "bisi bele bath", { dish: "Bisi bele bath" })], null, "saturday we do bisi bele bath", ["Sat"])] },
  { name: "Agastya's tiffin", kind: "custom", order: 35, usual_people: ["Agastya"], days: SCHOOL, templates: [
    T([P("Idli", "idli", { dish: "Idli" }), P("Rice curry", "sambar", { sub: "Sambar", dish: "Sambar" })], "usually", "we usually just do idli with sambar", SCHOOL),
    T([P("Poha", "poha")], "sometimes", "or sometimes poha", SCHOOL),
    T([P("Rice", "rice"), P("Sabzi", "a simple sabji like bhindi", { sub: "Sabzi", dish: "Bhindi" })], null, "rice with a simple sabji like bhindi", SCHOOL),
    T([P("Upma", "upma", { dish: "Upma" })], "sometimes", "sometimes upma also", SCHOOL)] },
  { name: "Dinner", kind: "main", order: 50, skip_days: [{ day: "Sat", skip: "ordered_in" }], templates: [
    T([P("Roti", "chapati"), P("Dal", "dal", { sub: "Dal", dish: "Palak dal" })]), T([P("Roti", "chapati"), P("Gravy", "some gravy")]),
    T([P("Roti", "chapati"), P("Sabzi", "dry sabji", { sub: "Sabzi", dish: "Bhindi" })]), T([P("Roti", "chapati"), P("Dal", "chole", { sub: "Rajma/Chole", dish: "Chole" })], "1/week", DINNER),
    T([P("Roti", "chapati"), P("Sabzi", "aloo gobi", { sub: "Sabzi", dish: "Aloo gobi" })]),
    T([P("Flavoured rice", "curd rice")], "sometimes", "when agastya is tired we give him curd rice, less spicy"),
    T([P("Upma", "upma")], "1/week", THURSDAY, ["Thu"]), T([P("Khichdi", "khichdi", { sub: "Khichdi", dish: "Moong dal khichdi" })], "1/week", THURSDAY, ["Thu"])] },
  { name: "appa's breakfast", kind: "addon", addon_of: "Breakfast", order: 60, usual_people: ["appa"],
    templates: [T([P("Dosa", "ragi dosa", { dish: "Ragi dosa" })]), T([P("Porridge", "oats", { dish: "Oats" })])] },
];

const D = (name: string, slot: string, kind: string, sub: string, catalog_item: string | null = null, more: Partial<LibraryInput> = {}): LibraryInput =>
  ({ name, slot, origin: "setup_named", kind, sub, catalog_item, ...more });
const DISHES: LibraryInput[] = [
  D("Idli", "Breakfast", "Idli", "Idli", "Idli"), D("Plain dosa", "Breakfast", "Dosa", "Dosa", "Plain dosa"), D("Plain paratha", "Breakfast", "Paratha", "Paratha", "Plain paratha"),
  D("Ragi dosa", "appa's breakfast", "Dosa", "Dosa", "Ragi dosa"), D("Oats", "appa's breakfast", "Porridge", "Porridge", "Oats porridge"),
  D("Rice", "Lunch", "Rice", "Rice"), D("Curd", "Lunch", "Curd", "Curd", "Curd"), D("Rajma", "Lunch", "Dal", "Rajma/Chole", "Rajma"),
  D("Rajma chawal", "Lunch", "Dal", "Rajma/Chole", null, { frequency: "2/week" }), D("Bisi bele bath", "Lunch", "Flavoured rice", "Flavoured rice", "Bisi bele bath", { days: ["Sat"] }),
  D("Chapati", "Dinner", "Roti", "Roti", "Chapati"), D("Phulka", "Dinner", "Roti", "Roti", "Phulka"), D("Palak dal", "Dinner", "Dal", "Dal", "Palak dal"),
  D("Bhindi", "Dinner", "Sabzi", "Sabzi", "Bhindi sabzi"), D("Aloo gobi", "Dinner", "Sabzi", "Sabzi", "Aloo gobi", { frequency: "rarely" }),
  D("Chole", "Dinner", "Dal", "Rajma/Chole", "Chole", { frequency: "1/week" }), D("Curd rice", "Dinner", "Curd", "Curd", null, { frequency: "sometimes" }),
  D("Moong dal khichdi", "Dinner", "Khichdi", "Khichdi", "Moong dal khichdi"),
  D("Idli", "Agastya's tiffin", "Idli", "Idli", "Idli"), D("Sambar", "Agastya's tiffin", "Rice curry", "Sambar"), D("Rice", "Agastya's tiffin", "Rice", "Rice"),
  D("Bhindi", "Agastya's tiffin", "Sabzi", "Sabzi", "Bhindi sabzi"), D("Upma", "Agastya's tiffin", "Upma", "Upma", null, { frequency: "sometimes" }),
];

/** The family's own rules the run saved (the profiles' rules are made by saveProfile). */
export const Y_RULES: RuleInput[] = [
  { hard: false, what: "note", who: "appa", slots: ["Lunch", "Dinner"], items: ["rice"], quote: "lunch and dinner he needs less rice", words: "less rice" },
  { hard: false, what: "swap", who: "appa", slots: ["Breakfast"], items: ["dosa"], targets: [{ type: "kind", kind: "Dosa" }], to: "ragi dosa or oats", frequency: "sometimes",
    quote: "maybe a ragi dosa or oats instead of the regular dosa" },
  { hard: true, what: "avoid", who: "appa", slots: ["Dinner"], items: ["rice"], targets: [{ type: "kind", kind: "Rice" }, { type: "ingredient", tag: "white_rice" }], quote: "no rice" },
  { hard: false, what: "note", who: "appa", slots: ["Dinner"], items: ["phulka"], quote: "appa at night just two phulkas", words: "two phulkas" },
  { hard: true, what: "fasting", who: "appa", slots: ["Breakfast", "Lunch"], days: ["Thu"], fast: "total", quote: "appa fasts on thursdays till evening" },
  { hard: false, what: "note", who: "appa", slots: ["Dinner"], days: ["Thu"], quote: "then just a light dinner", words: "light dinner" },
  { hard: true, what: "cap", slots: ["Lunch"], per_meal: 2, quote: "does breakfast and maybe two lunch dishes" },
  { hard: false, what: "note", who: "appa", frequency: "2/week", quote: "millets couple times a week would be good for him", words: "some millets" },
  { hard: false, what: "note", who: "Agastya", slots: ["Agastya's tiffin"], quote: "not too spicy" },
];
const APPA = "for his lunch and dinner, ankita usually makes a separate portion for him - less rice, less salt, the whole thing. and yeah millets couple times a week would be good for him, like ragi or something";
const AGASTYA = "no nuts at all for agastya - the school is super strict about it so we just avoid anything with nuts completely, even traces and all that";
const said = (quote: string) => ({ quote, said_by: "Shiva", said_at: "2026-11-27T20:36:05.333Z", source: "chat" as const, confirmed: true });

/** The run's setup as rows in a fresh planner. */
export function loadYShivaFamily(db: Db, emit: Emit, sqlite: { query: (q: string) => { run: (...a: any[]) => unknown } }): void {
  commit(db, emit, (tx, ch) => {
    savePerson(tx, { name: "Shiva", group: "adult", relationship: "self" }, "t", ch);
    savePerson(tx, { name: "appa", relationship: "father" }, "t", ch);
    savePerson(tx, { name: "Ankita" }, "t", ch);
    savePerson(tx, { name: "Agastya", group: "child" }, "t", ch);
    saveProfile(tx, { who: "appa", health: ["diabetic", "low_salt"], likes: ["ragi dosa", "oats", "millets", "ragi"], separate_plate: true, said: said(APPA) }, "t", ch);
    saveProfile(tx, { who: "Agastya", never: ["nuts"], said: said(AGASTYA) }, "t", ch);
    for (const s of SLOTS) upsertSlot(tx, s, "t", ch);
    for (const d of DISHES) upsertLibrary(tx, d, "t", ch);
    for (const r of Y_RULES) addRule(tx, r, "t", ch);
  });
  getHouse(db);
  sqlite.query("UPDATE house SET cuisines = ?, cook_name = ?, cook_days = ?, cook_arrival = ?").run(JSON.stringify(["karnataka", "south"]), "Lakshmi", "[]",
    JSON.stringify([{ at: "07:30", meals: ["Breakfast", "Lunch"] }, { at: "18:00", meals: ["Dinner"] }]));
}

/** A fake model for planning the fixture's week: every dish read with nothing in it, its recipe a pinch of salt. */
export async function yPlanModel(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("carefully")) return ok({ dishes: user.dishes.map((d: string) => ({ dish: d, has: [] })) });
  if (p.includes("contain")) return ok({});
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}
