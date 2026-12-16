// A plan or revise answer read as the loop takes it, and target-gap helpers: shared by the nutrition evals (eval-nutrition.ts,
// eval-nutrition-plan.ts). Pure over app types.
import type { Gap } from "../../server/core/nutrition";
import { perPerson } from "../../server/core/plan";
import type { Household, PlannedMeal } from "../../server/core/types";

/** A model plan/revise answer's meals as the loop takes them (planStep's reading, simply): each plate, the meal's dishes. */
export function answerMeals(json: any, h: Household, keys: Set<string>): PlannedMeal[] {
  const out = new Map<string, PlannedMeal>();
  for (const r of Array.isArray(json?.meals) ? json.meals : []) {
    const [idDate, idMeal] = String(r?.id ?? "").split("|");
    const date = String(r?.date ?? idDate ?? "").trim(), meal = String(r?.meal ?? idMeal ?? "").trim();
    const key = [...keys].find((k) => k.toLowerCase() === `${date}|${meal}`.toLowerCase());
    if (!key || out.has(key)) continue;
    const status = typeof r.status === "string" && r.status ? r.status : "cook";
    const plates = (Array.isArray(r.plates) ? r.plates : []).filter((p: any) => p?.who).map((p: any) => ({ who: String(p.who), dishes: (Array.isArray(p.dishes) ? p.dishes : []).map(String) }));
    const dishes = status === "cook" ? [...new Set([...(Array.isArray(r.dishes) ? r.dishes.map(String) : []), ...plates.flatMap((p: any) => p.dishes)])] : [];
    const [d, m] = key.split("|");
    out.set(key, perPerson({ date: d, meal: m, status, dishes, plates: status === "cook" ? plates : [], cook: null, note: null } as PlannedMeal, h));
  }
  return [...out.values()];
}
export const dishesOf = (json: any): string[] => (Array.isArray(json?.meals) ? json.meals : []).flatMap((m: any) => [...(Array.isArray(m?.dishes) ? m.dishes : []), ...(Array.isArray(m?.plates) ? m.plates.flatMap((p: any) => (Array.isArray(p?.dishes) ? p.dishes : [])) : [])]).map(String);
export const gapId = (g: Gap) => `${g.who}|${g.date}|${g.target.nutrient}`;
export const distance = (g: Gap) => (g.target.min !== null && g.target.min !== undefined && g.have < g.target.min ? g.target.min - g.have : g.have - (g.target.max ?? g.have));

