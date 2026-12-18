// The planner put together: the stores, the model ask, the cycle and the routes behind the Butler's planning ops. Everything is
// handed in (database, model, clock, household facts), so a test builds the same app with fakes.
import type { Hono } from "hono";
import { householdClock, localStamp, todayStr } from "../dates";
import { addOption, contentsBook, keepFoundDishes, libraryNames, takeUpFound, numbersBook, dishNotes, dueOptions, listOptions, optionSaved, rateDishes, removeOption, setFamilyContents, setFamilyNumbers } from "../dishBook";
import { setting, type Db, type Emit } from "../family";
import { SETTINGS } from "../db/constants";
import type { WeekDeps } from "../meals";
import { weekLink } from "../messages";
import { NO_DECIDE, type Decide, type ModelCall, type WebSearch } from "../model";
import { askWith } from "./ask";
import { decisionScorer } from "./decide";
import { llmScorer } from "./score";
import { scorerOf, type ScorerKind } from "./tiers";
import { cycle, type Cycle } from "./cycle";
import { householdStore } from "./householdStore";
import { planStore } from "./planStore";
import { prepHabits, prepOpenOf, setPrepHabit } from "./prepBook";
import { mountCoreRoutes } from "./routes";
import { mountAddedRoutes } from "./added";
import { householdFacts, interviewOpen, openSetupQuestions, setupStatus } from "./setup";
import { runModelUpgrades } from "../upgrades";

/** New dishes a week as saved: a number of 0 or more as it is (a saved 0 stays 0); unset or unreadable is the setting's own
 *  default, 2 (db/constants.ts; owner, 15 Dec: the 5.0 core fell back to 0). */
export function newDishesAllowance(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : NEW_DISHES_DEFAULT;
}
const NEW_DISHES_DEFAULT = Number(SETTINGS.find((x) => x.key === "new_dishes_per_week")!.default);

export type PlannerDeps = { db: Db; emit: Emit; model: ModelCall; basePath: string; household: () => Promise<unknown>; now: () => Date;
  /** Keep a setting the family said in chat (the kit's settings.learn). */ learn: (key: string, value: unknown) => void;
  /** Flock's decision model (`platform.model.decide`), for the decision scorer. */ decide?: Decide;
  /** Flock's web search (model.ts sdkSearch), for dishes found for a target gap (suggest.ts); unavailable without it. */ search?: WebSearch;
  /** Who scores (tiers.ts): the tier table or PLANNER_SCORER unless given. */ scorer?: ScorerKind;
  log?: (line: string) => void;
  /** The planner's paired agent as a caller (`agent:<id>`), null when unpaired (core/routes.ts RouteDeps.attached). */
  attached?: () => string | null };
/** `upgrade`: the data upgrades that need the model, when due (upgrades.ts runModelUpgrades); the boot calls it, and so does each
 *  turn. One at a time. */
export type Planner = { week: WeekDeps; cycle: Cycle; upgrade: () => Promise<void> };

