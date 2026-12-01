// The week's plan on the kinds model (docs/kinds-model-build.md; docs/slot-model-spec.md §5), made in steps the app's code
// drives (make_plan, and the Sunday run). Code plans the week; the model only reads words and lists ingredients:
//   1. the week's slot-days in code (planDays.ts): who each slot is for on each day, from the slots, the weekday patterns,
//      the calendar (or the household's dated stays: one fast call for entries code cannot read), fasts and the meals eaten
//      out; a slot-day the family changed is kept;
//   2. what the dishes contain: the family's dishes never read for a rule's item (one fast call, batched; the catalog reads
//      a dish it knows), and the guests' food rules (one fast call when guests come);
//   3. the week filled by code from each meal's templates (fillWeek.ts): a template a day, each part an item of the family's
//      in rotation, a brand-new variant from the catalog only when theirs have all come; every known food rule kept, nobody
//      left with nothing; the cook's visits kept to her dish limit where a template fits (an over-limit day is said). A dish
//      whose fit for someone's rule is not known is planned and asked (one meaning model, spec §5.2: unknown = plan and ask,
//      allergies included, named first); a swap's item is saved for its person (for_people);
//   4. the dishes' ingredients, each dish of a meal asked once for all its days (batched), an avoided ingredient taken out;
//      saved in one transaction;
//   5. the message: the week by day, standing notes once, what could not be kept, the new dishes, the one question (meals
//      short of dishes, the dishes to check, calendar entries).
// The route (round 17, owner: one route for every write): every write of the planned meals is this run with a scope
// (route/scope.ts): a weekly or days plan its planned range; a meal edit, a rule change, an exception, a correction those meals
// only. In order: judgements (model, cached, never place: habits, dish frequency, dish work, visit time); placing and filling
// inside the scope (habits and dish frequency are its inputs); each person's plate assembled; scored and repaired inside the
// scope; ONE save (route/savePoint.ts, its checks: nothing outside the scope changed, every change in the reply, one plate
// each, the hard rules kept, a meal below its bar said); the message built from what was saved.
// Exp.4 (owner: "plan the whole set of days at once first and then score it and then go and review failures one by one"): the
// judgements before the plan run at once; the fill gives the candidates; the model chooses every meal of the range in one request
// (judge/mealChoice.ts); the whole plan is scored at once beside how its dishes are made, the cook's time and the ingredients;
// each meal still not right is chosen again one by one at its smallest unit, the rest fixed (repair.ts repairByChoice). A model
// call with no answer is tried again after a wait; a plan the model still gives no choice for is never made by code alone.
// One run per week at a time: a second make_plan for the same week joins the one running, and a run never starts a model
// call on top of one still running from before (Flock's SDK cannot abort a call). Nothing here messages anyone.
import { mealNotesOf, notesContext, type NotedMeal } from "./mealNotes";
import { useHouseholdCatalog } from "./householdCatalog";
import { checkTypeHints, keepAsDish, migrateTypeRows, plannable as notAType, typesOf } from "./dishType";
import { listCooks, listStays, stayDates } from "./profiles";
import type { Attendance } from "./planDays";
import type { Hono } from "hono";
import { asc } from "drizzle-orm";
import { house, people as people_t } from "./db/schema";
import { CONTAINS_BATCH, SKIP_WORDS } from "./db/constants";
import { addDays, todayStr, weekDates, weekdayLong, weekdayOf, WEEKDAYS, type Weekday } from "./dates";
import { dishKey, variantOf } from "./dishText";
import { closeWeek, dateOf } from "./meals";
import { SEND_TO_LINE, sendTo } from "./recipients";
import { changeMessage, planMessage, planQuestion, weekLink, type ChangeText, type CheckAsk, type PlanText } from "./messages";
import { cookVisits, homePeople, isObject, list, refuse, writeRoutes, type Db, type Emit } from "./family";
import { STOP_CODES, stopSaid, type ModelCall, type ModelFailure, type ModelRequest, type ModelResult } from "./model";
import { type SlotDay, commit, HISTORY_WEEKS, listLibrary, listRules, listSlotDays, listSlots, newDishesPerWeek, slotHistory, upsertLibrary, upsertSlot, type LibraryDish,
  type Rule, type Slot } from "./slotStore";
import { buildDays, presentAt, replacedMeal, slotDayKey, lunchSaid, platformPeers, readEvents, readHousehold, withLunchSaid, type PlanDay, type Peers } from "./planDays";
import { canonTag, factsOf, ingredientTags, readWithout, rowFacts, tagKnown, allergyNotes, forbidden, isDropped, mostlyOnion, notFor, plannable, ruleTags, slotFacts, softSwapNotes, swapNotes,
  ruleBinds, vouched, weekSlots, withParents, placeOfDish, ruleBreaks, type Week } from "./planChecks";
import { fillWeek, keptToPlate, withinPlate, type FillResult, type Visit } from "./fillWeek";
import { attendanceOf, exceptionsAt, guestsOf, kindAt, listExceptions, profileAt, situationAt, skipOf } from "./exceptions";
import { belowEase, easeAsk, easeNote, easeVerdict, needsAsking, pendingAsk, repairByChoice, repairPlan, type Candidate, type LoopLog, type Pending, type Unit } from "./repair";
import { isHardGate } from "./score/mealScore";
import { dishMinutes } from "./score/window";
import { dishView } from "./score/views";
import { isOwnSlot, migratePlates, ownSlots, platesOf } from "./plates";
import { ownMealInstead } from "./planDays";
import { scoreMeals, viewsOf, type LoopScore } from "./score/filled";
import { askAtoms, askWeek, atomItems, DECIDING, SCORES_PURPOSE, UNKNOWN, type AtomItem, type AtomKind } from "./score/atoms";
import { jointAsk, type Joint } from "./jointCall";
import { visitsOf as sessionsOf, waysOfSlot } from "./score/views";
import { checkedVisit, saveVisits, VISIT_SCHEMA, VISIT_SYSTEM, type VisitEstimate } from "./visitTime";
import { mealCategory } from "./score/window";
import { plateIdOf } from "./score/plates";
import { DEFAULT_PROFILE, FLEX_MIN, PERSON_MIN, type Situation } from "./score/profile";
import { goalKinds, keepsGoal } from "./score/factors";
import { foodOf } from "./score/views";
import type { MealScore } from "./score/types";
import { datedInRange, keptToMeals, mealAside, standingLines } from "./notes";
import { ruleImpact } from "./ruleImpact";
import { pruneHistory, savePlan, SaveRefused } from "./route/savePoint";
import { keyOf, refOf, scopeOf, type Scope } from "./route/scope";
import { recordSituations } from "./score/profileStore";
import { checkedHabit, DISH_FREQ_SCHEMA, DISH_FREQ_SYSTEM, habitKey, HABITS_SCHEMA, HABITS_SYSTEM, listDishFrequencies, listHabits, placeHabit, withJudgedFrequency, saveDishFrequencies, saveHabits, type DishFrequency, type Habit } from "./habits";
import { BLOCKS_SCHEMA, BLOCKS_SYSTEM, checkedWork, listDishWork, saveDishWork, type DishWork } from "./blocks";
import { scoreLines, scorePlan } from "./score/scorePlan";
import { askKey as openAskKey, asksOf, closeAsks, markAsked, platesAsked, recordAsks, recordPlateAsked } from "./updateState";
import { catalogIngredients, catalogItem, catalogKind, checkMealShape, isLinkedPart, matchDish, singleWord, suggestable } from "./kinds";
import { isAllergyRule } from "./allergy";
import { plainPlate, templatesFromDishes } from "./migrateMeaning";
import { CONTAINS_SCHEMA, CONTAINS_SYSTEM } from "./setup";
import { fillFood, scoreContext } from "./score/context";
import { templateChooser } from "./score/choose";
import { chooseRange, chooseUnit, idOf, noticedServed, type ChooseDeps, type Choice, type MealToChoose, type Served } from "./judge/mealChoice";
import { exceptionFinding, habitDaysFinding, noOneFinding, pastPlateFinding, replanWhyFinding, servedFinding, type Finding } from "./judge/findings";
import { judgeNotes, offPlan } from "./judge/notes";
import type { MealGap } from "./score/flags";

export type MakePlanResult =
  | { ok: true; week_start: string; message: string; intro?: string; instructions: string; unmet?: string[]; asked?: string[]; no_ingredients?: string[];
    /** Meals no candidate could make work for everyone (the meal score's gates): kept as the least bad and asked, never said in unmet. */ gaps?: MealGap[];
    /** Who the message goes to (recipients.ts): never visitors or guests. */ send_to: string[];
    /** A part of the week (`range`): what its message is made of, for planRange to join into one message. */
    text?: PlanText;
    /** A change (`only`): what its message is made of, for a caller joining several changes into one message. */
    change?: ChangeText }
  | { ok: false; reason: string; say: string; /** A question for the family (no_dishes). */ ask?: string };
type Ingredient = { item: string; amount: number | null; unit: string | null };
type Failure = Extract<ModelResult, { ok: false }>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isStop = (code: ModelFailure) => (STOP_CODES as readonly string[]).includes(code);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);

// ── The contains read: one prompt and schema with setup's (J1d), which give the tags their meanings ──

export { CONTAINS_SCHEMA, CONTAINS_SYSTEM };

// ── The guests' food rules (their words) → the tags they forbid ──

export const GUESTS_SCHEMA = { type: "object", required: ["rules"], properties: { rules: { type: "array", items: { type: "object", required: ["rule", "never"],
  properties: { rule: { type: "string" }, never: { type: "array", items: { type: "string" } } } } } } };
export const GUESTS_SYSTEM = [
  "Guests are coming for a meal. For each of their food rules, in their words, say which of the given tags a dish must not have for them. Answer with JSON only: { rules: [{ rule, never: [tags] }] }, every rule, its words exactly as given.",
  "Only tags from `tags`; [] when the rule forbids none of them.",
].join("\n");

// ── The ingredients (§5.5) ──

export const INGREDIENT_SCHEMA = { type: "object", required: ["dishes"], properties: { dishes: { type: "array", items: { type: "object", required: ["slot", "name", "ingredients"],
  properties: { slot: { type: "string" }, name: { type: "string" }, ingredients: { type: "array", items: { type: "object", required: ["item", "amount", "unit"],
    properties: { item: { type: "string" }, amount: { type: "number" }, unit: { type: "string" }, tags: { type: "array", items: { type: "string" } } } } } } } } } };
export const INGREDIENT_SYSTEM = [
  "You list what an Indian family's dishes need bought, each for one meal. Answer with JSON only: { dishes: [{ slot, name, ingredients: [{ item, amount, unit, tags }] }] }, every dish you are given, its slot and name exactly as given.",
  "Amounts for the `people` eating that dish at that one meal. item is the plain word (\"atta\", \"toor dal\", \"onion\"); amount a number; unit g, kg, ml, l or pc (things counted). Leave out salt and water.",
  "tags: which of the dish's `tags` the ingredient is (sugar is \"sugar\", onion is \"onion_garlic\"); [] when none or when the dish has no tags.",
].join("\n");

export function ingredientsFrom(json: unknown): { slot: string; name: string; ingredients: (Ingredient & { tags: string[] })[] }[] {
  const raw = isObject(json) ? json.dishes : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d) => {
    if (!isObject(d) || typeof d.name !== "string" || !Array.isArray(d.ingredients)) return [];
    const ingredients = d.ingredients.flatMap((i) => {
      if (!isObject(i)) return [];
      const item = typeof i.item === "string" ? i.item.trim() : "";
      if (!item) return [];
      // An ingredient the catalog knows brings the catalog's tags, never the read's (coconut is no nut).
      const known = ingredientTags(item);
      return [{ item, amount: typeof i.amount === "number" && Number.isFinite(i.amount) && i.amount > 0 ? i.amount : null,
        unit: typeof i.unit === "string" && i.unit.trim() ? i.unit.trim() : null, tags: known.length ? known : strs(i.tags).map(canonTag) }];
    });
    return [{ slot: typeof d.slot === "string" ? d.slot : "", name: d.name.trim(), ingredients }];
  });
}

/** A dish of a meal whose ingredients are asked once for all its days: the most people at any of them (`people`), the tags
 *  someone at any of them avoids, and each day with its own count (`at`). */
export type IngredientAsk = { slot: string; name: string; people: number; tags: string[]; at: { date: string; people: number }[] };
const askKey = (slot: string, name: string) => `${slot.toLowerCase()}|${dishKey(name)}`;
/** The plan's dishes, one ask each per meal and dish, in the order first placed. */
export function ingredientAsks(placed: { date: string; slot: string; name: string; people: number; tags: string[] }[]): IngredientAsk[] {
  const by = new Map<string, IngredientAsk>();
  for (const p of placed) {
    const k = askKey(p.slot, p.name), a = by.get(k) ?? { slot: p.slot, name: p.name, people: 0, tags: [], at: [] };
    a.people = Math.max(a.people, p.people);
    a.tags = uniq([...a.tags, ...p.tags]);
    a.at.push({ date: p.date, people: p.people });
    by.set(k, a);
  }
  return [...by.values()];
}
/** A dish's ingredients read for `of` people, for a day with `at` of them: its share of each amount. */
export function shareOf<T extends Ingredient>(list: T[], of: number, at: number): T[] {
  const share = of ? at / of : 1;
  return list.map((i) => ({ ...i, amount: i.amount == null ? null : Math.round(i.amount * share * 100) / 100 }));
}

// ── The cook's visits (spec §9.3) ──

/** The cook's visits the fill keeps to a dish limit: one per visit of the cook's with a hard cap rule whose meals are all made
 *  in that visit (a visit with no meals said makes them all). Its meals: the rule's, and the boxes and add-ons cooked with them
 *  (a box replacing one of them, an add-on of one, a slot with a part linked to one); `free` the visit's other meals with
 *  theirs ("breakfast and two lunch dishes": breakfast); `cap` the rule's per_meal (the least when two fit); its days the
 *  rule's, else the cook's (`days`), else every day; `label` the main meals ("breakfast and lunch"). No cook, or no cap rule:
 *  none. */
export function visitsOf(rules: Rule[], cook: { name: string | null; visits: { at?: string; meals?: string[] }[]; days?: Weekday[] } | null, slots: Slot[]): Visit[] {
  if (!cook) return [];
  // A cap of one food ("one sabji is good enough") is the plate's, never the cook's limit.
  const caps = rules.filter((r) => r.hard && r.what === "cap" && !!r.per_meal && !!r.slots?.length && !r.items?.length && !r.targets?.length);
  const out: Visit[] = [];
  for (const v of cook.visits) {
    const made = (n: string) => !v.meals?.length || v.meals.some((m) => same(m, n));
    const r = caps.filter((c) => c.slots!.every(made)).sort((a, b) => a.per_meal! - b.per_meal!)[0];
    if (!r) continue;
    const mains = uniq(r.slots!.map((n) => slots.find((x) => same(x.name, n))?.name ?? n.trim()));
    const of = (ms: string[]) => (n: string | null | undefined) => !!n && ms.some((m) => same(m, n));
    const ofMain = of(mains);
    const withThem = slots.filter((x) => !ofMain(x.name) && (ofMain(x.addon_of) || ofMain(replacedMeal(x, slots)?.name)
      || (x.templates ?? []).some((t) => t.parts.some((p) => isLinkedPart(p) && ofMain(p.from))))).map((x) => x.name);
    const meals = [...mains, ...withThem], counted = of(meals);
    const free = slots.filter((x) => !counted(x.name) && [x.name, x.addon_of, replacedMeal(x, slots)?.name].some((n) => !!n && made(n))).map((x) => x.name);
    out.push({ cook: cook.name, meals, free, days: r.days?.length ? [...r.days] : cook.days?.length ? [...cook.days] : [...WEEKDAYS],
      cap: r.per_meal!, label: andList(mains.map((m) => m.toLowerCase())) });
  }
  return out;
}
/** The house's cook as visitsOf reads it (without making the house row); none saved: null. */
export function houseCook(db: Db): { name: string | null; visits: { at?: string; meals?: string[] }[]; days: Weekday[] } | null {
  try {
    const row = db.select({ name: house.cook_name, days: house.cook_days, arrival: house.cook_arrival }).from(house).orderBy(asc(house.created_at)).limit(1).get();
    // A cook the family never named is there by her days (setup saves cook_days for every cook).
    if (!row?.name && !row?.days) return null;
    return { name: row.name, visits: cookVisits(row.arrival), days: list<Weekday>(row.days) };
  } catch { return null; }
}

/** The household's cooks as visitsOf reads them: the cooks list (design: several cooks, a name optional), else the house's one
 *  cook of an install from before the list. */
export function kitchenCooks(db: Db): NonNullable<ReturnType<typeof houseCook>>[] {
  const list = listCooks(db);
  if (!list.length) { const one = houseCook(db); return one ? [one] : []; }
  return list.map((c) => ({ name: c.name, visits: c.visits.map((v) => ({ ...(v.at ? { at: v.at } : {}), ...(v.meals.length ? { meals: v.meals } : {}) })),
    days: uniq(c.visits.flatMap((v) => v.days)) as Weekday[] }));
}

/** The plan's dishes to check (fillWeek's unknowns), one per dish, person and tag, by its first date then meal. */
function checksOf(unknowns: FillResult["unknowns"], slots: Slot[]): CheckAsk[] {
  const order = (n: string) => slots.find((x) => same(x.name, n))?.order ?? 0;
  const by = new Map<string, CheckAsk>();
  for (const u of [...unknowns].sort((a, b) => a.date.localeCompare(b.date) || order(a.slot) - order(b.slot))) {
    const k = `${dishKey(u.dish)}|${u.who.toLowerCase()}|${u.tag}`, had = by.get(k);
    if (!had) by.set(k, { dish: u.dish, who: u.who, tag: u.tag, allergy: u.allergy });
    else if (u.allergy) had.allergy = true;
  }
  return [...by.values()];
}

// ── The run ──

/** `budgetMs`: how long the whole plan may take (Flock waits 6 minutes for make_plan); `clock`: milliseconds now, for tests;
 *  `household`: the household facts Flock sent; `peers`: the fresh household and the calendar (platformPeers), preferred. */
export type MakePlanDeps = { db: Db; emit: Emit; model: ModelCall; weekStart: string; today: string; basePath: string; budgetMs?: number; clock?: () => number;
  log?: (line: string) => void; household?: unknown; peers?: Peers;
  /** A later change (spec §6): its scope, the meals it may change (route/scope.ts); every other meal kept as saved and read for
   *  the checks; the answer's message names only them, and no intro is sent. None: the whole week (or `range`), its scope the
   *  planned dates. */
  scope?: Scope;
  /** Dishes kept off a slot-day planned again (a swap: the dish they asked to change never comes back there), by date|slot. */
  without?: Map<string, string[]>;
  /** The raw database, for what setup kept beside the rows (house.setup_state: weekday lunch); none: not read. */
  sqlite?: { query: (q: string) => { get: () => unknown } };
  /** The family said to plan with new dishes where the planner knows none of theirs (their answer to the no_dishes question). */
  suggest_new?: boolean;
  /** Plan only these dates of the week (make_plan from a date: planRange); the week's other days are kept as saved. */
  range?: { from: string; to: string };
  /** false: the slot-days whose dishes the family set are planned again too (their people and meals out kept). */
  keepEdited?: boolean;
  /** The setup's plans: no how-to intro yet (it comes once the setup is done). */
  holdIntro?: boolean;
  /** A change the family made by hand to these slot-days (`only`): their dishes kept as set, the meal scored and repaired around
   *  them, saved and said like any other (round 16: one pipeline for every write). "whole": each person's own dishes there are
   *  as set too (an edit that saw them: none set means that person has the family's plate there). */
  settle?: boolean | "whole";
  /** Why code planned each meal of a change again (update.ts), by slot-day key: findings for the choice, which keeps the meal's
   *  earlier plate or changes it (owner, exp.8). */
  why?: Map<string, string[]> };

/** The question when the planner knows none of the family's dishes for some meals (reason no_dishes). */
export function noDishesAsk(slots: string[]): string {
  const names = slots.map((n) => (/^(Breakfast|Lunch|Dinner)$/.test(n) ? n.toLowerCase() : n));
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `I don't know your dishes for ${list} yet. What do you usually have? A few dishes each is enough. Or say "suggest some" and I'll plan with new dishes like a home kitchen's.`;
}

