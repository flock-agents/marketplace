// Step 2, Plan (and Revise): the model plans the meals asked, with the rest of the range as fixed context. Code keeps every asked
// meal as the model gave it, dish names included; the catalog is only a list of ideas in the prompt.
import type { Ask, Asked } from "./ask";
import { IDEAS_TEXT } from "./catalog";
import { eatersText, householdText, mealsText } from "./context";
import { findingsSection } from "./findings";
import { platesFor, presentAt } from "./presence";
import { mealKey, type Household, type Plate, type PlannedMeal } from "./types";

/** A meal to plan: its date and name, what the family wants there (feedback), and why the last round failed (revise). */
export type Target = { date: string; meal: string; want?: string | null; why?: string[] };
export type PlanResult = { meals: PlannedMeal[]; newToFamily: string[] };

export const PLAN_SYSTEM = `You plan a family's meals. Plan exactly the meals asked, from what you know of this household: their tree
(the household, groups and people, each with its needs: hard ones always kept, soft ones as asked, with their counts; a need marked
everyone holds for everyone at the table while that node is there) and routine (meals, who eats where, the cook's visits and time,
meals out). Return JSON.

How a meal is planned:
- Each meal to plan lists who is eating it (and who is not). Plan for exactly those people, against their own needs and the needs of
  the groups they belong to. Someone who is not at a meal does not shape it: a dish that suits only them does not go there.
- A meal is one set of dishes cooked together ("dishes"), and each person eating it gets a plate: the dishes of that set they eat
  ("plates": one for every person listed as eating, by their id; a group whose members all eat the same may share one plate).
  Plates can differ: something special for a child while the adults eat something lighter; a shared dish is on several plates.
  Someone's own dish (ragi dosa for a diabetic elder, a light dinner after a fast) is one more dish of that meal, on their plate
  only. Cook no dish that is on nobody's plate.
- When people at a meal need different things, prefer one shared base with small variations per person over separate dishes: a
  variation from the same dough, batter or pan costs the cook little (plain phulka for adults on low oil and high protein, and a
  missi roti or paratha for the child from the same dough; a ghee roast dosa from the same batter; a less spicy portion set aside
  before the tempering). Put each person's variation on their own plate.
- Every dish is one specific dish someone can cook from its name, never a category of food. Category: "Dal", "Sabzi",
  "Usual sabji", "Dry sabzi", "Curry", "Gravy", "Rice dish", "Salad", "Snack", "Some poriyal", "Egg dish". Dish: "Moong dal",
  "Toor dal tadka", "Bhindi sabzi", "Aloo gobi", "Beans poriyal", "Jeera rice", "Kachumber salad", "Egg bhurji". When the family's
  words are categories ("roti, sabzi and dal"), pick a specific dish of each kind from their words, their history or what suits
  them. Plain staples eaten as they are ("Phulka", "Steamed rice", "Curd") are dishes. A regional or family dish name you do not
  know is a dish. The dish ideas at the end are only ideas: use the family's own dishes first, and any real dish that fits them.
- Sambar, rasam, dal and gravies are mains; curd, raita, chutney, papad, pickle and salad are sides. A plate is complete with its
  staple (rice or roti), a main and what the family usually adds.
- A packed plate (packed: true) is a box, only on the days that person carries one. A young child's school box is one simple dish
  that travels well (no gravy that can leak), unless the family said otherwise.
- Anyone away, fasting through a meal or not home gets no plate there; after a fast their plate is light and their own.
- Visitors and anyone with a diet: nothing on their plate they cannot eat; if the household's dish does not suit them, they get
  their own dish in the meal.
- A meal eaten out or ordered in has status eat_out or order_in and no dishes; the leftovers of the meal before, leftovers. A meal
  nobody eats has status skip.
- Fit the cook: count the real work of each visit against the time the family said the cook has. What shares a dough, batter, pan
  or pot is one piece of work (roti and a paratha from the same dough, rice and curd rice from one pot); a dish with its own
  separate preparation is more.
- Variety: no dish two days running or at lunch and dinner the same day; no main food twice in a day (potato three ways); a dish the
  family swapped out does not come back; repeats the family asked for ("rajma twice a week") are kept.
- Mostly the family's own dishes (from their words and history); new dishes only as many as the setting allows.
- Standing needs and preferences ("less oil", "extra ghee on her chapati", "low spice") are kept by the dishes you choose and
  are never written as notes: the cook knows them. A note goes on a person's plate only when that plate at this meal differs from
  the others: their own dish, or a one-off instruction for this meal only ("two phulkas, no rice" where the others have rice).
  No other notes: no reminders, no prep notes ("soak the rajma overnight"), no cooking tips, no notes on a meal. Never rule
  text, reasons or scores.
- Each meal to plan is listed by its id ("2026-12-02|Breakfast"): return every one of them, each with that exact id.
- When a meal comes with "family wants" or "failed because", that is what to fix there.
- Findings, when given, are automatic observations from code (repeats across the plan), not rules; they may be wrong or not
  matter. Use them to keep the meals you plan from repeating what is already there.
- new_to_family: the dishes you planned that this family has not mentioned or had before.`;

