// The planner put together: the stores, the model ask, the cycle and the routes behind the Butler's planning ops. Everything is
// handed in (database, model, clock, household facts), so a test builds the same app with fakes.
import type { Hono } from "hono";
import { todayStr } from "../dates";
import { dishNotes } from "../dishBook";
import { setting, type Db, type Emit } from "../family";
import type { WeekDeps } from "../meals";
import { weekLink } from "../messages";
import { NO_DECIDE, type Decide, type ModelCall } from "../model";
import { askWith } from "./ask";
import { decisionScorer } from "./decide";
import { llmScorer } from "./score";
import type { Scoring } from "./tiers";
import { cycle, type Cycle } from "./cycle";
import { householdStore } from "./householdStore";
import { planStore } from "./planStore";
import { mountCoreRoutes } from "./routes";
import { openSetupQuestions } from "./setup";

export type PlannerDeps = { db: Db; emit: Emit; model: ModelCall; basePath: string; household: () => Promise<unknown>; now: () => Date;
  /** How plans are scored (tiers.ts Scoring); balanced unless set. `decide`: the decision model, for "decide". */
  scoring?: Scoring; decide?: Decide; log?: (line: string) => void };
export type Planner = { week: WeekDeps; cycle: Cycle };

export function mountPlanner(hono: Hono<any>, d: PlannerDeps): Planner {
  const households = householdStore(d.db, d.emit);
  const plans = planStore(d.db, d.emit);
  const log = d.log ?? ((l: string) => console.log(`[planner] ${l}`));
  const ask = askWith(d.model);
  const score = d.scoring === "decide" ? decisionScorer(d.decide ?? NO_DECIDE, ask) : llmScorer(ask);
  const run = cycle({
    households, plans, ask, score, today: () => todayStr(d.now()), link: (w) => weekLink(d.basePath, w),
    newDishesPerWeek: () => Number(setting(d.db, "new_dishes_per_week")) || 0, dishNotes: () => dishNotes(d.db),
    openQuestions: openSetupQuestions, log,
  });
  mountCoreRoutes(hono, { db: d.db, cycle: run, households, plans, household: d.household, now: d.now });
  return { week: { plans, households }, cycle: run };
}