/** make_plan's time: inside Flock's 6 minutes for an operation, with room to save and answer. */
export const OP_BUDGET_MS = 330_000;
/** The Sunday run has no caller waiting, only Flock's own per-call deadlines. */
export const ROUTINE_BUDGET_MS = 20 * 60_000;
/** Kept back from the reads for the ingredients (asked for every day at once) and the save. */
const INGREDIENTS_RESERVE_MS = 90_000, SAVE_RESERVE_MS = 5_000;
/** Cooking sessions estimated in one call. */
const VISIT_BATCH = 15;
/** How long a model call that gave no answer waits before it is tried again (backoff), each a try more. */
export const RETRY_WAITS_MS = [2_000, 6_000];
const RETRIED: ModelFailure[] = ["unavailable", "invalid_output", "timeout"];
const SPENT = "the plan's time is spent";
/** What the family hears when the model gives the plan no answer, even after trying again: nothing is planned by code alone
 *  (owner, exp.4) and nothing is saved. */
export const PLAN_LATER_SAY = "Your plan is taking a bit longer than usual. Ask me again in a minute and I'll send it.";

/** Tests only (testkit boot): `fill`: a fake model that chooses nothing leaves the fill's plates and the formula repair in place
 *  (the tests written before the model chose); `waits`: the retries' waits. Production never sets it: there a plan never comes
 *  from code alone. */
export type CodePath = { fill: boolean; waits: number[] };
const codePaths = new WeakMap<object, CodePath>();
export const allowCodePath = (db: Db, p: CodePath): void => { codePaths.set(db as object, p); };
const codePath = (db: Db): CodePath | undefined => codePaths.get(db as object);

type Flight = { run?: Promise<MakePlanResult>; key?: string; changes?: Promise<void>; inflight: Set<Promise<unknown>> };
const flights = new WeakMap<object, Map<string, Flight>>();
function flightOf(db: Db, weekStart: string): Flight {
  let byWeek = flights.get(db as object);
  if (!byWeek) flights.set(db as object, (byWeek = new Map()));
  let f = byWeek.get(weekStart);
  if (!f) byWeek.set(weekStart, (f = { inflight: new Set() }));
  return f;
}

/** Make and save the week's plan. Never messages anyone; answers the message and intro to send, or why not and the plain line
 *  to say instead. A stop the family must fix (credits, the day's budget, too many calls) ends the run at once. */
export function makePlan(deps: MakePlanDeps): Promise<MakePlanResult> {
  const log = deps.log ?? ((line: string) => console.log(`[planner] make_plan ${deps.weekStart}${deps.scope ? ` (${deps.scope.kind}: ${deps.scope.why})` : ""}: ${line}`));
  const f = flightOf(deps.db, deps.weekStart);
  if (deps.scope) {
    // A change to some slot-days waits for the week's run (and any change before it), then plans on what that saved.
    const before = f.changes ?? Promise.resolve();
    const run = before.then(() => f.run).then(() => planWeek({ ...deps, log }, f.inflight), () => planWeek({ ...deps, log }, f.inflight));
    f.changes = run.then(() => undefined, () => undefined);
    return run;
  }
  // The same plan asked again joins the one running; another plan of the week (some of its days) waits for it.
  const key = deps.range ? `${deps.range.from}|${deps.range.to}|${deps.keepEdited !== false}` : "week";
  if (f.run && f.key === key) { log("joined the run already going for this week"); return f.run; }
  const before = f.run?.then(() => undefined, () => undefined) ?? Promise.resolve();
  const run: Promise<MakePlanResult> = before.then(() => planWeek({ ...deps, log }, f.inflight)).finally(() => { if (f.run === run) { f.run = undefined; f.key = undefined; } });
  f.run = run;
  f.key = key;
  return run;
}