const PLATE = { type: "object", properties: { who: { type: "string" }, dishes: { type: "array", items: { type: "string" } }, packed: { type: "boolean" }, note: { type: "string" } },
  required: ["who", "dishes"] };
export const PLAN_SCHEMA = {
  type: "object",
  properties: {
    meals: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, date: { type: "string" }, meal: { type: "string" }, status: { type: "string", enum: ["cook", "eat_out", "order_in", "leftovers", "skip"] }, cook: { type: "string" },
      dishes: { type: "array", items: { type: "string" } }, plates: { type: "array", items: PLATE } },
      required: ["id", "status", "dishes", "plates"] } },
    new_to_family: { type: "array", items: { type: "string" } },
  },
  required: ["meals"],
};

export type PlanInput = {
  household: Household; today: string; targets: Target[]; fixed: PlannedMeal[]; history: PlannedMeal[];
  dishNotes: string[]; newDishesPerWeek: number;
  /** Code's automatic observations about the plan as it is (repeats). */
  findings?: string[];
};

/** A target's id, as the prompt names it and the answer gives it back. */
export const targetId = (t: Pick<Target, "date" | "meal">): string => `${t.date}|${t.meal}`;
/** A meal's key for matching: its date and its name, trimmed and in lower case. */
const looseKey = (date: string, meal: string): string => `${date.trim()}|${meal.trim().toLowerCase()}`;

function targetLine(h: Household, t: Target): string {
  return [`- ${targetId(t)}`, `  ${eatersText(h, t.date, t.meal)}`, t.want ? `  family wants: ${t.want}` : null, ...(t.why ?? []).map((w) => `  failed because: ${w}`)].filter(Boolean).join("\n");
}

export function planPrompt(i: PlanInput): { system: string; user: string; schema: object } {
  const user = [
    `Today: ${i.today}. New dishes allowed this week: about ${i.newDishesPerWeek}.`, "",
    "Household:", householdText(i.household), "",
    "Meals to plan:", ...i.targets.map((t) => targetLine(i.household, t)), "",
    "Other meals in this range (fixed, for context only, do not return them):", mealsText(i.fixed), "",
    "Recent meals (history):", mealsText(i.history), "",
    ...findingsSection(i.findings ?? []),
    ...(i.dishNotes.length ? ["What the family said about dishes before:", ...i.dishNotes, ""] : []),
    "Dish ideas (optional, by kind):", IDEAS_TEXT,
  ].join("\n");
  return { system: PLAN_SYSTEM, user, schema: PLAN_SCHEMA };
}

type RawMeal = { id?: string; date?: string; meal?: string; status?: string; cook?: string; dishes?: string[]; plates?: Partial<Plate>[] };
type RawPlan = { meals?: RawMeal[]; new_to_family?: string[] };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const STATUSES = new Set(["cook", "eat_out", "order_in", "leftovers", "skip"]);

const name = (d: unknown): string => str(d);

