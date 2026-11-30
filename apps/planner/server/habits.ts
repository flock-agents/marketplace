// A person's habit of their own dish (owner, round 16: "curd rice when he's tired"): one thing for one person, whichever meals
// the family said it at. How often it comes in a week and at which meals it fits are the model's judgement, from the family's
// words and the person's situation (a child at school with a box is not tired at lunch), kept on the house as typed fields.
// Code only places it: at most the judged count, never twice on one day, only at the judged meals; a call that fails leaves
// the plan's older way (the said share), logged.
import { eq } from "drizzle-orm";
import { house as house_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import { catalogKind, norm } from "./kinds";
import { platesOf } from "./plates";
import type { Change, Rule } from "./slotStore";

/** A habit as judged: about how many times a week, at which of the meals it was said at, and why in a line. */
export type Habit = { times_per_week: number; meals: string[]; why: string;
  /** The family's dish kinds the own dish stands in for at that meal (curd rice for the family's rice: never both on the plate). */ covers?: string[] };
const TIMES_MAX = 7;

/** One habit: a person and the dishes of their own plates (its meals aside: said at lunch and at dinner, it is one habit). */
export function habitKey(r: Pick<Rule, "who" | "items">): string {
  const dishes = platesOf(r).flatMap((t) => t.parts.map((p) => norm(("dish" in p && (p as { dish?: string }).dish) || ("kind" in p && (p as { kind?: string }).kind) || ""))).filter(Boolean);
  return `${norm(r.who ?? "")}|${[...new Set(dishes)].sort().join("+")}`;
}

export const HABITS_SCHEMA = { type: "object", required: ["habits"], properties: { habits: { type: "array", items: { type: "object", required: ["key", "times_per_week", "meals"],
  properties: { key: { type: "string" }, times_per_week: { type: "number" }, meals: { type: "array", items: { type: "string" } }, why: { type: "string" },
    covers: { type: "array", items: { type: "string" } } } } } } };
export const HABITS_SYSTEM = [
  "A family told a meal planner that one person sometimes has their own dish in place of, or beside, the family's meal. For each habit given, judge from their words and the person's situation about how many times a week it really comes, and at which of the given meals it fits. Answer with JSON only: { habits: [{ key, times_per_week, meals, why }] }, every habit given, its key exactly as given.",
  "covers: the kinds of the family's dishes (from `kinds`) the own dish stands in for on that person's plate (a rice dish for the plain rice).",
  "times_per_week: a number from 0 to 7, how often in a usual week (a habit said for when someone is tired or unwell is now and then, not every day). meals: only meals from `meals_said` where it fits that person's day (someone away at school or work with a box at a meal does not have it at home then). why: one short line.",
].join("\n");

/** A habit as judged, checked: its meals only of those it was said at, its count within a week. Null when not in shape. */
export function checkedHabit(x: unknown, mealsSaid: string[]): Habit | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.times_per_week !== "number" || !Number.isFinite(o.times_per_week) || !Array.isArray(o.meals)) return null;
  const meals = mealsSaid.filter((m) => (o.meals as unknown[]).some((y) => typeof y === "string" && norm(y) === norm(m)));
  const covers = Array.isArray(o.covers) ? o.covers.flatMap((k) => (typeof k === "string" && catalogKind(k) ? [catalogKind(k)!.name] : [])) : [];
  return { times_per_week: Math.max(0, Math.min(TIMES_MAX, Math.round(o.times_per_week * 2) / 2)), meals, why: typeof o.why === "string" ? o.why.trim().slice(0, 200) : "", ...(covers.length ? { covers } : {}) };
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

/** Which of a habit's days it comes on: at most its count less the days the week has it already, only at its meals, never two
 *  on one day, spread over the week (each pick the day farthest from the ones picked). `days`: its candidate days (date, meal). */
export function placeHabit<T extends { date: string; slot: string }>(h: Habit, days: T[], had: string[]): T[] {
  const n = Math.max(0, Math.ceil(h.times_per_week - 1e-9) - had.length);
  const fits = days.filter((d) => h.meals.some((m) => norm(m) === norm(d.slot)) && !had.includes(d.date));
  const picked: T[] = [];
  const gap = (d: T) => Math.min(...[...had, ...picked.map((p) => p.date)].map((x) => Math.abs(Date.parse(x) - Date.parse(d.date))), Number.MAX_SAFE_INTEGER);
  while (picked.length < n) {
    const left = fits.filter((d) => !picked.some((p) => p.date === d.date));
    if (!left.length) break;
    picked.push(left.reduce((a, b) => (gap(b) > gap(a) ? b : a)));
  }
  return picked;
}