async function planWeek(deps: MakePlanDeps & { log: (line: string) => void }, inflight: Set<Promise<unknown>>): Promise<MakePlanResult> {
  try { return await planInScope(deps, inflight); } catch (e) {
    if (!(e instanceof SaveRefused)) throw e;
    deps.log(`not saved: ${e.message}`);
    return { ok: false, reason: "refused", say: "I left the plan as it was: that change did not check out. Could you say it once more?" };
  }
}
async function planInScope(deps: MakePlanDeps & { log: (line: string) => void }, inflight: Set<Promise<unknown>>): Promise<MakePlanResult> {
  const { db, weekStart, today, log } = deps;
  /** The change's meals (its scope), none for a week's plan. */
  const changeMeals = deps.scope ? [...deps.scope.meals].map(refOf) : undefined;
  const clock = deps.clock ?? Date.now, end = clock() + (deps.budgetMs ?? OP_BUDGET_MS), started = clock();
  const done = (r: MakePlanResult): MakePlanResult => {
    log(r.ok ? `planned in ${clock() - started} ms${r.unmet?.length ? `, unmet: ${r.unmet.join("; ")}` : ""}${r.no_ingredients?.length ? `, ${r.no_ingredients.length} dishes without ingredients` : ""}`
      : `not planned (${r.reason}) after ${clock() - started} ms`);
    return r;
  };
  const stopped = (r: Failure): MakePlanResult => done({ ok: false, reason: r.code, say: stopSaid(r.code) });
  // The plan's history is what it learns from, kept HISTORY_WEEKS back; older days go (round 12: bounded history).
  // The 4.5 slots of a person's own dish or packed plate become plate rules (plates.ts), once; silent, logged.
  useHouseholdCatalog(db);
  const moved = commit(db, deps.emit, (tx, ch) => { const m = migratePlates(tx, "app", ch); migrateTypeRows(tx, "app", ch); return m; });
  if (moved.slots) log(`plates: ${moved.slots} meals of one person's own made plate rules (${moved.ownRules} own, ${moved.packedRules} packed; ${moved.movedDays} days, ${moved.movedDishes} dishes moved)`);
  const old = commit(db, deps.emit, (tx, ch) => pruneHistory(tx, today, ch));
  if (old) log(`history: ${old} slot-days older than ${HISTORY_WEEKS} weeks removed`);
  /** A model call that gives up (timeout) when the run's time, less `reserve`, is spent; it stays in `inflight` until it answers. */
  const once = async (req: ModelRequest, reserve: number): Promise<ModelResult> => {
    const left = end - reserve - clock();
    if (left <= 0) return { ok: false, code: "timeout", message: SPENT };
    const call = deps.model(req);
    inflight.add(call);
    const gone = () => { inflight.delete(call); };
    call.then(gone, gone);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ModelResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, code: "timeout", message: SPENT }), left); });
    try { return await Promise.race([call.catch((e) => ({ ok: false as const, code: "unavailable" as const, message: String(e) })), late]); } finally { clearTimeout(timer); }
  };
  /** A model call tried again after a wait (backoff) while it fails with no answer (Flock busy or down, a broken answer), each
   *  wait logged (model.retry); still none: model.unavailable. Never past the run's time, never on a stop. */
  const waits = codePath(db)?.waits ?? RETRY_WAITS_MS;
  const model = async (req: ModelRequest, reserve: number): Promise<ModelResult> => {
    let r = await once(req, reserve);
    for (const wait of waits) {
      if (r.ok || !RETRIED.includes(r.code) || r.message === SPENT || end - reserve - clock() <= wait) break;
      ruleImpact({ stage: "plan", rule: "model.retry", quote: req.purpose ?? "", before: `${r.code}: ${r.message.slice(0, 80)}`, after: `again in ${wait} ms`, effect: "added" });
      await new Promise((resolve) => setTimeout(resolve, wait));
      r = await once(req, reserve);
    }
    if (!r.ok && RETRIED.includes(r.code)) ruleImpact({ stage: "plan", rule: "model.unavailable", quote: req.purpose ?? "", before: `${r.code}: ${r.message.slice(0, 80)}`, after: null, effect: "dropped" });
    return r;
  };
  // Never a call on top of one still running from a run before.
  if (inflight.size) {
    const left = end - INGREDIENTS_RESERVE_MS - clock();
    log(`waiting for ${inflight.size} model call${inflight.size === 1 ? "" : "s"} still running before asking again`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (left > 0) await Promise.race([Promise.allSettled([...inflight]), new Promise((resolve) => { timer = setTimeout(resolve, left); })]);
    clearTimeout(timer);
  }

  // 1. The slot-days.
  const people = homePeople(db);
  if (!people.length) return done({ ok: false, reason: "no_family", say: "Tell me who eats at home first, then I'll plan the week." });
  // The meals' plates as the read saved them (planner 4.5: the read decides a plate's shape; code never re-cuts it).
  const slots = listSlots(db);
  if (!slots.length) return done({ ok: false, reason: "no_slots", say: "I don't know which meals you have at home yet. Tell me what a usual day's meals are, then I'll plan the week." });
  const weekEnd = addDays(weekStart, 6), lastDay = deps.range && deps.range.to < weekEnd ? deps.range.to : weekEnd;
  const from = [weekStart, today, deps.range?.from ?? weekStart].sort().at(-1)!;
  // The household's facts and the calendar read together (round 12: independent calls run at once).
  const [fresh, events] = await Promise.all([deps.peers?.household ? deps.peers.household() : null, deps.peers?.calendar ? deps.peers.calendar(from, lastDay) : null]);
  const household = withLunchSaid(readHousehold(fresh ?? deps.household), deps.sqlite ? lunchSaid(deps.sqlite) : []);
  log(`household: ${fresh ? "read fresh" : deps.household !== undefined ? "as sent" : "none"}; weekly ${household.weekly ? `${household.weekly.length} patterns` : "unknown"}`);
  const rules = listRules(db);
  const mainMeals = slots.filter((x) => x.kind === "main").map((x) => x.name);
  // A person's habit of their own dish (habits.ts): how often and where, judged once by the model, kept; its own meals then place it.
  const habits = listHabits(db);
  // A habit: an own plate said to come now and then (its rule's how often, or each of its plates' own), never every day.
  const sharesOf = (r: Rule) => [r.frequency, ...platesOf(r).map((t) => t.share)];
  const habitRules = rules.filter((r) => r.what === "own" && !!r.who && platesOf(r).length > 0 && (!!r.frequency || platesOf(r).every((t) => !!t.share)) && !sharesOf(r).includes("daily"));
  const habitKeys = uniq(habitRules.map(habitKey));
  const toHabit = habitKeys.filter((k) => !habits.has(k));
  const judgeHabits = async (ask: (req: ModelRequest) => Promise<ModelResult>): Promise<Failure | null> => {
    const persons = db.select().from(people_t).all();
    const input = toHabit.map((key) => { const rs = habitRules.filter((r) => habitKey(r) === key), who = rs[0].who!, p = persons.find((x) => same(x.name, who));
      return { key, who, age: p?.age ?? null, group: p?.group ?? null, words: uniq(rs.flatMap((r) => [r.quote, ...platesOf(r).flatMap((t) => [t.said, t.share])].filter((x): x is string => !!x))),
        meals_said: uniq(rs.flatMap((r) => r.slots ?? [])), meals: mainMeals,
        dishes: uniq(rs.flatMap((r) => platesOf(r).flatMap((t) => t.parts.map((x) => ("dish" in x && (x as { dish?: string }).dish) || ("kind" in x && (x as { kind?: string }).kind) || "")))).filter(Boolean),
        boxes: rules.filter((r) => r.what === "packed" && same(r.who ?? "", who)).map((r) => ({ meals: r.slots, days: r.days })) }; });
    const r = await ask({ tier: "balanced", task: "plan", purpose: "meal plan: how often habits come", system: HABITS_SYSTEM, schema: HABITS_SCHEMA, maxTokens: 1500,
      user: JSON.stringify({ habits: input, meals: mainMeals }) });
    if (!r.ok) { log(`habits: not judged (${r.code}): their said share`); ruleImpact({ stage: "plan", rule: "habits.fallback", quote: r.code, before: toHabit, after: "said share", effect: "dropped" }); return isStop(r.code) ? r : null; }
    const now = new Map<string, Habit>();
    for (const x of isObject(r.json) && Array.isArray(r.json.habits) ? r.json.habits.filter(isObject) : []) {
      const it = input.find((y) => y.key === x.key);
      const h = it ? checkedHabit(x, mainMeals) : null;
      if (h) now.set(it!.key, h);
    }
    for (const [k, h] of now) { habits.set(k, h); ruleImpact({ stage: "plan", rule: "habits.judged", quote: k, before: habitRules.filter((r) => habitKey(r) === k).map((r) => `${r.slots?.join(",")} ${r.frequency}`), after: h, effect: "changed" }); }
    if (now.size) commit(db, deps.emit, (tx, ch) => saveHabits(tx, now, "app", ch));
    return null;
  };
  const saved = listSlotDays(db, { from: weekStart, to: weekEnd });
  // 2. The family's dishes and each meal's history (its seed plates and what was planned or kept there before), read before the
  // judgements (they read the meals' plates).
  const library = listLibrary(db);
  const histories = new Map(slots.map((s) => [s.name.toLowerCase(), slotHistory(db, s.name, weekStart)]));
  // A meal with no templates but dishes of theirs (one added after setup: no operation saves templates) gets them read off its
  // dishes and plates, the boot migration's step 1, saved once: from then on it reads what was saved, never derived again.
  // Only templates never set (null): an empty list is setup's own word for a meal with no dishes.
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.templates !== null) continue;
    const history = (histories.get(s.name.toLowerCase()) ?? []).filter((d) => !d.skip && d.dishes.length);
    if (!history.length && !library.some((d) => same(d.slot, s.name))) continue;
    const { templates: ts, kinds } = templatesFromDishes(s, slots, library, history);
    if (!ts.length) continue;   // nothing of theirs there (only the planner's suggestions): asked, or suggested again
    const errs = checkMealShape(ts, { slot: s.name, slots: slots.map((x) => x.name) });
    if (errs.length) { log(`${s.name}: templates not derived from its dishes (${errs.join("; ")})`); continue; }
    slots[i] = commit(db, deps.emit, (tx, ch) => {
      // Their dishes there keep the kind the read gave them, so their own dish fills its part.
      for (const k of kinds) {
        const row = upsertLibrary(tx, { name: k.row.name, slot: k.row.slot, kind: k.kind, sub: k.sub }, "app", ch);
        library.splice(library.indexOf(k.row), 1, row);
      }
      return upsertSlot(tx, { name: s.name, templates: ts }, "app", ch);
    });
    log(`${s.name}: templates derived from its dishes, saved`);
  }
  const tags = ruleTags(rules);
  // The guests' food rules, in their words, read once into the tags they forbid (code then checks them like a person's).
  // (Read off the saved meals of the range, before the days are built: the days' guests with words are those.)
  const guestWords = uniq(saved.filter((d) => !!d.date && d.date >= from && d.date <= lastDay).flatMap((d) => d.guests.flatMap((g) => g.rules ?? [])).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const guestsRead = () => model({ tier: "balanced", task: "plan", purpose: "meal plan: guests' food rules", system: GUESTS_SYSTEM, schema: GUESTS_SCHEMA, maxTokens: 800,
    user: JSON.stringify({ tags, rules: guestWords }) }, INGREDIENTS_RESERVE_MS);
  let guestTags: Week["guestTags"];
  const takeGuests = (r: ModelResult): Failure | null => {
    if (!r.ok) { log(`guests' rules read failed (${r.code}): not checked`); return isStop(r.code) ? r : null; }
    {
      guestTags = new Map();
      const raw = isObject(r.json) && Array.isArray(r.json.rules) ? r.json.rules : [];
      for (const x of raw) if (isObject(x) && typeof x.rule === "string" && guestWords.includes(x.rule.trim().toLowerCase()))
        guestTags.set(x.rule.trim().toLowerCase(), strs(x.never).map(canonTag).filter((t) => tags.includes(t)));
      log(`guests' rules: ${[...guestTags].map(([k, v]) => `${k} → ${v.join(", ") || "nothing"}`).join("; ")}`);
    }
    return null;
  };

  /** The tags a library dish is not known for (J1): of the plan's tags, those the checks would not know it for (tagKnown over its
   *  saved read and its catalog item's ingredients: a catalog item, or a staple named by its kind, is known by the catalog). Read
   *  only when it is not known for one of the hard rules' tags (setup ran out of time before it read them: onboarding run 26). */
  const hardTags = uniq(rules.filter((r) => r.hard).flatMap(forbidden));
  const unknownTags = (d: LibraryDish): string[] => { const f = rowFacts(d); return hardTags.some((t) => !tagKnown(f, t)) ? tags.filter((t) => !tagKnown(f, t)) : []; };
  /** Read what the dishes contain: each dish asked only its own unknown tags (dishes with the same tags asked together, in
   *  batches); an answer taken only for a tag asked (a child tag counts for its asked parent: "chicken: yes" is meat), so a tag
   *  already known keeps its value. What is not read stays unknown (planned and asked). */
  const readNow = new Set<string>();
  const facts: Week["facts"] = new Map();
  const readContains = async (ask: { row: LibraryDish; tags: string[] }[]): Promise<Failure | null> => {
    const groups = new Map<string, { row: LibraryDish; tags: string[] }[]>();
    const seen = new Set<string>();
    for (const a of ask) {
      if (facts.has(a.row.key) || seen.has(a.row.key)) continue;
      seen.add(a.row.key);
      const g = [...a.tags].sort().join("|");
      groups.set(g, [...(groups.get(g) ?? []), a]);
    }
    // Every batch read at once (round 12), each answer taken as it comes.
    const batches = [...groups.values()].flatMap((group) => Array.from({ length: Math.ceil(group.length / CONTAINS_BATCH) }, (_, j) => group.slice(j * CONTAINS_BATCH, (j + 1) * CONTAINS_BATCH)));
    const answers = await Promise.all(batches.map((batch) => model({ tier: "balanced", task: "plan", purpose: "meal plan: what dishes contain", system: CONTAINS_SYSTEM, schema: CONTAINS_SCHEMA, maxTokens: 3000,
      user: JSON.stringify({ dishes: batch.map((a) => a.row.name), tags: batch[0].tags }) }, INGREDIENTS_RESERVE_MS)));
    for (const [bi, batch] of batches.entries()) {
      const r = answers[bi], asked = batch[0].tags;
      if (!r.ok) { log(`contains read failed (${r.code}) for ${batch.map((a) => a.row.name).join(", ")}`); if (isStop(r.code)) return r; continue; }
      const byKey = new Map(isObject(r.json) ? Object.entries(r.json).map(([k, v]) => [dishKey(k), v] as const) : []);
      for (const { row } of batch) {
        const v = byKey.get(row.key);
        if (!isObject(v)) continue;
        const before = new Set(row.contains_read.map(canonTag));
        const answered = Object.entries(v).filter((e): e is [string, boolean] => typeof e[1] === "boolean").map(([t, b]) => [canonTag(t), b] as const);
        const has = answered.filter(([t, b]) => b && (asked.includes(t) || (!before.has(t) && [...withParents([t])].some((y) => asked.includes(y))))).map(([t]) => t);
        const implied = withParents(has);
        const not = answered.filter(([t, b]) => !b && asked.includes(t) && !implied.has(t)).map(([t]) => t);
        facts.set(row.key, { tags: withParents([...row.contains, ...has]), read: new Set([...before, ...implied, ...not]) });
        readNow.add(row.key);
      }
    }
    return null;
  };
  // The library's dishes not known for every hard rule's tag are read now (one meaning model: no careful allergy read; what stays
  // unknown is planned and asked).
  // A saved name only a hint calls a kind of dish ("usual sabji") is the model's to decide, once (dishType.ts): a kind is filled
  // from its meal's plates from now, a dish is theirs.
  const judgeTypes = (ask: (req: ModelRequest) => Promise<ModelResult>) => checkTypeHints(library.filter((d) => !isDropped(d) && !d.disliked), ask, (kinds, dishes) => {
    commit(db, deps.emit, (tx, ch) => { if (kinds.size) migrateTypeRows(tx, "app", ch, kinds); for (const d of dishes) keepAsDish(tx, d, "app", ch); });
    if (kinds.size) {
      const kept = listLibrary(db), saved = listSlots(db, { all: true });
      library.splice(0, library.length, ...kept);
      for (const sl of slots) { const now = saved.find((x) => x.id === sl.id); if (now) sl.templates = now.templates; }
      log(`dish types: ${kinds.size} saved names were kinds of dish, filled from their meals' plates`);
    }
    useHouseholdCatalog(db);
  });
  const unread = library.filter((d) => !isDropped(d) && !d.disliked).map((row) => ({ row, tags: unknownTags(row) })).filter((a) => a.tags.length);
  if (unread.length) log(`contains: ${unread.length} library dishes not known for every tag: reading them first`);
  // How often each family dish with a said frequency comes (habits.ts DishFrequency): judged once by the model from their words,
  // kept; the fill takes it as the dish's count and the week is placed to it (below). A failed call keeps the said word, logged.
  const dishFreq = listDishFrequencies(db);
  /** The family's own words of how often a plate of a meal comes, for a dish it names ("rajma chawal maybe twice a week": the
   *  plate's said words, or its counted share). */
  const plateWords = (n: string, slot?: string) => uniq(slots.filter((s0) => !slot || same(s0.name, slot)).flatMap((s0) => (s0.templates ?? [])
    .filter((t) => t.parts.some((p) => "dish" in p && same(String((p as { dish?: string }).dish ?? ""), n)) && (!!t.said || /^\d+\/week$/.test(t.share ?? "")))
    .flatMap((t) => [t.said, t.share]))).filter((x): x is string => !!x);
  const freqRows = library.filter((d) => mainMeals.some((m) => same(m, d.slot)) && !d.suggested && d.origin !== "planner_suggested" && plannable(d) && (!!d.frequency || !!d.said || plateWords(d.name, d.slot).length > 0));
  const toFreq = uniq(freqRows.map((d) => d.key)).filter((k) => !dishFreq.has(k)).map((k) => freqRows.find((d) => d.key === k)!);
  const freqLog = (rule: string, quote: string, before: unknown, after: unknown) => { log(`dish frequency: ${rule}: ${quote}`); ruleImpact({ stage: "plan", rule: `dishFrequency.${rule}`, quote, before, after, effect: rule === "judged" ? "changed" : rule === "fallback" ? "dropped" : "added" }); };
  if (!toFreq.length) freqLog("nothing", freqRows.length ? "every dish judged before" : "no dish with a said frequency", [...dishFreq.keys()], null);
  /** Each dish's frequency judged by the model from the family's words (one retry, alone, on an answer that judges none of them). */
  const judgeFrequencies = async (first: (req: ModelRequest) => Promise<ModelResult>): Promise<Failure | null> => {
    const ask = toFreq.map((d) => ({ dish: d.name, at: freqRows.filter((x) => x.key === d.key).map((x) => x.slot), how_often: d.frequency, words: uniq([d.said, ...plateWords(d.name)].filter((x): x is string => !!x)) }));
    const now = new Map<string, DishFrequency>();
    for (let attempt = 0; attempt < 2 && !now.size; attempt++) {
      const r = await (attempt ? (req: ModelRequest) => model(req, INGREDIENTS_RESERVE_MS) : first)({ tier: "balanced", task: "plan", purpose: "meal plan: how often dishes come", system: DISH_FREQ_SYSTEM, schema: DISH_FREQ_SCHEMA, maxTokens: 2500,
        user: JSON.stringify({ meals: mainMeals, dishes: ask }) });
      if (!r.ok) { freqLog("fallback", r.code, toFreq.map((d) => d.name), "said word"); return isStop(r.code) ? r : null; }
      for (const x of isObject(r.json) && Array.isArray(r.json.dishes) ? r.json.dishes.filter(isObject) : []) {
        const d = toFreq.find((y) => same(y.name, String(x.dish ?? ""))), h = d ? checkedHabit(x, mainMeals) : null;
        if (d && h) { now.set(d.key, h); freqLog("judged", d.name, ask.find((a) => same(a.dish, d.name))?.words, h); }
        else freqLog("unmatched", String(x.dish ?? ""), x, null);
      }
      if (!now.size) freqLog(attempt ? "fallback" : "retry", "no dish judged in the answer", toFreq.map((d) => d.name), attempt ? "said word" : "asked again");
    }
    for (const [k, v] of now) dishFreq.set(k, v);
    if (now.size) commit(db, deps.emit, (tx, ch) => saveDishFrequencies(tx, now, "app", ch));
    return null;
  };
  // The judgements before the plan, all at once (owner, exp.4): the calendar's entries, the habits, the dish types, what the dishes
  // contain, the guests' rules, how often dishes come and which person's notes belong on the plan (judge/notes.ts). Each kept;
  // none of them places a dish. The four readings of the family's own words are one request (owner: "merge multiple llm calls
  // into one"), each its own section: each asks as soon as it is called, so all are queued before it is sent.
  const words = jointAsk((req) => model(req, INGREDIENTS_RESERVE_MS), "meal plan: the family's words");
  const reads = Promise.all([
    readEvents({ events, dated: household.dated, from, to: lastDay, people, slots: slots.map((s) => s.name), weekly: household.weekly, model: (req) => model(req, INGREDIENTS_RESERVE_MS), log }),
    toHabit.length ? judgeHabits(words.ask) : null, judgeTypes(words.ask), unread.length ? readContains(unread) : null, guestWords.length ? guestsRead() : null, toFreq.length ? judgeFrequencies(words.ask) : null]);
  const notesJudged = judgeNotes(db, deps.emit, words.ask);
  await words.send();
  const [read, h1, hints, f1, g, q1] = await reads;
  if (read.stop) return stopped(read.stop);
  if (h1) return stopped(h1);
  if (hints && !hints.ok && isStop(hints.code)) return stopped(hints);
  if (q1) return stopped(q1);
  // The fill counts a judged dish as so many a week, at its meals only (in memory: the family's word stays as they said it).
  // (In place: the meals' facts read these rows.)
  for (const [i, d] of withJudgedFrequency(library, dishFreq).entries()) library[i].frequency = d.frequency;
  const fg = g ? takeGuests(g) : null;
  if (f1) return stopped(f1);
  if (fg) return stopped(fg);
  // A habit judged for a meal the family did not say it at comes there too: its plates, for that meal, in memory only.
  const habitAt = habitKeys.flatMap((key) => { const h = habits.get(key), rs = habitRules.filter((r) => habitKey(r) === key);
    return (h?.meals ?? []).filter((m) => !rs.some((r) => r.slots?.some((x) => same(x, m)))).map((m) => ({ ...rs[0], id: `${rs[0].id}@${m.toLowerCase()}`, slots: [m], refs: null, to: null, words: null })); });
  habitRules.push(...habitAt);
  // Each person's own dish of a home meal (plates.ts): planned as their own meal of it, in memory only, then folded into the
  // meal's dishes for them. Never a meal of its own.
  const own = ownSlots([...rules, ...habitAt], slots);
  slots.push(...own);
  for (const o of own) histories.set(o.name.toLowerCase(), slotHistory(db, o.name, weekStart));
  const ownHome = (s: Slot) => (s.kind === "addon" ? s.addon_of : replacedMeal(s, slots)?.name) ?? "";
  const only = changeMeals ? new Set(changeMeals.flatMap((x) => [slotDayKey(x.date, x.slot), ...own.filter((o) => same(ownHome(o), x.slot) || same(o.name, x.slot)).map((o) => slotDayKey(x.date, o.name)),
    ...own.filter((o) => same(o.name, x.slot)).map((o) => slotDayKey(x.date, ownHome(o)))])) : undefined;
  // A stay puts its visitors at the table on its dates (design: stays); their own rules then hold there by themselves.
  const stayJoins: Attendance[] = listStays(db).map((x) => ({ effect: "joins" as const, people: x.who, dates: stayDates(x).filter((d) => d >= from && d <= lastDay),
    slots: x.meals, why: "staying" })).filter((c) => c.dates.length);
  // The family's exceptions (exceptions.ts): who is away or joins at which meals, a meal not cooked at home, guests.
  const exceptions = listExceptions(db);
  const boxesOf = (p: string) => slots.filter((x) => x.kind === "custom" && x.usual_people.some((u) => same(u, p))).map((x) => x.name);
  const excepted = attendanceOf(exceptions, from, lastDay, boxesOf);
  if (exceptions.length) log(`exceptions: ${exceptions.map((e) => `${e.kind}${e.who?.length ? ` ${e.who.join(", ")}` : ""} ${e.from ?? e.days?.join(",") ?? ""}${e.meals?.length ? ` ${e.meals.join(",")}` : ""}`).join("; ")}`);
  // Who is away or joins, and a meal not cooked at home, are code's reading: each meal's choice is told them as findings and the
  // model says how the meal is had and who is at it (judge/mealChoice.ts served, people); a meal code reads no one is at too.
  const noOne: PlanDay[] = [];
  const days = buildDays({ weekStart, from, slots, people, rules, household, changes: [...read.changes, ...stayJoins, ...excepted], saved, only, to: lastDay, replanEdited: deps.keepEdited === false, settle: !!deps.settle,
    skipAt: (date, slot) => skipOf(exceptions, date, slot), guestsAt: (date, slot) => guestsOf(exceptions, date, slot), noOne: (d) => noOne.push(d) });
  for (const d of days) { const not = deps.without?.get(slotDayKey(d.date, d.slot)); if (not?.length && !d.fixed) d.not = not; }
  // A planned day's own dishes, saved on the home meal for their person, are that own meal's day for the week's counts.
  for (const o of own) for (const m of days.filter((x) => x.fixed && same(x.slot, ownHome(o)))) {
    const had = saved.find((x) => x.date === m.date && same(x.slot, m.slot))?.dishes.filter((x) => x.for_people.some((p) => o.usual_people.some((u) => same(u, p)))) ?? [];
    if (had.length && !days.some((x) => x.date === m.date && same(x.slot, o.name)))
      days.push({ date: m.date, slot: o.name, people: o.usual_people, guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false, fixed: true, why: [], fasting: [], dishes: had.map((x) => x.dish), note: null });
  }
  const toPlan = days.filter((d) => !d.fixed && !d.skip);
  /** A meal the family set by hand that this change settles (deps.settle): planned around their dishes below, so the run has a
   *  meal to plan even when every other day is kept (a feedback edit of one meal with no own meal beside it). */
  const settling = (d: PlanDay) => !!deps.settle && !!only && d.fixed && d.edited && !d.skip && only.has(slotDayKey(d.date, d.slot)) && d.date >= from;
  const nothingToPlan = !days.some((d) => !d.fixed || settling(d));
  // A change's slot-day that no one eats now (a fast takes its one person off an add-on: X2) goes, never kept as planned.
  const nobody = changeMeals ? saved.filter((x) => only!.has(slotDayKey(x.date!, x.slot)) && !x.edited && x.status !== "confirmed" && !days.some((y) => y.date === x.date && same(y.slot, x.slot))) : [];
  if (nobody.length) log(`${nobody.map((x) => `${x.date} ${x.slot}`).join(", ")}: no one eats there now, it goes`);
  /** A change's meals no one eats now, gone: saved through the save point and said ("nothing planned"). */
  const goneMeals = nobody.map((x) => ({ date: x.date!, slot: x.slot }));
  const goneText = goneMeals.map((m) => ({ label: `${weekdayLong(m.date)} ${m.slot}`, skip: null, aside: null, off: null, note: null, dishes: [] }));
  if (nothingToPlan && goneMeals.length && deps.scope) {
    commit(db, deps.emit, (tx, ch) => savePlan(tx, { scope: deps.scope!, drop: goneMeals, said: new Set(goneMeals.map(keyOf)) }, "app", ch));
    const change: ChangeText = { meals: goneText, unmet: [], new_dishes: [], question: null, link: weekLink(deps.basePath, weekStart) };
    return done({ ok: true, week_start: weekStart, message: changeMessage(change), change, send_to: sendTo(db, fresh ?? deps.household),
      instructions: `Send message to the family word for word, as one message, then end your turn. ${SEND_TO_LINE}` });
  }
  if (nothingToPlan) return done({ ok: false, reason: "no_meals", say: only ? "There is no meal left to plan there."
    : deps.range ? "There are no meals left to plan on those days." : "There are no days left to plan in that week." });

  const order = slots.filter((s) => days.some((d) => same(d.slot, s.name) && !d.fixed)).map((s) => s.name);
  // Never a plan from an empty library (#29): a meal with no shape of its own, none of the family's dishes and no plate of
  // theirs is asked about, unless they said to suggest new dishes there. Only when no meal is known does it stop the plan:
  // else that meal is left out of the week and named in the plan's one question (owner 25 Nov).
  const known = (n: string) => { const s = slots.find((x) => same(x.name, n))!;
    return s.kind === "addon" || !!s.templates?.length || slotFacts(s, library, histories.get(n.toLowerCase()) ?? []).plates.length > 0
      || library.some((d) => same(d.slot, n) && plannable(d)); };
  const unknown = order.filter((n) => !known(n));
  const leftOut: string[] = [];
  /** A main meal eaten at home is never left empty (owner, 27 Nov): with nothing of theirs known there, it is planned with new
   *  dishes of that meal and asked about, while another meal of theirs is known. */
  const isMain = (n: string) => slots.find((x) => same(x.name, n))?.kind === "main";
  if (unknown.length && !changeMeals && !deps.suggest_new) {
    if (unknown.length === order.length) return done({ ok: false, reason: "no_dishes", ask: noDishesAsk(unknown), say: noDishesAsk(unknown) });
    const gone = unknown.filter((n) => !isMain(n));
    const out = (n: string) => gone.some((u) => same(u, n)) || (() => { const s = slots.find((x) => same(x.name, n)); return s?.kind === "addon" && !!s.addon_of && gone.some((u) => same(u, s.addon_of!)); })();
    for (const xs of [days, toPlan, noOne]) for (let i = xs.length - 1; i >= 0; i--) if (!xs[i].fixed && out(xs[i].slot)) xs.splice(i, 1);
    // A box of a main meal (a tiffin, a lunch or breakfast box) with nothing of its own told carries the family's meal (design
    // 06; manual test 30 Nov: "Nisha's tiffin" asked as a meal with no dishes): never asked about, nothing of its own planned.
    const carried = (n: string) => slots.find((x) => same(x.name, n))?.kind === "custom" && /\b(?:tiffin|lunch|breakfast|dinner)\b/i.test(n);
    for (const n of order.filter(out)) if (!carried(n)) leftOut.push(n);
    if (leftOut.length) log(`no dishes known for ${leftOut.join(", ")}: left out of this week, asked`);
    const boxes = order.filter((n) => out(n) && carried(n));
    for (const b of boxes) ruleImpact({ stage: "plan", rule: "makePlan.carriedBox", quote: b, before: `asked: no dishes known for ${b}`, after: null, effect: "dropped" });
    if (boxes.length) log(`${boxes.join(", ")}: no food of its own told, it carries the family's meal`);
  }
  // They said to suggest some (their answer to the no_dishes question), or a main meal of theirs has nothing known: a meal with
  // nothing of theirs is planned this once from a plain plate of that meal, its dishes new (never saved as their templates).
  const suggested = unknown.filter((n) => { const s = slots.find((x) => same(x.name, n)); return !!s && s.kind !== "addon" && !s.templates?.length && (!!deps.suggest_new || s.kind === "main"); });
  /** The main meals planned with new dishes only because none of theirs is known: asked about in the one question. */
  const added = deps.suggest_new ? [] : suggested;
  for (const n of suggested) { const i = slots.findIndex((x) => same(x.name, n)); slots[i] = { ...slots[i], templates: plainPlate(slots[i], slots) }; }
  if (suggested.length) log(`suggesting new dishes for ${suggested.join(", ")}: a plain plate of each`);
  const unmet: string[] = [];
  const w: Week = { days, slots: new Map(slots.map((s) => [s.name.toLowerCase(), slotFacts(s, library, histories.get(s.name.toLowerCase()) ?? [])])), rules, library,
    facts, guestTags, done: new Set(), newDishes: new Map(), work: listDishWork(db) };

  // 3. The week filled by code from the templates; the cook's visits kept to her limit where a template fits; what is not
  // known for someone's rule comes back in unknowns, asked in the one question.
  const t0 = clock();
  const cooks = kitchenCooks(db);
  const visits = cooks.flatMap((c) => visitsOf(rules, c, slots));
  // The meal score (design 07): the variety's first few templates of each meal scored, the best valid kept.
  const scoring = scoreContext(db, { slots, cooks, weekly: household.weekly, cuisines: houseCuisines(db) });
  const fillInput = { days, slots, library, history: histories, rules, cuisines: scoring.cuisines, newCap: newDishesSet(db),
    facts: w.facts, guestTags: w.guestTags, visits, suggested, today, chooseTemplate: templateChooser({ w, days, ctx: scoring, today }),
    ...fillFood(scoring) };
  const filled: FillResult = fillWeek(fillInput);
  for (const line of filled.log) log(line);
  log(`filled ${toPlan.length} slot-days in ${clock() - t0} ms: ${filled.placed.length} new dishes placed`);
  for (const [k, v] of filled.facts) if (!w.facts.has(k)) w.facts.set(k, v);
  if (filled.ownItems) w.ownItems = filled.ownItems;
  unmet.push(...filled.unmet);
  /** Each placed dish's own fields (new, not for, its note, who it is for), by date|slot|dish key. */
  const placedAs = new Map<string, { new: boolean; not_for: string[]; note: string | null; for_people: string[] }>();
  const placedKey = (d: { date: string; slot: string }, name: string) => `${d.date}|${d.slot}|${dishKey(name)}`;
  const forOf = (d: PlanDay, name: string): string[] => placedAs.get(placedKey(d, name))?.for_people ?? [];
  /** The people whose whole meal at a home meal is their own dish that day (plates.ts INSTEAD), by its slot-day key. */
  const insteadAt = new Map<string, string[]>();
  /** By date|slot|dish key: a family dish someone with their whole own meal still eats (it is in their own meal too: the
   *  elder's chapati beside the family's sabzi). */
  const keptFor = new Map<string, string[]>();
  const addTo = (m: Map<string, string[]>, k: string, ps: string[]) => m.set(k, uniq([...(m.get(k) ?? []), ...ps]));
  /** Who a dish is not for: among its own people when it is only for some (a swap's item); someone whose own meal stands in
   *  for it, or whose own dish of its kind does (offOf, below: one plate each, never two). */
  /** By date|slot|dish key: the people whose plate the repair chose again leaves a family dish of the meal off. */
  const leftOff = new Map<string, string[]>();
  /** By date|slot|dish key: who the model keeps off a dish it chose (owner, exp.6: who eats what is the model's word); a dish
   *  it said nothing of keeps who code notices a hard rule is against (the fallback). */
  const decidedOff = new Map<string, string[]>();
  const ruleOffOf = (d: PlanDay, name: string, f: string[]) => decidedOff.get(placedKey(d, name)) ?? notFor(w, f.length ? { ...d, people: f } : d, name);
  const notForOf = (d: PlanDay, name: string): string[] => { const f = forOf(d, name), k = placedKey(d, name);
    const kept = keptFor.get(k) ?? [];
    const own = f.length ? [] : (insteadAt.get(slotDayKey(d.date, d.slot)) ?? []).filter((p) => !kept.some((x) => same(x, p)));
    return uniq([...ruleOffOf(d, name, f), ...own, ...offOf(d, name), ...(f.length ? [] : leftOff.get(k) ?? [])]); };
  /** A change put on a meal: its dishes, who each is for. */
  const applyCandidate = (d: PlanDay, c: Candidate) => {
    d.dishes = [...c.dishes];
    for (const name of c.dishes) {
      const k = placedKey(d, name), had = placedAs.get(k);
      const forPeople = c.state?.[dishKey(name)] ?? (c.own && dishKey(c.own.dish) === dishKey(name) ? c.own.who : had?.for_people ?? []);
      placedAs.set(k, { new: had?.new ?? false, not_for: [], note: had?.note ?? null, for_people: forPeople });
      if (!filled.places.has(dishKey(name))) { const pl = placeOfDish(w, d.slot, name); if (pl.kind) filled.places.set(dishKey(name), pl); }
    }
  };
  /** A choice of the model put on a meal (judge/mealChoice.ts Choice): the family's dishes, each person's own beside them (their
   *  earlier own dishes kept unless the model gave them new ones), who it keeps off what. */
  const applyChoice = (d: PlanDay, c: Choice, why: string) => {
    const ownNew = c.own.map((o) => ({ dish: o.dish, who: o.who.map((p) => d.people.find((x) => same(x, p)) ?? p) }));
    const theirs = d.dishes.filter((n) => forOf(d, n).length > 0 && !c.dishes.some((x) => dishKey(x) === dishKey(n)) && !ownNew.some((o) => dishKey(o.dish) === dishKey(n))
      && !forOf(d, n).every((p) => ownNew.some((o) => o.who.some((x) => same(x, p)))));
    applyCandidate(d, { dishes: uniq([...c.dishes, ...ownNew.map((o) => o.dish), ...theirs]), why,
      state: Object.fromEntries([...c.dishes.map((n) => [dishKey(n), [] as string[]] as const), ...ownNew.map((o) => [dishKey(o.dish), o.who] as const), ...theirs.map((n) => [dishKey(n), forOf(d, n)] as const)]) });
    for (const o of ownNew) { decidedOff.set(placedKey(d, o.dish), []); for (const p of o.who) if (!d.people.some((x) => same(x, p))) d.people.push(p); }
    if (c.notFor) for (const n of c.dishes) decidedOff.set(placedKey(d, n), (c.notFor.get(dishKey(n)) ?? []).map((p) => d.people.find((x) => same(x, p)) ?? p));
  };
  /** What code noticed of a meal before the model chooses it (owner, exp.6: findings to the choice), by its slot-day key. */
  const noticedBefore = new Map<string, Finding[]>();
  const notice = (k: string, f: Finding) => noticedBefore.set(k, [...(noticedBefore.get(k) ?? []), f]);
  for (const [k, ws] of deps.why ?? []) for (const w of ws) notice(k, replanWhyFinding(w));
  /** The fill's dishes past what the meal's plates hold (one dal means one dal, a small box), by slot-day key: a finding to the
   *  choice; kept to the plate only where the model never chooses the meal (the fill's plate is the fallback). */
  const beyondAt = new Map<string, string[]>();
  for (const d of toPlan) {
    const k = slotDayKey(d.date, d.slot), all = filled.plates.get(k) ?? [], slot = slots.find((x) => same(x.name, d.slot));
    const kept = slot ? keptToPlate(all, slot, (name) => filled.places.get(dishKey(name))) : all;
    if (kept.length < all.length) { const beyond = all.filter((x) => !kept.includes(x)).map((x) => x.name); beyondAt.set(k, beyond); notice(k, pastPlateFinding(beyond)); }
    d.dishes = all.map((x) => x.name);
    for (const x of all) placedAs.set(placedKey(d, x.name), x);
  }
  // 2b. Placing, inside the scope only (the days this run plans; every other day is kept as saved and only counted): each habit
  // (habits.ts) on at most its judged count of days less those the week has it already, at its judged meals, spread; its other
  // filled days left (that person eats the family's meal then). A habit not judged keeps the fill's days.
  const ruleOfOwn = (slot: string) => { const o = own.find((x) => same(x.name, slot)); return o ? [...rules, ...habitAt].find((r) => `own:${r.id}` === o.id) : undefined; };
  const habitOf = (slot: string) => { const r = ruleOfOwn(slot); return r && habitRules.includes(r) ? habitKey(r) : null; };
  /** A habit's own days past its judged count (habits.ts placeHabit): each a finding to the choice of its home meal that day;
   *  the model's `family_plate` decides, and where the model never chooses that meal, the day goes as before (the fallback). */
  const habitMore: { date: string; slot: string; d: PlanDay }[] = [];
  for (const key of habitKeys) {
    const h = habits.get(key);
    if (!h) continue;
    const ownDays = days.filter((d) => habitOf(d.slot) === key && d.dishes.length && !d.skip);
    // Days the week has it already: a kept meal with one of its dishes for them.
    const itsDishes = habitRules.filter((r) => habitKey(r) === key).flatMap((r) => platesOf(r).flatMap((t) => t.parts.flatMap((x) => ("dish" in x && (x as { dish?: string }).dish ? [dishKey((x as { dish: string }).dish)] : []))));
    const had = uniq(ownDays.filter((d) => d.fixed && d.dishes.some((n) => itsDishes.includes(dishKey(n)))).map((d) => d.date));
    const cands = ownDays.filter((d) => !d.fixed).map((d) => ({ date: d.date, slot: ownHome(own.find((o) => same(o.name, d.slot))!), d }));
    const keep = new Set(placeHabit(h, cands, had).map((x) => x.d));
    const more = cands.filter((x) => !keep.has(x.d));
    for (const c of more) { habitMore.push(c); notice(slotDayKey(c.date, c.slot), habitDaysFinding(`${c.d.people.join(" and ")}'s ${c.d.slot}`, cands.length + had.length, h.times_per_week)); }
  }
  // How often a judged dish comes, spaced over the days, is the model's to judge (owner, exp.5: "code based checks tend to clash
  // with user feedback"): the judged frequencies go to the choice as context (howOften) and to the repeat question; code places
  // only what the model chose, with no count per calendar week and no rule against two days running.
  // 3c. The model chooses the dishes of every meal of the range in one go (judge/mealChoice.ts; owner, exp.4: "plan the whole set
  // of days at once first"): from a broad list code prepares for each meal (the family's dishes, the dishes their plates name or
  // their words call, catalog dishes of their plates' kinds, the fill's), with what code noticed (who a dish may go against a
  // hard rule of, a plate past the family's, an own dish more days than said), the family's words, the people, the meals around
  // and the cook's visit. The model's answer is placed as it chose it (findings asked about once, then logged). A meal the model
  // never chose is never planned by code (owner, exp.4): the plan waits.
  // A family meal code reads as not cooked at home or with no one at it is asked too, with what code noticed; a box, an add-on and
  // someone's own meal with the plate the fill made for it as a proposal, kept where the model leaves it (owner, exp.8).
  const familyMeal = (name: string) => { const s = slots.find((x) => same(x.name, name)); return s?.kind === "main" && !own.some((o) => same(o.name, name)); };
  const choosing = slots.map((s) => ({ slot: s,
    days: [...toPlan.filter((d) => same(d.slot, s.name) && !d.fixed && !d.skip && d.dishes.length > 0),
      ...(familyMeal(s.name) ? [...days, ...noOne].filter((d) => same(d.slot, s.name) && !d.fixed && noticedServed(d) !== "cooked") : [])],
    templates: filled.templates.get(s.name.toLowerCase()) ?? s.templates ?? [], filled: new Map<string, string[]>() })).filter((m) => m.days.length);
  for (const m of choosing) for (const d of m.days) m.filled.set(d.date, d.dishes.filter((n) => !forOf(d, n).length));
  const howOften = new Map<string, string>();
  for (const r of library) { const f = dishFreq.get(r.key), words = uniq([r.frequency ?? "", r.said ?? "", ...plateWords(r.name, r.slot)].filter(Boolean));
    if (f || words.length) howOften.set(r.key, [f ? `about ${f.times_per_week} a week${f.meals.length ? ` at ${f.meals.join(", ")}` : ""}` : "", ...words.map((x) => `"${x}"`)].filter(Boolean).join("; ")); }
  const children = scoring.people.filter((p) => p.group === "child").map((p) => p.name.toLowerCase());
  const newBudget = Math.max(newDishesSet(db) ?? 2, uniq(filled.placed.map((p) => dishKey(p.dish))).length);
  /** The meals planned now, by date then meal (family dishes): what a request shows around the meals it asks. */
  const aroundNow = () => { const out: Record<string, Record<string, string[]>> = {};
    for (const d of days.filter((x) => !x.skip && x.dishes.length && !own.some((o) => same(o.name, x.slot)))) (out[d.date] ??= {})[d.slot] = d.dishes.filter((n) => !forOf(d, n).length);
    return out; };
  /** What code noticed of a meal before the choice from the family's exceptions and usual week: each exception covering it, how
   *  it reads the meal is had when not cooked, no one at it. */
  const mealFindings = (d: PlanDay): Finding[] => [...exceptionsAt(exceptions, d.date, d.slot).map(exceptionFinding),
    ...(d.skip ? [servedFinding(SKIP_WORDS[d.skip], skipOf(exceptions, d.date, d.slot) ? "what the family said of that day" : `their usual ${weekdayLong(d.date)}`)] : []),
    ...(!d.people.length && !d.skip ? [noOneFinding(d.why)] : [])];
  /** A change's meal no one eats now, gone or back (its line in the reply). */
  const goneAt = (d: PlanDay) => goneMeals.findIndex((m) => m.date === d.date && same(m.slot, d.slot));
  /** A meal the model says is not cooked at home (or not had at all, it goes), where code read it otherwise. */
  const servedAs = (d: PlanDay, noticed: Served, served: Exclude<Served, "cooked">, why: string) => {
    if (served === noticed) return;
    ruleImpact({ stage: "plan", rule: "mealChoice.served", quote: `${d.date} ${d.slot}`, before: noticed, after: served, effect: "changed" });
    log(`${d.date} ${d.slot}: ${served.replace(/_/g, " ")}, the model's word (${why || "no reason given"})`);
    const tp = toPlan.indexOf(d); if (tp >= 0) toPlan.splice(tp, 1);
    if (served !== "skipped") { d.skip = served; d.dishes = d.dishes.filter((n) => forOf(d, n).length > 0); return; }
    const at = days.indexOf(d); if (at >= 0) days.splice(at, 1);
    if (only && goneAt(d) < 0 && saved.some((x) => x.date === d.date && same(x.slot, d.slot))) {
      goneMeals.push({ date: d.date, slot: d.slot }); goneText.push({ label: `${weekdayLong(d.date)} ${d.slot}`, skip: null, aside: null, off: null, note: null, dishes: [] });
    }
  };
  /** A meal code read as not cooked (or with no one at it) that the model says is cooked: planned with the rest. */
  const cookedNow = (d: PlanDay, why: string) => {
    ruleImpact({ stage: "plan", rule: "mealChoice.served", quote: `${d.date} ${d.slot}`, before: noticedServed(d), after: "cooked", effect: "changed" });
    log(`${d.date} ${d.slot}: cooked at home, the model's word (${why || "no reason given"})`);
    d.skip = null;
    if (!days.includes(d)) days.push(d);
    if (!toPlan.includes(d)) toPlan.push(d);
    const g = goneAt(d); if (g >= 0) { goneMeals.splice(g, 1); goneText.splice(g, 1); }
  };
  /** The meals the model chose nothing for: planned by no one (the plan waits for the model). */
  const unchosen: string[] = [];
  /** The model's choice of each meal it chose, by slot-day key. */
  const modelChose = new Map<string, Choice>();
  /** The kinds of the dishes a choice brought, from the list it chose from (what the score reads them as). */
  const placeKinds = (cands: { dish: string; kind: string | null; sub: string | null; yours: boolean }[], names: string[]) => {
    for (const n of names) { const c = cands.find((x) => dishKey(x.dish) === dishKey(n)); if (c?.kind && !filled.places.has(dishKey(n))) filled.places.set(dishKey(n), { kind: c.kind, sub: c.sub, item: c.yours ? null : c.dish }); }
  };
  const chooseDeps = (meals: MealToChoose[], usedNew?: ReadonlySet<string>): ChooseDeps => ({ w, meals, rules, library, cuisines: scoring.cuisines, ownItems: filled.ownItems ?? w.ownItems,
    howOften, newBudget, usedNew, childAt: (d) => d.people.some((p) => children.includes(p.toLowerCase())),
    placeOf: (slot, n) => { const pl = filled.places.get(dishKey(n)) ?? placeOfDish(w, slot, n); return { kind: pl.kind ?? null, sub: pl.sub ?? null }; },
    needsOf: (p) => uniq([...foodOf(scoring, p).goals.map((g) => g.replace(/_/g, " ")), ...rules.filter((r) => !r.hard && !!r.who && same(r.who, p)).map((r) => r.quote)]),
    cookAt: (d) => { const v = visits.find((x) => x.meals.some((m0) => same(m0, d.slot)) && (!x.days.length || x.days.includes(weekdayOf(d.date))));
      return v ? `${v.cook ?? "the cook"} makes ${v.label} in one visit${v.cap ? `, at most ${v.cap} dishes` : ""}` : null; },
    around: aroundNow,
    // A change's re-plan (a scope): the change in words and each meal's dishes as they were, for the model to keep where the
    // change does not touch them.
    ...(deps.scope ? { change: deps.scope.why, wasOf: (d: PlanDay) => saved.find((x) => x.date === d.date && same(x.slot, d.slot))?.dishes.filter((x) => !x.for_people.length).map((x) => x.dish) ?? null } : {}),
    lastWeek: (slot) => (histories.get(slot.toLowerCase()) ?? []).filter((h) => !!h.date && h.date < weekStart && h.date >= addDays(weekStart, -7)).flatMap((h) => h.dishes.map((x) => x.dish)),
    ask: (req) => model(req, INGREDIENTS_RESERVE_MS), log, findingsOf: (d) => noticedBefore.get(slotDayKey(d.date, d.slot)) ?? [],
    placed: (d, chosen, why, cands) => {
      const noticed = noticedServed(d), served = chosen?.served === "cooked" && !(chosen.people ?? d.people).length ? noticed : chosen?.served ?? noticed;
      if (served !== "cooked") return servedAs(d, noticed, served, chosen?.why ?? "");
      if (!chosen && !familyMeal(d.slot)) return;
      if (noticed !== "cooked") cookedNow(d, chosen?.why ?? "");
      if (chosen?.people) d.people = chosen.people.map((p) => d.people.find((x) => same(x, p)) ?? p);
      const before = d.dishes.filter((n) => !forOf(d, n).length);
      if (!chosen) {
        ruleImpact({ stage: "plan", rule: "mealChoice.fallback", quote: `${d.date} ${d.slot}`, before: why, after: codePath(db)?.fill ? before : "not planned", effect: "dropped" });
        if (!codePath(db)?.fill) unchosen.push(`${d.date} ${d.slot}: ${why.join("; ")}`);
        return;
      }
      modelChose.set(slotDayKey(d.date, d.slot), chosen);
      placeKinds(cands, [...chosen.dishes, ...chosen.own.map((o) => o.dish)]);
      applyChoice(d, chosen, "chosen by the model");
      ruleImpact({ stage: "plan", rule: "mealChoice.chosen", quote: `${d.date} ${d.slot}`, before, after: d.dishes, effect: "changed" });
    } });
  for (const m of choosing) for (const d of m.days) for (const f of mealFindings(d)) notice(slotDayKey(d.date, d.slot), f);
  if (choosing.length) {
    const t1 = clock();
    const proposedOf = (d: PlanDay) => (familyMeal(d.slot) ? null : d.dishes.filter((n) => !forOf(d, n).length));
    const res = await chooseRange({ ...chooseDeps(choosing), proposedOf });
    log(`meals chosen by the model: ${choosing.reduce((n, m) => n + m.days.length, 0)} meals in ${res.split} request${res.split === 1 ? "" : "s"} (${res.calls} made, ${res.fallbacks} not chosen) in ${clock() - t1} ms`);
    if (res.stop && !res.stop.ok) return stopped(res.stop);
    if (unchosen.length) {
      log(`not planned: the model chose nothing for ${unchosen.join(" | ")}`);
      return done({ ok: false, reason: "model_unavailable", say: PLAN_LATER_SAY });
    }
  }
  // What was noticed before the choice, where the model never chose the meal (the fallback, as before exp.6): the fill's plate
  // kept to the family's plates, and a habit's own days past its count go. Where it chose, its choice stands: an own day goes
  // only for those it gave the family's plate (`family_plate`).
  for (const d of toPlan) {
    const k = slotDayKey(d.date, d.slot), beyond = beyondAt.get(k);
    if (!beyond || modelChose.has(k)) continue;
    const slot = slots.find((x) => same(x.name, d.slot)), all = filled.plates.get(k) ?? [];
    const kept = slot ? withinPlate(all, slot, (name) => filled.places.get(dishKey(name)), `${d.date} ${d.slot}`) : all;
    filled.plates.set(k, kept);
    d.dishes = d.dishes.filter((n) => !beyond.includes(n));
    log(`${d.date} ${d.slot}: kept to its plate, ${beyond.join(", ")} left out`);
  }
  for (const c of habitMore) {
    const choice = modelChose.get(slotDayKey(c.date, c.slot));
    if (choice && !c.d.people.some((p) => choice.familyPlate.some((x) => same(x, p)))) continue;
    ruleImpact({ stage: "plan", rule: "habits.placed", quote: `${c.date} ${c.d.slot}`, before: c.d.dishes, after: choice ? "the family's plate, the model's word" : null, effect: "dropped" });
    c.d.dishes = [];
  }
  // A meal the family set by hand that a change settles (deps.settle: a swap, a side added, a plate set for a day): its dishes
  // as they set them, pinned, and the meal scored and repaired around them like any other (round 16: one pipeline).
  const pinnedAt = new Map<string, string[]>();
  for (const d of days.filter(settling)) {
    const row = saved.find((x) => x.date === d.date && same(x.slot, d.slot));
    if (!row?.dishes.length) continue;
    d.fixed = false; d.dishes = row.dishes.map((x) => x.dish); toPlan.push(d);
    // Who each dish is for as they set it; who it is not for is the rules' word and the plates' (never a stale mark kept).
    for (const x of row.dishes) placedAs.set(placedKey(d, x.dish), { new: x.new, not_for: [], note: x.note, for_people: x.for_people });
    pinnedAt.set(slotDayKey(d.date, d.slot), d.dishes.map(dishKey));
    // Someone's own dish they set there too stays as set; anyone else's own dish of that meal is planned beside theirs (an
    // elder's own phulkas on a dinner they set by hand).
    for (const x of days) if (x.date === d.date && own.some((o) => same(o.name, x.slot) && same(ownHome(o), d.slot))
      && (deps.settle === "whole" || row.dishes.some((y) => y.for_people.some((p) => x.people.some((q) => same(p, q)))))) x.fixed = true;
  }
  /** The place (kind) of a dish at a meal. */
  const kindOf = (slot: string, name: string) => filled.places.get(dishKey(name)) ?? placeOfDish(w, slot, name);
  // One meal, one set of dishes (plates.ts), assembled BEFORE it is scored (round 16: the scored plan is the sent plan): each
  // own meal's dishes join its home meal's, for its person; one who has their whole meal so (their light dinner, their ragi
  // dosa) is at that meal with it, the other dishes not theirs (a dish of the family's that is in their own meal too stays
  // theirs); an own dish of a kind the family's plate has takes that dish's place for them. The own days go.
  for (const od of [...days].filter((x) => own.some((o) => same(o.name, x.slot)))) {
    const o = own.find((x) => same(x.name, od.slot))!, home = ownHome(o);
    const at = days.indexOf(od); days.splice(at, 1); const tp = toPlan.indexOf(od); if (tp >= 0) toPlan.splice(tp, 1);
    if (od.fixed || !od.dishes.length) continue;
    let main = days.find((x) => x.date === od.date && same(x.slot, home));
    if (!main) { main = { ...od, slot: home }; days.push(main); toPlan.push(main); }
    const instead = o.kind === "custom" || ownMealInstead(o);
    const swappedFor: string[] = [];
    for (const name of od.dishes) {
      // Their own dish against a hard rule of that meal as code reads it (a stay's "no eggs at all") is no reason to leave it out
      // (owner, exp.6): the score's rule question judges their plate with that finding, and the repair asks the model.
      const k = placedKey(main, name), was = placedAs.get(placedKey(od, name));
      if (main.dishes.some((x) => dishKey(x) === dishKey(name))) {
        const had = placedAs.get(k);
        if (had?.for_people.length) placedAs.set(k, { ...had, for_people: uniq([...had.for_people, ...od.people]) });
        else if (instead) addTo(keptFor, k, od.people);
        continue;
      }
      if (!instead) {
        const kd = kindOf(od.slot, name).kind;
        const fam = kd ? main.dishes.find((x) => !forOf(main!, x).length && same(kindOf(main!.slot, x).kind ?? "", kd)) : undefined;
        if (fam) swappedFor.push(`${name} for ${fam}`);
      }
      main.dishes.push(name);
      placedAs.set(k, { new: was?.new ?? false, not_for: [], note: was?.note ?? null, for_people: [...od.people] });
      if (!filled.places.has(dishKey(name))) { const pl = placeOfDish(w, od.slot, name); if (pl.kind) filled.places.set(dishKey(name), pl); }
    }
    for (const p of od.people) if (!main.people.some((x) => same(x, p))) main.people.push(p);
    const keptOwn = od.dishes.some((n) => main!.dishes.some((x) => dishKey(x) === dishKey(n)));
    if (instead && keptOwn) insteadAt.set(slotDayKey(main.date, main.slot), uniq([...(insteadAt.get(slotDayKey(main.date, main.slot)) ?? []), ...od.people]));
    // An own meal named dish by dish by the family (its plate's named dish) is their choice: kept by the repair.
    const named = (o.templates ?? []).flatMap((t) => t.parts.flatMap((p) => ("dish" in p && (p as { dish?: string }).dish ? [dishKey((p as { dish: string }).dish)] : [])));
    const ownNamed = od.dishes.filter((n) => named.includes(dishKey(n))).map(dishKey);
    if (ownNamed.length) pinnedAt.set(slotDayKey(main.date, main.slot), uniq([...(pinnedAt.get(slotDayKey(main.date, main.slot)) ?? []), ...ownNamed]));
    ruleImpact({ stage: "plan", rule: "plates.ownDish", quote: `${od.date} ${home}`, before: od.slot, after: swappedFor.length ? [...od.dishes, `in place: ${swappedFor.join(", ")}`] : od.dishes, effect: "merged" });
  }
  // 3a. How the week's dishes are made (blocks.ts): each dish on a plate never judged, judged once by the model with the others
  // (the same base named the same way; what the catalog knows of their ingredients given as context), checked, and kept. A call
  // that fails leaves those dishes at their usual estimate, logged.
  const judged = w.work!;
  const judgeWork = async (): Promise<Failure | null> => {
    const toJudge = uniq(days.filter((d) => !d.skip).flatMap((d) => d.dishes)).filter((n) => !judged.has(dishKey(n)));
    if (!toJudge.length) return null;
    const known = uniq([...judged.values()].flatMap((x) => (x.base ? [x.base.name] : [])));
    const batches = Array.from({ length: Math.ceil(toJudge.length / CONTAINS_BATCH) }, (_, j) => toJudge.slice(j * CONTAINS_BATCH, (j + 1) * CONTAINS_BATCH));
    const answers = await Promise.all(batches.map((batch) => model({ tier: "balanced", task: "plan", purpose: "meal plan: how dishes are made", system: BLOCKS_SYSTEM, schema: BLOCKS_SCHEMA,
      maxTokens: 4000, user: JSON.stringify({ dishes: batch, known, ingredients: Object.fromEntries(batch.flatMap((n) => { const i = catalogIngredients(n); return i?.length ? [[n, i.map((x) => x.name)]] : []; })) }) }, INGREDIENTS_RESERVE_MS)));
    const now = new Map<string, DishWork>();
    for (const [i, r] of answers.entries()) {
      if (!r.ok) { log(`how dishes are made: not judged (${r.code}) for ${batches[i].join(", ")}: their usual estimate`); ruleImpact({ stage: "plan", rule: "blocks.fallback", quote: r.code, before: batches[i], after: "usual estimate", effect: "dropped" }); if (isStop(r.code)) return r; continue; }
      for (const x of isObject(r.json) && Array.isArray(r.json.dishes) ? r.json.dishes.filter(isObject) : []) {
        const n = batches[i].find((y) => same(y, String(x.dish ?? "")));
        if (n) now.set(dishKey(n), checkedWork(n, x));
      }
    }
    for (const [k, v] of now) judged.set(k, v);
    commit(db, deps.emit, (tx, ch) => saveDishWork(tx, now, "app", ch));
    log(`how dishes are made: ${now.size} of ${toJudge.length} judged; bases ${uniq([...now.values()].flatMap((x) => (x.base ? [x.base.name] : []))).join(", ") || "none"}`);
    return null;
  };
  // 3b. The score drives the plan (round 13; round 16: on the plates as they will be sent). Each planned meal, its own dishes,
  // packed plates and who is off what in place, is scored; one failing a hard gate, below its Ease bar or leaving someone
  // below their bar is repaired (small changes, each re-scored, kept only when the meal and the week come out better), then
  // planned anew; a dish the family named is kept and repaired around. What still is not right: a hard gate is one question; a
  // meal below its Ease bar is said in a light note, or asked once when far below (below). Hard rules stay gates.
  const flexible = (p: string) => (scoring.profile.flexible ?? []).some((x) => same(x, p));
  // A person's bar at a meal: lower for someone who adjusts; an exception there moves it (a rushed day a little lower, a
  // guest meal a little higher).
  const barAt = (p: string, d?: PlanDay) => { const pr = d ? profileAt(scoring.profile, exceptions, d.date, d.slot) : scoring.profile;
    return flexible(p) ? FLEX_MIN : pr.person_min ?? PERSON_MIN; };
  const bar = (p: string) => barAt(p);
  /** The people a family dish is not for because their own dish of its kind is on the plate (their chapati for the family's
   *  roti), never someone whose whole meal is their own (they are off every dish but theirs already). */
  const offOf = (d: PlanDay, name: string): string[] => {
    if (forOf(d, name).length) return [];
    const kd = kindOf(d.slot, name).kind, inst = insteadAt.get(slotDayKey(d.date, d.slot)) ?? [];
    if (!kd) return [];
    // Their rice or bread takes the place of the family's (any staple: their chapati for the family's rice), any other dish of
    // its own kind.
    const staple = (k: string | null) => !!k && !!catalogKind(k)?.staple;
    const stands = (x: string) => { const k = kindOf(d.slot, x).kind; return same(k ?? "", kd) || (staple(k) && staple(kd)); };
    return uniq(d.dishes.filter((x) => dishKey(x) !== dishKey(name) && forOf(d, x).length && stands(x)).flatMap((x) => forOf(d, x))
      .filter((p) => !inst.some((i) => same(i, p))));
  };
  const dishOfNow = (d: PlanDay, name: string) => ({ name, new: placedAs.get(placedKey(d, name))?.new ?? false,
    not_for: notForOf(d, name), for_people: forOf(d, name), note: placedAs.get(placedKey(d, name))?.note ?? null });
  const eatersOf = (d: PlanDay, name: string) => { const f = forOf(d, name); return f.length ? f : d.people; };
  const breaksFor = (d: PlanDay, name: string, who: string[]) => who.some((p) => ruleBreaks(w, { ...d, people: [p] }, name).length > 0);
  /** The dishes of a kind the meal may have: the family's at that meal, then the catalog's everyday ones, never one on the plate. */
  const poolOf = (d: PlanDay, kind: string, sub: string | null, plate: string[]) => {
    const theirs = library.filter((r) => same(r.slot, d.slot) && plannable(r) && !!r.kind && same(r.kind, kind)).sort((a, b) => Number(!!sub && !same(b.sub ?? "", sub)) - Number(!!sub && !same(a.sub ?? "", sub))).map((r) => r.name);
    const common = suggestable(kind, { sub, cuisines: scoring.cuisines }).filter((it) => it.tier === "everyday").map((it) => it.name);
    // Never one had elsewhere at this meal this week while another fits (J2, round 15).
    const inWeek = new Set(days.filter((x) => x !== d && same(x.slot, d.slot)).flatMap((x) => x.dishes.map(dishKey)));
    const pool = uniq([...theirs, ...common]).filter((n) => !plate.some((x) => dishKey(x) === dishKey(n)));
    // Never one had at another meal that day while another fits (a dish twice in a day).
    const today = new Set(days.filter((x) => x !== d && x.date === d.date).flatMap((x) => x.dishes.map(dishKey)));
    const rank = (n: string) => Number(today.has(dishKey(n))) * 2 + Number(inWeek.has(dishKey(n)));
    return [...pool].sort((a, b) => rank(a) - rank(b));
  };
  /** The meal's own ways of plating it (its templates' kinds). */
  const waysOf = (slot: string) => { const s0 = slots.find((x) => same(x.name, slot)); return s0 ? waysOfSlot(s0, slots) : []; };
  /** A meal of one dish the family named as the whole meal ("curd rice" as a dinner): a full plate by their word. */
  const wholeNamed = (d: PlanDay) => d.dishes.length === 1 && (slots.find((x) => same(x.name, d.slot))?.templates ?? []).some((t) => {
    if (t.parts.length !== 1 || isLinkedPart(t.parts[0]) || !("kind" in t.parts[0])) return false;
    const p0 = t.parts[0] as { kind: string; dish?: string; words?: string }, n = d.dishes[0];
    return (!!p0.dish && same(p0.dish, n)) || (!!p0.words && same(p0.words, n)) || same(kindOf(d.slot, n).kind ?? "", p0.kind);
  });
  /** A dish the family named for the meal (a plate's named dish, a dish they set by hand, someone's own dish they named): kept,
   *  the meal repaired around it. */
  const isPinned = (d: PlanDay, n: string) => (pinnedAt.get(slotDayKey(d.date, d.slot)) ?? []).includes(dishKey(n))
    || library.some((r) => r.key === dishKey(n) && same(r.slot, d.slot) && !!r.days?.includes(weekdayOf(d.date)))
    || (slots.find((x) => same(x.name, d.slot))?.templates ?? []).some((t) => t.parts.some((p) => "dish" in p && !!(p as { dish?: string }).dish && same((p as { dish: string }).dish, n)));
  /** Who each dish of a meal is for now (by dish key), to put it back or carry it with a swap. */
  const stateOf = (d: PlanDay): Record<string, string[]> => Object.fromEntries(d.dishes.map((n) => [dishKey(n), forOf(d, n)]));
  /** A swap that keeps whose the dish was: `alt` for `name`, its people carried. */
  const swapped = (d: PlanDay, name: string, alt: string): { dishes: string[]; state: Record<string, string[]> } =>
    ({ dishes: d.dishes.map((x) => (x === name ? alt : x)), state: { ...stateOf(d), [dishKey(alt)]: forOf(d, name) } });
  const cookTimes = scoring.profile.cook_times;
  const minutesOf = (d: PlanDay, n: string) => dishMinutes(dishView(w, d.slot, { name: n, new: placedAs.get(placedKey(d, n))?.new ?? false, not_for: [], for_people: [] }), cookTimes);
  /** A meal the family set by hand: kept as set; only someone a hard rule keeps off a dish of it may get their own beside it. */
  const setByHand = (d: PlanDay) => !!deps.settle && pinnedAt.has(slotDayKey(d.date, d.slot)) && d.edited;
  const candidatesOf = (d: PlanDay, m: MealScore): Candidate[] => {
    const all = mealCandidates(d, m);
    return setByHand(d) ? all.filter((c) => !c.also?.length && d.dishes.every((n) => c.dishes.includes(n))
      && c.dishes.filter((n) => !d.dishes.includes(n)).every((n) => (c.state?.[dishKey(n)] ?? []).length > 0)) : all;
  };
  const mealCandidates = (d: PlanDay, m: MealScore): Candidate[] => {
    const out: Candidate[] = [];
    // Never plain rice beside a whole rice dish (G2), and nothing that breaks a hard rule.
    const riceDish = (n: string) => catalogKind(kindOf(d.slot, n).kind ?? "")?.part === "complete" && !!catalogItem(n)?.item.contains_main.includes("white_rice");
    const plainRice = (n: string) => !!catalogKind(kindOf(d.slot, n).kind ?? "")?.staple && same(catalogKind(kindOf(d.slot, n).kind!)!.name, "Rice");
    const ok = (dishes: string[]) => dishes.every((n) => !breaksFor(d, n, eatersOf(d, n))) && !(dishes.some(riceDish) && dishes.some(plainRice));
    // A dish that breaks a hard rule for someone it is for: the closest allowed one of its kind in its place, else that person
    // their own dish of that kind beside it.
    for (const name of d.dishes.filter((n) => breaksFor(d, n, eatersOf(d, n)))) {
      const pl = kindOf(d.slot, name), who = eatersOf(d, name).filter((p) => breaksFor(d, name, [p]));
      for (const alt of pl.kind ? poolOf(d, pl.kind, pl.sub, d.dishes) : []) {
        const c = swapped(d, name, alt);
        if (ok(c.dishes)) out.push({ ...c, why: `${name} breaks a rule there: ${alt} instead` });
      }
      for (const alt of pl.kind && who.length < d.people.length ? poolOf(d, pl.kind, pl.sub, d.dishes) : [])
        if (!breaksFor(d, alt, who)) { out.push({ dishes: [...d.dishes, alt], state: { ...stateOf(d), [dishKey(alt)]: who }, why: `${alt} for ${who.join(", ")}` }); break; }
    }
    // The plate's missing part: the meal's way closest to the plate, what of it is not there, added.
    const kinds = d.dishes.map((n) => kindOf(d.slot, n).kind).filter((k): k is string => !!k);
    const ways = waysOf(d.slot).filter((wy) => wy.length);
    const closest = [...ways].sort((a, b) => b.filter((k) => kinds.some((x) => same(x, k))).length / b.length - a.filter((k) => kinds.some((x) => same(x, k))).length / a.length)[0];
    // Only for a plate the gate finds short of its way (a dish added is a dish more to cook).
    const short = m.gates.some((g) => g.gate === "full_plate" && !g.ok) && !wholeNamed(d);
    for (const k of short ? (closest ?? []).filter((k) => !kinds.some((x) => same(x, k))) : []) {
      const alt = poolOf(d, k, null, d.dishes).find((n) => ok([n]));
      if (alt) out.push({ dishes: [...d.dishes, alt], state: stateOf(d), why: `${d.slot} needs its ${k.toLowerCase()}: ${alt} added` });
    }
    // Someone whose goal the meal misses: a dish that keeps it, of the kinds the meal's own plates have first (the repair keeps
    // it only when the week as a whole gains; a trade it cannot settle is asked).
    for (const [who, v] of Object.entries(m.scores.person)) {
      if (v >= bar(who)) continue;
      for (const goal of foodOf({ people: scoring.people, profiles: scoring.profiles }, who).goals) {
        const mealKinds = waysOf(d.slot).flat();
        const ks = goalKinds(goal).filter((k) => !kinds.some((x) => same(x, k))).sort((a, b) => Number(mealKinds.some((x) => same(x, b))) - Number(mealKinds.some((x) => same(x, a))));
        for (const k of ks.slice(0, 2)) {
          const alt = poolOf(d, k, null, d.dishes).find((n) => ok([n]));
          if (alt) out.push({ dishes: [...d.dishes, alt], state: stateOf(d), why: `${goal.replace(/_/g, " ")} for ${who}: ${alt} added`, goal: { who, goal, kind: k } });
        }
        // Or a dish of the plate swapped for one of its kind that keeps it (paneer in the sabzi): no dish more to cook.
        for (const name of d.dishes.filter((n) => !isPinned(d, n))) {
          const pl = kindOf(d.slot, name);
          const alt = pl.kind && !catalogKind(pl.kind)?.staple ? poolOf(d, pl.kind, null, d.dishes).find((n) => ok([n]) && keepsGoal(goal, { name: n, kind: pl.kind })) : undefined;
          if (alt) out.push({ ...swapped(d, name, alt), why: `${goal.replace(/_/g, " ")} for ${who}: ${alt} for ${name}`, goal: { who, goal, kind: pl.kind! } });
        }
      }
    }
    const easeLow = belowEase(m);
    // Below its Ease bar (round 16): a lighter version of the meal first. Someone's own dish, not named by the family, given
    // up for the family's dish of its kind on the plate (their plate from the meal's dishes: one set of dishes to cook)...
    const inst = insteadAt.get(slotDayKey(d.date, d.slot)) ?? [];
    if (easeLow) for (const name of d.dishes.filter((n) => forOf(d, n).length && !isPinned(d, n) && !forOf(d, n).some((p) => inst.some((i) => same(i, p))))) {
      const who = forOf(d, name), kd = kindOf(d.slot, name).kind;
      const fam = kd ? d.dishes.find((x) => !forOf(d, x).length && same(kindOf(d.slot, x).kind ?? "", kd)) : undefined;
      if (fam && !breaksFor(d, fam, who)) {
        const state = stateOf(d); delete state[dishKey(name)];
        out.push({ dishes: d.dishes.filter((x) => x !== name), state, why: `${andList(who)} ${who.length > 1 ? "have" : "has"} the family's ${fam} in place of ${name}`, aim: "ease" });
      }
    }
    // ...a dish swapped for a quicker one of its kind, the family's own first...
    if (easeLow) for (const name of d.dishes.filter((n) => !isPinned(d, n))) {
      const pl = kindOf(d.slot, name);
      if (!pl.kind || catalogKind(pl.kind)?.staple) continue;
      const was = minutesOf(d, name);
      for (const alt of poolOf(d, pl.kind, null, d.dishes).filter((n) => minutesOf(d, n) < was).slice(0, 2)) {
        const c = swapped(d, name, alt);
        if (ok(c.dishes)) out.push({ ...c, why: `${alt}, quicker than ${name}`, aim: "ease" });
      }
    }
    // ...a dish the family makes extra the meal before (their make-ahead, learned: the profile's leftovers) in place of one of
    // its kind here, already made...
    if (easeLow) {
      const order = (x: PlanDay) => slots.find((y) => same(y.name, x.slot))?.order ?? 0;
      const eaten = days.filter((x) => !x.skip && x.dishes.length).sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b));
      const prev = eaten[eaten.indexOf(d) - 1];
      for (const l of prev ? scoring.profile.leftovers.filter((x) => same(x.slot, prev.slot) && prev.dishes.some((n) => dishKey(n) === dishKey(x.dish))) : []) {
        const kd = kindOf(prev.slot, l.dish).kind;
        const here = kd ? d.dishes.find((n) => !isPinned(d, n) && !forOf(d, n).length && same(kindOf(d.slot, n).kind ?? "", kd) && dishKey(n) !== dishKey(l.dish)) : undefined;
        const made = prev.dishes.find((n) => dishKey(n) === dishKey(l.dish))!;
        if (here) { const c = swapped(d, here, made); if (ok(c.dishes)) out.push({ ...c, why: `${made} made extra at ${prev.slot.toLowerCase()} in place of ${here}`, aim: "ease" }); }
      }
    }
    // ...a side less.
    if (easeLow && d.dishes.length > 2)
      for (const name of d.dishes.filter((n) => !isPinned(d, n) && !forOf(d, n).length && catalogKind(kindOf(d.slot, n).kind ?? "")?.part === "side"))
        out.push({ dishes: d.dishes.filter((x) => x !== name), state: stateOf(d), why: `${name} left for a simpler ${d.slot.toLowerCase()}`, aim: "ease" });
    // Someone low, or the meal too much work: each dish swapped for another of its kind (never a dish the family named for the
    // meal: their rajma chawal stays theirs).
    if (m.gates.every((g) => g.ok || !isHardGate(g))) for (const name of d.dishes.filter((n) => !isPinned(d, n))) {
      const pl = kindOf(d.slot, name);
      for (const alt of (pl.kind && !catalogKind(pl.kind)?.staple ? poolOf(d, pl.kind, pl.sub, d.dishes) : []).slice(0, 2)) {
        const c = swapped(d, name, alt);
        if (ok(c.dishes)) out.push({ ...c, why: `${name} swapped for ${alt}` });
      }
    }
    // A dish moved to another day: this meal's plate and a near day's of the same meal exchanged, for a hard rule of that day
    // (a stay's, a fast's, a dated rule) or a meal too much work for its day (a heavy plate to a day with more time); never a
    // plate the family named for its day.
    const near = toPlan.filter((o) => o !== d && same(o.slot, d.slot) && !o.fixed && !o.skip && o.dishes.length && o.dishes.join() !== d.dishes.join()
      && !o.dishes.some((n) => isPinned(o, n)) && !d.dishes.some((n) => isPinned(d, n)) && same(o.people.join(), d.people.join()))
      .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(d.date)) - Math.abs(Date.parse(b.date) - Date.parse(d.date))).slice(0, 3);
    const dayRule = m.gates.some((g) => g.gate === "critical" && !g.ok);
    for (const o of dayRule || easeLow ? near : []) if (ok(o.dishes))
      out.push({ dishes: [...o.dishes], state: stateOf(o), also: [{ day: o, dishes: [...d.dishes], state: stateOf(d) }], why: `${d.dishes.join(", ")} moved to ${weekdayLong(o.date)}`, ...(dayRule ? {} : { aim: "ease" as const }) });
    return out;
  };
  const pastMeals = listSlotDays(db, { from: addDays(from, -7), to: addDays(from, -1) }).filter((x) => !!x.date && !x.skip && x.dishes.length)
    .map((x) => ({ date: x.date!, slot: x.slot, dishes: x.dishes.map((y) => y.dish) }));
  const scoreNow = () => scoreMeals({ w, days, toPlan, ctx: scoring, today, dishOf: dishOfNow, past: pastMeals });
  /** The meal planned anew: the fill again for it alone, every other meal as it is, its dishes now kept off it; the dishes of
   *  someone's own kept beside it. Never a meal the family set by hand. */
  const anewOf = (d: PlanDay): Candidate | null => {
    if (d.dishes.some((n) => isPinned(d, n) && !forOf(d, n).length) && pinnedAt.has(slotDayKey(d.date, d.slot))) return null;
    const now = scoreNow().get(slotDayKey(d.date, d.slot));
    if (!now) return null;
    const hard = now.gates.filter((g) => !g.ok && isHardGate(g));
    if (!hard.length && !belowEase(now)) return null;
    // A meal of a dish the family named for it (their Monday undhiyu) is never planned anew for its cooking alone: theirs, kept.
    if (!hard.length && d.dishes.some((n) => isPinned(d, n) && !forOf(d, n).length)) return null;
    if (wholeNamed(d) && hard.every((g) => g.gate === "full_plate") && !belowEase(now)) return null;
    const ownDishes = d.dishes.filter((n) => forOf(d, n).length);
    const familyDishes = d.dishes.filter((n) => !forOf(d, n).length);
    const again = fillWeek({ ...fillInput, days: days.map((x) => (x === d ? { ...x, fixed: false, dishes: [], not: [...(x.not ?? []), ...familyDishes] } : { ...x, fixed: true })) });
    const plate = again.plates.get(slotDayKey(d.date, d.slot))?.map((x) => x.name) ?? [];
    for (const [k, v] of again.places) if (!filled.places.has(k)) filled.places.set(k, v);
    if (!plate.length) return null;
    const dishes = uniq([...plate, ...ownDishes.filter((n) => !plate.some((x) => dishKey(x) === dishKey(n)))]);
    return { dishes, state: Object.fromEntries(dishes.map((n) => [dishKey(n), ownDishes.includes(n) ? forOf(d, n) : []])), why: "planned anew" };
  };
  const typesNow = typesOf(slots, library);
  /** A meal as it is now, as a change that puts it back: its dishes, who each is for, and who a person's plate left off. */
  const snapshotOf = (d: PlanDay): Candidate & { off?: [string, string[]][] } => ({ dishes: [...d.dishes], state: stateOf(d), why: "as it was",
    off: [...leftOff].filter(([k]) => k.startsWith(`${d.date}|${d.slot}|`)) });
  const applyBack = (d: PlanDay, c: Candidate & { off?: [string, string[]][] }) => {
    applyCandidate(d, c);
    if (!c.off) return;
    for (const k of [...leftOff.keys()].filter((x) => x.startsWith(`${d.date}|${d.slot}|`))) leftOff.delete(k);
    for (const [k, v] of c.off) leftOff.set(k, v);
  };
  /** One unit chosen again by the model (judge/mealChoice.ts chooseUnit), the rest of the plan fixed around it, and put in
   *  place: a person's plate (their own dishes beside the meal's, those of the meal they leave off said), or the meal's or the
   *  day's dishes (the family's named dishes kept, each person's own kept beside them). */
  const rechoose = async (u: Unit): Promise<{ outcome: "applied" | "silent"; stop: ModelResult | null }> => {
    const bySlot = new Map<string, PlanDay[]>();
    for (const d of u.days) bySlot.set(d.slot, [...(bySlot.get(d.slot) ?? []), d]);
    const meals: MealToChoose[] = [...bySlot].flatMap(([slot, ds]) => { const s0 = slots.find((x) => same(x.name, slot));
      return s0 ? [{ slot: s0, days: ds, templates: filled.templates.get(slot.toLowerCase()) ?? s0.templates ?? [], filled: new Map(ds.map((d) => [d.date, d.dishes.filter((n) => !forOf(d, n).length)])) }] : []; });
    const inUnit = new Set(u.days.map((d) => slotDayKey(d.date, d.slot)));
    const isNew = (d: PlanDay, n: string) => !!placedAs.get(placedKey(d, n))?.new || filled.placed.some((p) => dishKey(p.dish) === dishKey(n));
    const usedNew = new Set(toPlan.filter((d) => !inUnit.has(slotDayKey(d.date, d.slot))).flatMap((d) => d.dishes.filter((n) => isNew(d, n)).map(dishKey)));
    const r = await chooseUnit(chooseDeps(meals, usedNew), u.days.map((d) => ({ id: idOf(d), findings: u.fix,
      keep: u.kind === "plate" ? [] : d.dishes.filter((n) => !forOf(d, n).length && isPinned(d, n)), ...(u.who ? { only_for: u.who } : {}) })));
    if (!r.chosen) { log(`repair: ${u.kind} ${u.days.map((d) => `${d.date} ${d.slot}`).join(", ")} not chosen again: ${r.why.join("; ").slice(0, 300)}`); return { outcome: "silent", stop: r.stop }; }
    for (const d of u.days) {
      const choice = r.chosen.get(idOf(d));
      if (!choice) continue;
      const chosen = [...choice.dishes, ...choice.own.map((o) => o.dish)];
      placeKinds(r.candidates.get(d.slot.toLowerCase()) ?? [], chosen);
      modelChose.set(slotDayKey(d.date, d.slot), choice);
      const has = (xs: string[], n: string) => xs.some((x) => dishKey(x) === dishKey(n));
      if (u.kind === "plate" && u.who) {
        const who = u.who, fam = d.dishes.filter((n) => !forOf(d, n).length);
        const others = d.dishes.filter((n) => forOf(d, n).length && !forOf(d, n).every((p) => same(p, who)));
        const theirs = chosen.filter((n) => !has(fam, n));
        const state = Object.fromEntries([...fam.map((n) => [dishKey(n), [] as string[]] as const), ...others.map((n) => [dishKey(n), forOf(d, n).filter((p) => !same(p, who))] as const),
          ...theirs.map((n) => [dishKey(n), [who]] as const)]);
        applyCandidate(d, { dishes: uniq([...fam, ...others, ...theirs]), state, why: `${who}'s plate chosen again` });
        for (const n of fam) { const k = placedKey(d, n), off = (leftOff.get(k) ?? []).filter((p) => !same(p, who)); leftOff.set(k, has(chosen, n) ? off : [...off, who]); }
      } else applyChoice(d, choice, `${u.kind} chosen again`);
      ruleImpact({ stage: "plan", rule: "repair.chosen", quote: `${d.date} ${d.slot} (${u.kind}${u.who ? ` for ${u.who}` : ""})`, before: u.fix.slice(0, 4), after: d.dishes, effect: "changed" });
    }
    return { outcome: "applied", stop: null };
  };
  /** A real dish in place of a dish type on a plate: of the family's words for it first ("aloo": the catalog's aloo dishes of its
   *  kind), then the family's dishes of its kind at that meal, then the catalog's everyday ones; none had that day. */
  const realDishOf = (d: PlanDay, n: string): string | null => {
    const kd = kindOf(d.slot, n).kind;
    if (!kd) return null;
    const on = new Set(days.filter((x) => x.date === d.date).flatMap((x) => x.dishes.map(dishKey)));
    const words = dishKey(n).split(" ").filter(Boolean), nameWords = (x: string) => dishKey(x).split(" ");
    const items = suggestable(kd, { cuisines: scoring.cuisines });
    const theirs = library.filter((r) => same(r.slot, d.slot) && plannable(r) && notAType(r) && !typesNow.isType(r.name) && same(kindOf(d.slot, r.name).kind ?? "", kd)).map((r) => r.name);
    return [...items.filter((it) => words.every((x) => nameWords(it.name).includes(x))).map((it) => it.name), ...theirs, ...items.filter((it) => it.tier === "everyday").map((it) => it.name)]
      .find((x) => !on.has(dishKey(x)) && !typesNow.isType(x)) ?? null;
  };
  // The cook's sessions (a visit's meals made together) estimated by the model (visitTime.ts): those of the plan as filled now,
  // and after the repair those it changed; the summed minutes where none is estimated (a failed call, logged).
  const estimateVisits = async (ask: (req: ModelRequest) => Promise<ModelResult>): Promise<Failure | null> => {
    const vs = sessionsOf({ w, meals: days.filter((d) => !d.skip && d.dishes.length).map((d) => ({ day: d, dishes: d.dishes.map((n) => dishOfNow(d, n)) })), past: pastMeals, ...scoring, today })
      .filter((v) => v.date >= from && v.date <= lastDay && !scoring.visits!.has(v.key) && v.meals.some((m) => m.dishes.length))
      .filter((v, i, all) => all.findIndex((x) => x.key === v.key) === i);
    if (!vs.length) return null;
    const batches = Array.from({ length: Math.ceil(vs.length / VISIT_BATCH) }, (_, j) => vs.slice(j * VISIT_BATCH, (j + 1) * VISIT_BATCH));
    const answers = await Promise.all(batches.map((batch) => ask({ tier: "fast", task: "plan", purpose: "meal plan: cooking time per visit", system: VISIT_SYSTEM, schema: VISIT_SCHEMA, maxTokens: 2000,
      user: JSON.stringify({ visits: batch.map((v) => ({ key: v.key, who: v.reason, minutes_available: v.minutes, meals: v.meals.map((m) => ({ meal: m.slot, dishes: m.dishes.map((d) => ({ name: d.name,
        ...(d.work ? { base: d.work.base?.name ?? null, work_minutes: (d.work.base?.minutes ?? 0) + (d.work.finish_minutes ?? 0), utensils: d.work.utensils } : {}) })) })) })) }) })));
    const now = new Map<string, VisitEstimate>();
    for (const [i, r] of answers.entries()) {
      if (!r.ok) { log(`cooking time: not estimated (${r.code}): summed minutes`); ruleImpact({ stage: "plan", rule: "visits.fallback", quote: r.code, before: batches[i].map((v) => `${v.date} ${v.group}`), after: "summed minutes", effect: "dropped" }); if (isStop(r.code)) return r; continue; }
      for (const x of isObject(r.json) && Array.isArray(r.json.visits) ? r.json.visits.filter(isObject) : []) {
        const v = batches[i].find((y) => y.key === x.key), e = v ? checkedVisit(x, v.summed) : null;
        if (v && e) { now.set(v.key, e); ruleImpact({ stage: "plan", rule: "visits.estimated", quote: `${v.date} ${v.group}`, before: v.summed, after: e, effect: "changed" }); }
      }
    }
    for (const [k, e] of now) scoring.visits!.set(k, e);
    if (now.size) commit(db, deps.emit, (tx, ch) => saveVisits(tx, now, "app", ch));
    return null;
  };
  scoring.visits ??= new Map();
  const loops: LoopLog[] = [];
  // 3d. The model's atomic scores (score/atoms.ts) for every planned meal as chosen: narrow questions, several a request, kept by
  // their exact inputs; the score combines them with the household's weights. A question with no answer is measured by its formula.
  /** The questions asked this run (one not answered is not asked again in the run: its formula stands). */
  const atomsTried = new Set<string>();
  /** `kinds`: only these questions (the cook's work waits for the cook's time); `meals`: only these meals (a repaired unit);
   *  `beside`: other questions joined to the scores' first request. */
  const judgeAtoms = async (stage: string, only: { kinds?: (k: AtomKind) => boolean; meals?: ReadonlySet<string>; beside?: Joint } = {}): Promise<Failure | null> => {
    if (!scoring.atoms) { await only.beside?.send(); return null; }
    const planned = only.meals ?? new Set(toPlan.map((d) => slotDayKey(d.date, d.slot)));
    const views = viewsOf({ w, days, toPlan, ctx: scoring, today, dishOf: dishOfNow, past: pastMeals });
    const all = uniq(views.filter((v) => planned.has(slotDayKey(v.date, v.slot))).flatMap((v) => atomItems(v, views, scoring.atoms!.context).map((x) => x.item)))
      .filter((x) => !only.kinds || only.kinds(x.kind));
    const items = [...new Map(all.filter((x) => !atomsTried.has(x.key)).map((x) => [x.key, x])).values()];
    for (const x of items) atomsTried.add(x.key);
    const t2 = clock();
    const cache = scoring.atoms.cache, ask = (xs: AtomItem[], beside?: Joint) => askAtoms(xs, cache, (req) => model(req, INGREDIENTS_RESERVE_MS), beside);
    // The week as a whole against the family's words (score/atoms.ts askWeek): a section of the scores' first call, never a call
    // of its own.
    const week = only.beside && items.some((x) => !cache.has(x.key))
      ? askWeek(only.beside, views.filter((v) => planned.has(slotDayKey(v.date, v.slot))), scoring.atoms.context, cache,
        toPlan.filter((d) => d.skip).map((d) => ({ date: d.date, meal: d.slot, skip: d.skip! }))) : null;
    const r = await ask(items, only.beside);
    await week;
    log(`atomic scores (${stage}): ${r.asked} asked, ${r.answered} answered, ${items.length - r.asked} kept from before, in ${r.calls} call${r.calls === 1 ? "" : "s"}, ${clock() - t2} ms`);
    if (r.stop && !r.stop.ok) return r.stop;
    // The deciding questions (a plate against someone's hard rules, whether what code noticed matters) are never read by code
    // (owner, exp.6): one still unanswered is asked once more, then its score is unknown (logged), never a failure nor a repair.
    // A test's fake model that never answers keeps code's reading (codePath).
    const deciding = items.filter((x) => DECIDING.includes(x.kind) && !cache.has(x.key));
    if (deciding.length && !codePath(db)?.fill) {
      const again = await ask(deciding);
      if (again.stop && !again.stop.ok) return again.stop;
      const unknown = deciding.filter((x) => !cache.has(x.key));
      for (const x of unknown) { cache.set(x.key, UNKNOWN); cache.set(x.at, UNKNOWN); }
      if (unknown.length) ruleImpact({ stage: "plan", rule: "score.unknown", quote: stage, before: unknown.map((x) => x.at.slice(0, 120)), after: "unknown", effect: "added" });
      // No answer at all, asked twice: the model is not there for this plan (the honest "taking a bit longer").
      if (r.asked > 0 && r.answered === 0 && again.answered === 0) return { ok: false, code: "unavailable", message: "no score answered" };
    }
    if (r.asked > r.answered) ruleImpact({ stage: "plan", rule: "atoms.fallback", quote: stage, before: r.asked - r.answered, after: "formula", effect: "dropped" });
    return null;
  };
  /** A failed scoring step's answer: the model not there at all is the honest "taking a bit longer"; a stop says why. */
  const scoreStopped = (f: Failure): MakePlanResult => (f.code === "unavailable" ? done({ ok: false, reason: "model_unavailable", say: PLAN_LATER_SAY }) : stopped(f));
  // 5. The ingredients: each dish of a meal asked once for all its days (perf, 27 Nov: a call a day was 3 to 7 calls), in
  // batches, once more for what a batch left out; a day with fewer people takes its share of the amounts. Read beside the scoring
  // (exp.4), then once more for the dishes the repair brought.
  const got = new Map<string, (Ingredient & { tags: string[] })[]>();   // date|slot|dish key
  const noIngredients: string[] = [];
  const allSlots = weekSlots(w);
  const hardAt = (d: PlanDay, p: string) => rules.filter((r) => r.hard && r.what !== "swap" && (!r.who || same(r.who, p)) && ruleBinds(r, d.date, w.slots.get(d.slot.toLowerCase())?.slot, d.slot, allSlots, presentAt(d)));
  /** The tags a rule takes out of a dish's ingredients: onion and garlic stay where a portion is kept aside (contract rule 7). */
  const avoided = (r: Rule, dish: string) => forbidden(r).filter((t) => t !== "onion_garlic" || isAllergyRule(r) || mostlyOnion(dish));
  const avoidTags = (d: PlanDay) => uniq(d.people.flatMap((p) => hardAt(d, p).flatMap(forbidden)));
  const eating = (d: PlanDay) => d.people.length + d.guests.reduce((n, g) => n + (g.count || 0), 0);
  // A dish the family set by hand keeps the ingredients saved with it (read when they set it, or given): never read again.
  const savedIngredients = (d: PlanDay, name: string) => pinnedAt.has(slotDayKey(d.date, d.slot))
    ? saved.find((x) => x.date === d.date && same(x.slot, d.slot))?.dishes.find((x) => dishKey(x.dish) === dishKey(name))?.ingredients ?? null : null;
  /** The plan's dishes to read now (none set by hand with theirs saved), one ask per meal and dish. */
  const ingredientAsksNow = () => ingredientAsks(toPlan.flatMap((d) => d.dishes.filter((name) => !savedIngredients(d, name)?.length)
    .map((name) => ({ date: d.date, slot: d.slot, name, people: eating(d), tags: avoidTags(d) }))));
  /** Each read dish's ingredients and the people they were read for, by slot|dish key. */
  const answered = new Map<string, { list: (Ingredient & { tags: string[] })[]; people: number }>();
  const readIngredients = async (list: IngredientAsk[]): Promise<Failure | null> => {
    const firstDate = toPlan.map((d) => d.date).sort()[0] ?? from;
    const batches: IngredientAsk[][] = [];
    for (let i = 0; i < list.length; i += CONTAINS_BATCH) batches.push(list.slice(i, i + CONTAINS_BATCH));
    const stops = await Promise.all(batches.map(async (batch): Promise<Failure | null> => {
      const r = await model({ tier: "balanced", task: "plan", purpose: "meal plan: the dishes' ingredients", system: INGREDIENT_SYSTEM, schema: INGREDIENT_SCHEMA, maxTokens: 8000,
        user: JSON.stringify({ date: firstDate, day: weekdayOf(firstDate), dishes: batch.map(({ slot, name, people, tags }) => ({ slot, name, people, ...(tags.length ? { tags } : {}) })) }) }, SAVE_RESERVE_MS);
      if (!r.ok) return isStop(r.code) ? r : null;
      for (const x of ingredientsFrom(r.json)) {
        if (!x.ingredients.length) continue;
        const a = batch.find((y) => same(y.slot, x.slot) && same(y.name, x.name)) ?? batch.find((y) => same(y.name, x.name));
        if (a) answered.set(askKey(a.slot, a.name), { list: x.ingredients, people: a.people });
      }
      return null;
    }));
    return stops.find((x) => x) ?? null;
  };
  /** Every dish of the plan not read yet read: each asked twice at most (once more for what a batch left out). */
  const ingredientTries = new Map<string, number>();
  const readAllIngredients = async (): Promise<Failure | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = ingredientAsksNow().filter((a) => !answered.get(askKey(a.slot, a.name))?.list.length && (ingredientTries.get(askKey(a.slot, a.name)) ?? 0) < 2);
      if (!left.length) return null;
      for (const a of left) ingredientTries.set(askKey(a.slot, a.name), (ingredientTries.get(askKey(a.slot, a.name)) ?? 0) + 1);
      const stop = await readIngredients(left);
      if (stop) return stop;
    }
    return null;
  };
  // 3d. The whole plan scored at once (owner, exp.4), the ingredients read beside it: how the dishes are made first, then every
  // planned meal's atomic questions (score/atoms.ts) and the cook's time in one request (owner: "merge multiple llm calls into
  // one"; each its own section), then the cook's-work questions, which read the cook's time.
  const ingredientsFirst = readAllIngredients();
  const w0 = await judgeWork();
  if (w0) return stopped(w0);
  const scores = jointAsk((req) => model(req, INGREDIENTS_RESERVE_MS), SCORES_PURPOSE);
  const visitsRead = estimateVisits(scores.ask);
  const a1 = await judgeAtoms("as chosen", { kinds: (k) => k !== "work", beside: scores });
  if (a1) return scoreStopped(a1);
  const w1 = (await visitsRead) ?? (await judgeAtoms("as chosen: the cook's work", { kinds: (k) => k === "work" }));
  if (w1) return stopped(w1);
  // 3e. Each meal below its bar or failing a check repaired one by one, at its smallest unit (a person's plate, the meal, the
  // day): chosen again by the model with why, the rest of the plan fixed around it, scored again, kept when better (repair.ts
  // repairByChoice). The formula's small changes stay only for a test's fake model that never answers (codePath).
  const repairStop: { r: ModelResult | null } = { r: null };
  let behind: Promise<Failure | null> = Promise.resolve(null), ingredientsBehind: Promise<Failure | null> = ingredientsFirst;
  const repairable = toPlan.filter((d) => !d.fixed && !d.skip && d.dishes.length && !isOwnSlot(slots.find((x) => same(x.name, d.slot)) ?? { id: "" }));
  const formulaDeps = { score: scoreNow, bar: barAt, candidates: candidatesOf, apply: applyCandidate, anew: anewOf, snapshot: (d: PlanDay) => ({ dishes: [...d.dishes], state: stateOf(d), why: "as it was" }), log };
  const pending = await repairByChoice(repairable, { score: scoreNow, bar: barAt, apply: applyBack, snapshot: snapshotOf, log,
    handFixed: (d) => setByHand(d), dayOf: (d) => repairable.filter((x) => x.date === d.date),
    rechoose: async (unit) => { const r = await rechoose(unit); if (r.stop) repairStop.r = r.stop; return r.outcome; },
    // A unit judged again by its quick questions only (the cook's work by its formula until the end): a step of the repair is
    // one choice and one round of scores.
    rescore: async (unit) => {
      const a = await judgeAtoms("repair", { meals: new Set(unit.days.map((d) => slotDayKey(d.date, d.slot))), kinds: (k) => k !== "work" });
      if (a) repairStop.r = a; },
    // A unit kept: how its new dishes are made and their ingredients read at once, behind the repair (never in its way).
    kept: () => { behind = behind.then(async (f) => f ?? (await judgeWork())); ingredientsBehind = ingredientsBehind.then(async (f) => f ?? (await readAllIngredients())); },
    fallback: codePath(db)?.fill ? (d) => repairPlan([d], formulaDeps, loops) : undefined }, loops);
  if (repairStop.r && !repairStop.r.ok) return scoreStopped(repairStop.r);
  // A dish type on a plate the model never chose (the fill's fallback: exp.3, a vegetable's name alone as its sabzi) gives way to
  // a real dish of its kind (the family's at that meal, else the catalog's), logged. On a plate the model chose, a dish that reads
  // like a kind of dish was a finding it weighed (owner, exp.6): its choice stands, the save point logs it.
  for (const d of toPlan.filter((x) => !x.edited && !modelChose.has(slotDayKey(x.date, x.slot)))) {
    const types = d.dishes.filter((n) => typesNow.isType(n));
    if (!types.length) continue;
    const before = [...d.dishes];
    d.dishes = uniq(d.dishes.flatMap((n) => { if (!types.includes(n)) return [n]; const real = realDishOf(d, n); return real ? [real] : []; }));
    for (const n of d.dishes) if (!placedAs.has(placedKey(d, n))) placedAs.set(placedKey(d, n), { new: false, not_for: [], note: null, for_people: [] });
    ruleImpact({ stage: "plan", rule: "dishType.invariant", quote: `${d.date} ${d.slot}`, before, after: d.dishes, effect: "changed" });
  }
  // A dish the repair brought that the family has never had is a new dish like one the fill placed: said as new, kept in their
  // library as the planner's suggestion.
  const hadBefore = (n: string) => library.some((r) => r.key === dishKey(n) && !r.untried);
  const filledOn = new Set([...filled.plates].flatMap(([k, xs]) => xs.map((x) => `${k.split("|")[0]}|${dishKey(x.name)}`)));
  for (const d of toPlan) for (const n of d.dishes) {
    const k = placedKey(d, n), had = placedAs.get(k);
    if (pinnedAt.has(slotDayKey(d.date, d.slot)) || filledOn.has(`${d.date}|${dishKey(n)}`) || catalogKind(kindOf(d.slot, n).kind ?? "")?.staple) continue;
    if (had && !had.new && !hadBefore(n) && !filled.placed.some((p) => p.date === d.date && same(p.slot, d.slot) && dishKey(p.dish) === dishKey(n))) {
      const pl = kindOf(d.slot, n);
      if (!pl.kind || !catalogItem(n)) continue;
      // A catalog dish of a category the family named at that meal ("some sabji") is theirs like the fill's (never news).
      const namedKind = filled.named.find((x) => same(x.slot, d.slot) && same(x.kind, pl.kind!));
      if (namedKind) { if (!filled.named.some((x) => same(x.slot, d.slot) && dishKey(x.dish) === dishKey(n))) filled.named.push({ ...namedKind, dish: n, date: d.date }); continue; }
      placedAs.set(k, { ...had, new: true });
      filled.placed.push({ date: d.date, slot: d.slot, dish: n, like: null, kind: pl.kind, sub: pl.sub ?? null } as (typeof filled.placed)[number]);
    }
  }
  // The repaired plan: how its new dishes are made, the cook's time again, then the questions not asked yet (the cook's work).
  const v2 = (await behind) ?? (await judgeWork()) ?? (await estimateVisits((req) => model(req, INGREDIENTS_RESERVE_MS)));
  if (v2) return stopped(v2);
  // The meals the repair changed are judged too, so the saved plan's score is the model's wherever it answered.
  const a2 = await judgeAtoms("after repair");
  if (a2) return scoreStopped(a2);
  /** The planned meals' scores as they will be saved and sent (the loop's last word: the invariant test re-scores the saved
   *  plan against these). */
  const finalScores = scoreNow();
  /** The new dishes, by key: where first placed, its kind, and the family's item it stands in for. */
  const newDishes = new Map<string, { name: string; slot: string; like: string | null; kind: string; sub: string | null }>();
  for (const p of filled.placed) if (!newDishes.has(dishKey(p.dish))) newDishes.set(dishKey(p.dish), { name: p.dish, slot: p.slot, like: p.like, kind: p.kind, sub: p.sub });
  // An add-on day left empty (its people eat the main meal's dishes that day) is no slot-day: nothing saved, said or bought.
  const emptyAddon = (d: PlanDay) => !d.fixed && !d.skip && !d.dishes.length && slots.find((s) => same(s.name, d.slot))?.kind === "addon";
  const empty = toPlan.filter((d) => !d.dishes.length && !emptyAddon(d));
  if (toPlan.length && empty.length === toPlan.length)
    return done({ ok: false, reason: "no_dishes", say: `I couldn't plan ${deps.range ? "those days" : "the week"}: I don't know any dishes for ${andList(uniq(empty.map((d) => d.slot.toLowerCase())))} yet. Tell me a few you usually have.` });

  // Notes on dishes: onion and garlic left out or a portion kept aside (contract rule 7), a hard swap's ("millet in place of
  // white rice for ..."), and one person's allergy kept aside on a family dish that has it ("Ishaan's Poha without peanuts").
  const dishNotes = new Map<string, string[]>();   // date|slot|dish key
  const noteOn = (d: PlanDay, dish: string, t: string) => { const k = `${d.date}|${d.slot}|${dishKey(dish)}`; dishNotes.set(k, uniq([...(dishNotes.get(k) ?? []), t])); };
  // (An item of a category the family named is checked like any catalog item, decided 21: the fill's note says what to make
  // it without.)
  for (const d of toPlan) for (const dish of d.dishes) {
    const own = placedAs.get(`${d.date}|${d.slot}|${dishKey(dish)}`)?.note;
    for (const t of [...(own ? own.split("; ") : []), ...swapNotes(w, d, dish), ...allergyNotes(w, d, dish)]) noteOn(d, dish, t);
  }
  // A soft swap with a count the week falls short of, kept by a note on some of the person's days.
  for (const [k, t] of softSwapNotes(w)) { const [date, slot] = k.split("|"); const d = toPlan.find((x) => x.date === date && same(x.slot, slot)); const dish = d?.dishes.find((x) => k.endsWith(`|${dishKey(x)}`)); if (d && dish) noteOn(d, dish, t); }

  // The filled meals scored: one that still fails a gate (no template of the meal made it work) is kept as the least bad and
  // asked about in plain words, never said in the score's own.
  // What the repair could not make right: one question each, the first asked with the plan (the rest wait), each logged.
  // Infer first, ask last: only a hard rule or health need at risk, or two of their own words no plan keeps both, is asked;
  // the rest is the best version, kept and logged with why.
  const workSaid = scoring.profile.ease_cutoff > DEFAULT_PROFILE.ease_cutoff;
  const toAsk = pending.filter((p) => needsAsking(p, workSaid));
  // A meal kept below its Ease bar after every change tried (round 16): the harder meal is accepted as the best version and
  // never sent silently: a light note on its line, or, far below its bar and not asked before in its situation, the plan's one
  // question ("Thursday lunch needs about 1h45 of cooking. Is that OK, or should I keep it simpler?"). Their answer is learned
  // for that situation only (score/profileStore.ts learnSituation).
  const easeNotes = new Map<string, string>(), easeAsked: { p: Pending; sit: Situation; text: string }[] = [];
  for (const p of pending.filter((x) => !toAsk.includes(x))) {
    const s = p.score as LoopScore, key = slotDayKey(p.day.date, p.day.slot);
    const sit = situationAt(scoring.profile, exceptions, p.day.date, p.day.slot, s.cook ?? null);
    const verdict = easeVerdict(s, s.easeBar, !!sit?.asked || toAsk.length > 0 || easeAsked.length > 0);
    if (verdict === "ask") easeAsked.push({ p, text: easeAsk(p.day.date, p.day.slot, s.groupMinutes),
      sit: { slot: p.day.slot, days: [weekdayOf(p.day.date)], cook: s.cook ?? null, kind: kindAt(exceptions, p.day.date, p.day.slot), asked: { ease: s.scores.ease, minutes: s.groupMinutes, at: new Date().toISOString() } } });
    else if (verdict === "note") easeNotes.set(key, easeNote(s.groupMinutes));
    ruleImpact({ stage: "plan", rule: "repair.settled", quote: `${p.day.date} ${p.day.slot}`, before: p.score.reasons.slice(0, 4),
      after: verdict ? `kept below its ease bar (${s.scores.ease} < ${s.easeBar}): ${verdict === "ask" ? "asked" : `said: ${easeNotes.get(key)}`}` : p.trade ? `kept: ${p.trade.costs} before ${p.trade.goal} for ${p.trade.who}` : "kept as the best version", effect: "changed" });
  }
  // The meals as they will be saved (the final score, after the cooking time judged again) below their bar that no question
  // or note says yet: each said, never sent silently (the save point refuses one unsaid). Below its Ease bar: a light note;
  // a hard gate: asked next, with the rest.
  for (const [key, m] of finalScores) {
    const p0 = toPlan.find((d) => slotDayKey(d.date, d.slot) === key);
    if (!p0 || easeNotes.has(key) || toAsk.some((p) => p.day === p0) || easeAsked.some((x) => x.p.day === p0)) continue;
    if (m.gates.some((g) => !g.ok && isHardGate(g))) { toAsk.push({ day: p0, score: m }); continue; }
    if (m.scores.ease < m.easeBar) { easeNotes.set(key, easeNote(m.groupMinutes)); ruleImpact({ stage: "plan", rule: "repair.noteFinal", quote: key, before: m.scores.ease, after: easeNotes.get(key), effect: "added" }); }
  }
  const asksNow = [...toAsk.map((p) => pendingAsk(p, bar, (p.score as LoopScore).minutes)),
    ...easeAsked.map((x) => ({ key: `ease:${x.p.day.date}|${x.p.day.slot.toLowerCase()}`, text: x.text, why: `ease ${x.p.score.scores.ease} far below its bar ${(x.p.score as LoopScore).easeBar}` }))];
  const asking = [...toAsk, ...easeAsked.map((x) => x.p)];
  for (const [i, q] of asksNow.entries()) { log(`score: ${asking[i].day.date} ${asking[i].day.slot}: ${q.why}`); ruleImpact({ stage: "plan", rule: "repair.asked", quote: `${asking[i].day.date} ${asking[i].day.slot}`, before: q.why, after: q.text, effect: "added" }); }
  if (toAsk.length > 1) unmet.push(`${toAsk.slice(1).map((p) => `${weekdayLong(p.day.date)} ${p.day.slot.toLowerCase()}`).join(", ")}: not quite right yet; I'll ask about ${toAsk.length > 2 ? "them" : "it"} next`);
  const gaps = asksNow.map((q, i) => ({ id: `meal:${asking[i].day.date}|${asking[i].day.slot.toLowerCase()}`, ask: q.text, why: q.why, topic: "meals" as const }));
  /** A meal's own note as saved and said: a fast's, and a light note of a meal kept harder than its bar. */
  const mealNoteOf = (d: PlanDay): string | null => [...d.fasting, ...(easeNotes.has(slotDayKey(d.date, d.slot)) ? [easeNotes.get(slotDayKey(d.date, d.slot))!] : [])].join("; ") || null;

  const ingredientsLast = (await ingredientsBehind) ?? (await readAllIngredients());
  if (ingredientsLast) return stopped(ingredientsLast);
  for (const d of toPlan) for (const name of d.dishes) { const had = savedIngredients(d, name); if (had?.length) got.set(placedKey(d, name), had.map((i) => ({ ...i, tags: [] }))); }
  for (const a of ingredientAsksNow()) {
    const read = answered.get(askKey(a.slot, a.name));
    for (const at of a.at) {
      if (!read?.list.length) { noIngredients.push(`${weekdayOf(at.date)} ${a.slot}: ${a.name}`); continue; }
      got.set(`${at.date}|${a.slot}|${dishKey(a.name)}`, shareOf(read.list, read.people, at.people));
    }
  }
  // An ingredient someone at the slot-day must avoid comes out; a dish others share says so. Not for a person the dish is
  // not for (the fish stays in the fish curry), and not when the read tags more than half of a dish's ingredients against
  // one rule: that read is wrong (rice, oil and onion all tagged for a no-red-meat rule), and the dish's checked contains
  // already holds.
  for (const d of toPlan) for (const dish of d.dishes) {
    const k = `${d.date}|${d.slot}|${dishKey(dish)}`, list = got.get(k);
    if (!list) continue;
    let left = list;
    const notHis = notFor(w, d, dish);
    const facts = factsOf(w, d.slot, dish);
    // A swap's item is only its person's (for_people): no one else's rule takes from it or notes it.
    const eaters = forOf(d, dish).length ? forOf(d, dish) : d.people;
    for (const p of eaters.filter((x) => !notHis.includes(x))) for (const r of hardAt(d, p)) {
      // A family dish one person's allergy is kept aside for: the rest of the family has it as made (its note says so).
      if (isAllergyRule(r) && r.who && vouched(w, r, dish)) continue;
      // Onion and garlic stay bought (contract rule 7): the dish says how their portion is kept.
      // (Once per person: the fill's note may already name them.)
      const said = (dishNotes.get(k) ?? []).some((t) => t.startsWith("make without onion and garlic") && t.split(/,|\band\b/).some((x) => x.includes(p)));
      if (forbidden(r).includes("onion_garlic") && !avoided(r, dish).includes("onion_garlic") && left.some((i) => i.tags.includes("onion_garlic")) && eaters.length > 1 && !said)
        noteOn(d, dish, `make without onion and garlic, or keep ${p}'s portion aside`);
      const out = left.filter((i) => i.tags.some((t) => avoided(r, dish).includes(t)));
      if (!out.length) continue;
      if (out.length * 2 > list.length) { log(`${weekdayOf(d.date)} ${d.slot} ${dish}: the ingredients read tags ${out.length} of ${list.length} against ${p}'s rule; not believed, kept`); continue; }
      left = left.filter((i) => !out.includes(i));
      log(`${weekdayOf(d.date)} ${d.slot} ${dish}: took out ${out.map((i) => i.item).join(", ")} (${p})`);
      // Said only of what the dish has: an ingredient of a tag the dish was read without is the read's mistake, left out unsaid.
      const has = out.filter((i) => i.tags.some((t) => avoided(r, dish).includes(t) && !readWithout(facts, t)));
      // (Not said twice: the fill's "make without cashews for <person>" already says it.)
      if (has.length && r.who && eaters.length > 1 && !(dishNotes.get(k) ?? []).some((t) => t.startsWith("make without") && t.includes(p)))
        noteOn(d, dish, `no ${andList(uniq(has.map((i) => i.item.toLowerCase())))} for ${p}`);
    }
    got.set(k, left);
  }

  // 6. The message. One question at most (owner 25 Nov): the slots too thin for their week, the thinnest first (owner 23 Nov),
  // not a line in unmet, and the calendar entries the plan could not read, folded together. A new dish is said with the
  // family's dish it stands in for, never the model's reason.
  // The dishes to check (spec §9.1), allergies first: the whole week's; a change's re-plan (owner, 26 Nov) asks right away
  // about the ones on the slot-days it planned, and that is its only question.
  const planned = new Set(toPlan.map((d) => slotDayKey(d.date, d.slot)));
  const checks = checksOf(filled.unknowns.filter((u) => planned.has(slotDayKey(u.date, u.slot))), slots);
  if (checks.length) log(`to check: ${checks.map((c) => `${c.dish} for ${c.who} (${c.tag}${c.allergy ? ", allergy" : ""})`).join("; ")}`);
  // A meal no template made work is asked about too, the first one (the rest are the answer's gaps), each question once (A10:
  // "Shall I keep Thursday's tiffin simpler?" again after they said keep it simple).
  const askedBefore = new Set(asksOf(db).filter((a) => a.asked_at).map((a) => a.text));
  // A meal's plate asked about before, by the setup or a plan (score/plates.ts plateIdOf: its meal and a kind on it), is not
  // asked again (manual test 30 Nov: "is pasta the whole dinner?", then "what do you have with the pasta?"): their answer is
  // the plate, said as it is.
  const platesBefore = platesAsked(db);
  const plateIdsAt = (i: number): string[] => (asking[i]?.score.gates.some((g) => !g.ok && g.gate === "full_plate") ? plateIdsOf(asking[i].day, slots, library) : []);
  const plateAskedBefore = new Set(gaps.filter((_, i) => plateIdsAt(i).some((id) => platesBefore.has(id))).map((g) => g.id));
  for (const g of gaps.filter((x) => plateAskedBefore.has(x.id))) ruleImpact({ stage: "plan", rule: "makePlan.plateAskedOnce", quote: g.ask, before: g.ask, after: "their answer stands", effect: "dropped" });
  const flagged = gaps.filter((g) => !askedBefore.has(g.ask) && !plateAskedBefore.has(g.id)).slice(0, 1).map((g) => g.ask);
  for (const g of gaps.slice(0, 1).filter((x) => askedBefore.has(x.ask))) ruleImpact({ stage: "plan", rule: "makePlan.askedOnce", quote: g.ask, before: g.ask, after: null, effect: "dropped" });
  const question = only ? planQuestion({ short: [], checks, events: [], flagged }) : planQuestion({ short: [...leftOut.filter((n) => slots.find((s) => same(s.name, n))?.kind !== "addon")
    .map((n) => ({ meal: slots.find((s) => same(s.name, n))?.kind === "main" ? n.toLowerCase() : n, added: false })), ...added.map((n) => ({ meal: n.toLowerCase(), added: true }))],
    checks, events: read.asked, flagged });
  const asked = question ? [question] : [];
  // Asked now: the meals the plan's question is about; said: those noted on their line, and those named as asked about next.
  /** Is this ask in the plan's question (folded into it, its first letter may be small). */
  const inQuestion = (ask: string) => !!question && question.toLowerCase().includes(ask.toLowerCase());
  const askedNow = gaps.filter((g) => inQuestion(g.ask)).map((g) => g.id.replace(/^meal:/, ""));
  const saidNext = toAsk.filter((p) => !askedNow.includes(slotDayKey(p.day.date, p.day.slot)) && unmet.some((u) => u.includes(`${weekdayLong(p.day.date)} ${p.day.slot.toLowerCase()}`)));
  // 5. The save point (route/savePoint.ts): the meals this run planned, in its scope, written once with what the reply names
  // and the meals below their bar with the note or question that says them. New dishes in the library; each placement of an
  // untried dish one more offer (a re-plan first takes back the offers of the placements it replaces).
  const put = days.filter((x) => !x.fixed && !emptyAddon(x)).map((d) => ({ date: d.date, slot: d.slot, people: d.people, guests: d.guests, occasion: d.occasion,
    new_dishes_allowed: d.new_dishes_allowed, skip: d.skip, status: "planned" as const, edited: d.edited, note: mealNoteOf(d),
    dishes: (d.skip ? d.dishes.filter((name) => forOf(d, name).length > 0) : d.dishes).map((name) => ({ dish: name, new: placedAs.get(`${d.date}|${d.slot}|${dishKey(name)}`)?.new ?? false, not_for: notForOf(d, name),
      note: (dishNotes.get(`${d.date}|${d.slot}|${dishKey(name)}`) ?? []).join("; ") || null, for_people: forOf(d, name),
      ingredients: (got.get(`${d.date}|${d.slot}|${dishKey(name)}`) ?? []).map(({ item, amount, unit }) => ({ item, amount, unit })) })) }));
  const putKeys = new Set(put.map(keyOf));
  // The whole week: its slot-days from `from` on that are not planned again go (the family's own edits kept); a change: the
  // meals no one eats now.
  const drop = only ? goneMeals : listSlotDays(db, { from, to: lastDay }).filter((x) => !x.edited && !putKeys.has(slotDayKey(x.date!, x.slot))).map((x) => ({ date: x.date!, slot: x.slot }));
  const scope = deps.scope ?? scopeOf("week", [...listSlotDays(db, { from, to: lastDay }).map((x) => ({ date: x.date!, slot: x.slot })), ...put], deps.range ? `${from} to ${lastDay}` : `the week of ${weekStart}`);
  /** The meals the reply names: a change's every meal it planned and those gone; the week's message, every planned date. */
  const said = only ? new Set([...putKeys, ...goneMeals.map(keyOf)]) : scope.meals;
  const belowBar = new Set([...finalScores].filter(([, m]) => m.scores.ease < m.easeBar || m.gates.some((g) => !g.ok && isHardGate(g))).map(([k]) => k));
  const explained = new Set([...askedNow, ...easeNotes.keys(), ...saidNext.map((p) => slotDayKey(p.day.date, p.day.slot)), ...[...plateAskedBefore].map((id) => id.replace(/^meal:/, ""))]);
  const saving = commit(db, deps.emit, (tx, ch) => {
    const by = "app";
    const back = new Map<string, number>();   // slot|key → placements taken back
    const replaced = (d: { date: string | null; slot: string }) => days.some((y) => y.date === d.date && same(y.slot, d.slot) && !y.fixed);
    for (const d of listSlotDays(tx, { from, to: lastDay })) for (const x of d.dishes) {
      const k = `${d.slot.toLowerCase()}|${dishKey(x.dish)}`;
      if (only ? replaced(d) : !d.edited || replaced(d)) back.set(k, (back.get(k) ?? 0) + 1);
    }
    const diff = savePlan(tx, { scope, put, drop, said, bars: { below: belowBar, explained } }, by, ch);
    // A new variant placed: a library row of the planner's, untried, with its kind and catalog item, and what it contains.
    for (const [k, v] of newDishes) {
      const f = w.facts.get(k);
      const eaten = library.some((x) => x.key === k && !x.untried);
      upsertLibrary(tx, { name: v.name, slot: v.slot, origin: "planner_suggested", suggested: true, untried: !eaten, kind: v.kind, sub: v.sub, catalog_item: v.name,
        ...(f ? { contains: [...f.tags], contains_read: [...f.read] } : {}) }, by, ch);
    }
    // A catalog item of a category the family named ("dal", "a poriyal"), placed: theirs, kept in their library like a dish they
    // named, at each meal it was placed at (library rows are per meal, §5.3).
    for (const v of filled.named) {
      const k = dishKey(v.dish);
      if (library.some((x) => x.key === k && same(x.slot, v.slot)) || (newDishes.has(k) && same(newDishes.get(k)!.slot, v.slot))) continue;
      const f = w.facts.get(k);
      upsertLibrary(tx, { name: v.dish, slot: v.slot, origin: "planner_suggested", suggested: false, untried: false, kind: v.kind, sub: v.sub, catalog_item: v.dish,
        ...(f ? { contains: [...f.tags], contains_read: [...f.read] } : {}) }, by, ch);
    }
    // Library dishes read by a model in this run (they were not read for every tag): kept, so the next week does not read them again.
    for (const row of library) {
      const f = readNow.has(row.key) ? w.facts.get(row.key) : undefined;
      if (f && !newDishes.has(row.key)) upsertLibrary(tx, { name: row.name, slot: row.slot, contains: [...f.tags], contains_read: [...f.read] }, by, ch);
    }
    for (const row of listLibrary(tx).filter((x) => x.untried)) {
      const n = toPlan.filter((d) => same(d.slot, row.slot) && d.dishes.some((x) => dishKey(x) === row.key)).length;
      const was = back.get(`${row.slot.toLowerCase()}|${row.key}`) ?? 0;
      if (n || was) upsertLibrary(tx, { name: row.name, slot: row.slot, offers: Math.max(0, row.offers - was) + n }, by, ch);
    }
    return diff;
  });
  // A dish kept back early on several days is said once: "Pappu at Dinner comes back sooner than usual (Tue, Wed, Thu)".
  const BACK = " comes back sooner than usual";
  const backs = new Map<string, { slot: string; dish: string; days: string[] }>();
  for (const u of uniq(unmet)) {
    if (!u.endsWith(BACK) || !u.includes(": ")) continue;
    const head = u.slice(0, u.indexOf(": ")), dish = u.slice(u.indexOf(": ") + 2, -BACK.length);
    const day = head.slice(0, head.indexOf(" ")), slot = head.slice(head.indexOf(" ") + 1);
    const k = `${slot}|${dishKey(dish)}`;
    backs.set(k, { slot, dish, days: [...(backs.get(k)?.days ?? []), day] });
  }
  if (backs.size) unmet.splice(0, unmet.length, ...uniq(unmet).filter((u) => !u.endsWith(BACK)),
    ...[...backs.values()].map((x) => (x.days.length === 1 ? `${x.days[0]} ${x.slot}: ${x.dish}${BACK}` : `${x.dish} at ${x.slot}${BACK} (${x.days.join(", ")})`)));

  // Kept as asked and closed at once: the plan asks it, so the setup never hands it out as a confirm.
  for (const g of gaps.filter((x) => inQuestion(x.ask))) { recordAsks(db, [{ key: openAskKey("plate", g.id), text: g.ask, kind: "plate" }]); markAsked(db, [openAskKey("plate", g.id)]); closeAsks(db, [openAskKey("plate", g.id)]); }
  gaps.forEach((g, i) => { if (inQuestion(g.ask)) recordPlateAsked(db, plateIdsAt(i), g.ask); });
  // The situations asked about now: kept on the household's profile, never asked again; their answer is learned there.
  const easeAskedNow = easeAsked.filter((x) => inQuestion(x.text));
  recordSituations(db, deps.emit, easeAskedNow.map((x) => x.sit), "app");
  recordLoop(db, { from, to: lastDay, today, loops, asked: askedNow, noted: [...easeNotes.keys(), ...saidNext.map((p) => slotDayKey(p.day.date, p.day.slot))],
    meals: toPlan.filter((d) => !emptyAddon(d) && finalScores.has(slotDayKey(d.date, d.slot))).map((d) => { const x = finalScores.get(slotDayKey(d.date, d.slot))!;
      return { date: d.date, slot: d.slot, overall: x.overall, ease: x.scores.ease, easeBar: x.easeBar, hardFailed: x.gates.filter((g) => !g.ok && isHardGate(g)).map((g) => g.gate), reasons: x.reasons }; }) });
  // One entry a placement, with its day and meal (the message names the weekday).
  const newNamed = filled.placed.filter((p) => toPlan.some((d) => d.date === p.date && same(d.slot, p.slot) && d.dishes.some((x) => dishKey(x) === dishKey(p.dish))))
    .map((p) => ({ name: p.dish, dish: p.dish, date: p.date, slot: p.slot, like: p.like }));
  const named = db.select({ name: people_t.name, label: people_t.label }).from(people_t).all();
  // A serving note that counts an item ("a little extra ghee on her chapati") is said once a day, on the first meal of the day
  // with that item on the plate (W4: on nearly every line).
  // The meal's notes (its people's variations, who is off it, its packed plates) come from the one function the Week page
  // reads too (mealNotes.ts), so the chat and the page never differ.
  const noted = (d: PlanDay): NotedMeal => ({ date: d.date, slot: d.slot, people: d.people, guests: d.guests, skip: d.skip,
    dishes: d.dishes.map((name) => ({ dish: name, for_people: forOf(d, name), not_for: notForOf(d, name), note: (dishNotes.get(`${d.date}|${d.slot}|${dishKey(name)}`) ?? []).join("; ") || null })) });
  const nj = await notesJudged;
  if (nj.calls) log(`notes to show: ${nj.judged} judged`);
  const notesCtx = notesContext(db, toPlan.filter((x) => !x.fixed).map(noted));
  const notesOf = (d: PlanDay) => mealNotesOf(notesCtx, noted(d));
  const aside = (d: PlanDay) => notesOf(d).aside;
  /** Who a dish is said to be for: none when it is for everyone at that meal (a swap's item in the person's own box). */
  const saidFor = (d: PlanDay, name: string): string[] => { const f = forOf(d, name); return d.people.length && d.people.every((p) => f.some((x) => same(x, p))) ? [] : f; };
  if (only) {
    const dates = toPlan.map((d) => d.date).sort();
    if (dates.length) logScore(db, dates[0], dates[dates.length - 1], log);
    // A new dish that is a close variant of one of theirs at that meal (Rava uttapam beside their Uttapam) is not news.
    const theirs = (slot: string) => library.filter((r) => same(r.slot, slot) && !r.suggested && r.origin !== "planner_suggested").map((r) => r.name);
    // Every meal the run planned is said, from what the save point wrote (round 16: the message is the diff of what was saved):
    // the meals it put, and those gone.
    const saidDays = days.filter((d) => putKeys.has(slotDayKey(d.date, d.slot)));
    const gone = goneText.filter((m, i) => saving.changed.includes(keyOf(goneMeals[i])));
    const change: ChangeText = {
      meals: [...saidDays.map((d) => ({ label: `${weekdayLong(d.date)} ${d.slot}`, skip: d.skip, aside: aside(d), off: notesOf(d).off, note: mealNoteOf(d),
        dishes: d.dishes.map((name) => ({ name, not_for: notForOf(d, name), note: (dishNotes.get(`${d.date}|${d.slot}|${dishKey(name)}`) ?? []).join("; ") || null,
          for_people: saidFor(d, name) })) })), ...gone],
      unmet: uniq(unmet), new_dishes: newNamed.filter((n) => !variantOf(n.dish, theirs(n.slot))), question, link: weekLink(deps.basePath, weekStart) };
    return done({ ok: true, week_start: weekStart, message: changeMessage(change), change, send_to: sendTo(db, fresh ?? deps.household),
      instructions: `Send message to the family word for word, as one message, then end your turn. ${SEND_TO_LINE}`,
      ...(unmet.length ? { unmet: uniq(unmet) } : {}), ...(asked.length ? { asked } : {}), ...(noIngredients.length ? { no_ingredients: noIngredients } : {}), ...(gaps.length ? { gaps } : {}) });
  }
  logScore(db, from, lastDay, log);
  const closed = closeWeek(db, weekStart, deps.basePath, unmet, { holdIntro: deps.holdIntro });
  // A note said on the plates its item is on is never said again under All week, nor the profile's word for the need it keeps.
  // One home meal is one set of dishes (owner, round 15): a person's own dish at it (an add-on beside it, or their own meal at
  // home in place of it, never a box eaten elsewhere) is said on its line, "Dinner: Chapati, Palak dal. Leo: curd rice",
  // only on the days it comes.
  const isBox = (s: Slot) => mealCategory(s, slots) === "tiffin";
  const homeOf = (d: PlanDay): Slot | null => { const s = slots.find((x) => same(x.name, d.slot)); if (!s || s.kind === "main" || isBox(s)) return null;
    return s.kind === "addon" ? slots.find((x) => same(x.name, s.addon_of ?? "")) ?? null : replacedMeal(s, slots); };
  // (When the family's meal is not cooked that day, eaten out or ordered in, their own dish made at home keeps its own line.)
  const homeMealOf = (d: PlanDay, date: string) => { const m = homeOf(d); return !!m && days.some((x) => x.date === date && same(x.slot, m.name) && !x.fixed && !emptyAddon(x) && !x.skip); };
  const specialsOf = (d: PlanDay) => d.skip ? [] : days.filter((x) => x.date === d.date && !x.fixed && !emptyAddon(x) && x.dishes.length && same(homeOf(x)?.name ?? "", d.slot))
    .map((x) => ({ who: x.people, dishes: x.skip ? [] : x.dishes }));
  /** A packed plate on its days, said under its meal (plates.ts): the meal's dishes its person may eat and their own, with
   *  their notes ("Leo's tiffin: Rice, Sambar (no peanuts)"). */
  const packedMeals = (d: PlanDay) => notesOf(d).packed.map((x) => ({ slot: x.name, skip: null, note: null, aside: null, off: null, specials: [] as { who: string[]; dishes: string[] }[],
    dishes: x.dishes.map((y) => ({ name: y.name, not_for: [] as string[], note: y.note, for_people: [] as string[] })) }));
  const onItems = rules.filter((r) => countedItems(r).length > 0);
  const offPlanIds = new Set(listRules(db).filter(offPlan).map((r) => r.id));
  // A note of an occasion or of dates is said only when they fall in the planned days (manual test 30 Nov: two festival fasts
  // printed under a week neither is in).
  const shownNow = (r: Rule) => !offPlanIds.has(r.id) && datedInRange(r, from, lastDay);
  const standing = standingLines(rules.filter((r) => !onItems.includes(r) && shownNow(r)), named.map((p) => p.name), onItems.filter(shownNow));
  const text: PlanText = {
    days: weekDates(weekStart).filter((d) => d >= from && d <= lastDay).map((date) => ({ date, label: weekdayLong(date), meals: days.filter((d) => d.date === date && !d.fixed && !emptyAddon(d) && !homeMealOf(d, date)).flatMap((d) => [{
      slot: d.slot, skip: d.skip, note: mealNoteOf(d), aside: aside(d), off: notesOf(d).off, specials: specialsOf(d),
      dishes: d.dishes.map((name) => ({ name, not_for: notForOf(d, name), note: (dishNotes.get(`${d.date}|${d.slot}|${dishKey(name)}`) ?? []).join("; ") || null,
        for_people: saidFor(d, name) })) }, ...packedMeals(d)]) })),
    // A meal planned all new because none of theirs is known is said once, in the question ("I've added some new ones"),
    // never dish by dish as well.
    standing, unmet: uniq(unmet), new_dishes: newNamed.filter((n) => !added.some((a) => same(a, n.slot))), question, link: weekLink(deps.basePath, weekStart),
  };
  return done({ ok: true, week_start: weekStart, message: planMessage(text), send_to: sendTo(db, fresh ?? deps.household), ...(deps.range ? { text } : {}),
    ...(closed.intro ? { intro: closed.intro } : {}), instructions: `${closed.instructions} ${SEND_TO_LINE}`,
    ...(unmet.length ? { unmet: uniq(unmet) } : {}), ...(asked.length ? { asked } : {}), ...(noIngredients.length ? { no_ingredients: noIngredients } : {}), ...(gaps.length ? { gaps } : {}) });
}