function mealOf(m: RawMeal): PlannedMeal {
  const status = (STATUSES.has(str(m.status)) ? str(m.status) : "cook") as PlannedMeal["status"];
  const plates: Plate[] = (Array.isArray(m.plates) ? m.plates : []).filter((p) => str(p?.who)).map((p) => ({
    who: str(p.who), dishes: (Array.isArray(p.dishes) ? p.dishes : []).map(name).filter(Boolean),
    ...(p.packed ? { packed: true } : {}), ...(str(p.note) ? { note: str(p.note) } : {}) }));
  // A meal's dishes are its own list and every plate's: a plate's dish is a dish of that meal.
  const dishes = status === "cook" ? [...new Set([...(Array.isArray(m.dishes) ? m.dishes : []).map(name), ...plates.flatMap((p) => p.dishes)].filter(Boolean))] : [];
  return { date: str(m.date), meal: str(m.meal), status, dishes, plates: status === "cook" ? plates : [], cook: str(m.cook) || null, note: null };
}

/** A cooked meal's plates, one per person eating it: their own plate, else their group's, else the shared one the model gave. */
export function perPerson(m: PlannedMeal, h: Household): PlannedMeal {
  if (m.status !== "cook") return m;
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal);
  return present.length ? { ...m, plates: platesFor(m, present, h.tree) } : m;
}

/** The targets the model's meals answer, each meal under its target's own date and name: matched by the id given, else by its
 *  date and meal name (trimmed, any case). Meals that answer no target are counted, never saved. */
function matchMeals(raw: RawMeal[], targets: Target[]): { meals: PlannedMeal[]; stray: string[] } {
  const byId = new Map(targets.map((t) => [targetId(t), t]));
  const byLoose = new Map(targets.map((t) => [looseKey(t.date, t.meal), t]));
  const meals: PlannedMeal[] = [], stray: string[] = [];
  for (const r of raw) {
    const [idDate, idMeal] = str(r.id).split("|");
    const t = byId.get(str(r.id)) ?? byLoose.get(looseKey(idDate ?? "", idMeal ?? "")) ?? byLoose.get(looseKey(str(r.date), str(r.meal)));
    if (!t) { stray.push(str(r.id) || `${str(r.date)} ${str(r.meal)}`); continue; }
    if (meals.some((m) => mealKey(m) === mealKey(t))) continue;
    const m = { ...mealOf(r), date: t.date, meal: t.meal };
    meals.push(m);
  }
  return { meals, stray };
}

/** Plan the targets. A target the answer leaves out (or answers under an id that is none of them) is asked once more, with the
 *  reason and the exact ids; nothing the model planned for a target is dropped. */
export async function planStep(ask: Ask, i: PlanInput, purpose: "plan" | "revise" = "plan", log: (l: string) => void = () => {}): Promise<Asked<PlanResult>> {
  const r = await ask<RawPlan>(purpose, planPrompt(i));
  if (!r.ok) return r;
  const first = matchMeals(Array.isArray(r.json.meals) ? r.json.meals : [], i.targets);
  const newToFamily = (Array.isArray(r.json.new_to_family) ? r.json.new_to_family : []).map(name).filter(Boolean);
  const missing = i.targets.filter((t) => !first.meals.some((m) => mealKey(m) === mealKey(t)));
  const own = (ms: PlannedMeal[]) => ms.map((m) => perPerson(m, i.household));
  if (!missing.length) return { ok: true, json: { meals: own(first.meals), newToFamily } };
  log(`plan: ${missing.length} of ${i.targets.length} meals not answered${first.stray.length ? ` (answered under unknown ids: ${first.stray.join(", ")})` : ""}; asked once more`);
  const again = planPrompt({ ...i, targets: missing });
  const reason = `\n\nYour last answer did not plan these meals${first.stray.length ? ` (it used ids that are not in the list: ${first.stray.join(", ")})` : ""}. Plan each of them now, with its exact id: ${missing.map(targetId).join(", ")}.`;
  const r2 = await ask<RawPlan>(purpose, { ...again, user: again.user + reason });
  if (!r2.ok) return first.meals.length ? { ok: true, json: { meals: own(first.meals), newToFamily } } : r2;
  const second = matchMeals(Array.isArray(r2.json.meals) ? r2.json.meals : [], missing);
  if (second.meals.length < missing.length) log(`plan: ${missing.length - second.meals.length} meals still not answered`);
  return { ok: true, json: { meals: own([...first.meals, ...second.meals]), newToFamily: [...newToFamily, ...(Array.isArray(r2.json.new_to_family) ? r2.json.new_to_family.map(name) : [])] } };
}
