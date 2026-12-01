// Step 2, Plan (and Revise): the model plans the meals asked, with the rest of the range as fixed context. Code keeps every asked
// meal as the model gave it, dish names included; the catalog is only a list of ideas in the prompt.
import type { Ask, Asked } from "./ask";
import { IDEAS_TEXT } from "./catalog";
import { householdText, mealsText } from "./context";
import { mealKey, type Household, type Plate, type PlannedMeal } from "./types";

/** A meal to plan: its date and name, what the family wants there (feedback), and why the last round failed (revise). */
export type Target = { date: string; meal: string; want?: string | null; why?: string[] };
export type PlanResult = { meals: PlannedMeal[]; newToFamily: string[] };

export const PLAN_SYSTEM = `You plan a family's meals. Plan exactly the meals asked, from what you know of this household: their tree
(groups and people with their needs and presence), routine (meals, who eats where, the cook's visits and time, meals out), and
requirements (hard ones always kept; soft ones as asked, with their counts). Return JSON.

How a meal is planned:
- A meal is one set of dishes cooked together. Each plate takes its dishes from that set. Give one plate to the household node for the
  shared plate, and a plate to a group or person only when theirs differs (their own needs, a box). Someone's own dish (ragi dosa for
  a diabetic elder, a light dinner after a fast) is one more dish of that meal, on their plate only.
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
- A meal eaten out or ordered in has status eat_out or order_in and no dishes. A meal nobody eats has status skip.
- Fit the cook: count the real work of each visit (one dough for roti and paratha, one pot of rice for rice and curd rice) against
  the time the family said the cook has.
- Variety: no dish two days running or at lunch and dinner the same day; no main food twice in a day (potato three ways); a dish the
  family swapped out does not come back; repeats the family asked for ("rajma twice a week") are kept.
- Mostly the family's own dishes (from their words and history); new dishes only as many as the setting allows.
- note on a plate: a short plain kitchen note ("two phulkas, no rice"), only when needed. Never rule text, reasons or scores.
- When a meal comes with "family wants" or "failed because", that is what to fix there.
- new_to_family: the dishes you planned that this family has not mentioned or had before.`;

const PLATE = { type: "object", properties: { who: { type: "string" }, dishes: { type: "array", items: { type: "string" } }, packed: { type: "boolean" }, note: { type: "string" } },
  required: ["who", "dishes"] };
export const PLAN_SCHEMA = {
  type: "object",
  properties: {
    meals: { type: "array", items: { type: "object", properties: {
      date: { type: "string" }, meal: { type: "string" }, status: { type: "string", enum: ["cook", "eat_out", "order_in", "skip"] }, cook: { type: "string" },
      dishes: { type: "array", items: { type: "string" } }, plates: { type: "array", items: PLATE }, note: { type: "string" } },
      required: ["date", "meal", "status", "dishes", "plates"] } },
    new_to_family: { type: "array", items: { type: "string" } },
  },
  required: ["meals"],
};

export type PlanInput = {
  household: Household; today: string; targets: Target[]; fixed: PlannedMeal[]; history: PlannedMeal[];
  dishNotes: string[]; newDishesPerWeek: number;
};

function targetLine(t: Target): string {
  return [`- ${t.date} ${t.meal}`, t.want ? `  family wants: ${t.want}` : null, ...(t.why ?? []).map((w) => `  failed because: ${w}`)].filter(Boolean).join("\n");
}

export function planPrompt(i: PlanInput): { system: string; user: string; schema: object } {
  const user = [
    `Today: ${i.today}. New dishes allowed this week: about ${i.newDishesPerWeek}.`, "",
    "Household:", householdText(i.household), "",
    "Meals to plan:", ...i.targets.map(targetLine), "",
    "Other meals in this range (fixed, for context only, do not return them):", mealsText(i.fixed), "",
    "Recent meals (history):", mealsText(i.history), "",
    ...(i.dishNotes.length ? ["What the family said about dishes before:", ...i.dishNotes, ""] : []),
    "Dish ideas (optional, by kind):", IDEAS_TEXT,
  ].join("\n");
  return { system: PLAN_SYSTEM, user, schema: PLAN_SCHEMA };
}

type RawMeal = { date?: string; meal?: string; status?: string; cook?: string; dishes?: string[]; plates?: Partial<Plate>[]; note?: string };
type RawPlan = { meals?: RawMeal[]; new_to_family?: string[] };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const STATUSES = new Set(["cook", "eat_out", "order_in", "skip"]);

const name = (d: unknown): string => str(d);

function mealOf(m: RawMeal): PlannedMeal {
  const status = (STATUSES.has(str(m.status)) ? str(m.status) : "cook") as PlannedMeal["status"];
  const plates: Plate[] = (Array.isArray(m.plates) ? m.plates : []).filter((p) => str(p?.who)).map((p) => ({
    who: str(p.who), dishes: (Array.isArray(p.dishes) ? p.dishes : []).map(name).filter(Boolean),
    ...(p.packed ? { packed: true } : {}), ...(str(p.note) ? { note: str(p.note) } : {}) }));
  // A meal's dishes are its own list and every plate's: a plate's dish is a dish of that meal.
  const dishes = status === "cook" ? [...new Set([...(Array.isArray(m.dishes) ? m.dishes : []).map(name), ...plates.flatMap((p) => p.dishes)].filter(Boolean))] : [];
  return { date: str(m.date), meal: str(m.meal), status, dishes, plates: status === "cook" ? plates : [], cook: str(m.cook) || null, note: str(m.note) || null };
}

/** Plan the targets. Meals the model returns that were not asked are left out (logged). */
export async function planStep(ask: Ask, i: PlanInput, purpose: "plan" | "revise" = "plan", log: (l: string) => void = () => {}): Promise<Asked<PlanResult>> {
  const r = await ask<RawPlan>(purpose, planPrompt(i));
  if (!r.ok) return r;
  const asked = new Set(i.targets.map(mealKey));
  const meals: PlannedMeal[] = [];
  for (const raw of Array.isArray(r.json.meals) ? r.json.meals : []) {
    const m = mealOf(raw);
    if (!asked.has(mealKey(m))) { log(`plan: ${mealKey(m)} was not asked, left out`); continue; }
    if (!meals.some((x) => mealKey(x) === mealKey(m))) meals.push(m);
  }
  const newToFamily = (Array.isArray(r.json.new_to_family) ? r.json.new_to_family : []).map(name).filter(Boolean);
  return { ok: true, json: { meals, newToFamily } };
}