/** The plate questions a meal's dishes are about (score/plates.ts plateIdOf: its meal and each kind on it). */
export function plateIdsOf(d: Pick<PlanDay, "slot" | "dishes">, slots: Slot[], library: LibraryDish[]): string[] {
  const slot = slots.find((x) => same(x.name, d.slot));
  if (!slot) return [];
  return uniq(d.dishes.map((n) => library.find((x) => x.key === dishKey(n) && same(x.slot, d.slot))?.kind ?? matchDish(n)?.kind ?? null)
    .filter((k): k is string => !!k).map((k) => plateIdOf(mealCategory(slot, slots), k)));
}

/** The meals whose saved state a run changed (dishes, who each is for or not, eaten out), by date|slot key: added, changed or
 *  gone. */
export function changedMeals(before: SlotDay[], after: SlotDay[]): Set<string> {
  const state = (d: SlotDay) => JSON.stringify([d.skip ?? null, d.dishes.map((x) => [dishKey(x.dish), [...x.for_people].sort(), [...x.not_for].sort()]).sort()]);
  const by = (xs: SlotDay[]) => new Map(xs.filter((d) => !!d.date).map((d) => [slotDayKey(d.date!, d.slot), state(d)]));
  const a = by(before), b = by(after);
  return new Set([...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)));
}

