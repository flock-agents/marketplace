// A saved plan's score (design 07), for tests and the harness, never shown to the family: each meal's gates, scores, overall
// and reasons, and the plan's mean. `scorePlan(db, range)` reads the plan as saved; GET /api/plan/score?from&to answers it.
import type { Hono } from "hono";
import { addDays } from "../dates";
import type { Db } from "../family";
import { houseCuisines, kitchenCooks } from "../makePlan";
import { readHousehold, type PlanDay } from "../planDays";
import { slotFacts, type Week } from "../planChecks";
import { listLibrary, listRules, listSlotDays, listSlots, slotHistory, type SlotDay } from "../slotStore";
import { scoreContext } from "./context";
import { planMean, scoreMeal } from "./mealScore";
import type { MealScore } from "./types";
import { mealViews, type PlannedMeal } from "./views";

export type PlanScore = { from: string; to: string; meals: MealScore[]; mean: number };
/** How many days a score may cover at once, and how far back repeats are read. */
export const SCORE_DAYS_MAX = 31;
const LOOK_BACK = 7;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A saved slot-day as the plan's checks read it: kept as it is. */
const planDayOf = (d: SlotDay): PlanDay => ({ date: d.date!, slot: d.slot, people: d.people, guests: d.guests, occasion: d.occasion, new_dishes_allowed: d.new_dishes_allowed,
  skip: d.skip, edited: d.edited, fixed: true, why: [], fasting: [], dishes: d.dishes.map((x) => x.dish), note: d.note });
const plannedOf = (d: SlotDay): PlannedMeal => ({ day: planDayOf(d), dishes: d.dishes.map((x) => ({ name: x.dish, new: x.new, not_for: x.not_for, for_people: x.for_people, note: x.note })) });

/** The plan from `from` to `to` (inclusive) as saved, scored. `household`: Flock's household facts (weekday patterns), when known. */
export function scorePlan(db: Db, range: { from: string; to: string }, o: { household?: unknown; today?: string } = {}): PlanScore {
  const slots = listSlots(db), library = listLibrary(db), rules = listRules(db);
  const saved = listSlotDays(db, { from: addDays(range.from, -LOOK_BACK), to: range.to }).filter((d) => !!d.date);
  const inRange = saved.filter((d) => d.date! >= range.from);
  const days = inRange.map(planDayOf);
  const w: Week = { days, rules, library, facts: new Map(), done: new Set(slots.map((s) => s.name.toLowerCase())), newDishes: new Map(),
    slots: new Map(slots.map((s) => [s.name.toLowerCase(), slotFacts(s, library, slotHistory(db, s.name, range.from))])) };
  const ctx = scoreContext(db, { slots, cooks: kitchenCooks(db), weekly: readHousehold(o.household).weekly, cuisines: houseCuisines(db) });
  const views = mealViews({ w, meals: inRange.map(plannedOf), past: saved.filter((d) => d.date! < range.from).map((d) => ({ date: d.date!, slot: d.slot, dishes: d.dishes.map((x) => x.dish) })),
    ...ctx, today: o.today ?? null });
  const meals = views.map((v) => scoreMeal(v, ctx.profile));
  return { from: range.from, to: range.to, meals, mean: planMean(meals) };
}

/** GET /api/plan/score?from&to: the plan's score, for tests and the harness. `household`: Flock's household facts, fresh. */
export function mountScoreRoute(hono: Hono<any>, db: Db, opts: { household?: () => Promise<unknown> } = {}) {
  hono.get("/api/plan/score", async (c) => {
    const from = c.req.query("from") ?? "", to = c.req.query("to") ?? from;
    if (!DATE.test(from) || !DATE.test(to) || to < from) return c.json({ ok: false, reason: "from and to are dates (YYYY-MM-DD), from first" }, 400);
    if (to > addDays(from, SCORE_DAYS_MAX - 1)) return c.json({ ok: false, reason: `at most ${SCORE_DAYS_MAX} days at once` }, 400);
    const household = opts.household ? await opts.household().catch(() => null) : null;
    return c.json({ ok: true, ...scorePlan(db, { from, to }, { household }) });
  });
}
