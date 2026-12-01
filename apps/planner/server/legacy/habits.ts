// A person's habit of their own dish (owner, round 16: a dish someone has now and then): one thing for one person, whichever meals
// the family said it at. How often it comes in a week and at which meals it may come are the model's judgement from the family's
// words, kept on the house as typed fields. Code only places it: at most the judged count, at the judged meals, spread over the
// week; whether it goes beside or in place of a dish is the meal's score and the family's word. A call that fails leaves the
// plan's older way (the said share), logged.
import { eq } from "drizzle-orm";
import { house as house_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import { norm } from "./kinds";
import { platesOf } from "./plates";
import type { Change, Rule } from "./slotStore";

/** A habit as judged: about how many times a week, at which of the meals it was said at, and why in a line. */
export type Habit = { times_per_week: number; meals: string[]; why: string };
const TIMES_MAX = 7;

/** One habit: a person and the dishes of their own plates (its meals aside: said at lunch and at dinner, it is one habit). */
export function habitKey(r: Pick<Rule, "who" | "items">): string {
  const dishes = platesOf(r).flatMap((t) => t.parts.map((p) => norm(("dish" in p && (p as { dish?: string }).dish) || ("kind" in p && (p as { kind?: string }).kind) || ""))).filter(Boolean);
  return `${norm(r.who ?? "")}|${[...new Set(dishes)].sort().join("+")}`;
}

export const HABITS_SCHEMA = { type: "object", required: ["habits"], properties: { habits: { type: "array", items: { type: "object", required: ["key", "times_per_week", "meals"],
  properties: { key: { type: "string" }, times_per_week: { type: "number" }, meals: { type: "array", items: { type: "string" } }, why: { type: "string" },
 } } } } };
export const HABITS_SYSTEM = [
  "A family told a meal planner that one person sometimes has their own dish. For each habit given, judge from the family's words about how many times a week it comes and at which of the household's meals (`meals`) it may come. Answer with JSON only: { habits: [{ key, times_per_week, meals, why }] }, every habit given, its key exactly as given.",
  "times_per_week: a number from 0 to 7. meals: names from `meals`, where it may come; all of them when the family did not limit it to some. why: one short line.",
].join("\n");

/** A habit as judged, checked: its meals of the household's, its count within a week. Null when not in shape. */
export function checkedHabit(x: unknown, meals: string[]): Habit | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.times_per_week !== "number" || !Number.isFinite(o.times_per_week) || !Array.isArray(o.meals)) return null;
  const at = meals.filter((m) => (o.meals as unknown[]).some((y) => typeof y === "string" && norm(y) === norm(m)));
  return { times_per_week: Math.max(0, Math.min(TIMES_MAX, Math.round(o.times_per_week * 2) / 2)), meals: at, why: typeof o.why === "string" ? o.why.trim().slice(0, 200) : "" };
}

// ── Kept on the house's setup state, by habit key ──

const stateOf = (db: Db): Record<string, unknown> => { try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s === "object" ? s : {}; } catch { return {}; } };
export function listHabits(db: Db): Map<string, Habit> {
  const v = stateOf(db).habits;
  return new Map(v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).flatMap(([k, h]) => { const x = h as Habit;
    return x && typeof x.times_per_week === "number" && Array.isArray(x.meals) ? [[k, x] as const] : []; }) : []);
}
export function saveHabits(tx: Db, add: Map<string, Habit>, by: string, changes: Change[]): void {
  if (!add.size) return;
  const h = getHouse(tx), state = stateOf(tx), had = state.habits && typeof state.habits === "object" ? state.habits : {};
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, habits: { ...had, ...Object.fromEntries(add) } }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}

/** Which of a habit's days it comes on: at most its count less the days the week has it already, only at its meals, spread over
 *  the week (each pick the day farthest from the ones picked). `days`: its candidate days (date, meal). */
export function placeHabit<T extends { date: string; slot: string }>(h: Habit, days: T[], had: string[]): T[] {
  const n = Math.max(0, Math.ceil(h.times_per_week - 1e-9) - had.length);
  const fits = days.filter((d) => h.meals.some((m) => norm(m) === norm(d.slot)));
  const picked: T[] = [];
  const gap = (d: T) => Math.min(...[...had, ...picked.map((p) => p.date)].map((x) => Math.abs(Date.parse(x) - Date.parse(d.date))), Number.MAX_SAFE_INTEGER);
  while (picked.length < n) {
    const left = fits.filter((d) => !picked.includes(d));
    if (!left.length) break;
    picked.push(left.reduce((a, b) => (gap(b) > gap(a) ? b : a)));
  }
  return picked;
}

// ── How often a family dish comes (owner, round 16: "rajma chawal twice a week"): judged by the model from their words, placed
// by code, in place of the share-word table for their dishes ──

/** A family dish's frequency as judged: about how many times a week, at which of the household's meals. */
export type DishFrequency = { times_per_week: number; meals: string[]; why: string };
export const DISH_FREQ_SCHEMA = { type: "object", required: ["dishes"], properties: { dishes: { type: "array", items: { type: "object", required: ["dish", "times_per_week", "meals"],
  properties: { dish: { type: "string" }, times_per_week: { type: "number" }, meals: { type: "array", items: { type: "string" } }, why: { type: "string" } } } } } };
export const DISH_FREQ_SYSTEM = [
  "A family told a meal planner how often they have some of their dishes. For each dish given, judge from the family's words about how many times a week they have it and at which of the household's meals (`meals`). Answer with JSON only: { dishes: [{ dish, times_per_week, meals, why }] }, every dish given, its name exactly as given.",
  "times_per_week: a number from 0 to 7. meals: names from `meals`, those the family has it at. why: one short line.",
].join("\n");
export function listDishFrequencies(db: Db): Map<string, DishFrequency> {
  const v = stateOf(db).dish_frequency;
  return new Map(v && typeof v === "object" ? Object.entries(v as Record<string, DishFrequency>).filter(([, x]) => x && typeof x.times_per_week === "number" && Array.isArray(x.meals)) : []);
}
export function saveDishFrequencies(tx: Db, add: Map<string, DishFrequency>, by: string, changes: Change[]): void {
  if (!add.size) return;
  const h = getHouse(tx), state = stateOf(tx), had = state.dish_frequency && typeof state.dish_frequency === "object" ? state.dish_frequency : {};
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, dish_frequency: { ...had, ...Object.fromEntries(add) } }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}

/** The family's dishes with each judged frequency as the count the plan and its score read (in memory: the family's word stays
 *  as they said it): so many a week at its judged meals, none at the others. The plan and the saved plan's score read the same. */
export function withJudgedFrequency<T extends { key: string; slot: string; frequency: unknown }>(library: T[], judged: Map<string, DishFrequency>): T[] {
  return library.map((d) => { const f = judged.get(d.key);
    return f && f.meals.length ? { ...d, frequency: f.meals.some((m) => norm(m) === norm(d.slot)) ? `${Math.round(f.times_per_week)}/week` : "0/week" } : d; });
}