/** One run's loop as the tests and the harness read it (round 16 proof): each repaired meal's loop, and each planned meal's
 *  final score, Ease bar, hard gates failed, and whether it was asked about or noted. Memory only, the last few runs per
 *  household. */
export type RunLoop = { from: string; to: string; today: string; loops: LoopLog[]; asked: string[]; noted: string[];
  meals: { date: string; slot: string; overall: number; ease: number; easeBar: number; hardFailed: string[]; reasons: string[] }[] };
const runLoops = new WeakMap<object, RunLoop[]>();
const LOOPS_KEPT = 20;
function recordLoop(db: Db, r: RunLoop): void { const xs = runLoops.get(db as object) ?? []; xs.push(r); runLoops.set(db as object, xs.slice(-LOOPS_KEPT)); }
/** The runs' loops for a household's database, oldest first. */
export const loopsOf = (db: Db): RunLoop[] => runLoops.get(db as object) ?? [];

/** The plan's score, logged each time a plan is made (round 12), never in the way of the plan. */
function logScore(db: Db, from: string, to: string, log: (l: string) => void): void {
  try { for (const l of scoreLines(scorePlan(db, { from, to }))) log(l); } catch (e) { log(`score: not read (${String(e)})`); }
}
/** What a meal's line says of the people whose food differs there (notes.ts mealAside): their rules kept to that meal that
 *  hold that day, for someone eating it with others, named by the family's label for them, else their name. */