export function mountPlanner(hono: Hono<any>, d: PlannerDeps): Planner {
  const households = householdStore(d.db, d.emit);
  const plans = planStore(d.db, d.emit);
  const log = d.log ?? ((l: string) => console.log(`[planner] ${l}`));
  const ask = askWith(d.model);
  const score = (d.scorer ?? scorerOf()) === "decide" ? decisionScorer(d.decide ?? NO_DECIDE, ask, log) : llmScorer(ask);
  const numbers = numbersBook(d.db, d.emit, "app", d.search, log);
  let upgrading: Promise<void> | null = null;
  const upgrade = (): Promise<void> => (upgrading ??= runModelUpgrades(d.db, d.emit, ask, d.now(), log).then(() => undefined, (e) => log(`a model data upgrade did not run: ${e instanceof Error ? e.message : String(e)}`))
    .finally(() => { upgrading = null; }));
  const run = cycle({
    beforeTurn: upgrade,
    households, plans, ask, score, today: () => todayStr(householdClock(d.now())), time: () => localStamp(householdClock(d.now())).slice(11), link: (w) => weekLink(d.basePath, w),
    newDishesPerWeek: () => newDishesAllowance(setting(d.db, "new_dishes_per_week")), dishNotes: () => dishNotes(d.db),
    openQuestions: openSetupQuestions, log,
    facts: async () => householdFacts(await d.household().catch(() => null)),
    // The grocery apps are asked only after the first plan, so the status before it needs none.
    interviewOpen: async (stored) => interviewOpen(stored, setupStatus({ stored, facts: householdFacts(await d.household().catch(() => null)),
      apps: { named: [], connected: [] }, now: d.now(), prepOpen: prepOpenOf(d.db, stored) })),
    rateDishes: (ratings, today, by) => rateDishes(d.db, d.emit, ratings, today, by, log),
    // Options live on the dish list (library rows) and come into a plan when due.
    addOption: (o, by) => {
      try { return optionSaved(addOption(d.db, { dish: o.dish, meal: o.meal, weekdays: o.weekdays, everyDays: o.every_days, said: o.quote }, by, d.emit)); }
      catch (e) { log(`option ${o.dish} not kept: ${e instanceof Error ? e.message : String(e)}`); return null; }
    },
    dueOptions: (date, meal, history) => dueOptions(d.db, date, meal, history),
    options: () => listOptions(d.db),
    removeOption: (key, meal, by) => removeOption(d.db, key, by, meal, d.emit),
    setNewDishesPerWeek: (n) => d.learn("new_dishes_per_week", n),
    // What dishes contain, on their library rows: the family's words, the catalog's, or a model's list read once a dish.
    contents: contentsBook(d.db, d.emit),
    numbers,
    dishNames: () => libraryNames(d.db),
    // Dishes found for a target the family's own cannot meet (suggest.ts): kept as suggestions, theirs on a yes.
    ...(d.search ? { search: d.search } : {}),
    keepFound: (found, by) => { try { keepFoundDishes(d.db, found, by, d.emit); } catch (e) { log(`found dishes not kept: ${e instanceof Error ? e.message : String(e)}`); } },
    takeUpDishes: (dishes, by) => { try { return takeUpFound(d.db, dishes, by, d.emit); } catch (e) { log(`dishes not taken up: ${e instanceof Error ? e.message : String(e)}`); return []; } },
    setNumbers: (x, by) => {
      try { return setFamilyNumbers(d.db, { dish: x.dish, numbers: x.numbers, ...(x.unit ? { unit: x.unit } : {}), ...(x.meal ? { meal: x.meal } : {}), ...(x.ingredients ? { ingredients: x.ingredients } : {}) }, by, d.emit); }
      catch (e) { log(`numbers of ${x.dish} not kept: ${e instanceof Error ? e.message : String(e)}`); return null; }
    },
    setContents: (c, by) => {
      try { return setFamilyContents(d.db, { dish: c.dish, meal: c.meal, has: c.has, not: c.not, quote: c.quote, who: c.by }, by, d.emit); }
      catch (e) { log(`contents of ${c.dish} not kept: ${e instanceof Error ? e.message : String(e)}`); return null; }
    },
    // What a dish needs ahead (the dish book, the catalog, the plan's tag) and the family's habits for it (owner, 11 Dec).
    prepHabits: () => prepHabits(d.db),
    setPrepHabit: (h, by) => setPrepHabit(d.db, h, by, d.emit),
  });
  mountCoreRoutes(hono, { db: d.db, cycle: run, households, plans, numbers, household: d.household, now: d.now, ...(d.attached ? { attached: d.attached } : {}) });
  // The family's own dishes on one person's meal (owner, 18 Dec): search, add, step, Undo.
  mountAddedRoutes(hono, { db: d.db, households, plans, numbers, ask, household: d.household, now: d.now });
  return { week: { plans, households, numbers, sizeMeal: (date, meal) => { run.sizeMeal(date, meal).catch((e) => log(`edited meal not sized: ${e instanceof Error ? e.message : String(e)}`)); } }, cycle: run, upgrade };
}
