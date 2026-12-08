// The planner put together: the stores, the model ask, the cycle and the routes behind the Butler's planning ops. Everything is
// handed in (database, model, clock, household facts), so a test builds the same app with fakes.
import type { Hono } from "hono";
import { householdClock, localStamp, todayStr } from "../dates";
import { dishNotes, rateDishes } from "../dishBook";
import { setting, type Db, type Emit } from "../family";
import type { WeekDeps } from "../meals";
import { weekLink } from "../messages";
import { NO_DECIDE, type Decide, type ModelCall } from "../model";
import { askWith } from "./ask";
import { decisionScorer } from "./decide";
import { llmScorer } from "./score";
import { scorerOf, type ScorerKind } from "./tiers";
import { cycle, type Cycle } from "./cycle";
import { householdStore } from "./householdStore";
import { planStore } from "./planStore";
import { mountCoreRoutes } from "./routes";
import { householdFacts, interviewOpen, openSetupQuestions, setupStatus } from "./setup";

export type PlannerDeps = { db: Db; emit: Emit; model: ModelCall; basePath: string; household: () => Promise<unknown>; now: () => Date;
  /** Keep a setting the family said in chat (the kit's settings.learn). */ learn: (key: string, value: unknown) => void;
  /** Flock's decision model (`platform.model.decide`), for the decision scorer. */ decide?: Decide;
  /** Who scores (tiers.ts): the tier table or PLANNER_SCORER unless given. */ scorer?: ScorerKind;
  log?: (line: string) => void };
export type Planner = { week: WeekDeps; cycle: Cycle };

export function mountPlanner(hono: Hono<any>, d: PlannerDeps): Planner {
  const households = householdStore(d.db, d.emit);
  const plans = planStore(d.db, d.emit);
  const log = d.log ?? ((l: string) => console.log(`[planner] ${l}`));
  const ask = askWith(d.model);
  const score = (d.scorer ?? scorerOf()) === "decide" ? decisionScorer(d.decide ?? NO_DECIDE, ask, log) : llmScorer(ask);
  const run = cycle({
    households, plans, ask, score, today: () => todayStr(householdClock(d.now())), time: () => localStamp(householdClock(d.now())).slice(11), link: (w) => weekLink(d.basePath, w),
    newDishesPerWeek: () => Number(setting(d.db, "new_dishes_per_week")) || 0, dishNotes: () => dishNotes(d.db),
    openQuestions: openSetupQuestions, log,
    // The grocery apps are asked only after the first plan, so the status before it needs none.
    interviewOpen: async (stored) => interviewOpen(stored, setupStatus({ stored, facts: householdFacts(await d.household().catch(() => null)),
      apps: { named: [], connected: [] }, now: d.now() })),
    rateDishes: (ratings, today, by) => rateDishes(d.db, d.emit, ratings, today, by, log),
    setNewDishesPerWeek: (n) => d.learn("new_dishes_per_week", n),
  });
  mountCoreRoutes(hono, { db: d.db, cycle: run, households, plans, household: d.household, now: d.now });
  return { week: { plans, households }, cycle: run };
}