export function asideOf(d: PlanDay, rules: Rule[], slots: Slot[], named: { name: string; label: string | null }[],
  eats: (dish: string, who: string) => boolean = () => true): string | null {
  const slot = slots.find((s) => same(s.name, d.slot));
  const withOthers = (who: string | null) => !who || (d.people.length > 1 && d.people.some((p) => same(p, who)));
  // A portion note that counts an item ("Asha: two rotis", "dad: one burger") is said where that item is on the plate for its
  // person, at any meal, and nowhere else.
  const onPlate = (r: Rule) => { const items = countedItems(r); return !items.length || d.dishes.some((n) => (!r.who || eats(n, r.who)) && items.some((w) => itemIn(w, n))); };
  // One person's own meal in place of a main one (V3: his Thursday light dinner) keeps what is said of them at that main meal
  // ("two phulkas") and of the meal itself, on its own line.
  const main = slot && slot.kind === "custom" && slot.usual_people.length === 1 ? replacedMeal(slot, slots) : null;
  const theirs = (r: Rule) => !!main && !!r.who && same(r.who, slot!.usual_people[0]);
  const binds = (r: Rule) => ruleBinds(r, d.date, slot, d.slot, slots, presentAt(d)) || (theirs(r) && ruleBinds(r, d.date, main!, main!.name, slots, presentAt(d)));
  // A meal eaten out or ordered in is said of no one but those who eat their own dish at home then.
  const atHome = (r: Rule) => !d.skip || (!!r.who && d.dishes.some((n) => eats(n, r.who!)));
  // A house note with no person and no dish is no one's variation (run 15a: "Usually just one main with sabzi", a word about a
  // plate's shape, printed on every lunch line): said on no line.
  const someone = (r: Rule) => !!r.who || countedItems(r).length > 0;
  const held = rules.filter((r) => someone(r) && (keptToMeals(r) || countedItems(r).length > 0) && (withOthers(r.who) || theirs(r)) && binds(r) && onPlate(r) && atHome(r));
  const nameOf = (who: string) => { const p = named.find((x) => same(x.name, who)); const n = p?.label?.trim() || p?.name || who; return n.charAt(0).toUpperCase() + n.slice(1); };
  return mealAside(held, nameOf);
}
/** Who usually eats a meal but is fasting or away that day, said before its dishes so no one thinks they were fed (T1, V2):
 *  "Grandpa fasting, not eating". None when no one eats it. */
