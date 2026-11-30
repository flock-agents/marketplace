// A saved plan's score (design 07), for tests and the harness, never shown to the family: each meal's gates, scores, overall
// and reasons, and the plan's mean. `scorePlan(db, range)` reads the plan as saved; GET /api/plan/score?from&to answers it.
import { useHouseholdCatalog } from "../householdCatalog";
import type { Hono } from "hono";
import { addDays, weekdayOf } from "../dates";
import type { Db } from "../family";
import { houseCuisines, kitchenCooks } from "../makePlan";
import { lunchSaidIn, readHousehold, withLunchSaid, type PlanDay } from "../planDays";
import { asc } from "drizzle-orm";
import { house } from "../db/schema";
import { slotFacts, type Week } from "../planChecks";
import { listDishFrequencies, withJudgedFrequency } from "../habits";
import { listLibrary, listRules, listSlotDays, listSlots, slotHistory, type Slot, type SlotDay } from "../slotStore";
import { scoreContext } from "./context";
import { listDishWork } from "../blocks";
import { planMean, scoreMeal } from "./mealScore";
import { profileAt } from "../exceptions";
import type { MealScore } from "./types";
import { mealViews, type PlannedMeal } from "./views";

export type PlanScore = { from: string; to: string; meals: MealScore[]; mean: number };
/** A plan's score as log lines (round 12: runs show it): each meal's overall, its gates and its people, then each person's
 *  lowest. */
export function scoreLines(s: PlanScore): string[] {
  const lines = s.meals.map((m) => `score ${m.date} ${m.slot}: ${m.overall} ${m.gates.map((g) => `${g.gate}:${g.ok ? "ok" : `FAIL(${g.reason})`}`).join(" ")} people ${Object.entries(m.scores.person).map(([p, v]) => `${p}=${v}`).join(", ")}`);
  const low = new Map<string, number>();
  for (const m of s.meals) for (const [p, v] of Object.entries(m.scores.person)) low.set(p, Math.min(low.get(p) ?? 10, v));
  return [...lines, `score ${s.from}..${s.to}: mean ${s.mean}; lowest per person ${[...low].map(([p, v]) => `${p}=${v}`).join(", ")}`];
}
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
  useHouseholdCatalog(db);
  const slots = listSlots(db), library = withJudgedFrequency(listLibrary(db), listDishFrequencies(db)), rules = listRules(db);
  const saved = listSlotDays(db, { from: addDays(range.from, -LOOK_BACK), to: range.to }).filter((d) => !!d.date);
  const inRange = saved.filter((d) => d.date! >= range.from);
  const days = inRange.map(planDayOf);
  const w: Week = { days, rules, library, facts: new Map(), done: new Set(slots.map((s) => s.name.toLowerCase())), newDishes: new Map(), work: listDishWork(db),
    slots: new Map(slots.map((s) => [s.name.toLowerCase(), slotFacts(s, library, slotHistory(db, s.name, range.from))])) };
  // The household's weekdays as the plan reads them: Flock's facts with the weekday lunch said in setup (the plan's own view).
  const state = (() => { try { return db.select({ s: house.setup_state }).from(house).orderBy(asc(house.created_at)).limit(1).get()?.s ?? null; } catch { return null; } })();
  const weekly = withLunchSaid(readHousehold(o.household), lunchSaidIn(state)).weekly;
  const ctx = scoreContext(db, { slots, cooks: kitchenCooks(db), weekly, cuisines: houseCuisines(db) });
  const views = mealViews({ w, meals: inRange.map(plannedOf), past: saved.filter((d) => d.date! < range.from).map((d) => ({ date: d.date!, slot: d.slot, dishes: d.dishes.map((x) => x.dish) })),
    ...ctx, today: o.today ?? null });
  const meals = [...views.map((v) => scoreMeal(v, profileAt(ctx.profile, ctx.exceptions ?? [], v.date, v.slot, v.window.cook ?? null))), ...missingBoxes(slots, inRange, range)];
  return { from: range.from, to: range.to, meals, mean: planMean(meals) };
}

/** A box said for a day (a school tiffin, Mon to Fri) with nothing planned on a day the plan holds: a meal failed for its people
 *  (round 12: the scorer never saw a missing tiffin). */
export function missingBoxes(slots: Slot[], saved: SlotDay[], range: { from: string; to: string }): MealScore[] {
  const planned = new Set(saved.map((d) => d.date!));
  const out: MealScore[] = [];
  for (const s of slots.filter((x) => x.kind === "custom" && x.usual_people.length && x.days.length)) {
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      if (!planned.has(d) || !s.days.includes(weekdayOf(d))) continue;
      const at = saved.find((x) => x.date === d && x.slot === s.name);
      if (at && (at.skip || at.dishes.length)) continue;
      if (at && !at.people.length) continue;
      const who = s.usual_people;
      out.push({ date: d, slot: s.name, valid: false, overall: 0, weights: { household: 0, people: 0, variety: 0, ease: 0 },
        gates: [{ gate: "full_plate", ok: false, reason: `${who.join(", ")}: nothing in ${s.name}`, who }], scores: { household: 0, people: 0, variety: 0, ease: 0, person: Object.fromEntries(who.map((p) => [p, 0])) },
        reasons: [`gate full_plate: nothing planned for ${s.name}`] });
    }
  }
  return out;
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