export function offOf(d: PlanDay, named: { name: string; label: string | null }[]): string | null {
  if (!d.people.length || !d.off?.length) return null;
  const nameOf = (who: string) => { const p = named.find((x) => same(x.name, who)); const n = p?.label?.trim() || p?.name || who; return n.charAt(0).toUpperCase() + n.slice(1); };
  return uniq(d.off.map((o) => `${nameOf(o.who)} ${o.why}, not eating`)).join("; ");
}

/** The dishes a soft note is said on (a portion or a serving tweak: "two phulkas", "a little extra ghee on her chapati"): the
 *  items the read tied it to. None: the note is no one dish's. */
export function countedItems(r: Rule): string[] {
  if (r.what !== "note" || r.hard) return [];
  return [...new Set((r.items ?? []).map((x) => singleWord(x.trim().toLowerCase())).filter(Boolean))];
}
/** Is a counted item on a dish: the dish's name says it ("Veg burger": burger), or the catalog places both in one kind (and one
 *  sub-kind when it says both): "phulkas" and Chapati are both roti; "rotis" and Gobi paratha are not. */
export function itemIn(item: string, dish: string): boolean {
  if (` ${dish.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(singleWord).join(" ")} `.includes(` ${item} `)) return true;
  const m = matchDish(item), dm = matchDish(dish);
  if (!m || !dm || m.kind !== dm.kind || (m.sub && dm.sub && m.sub !== dm.sub)) return false;
  // Two catalog dishes of a kind that is no rice or bread are one only when they are the same dish (run 15a: "keep moong dal
  // light" said on a palak dal dinner, every dal being Dal/Dal); "phulkas" stays on any roti.
  return catalogKind(m.kind)?.staple || !m.item || !dm.item || m.item === dm.item;
}

/** The house's cuisine profile (kinds model: regional items only within it); none read yet: none. */
export function houseCuisines(db: Db): string[] {
  try { const row = db.select({ cuisines: house.cuisines }).from(house).orderBy(asc(house.created_at)).limit(1).get(); return row?.cuisines ? list<string>(row.cuisines) : []; }
  catch { return []; }
}
/** The family's new-dishes-a-week setting; unset, the manifest's declared default (OD1), through the one reader. */
function newDishesSet(db: Db): number {
  return newDishesPerWeek(db);
}

/** make_plan { week_start, household?, suggest_new? }: the week planned in steps (makePlan), saved; answers { ok, week_start, message, intro?,
 *  instructions, unmet?, asked? } or { ok: false, reason, say }. `platform`: the SDK's platform context, read at each call for the
 *  fresh household and the calendar (an older SDK has neither). */
export function mountMakePlanRoute(hono: Hono<any>, db: Db, emit: Emit, opts: { basePath: string; model: ModelCall; now?: () => Date; platform?: () => unknown;
  sqlite?: MakePlanDeps["sqlite"] }) {
  const write = writeRoutes(hono);
  write("/api/weeks/:week_start/make-plan", async (b, _by, c) => {
    const weekStart = dateOf(c.req.param("week_start"), "week_start");
    if (weekdayOf(weekStart) !== "Mon") refuse(`week_start must be a Monday: ${weekStart} is a ${weekdayOf(weekStart)}`);
    const today = todayStr((opts.now ?? (() => new Date()))());
    if (addDays(weekStart, 6) < today) refuse(`the week of ${weekStart} is over: plan this week or a later one`);
    return { body: await makePlan({ db, emit, model: opts.model, weekStart, today, basePath: opts.basePath, budgetMs: OP_BUDGET_MS,
      household: b.household, peers: opts.platform ? platformPeers(opts.platform()) : undefined, sqlite: opts.sqlite, suggest_new: b.suggest_new === true }) };
  });
}
