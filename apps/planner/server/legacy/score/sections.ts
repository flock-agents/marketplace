// The plan's scores (owner, exp.10: "score multiple things together instead of a separate call per requirement"; "a score for
// individuals for all plates, an effort score for each prep activity, and a score for the overall plan for variety"). One
// request per range holds four sections, each with its own instructions, input and answer (jointCall.ts):
//   plates        each person's plate at each meal: complete, its dishes going well together, their needs and the requirements
//                 about them kept (score, complete, compatible, their hard rules, the requirement ids it breaks);
//   activities    each cooking session (a cook's visit, the meals made in one go): its effort against the time there is;
//   variety       the whole plan: what the family said must come back comes as often as they said, the rest varies;
//   requirements  the checklist (requirements.ts): each met or not, with the meals involved.
// Plates and activities are kept by their exact inputs (a meal that did not change is never asked again); the two whole-plan
// sections are asked again whenever the plan changed. Past QUESTIONS_PER_CALL plates and sessions the request is split by days,
// the whole-plan sections with the first part. What code noticed goes with each plate as findings (judge/findings.ts), never a
// verdict. An item left unanswered is asked once more, then is unknown: it never fails a meal (its factors fall back to the
// formulas, its hard-rule gate stays open). Code checks only each answer's shape and range.
import { tierOf } from "../modelTiers";
import { FINDINGS_NOTE_NO_ASK, findingTexts, forNobodyFinding, sameDayFinding, twiceFinding, typeFinding } from "../judge/findings";
import { dishTypesOf } from "./gates";
import type { FactorId } from "./factors";
import type { EaterView, MealView, Measure } from "./types";
import type { ModelRequest, ModelResult } from "../model";
import { jointAsk, type Joint } from "../jointCall";
import { requirementLines, requirementsFor, type Requirement } from "../requirements";

export const SECTION_PURPOSE = { plates: "meal plan: score plates", activities: "meal plan: score activities", variety: "meal plan: score variety",
  requirements: "meal plan: score requirements" } as const;
/** The purpose of a request of scores (its sections each one of the four). */
export const SCORES_PURPOSE = "meal plan: scores";
/** How many plates and sessions go in one request at most: past this, split by days. */
export const QUESTIONS_PER_CALL = 120;
/** The answer room a section gets per this many of its items. */
const ITEMS_PER_ROOM = 15;
/** Requests in flight at once (Flock's gateway takes 6 streams for the whole install, and ingredients are read beside). */
export const SCORE_CONCURRENCY = 4;
/** At or above this (of 10) the whole plan's variety passes. */
export const VARIETY_BAR = 6;

/** A plate's answer: the plate for this person overall, how complete it is, whether its dishes go together, their hard rules
 *  kept, and the requirement ids it breaks. A session's answer has only the score. */
export type Answer = { score: number; why: string; complete?: number; compatible?: boolean; rules?: number; breaks?: string[] };
/** An item asked twice and never answered: unknown, never a failure. */
export const UNKNOWN: Answer = { score: Number.NaN, why: "unknown: the model did not answer" };
export const isUnknown = (a: Answer): boolean => Number.isNaN(a.score);
/** The whole plan's two sections as answered: the variety (its score and the problems, each with the meal ids involved) and
 *  each requirement met or not with the meals involved. null: not asked or not answered. */
export type PlanVerdict = { variety: { score: number; why: string; issues: { meals: string[]; score: number; why: string }[] } | null;
  requirements: { id: string; met: boolean; why: string; meals: string[] }[] | null };
/** The answers kept: plates and sessions by their exact input (and by meal, person and plate: the latest), and the whole plan's
 *  verdict by its input. */
export type ScoreCache = { answers: Map<string, Answer>; plans: Map<string, PlanVerdict> };
const caches = new WeakMap<object, ScoreCache>();
export const scoreCache = (db: object): ScoreCache => { let c = caches.get(db); if (!c) { c = { answers: new Map(), plans: new Map() }; caches.set(db, c); } return c; };

/** What the questions read beside the views: each meal's words and plates, the household's other meals' plates, what code reads a
 *  plate as lacking, how often a dish comes in the family's words, and the checklist. */
export type SectionContext = { wordsOf: (slot: string) => string[]; howOften: (dish: string) => string | null; plates: (slot: string) => string[];
  otherPlates?: (slot: string) => Record<string, string[]>; plateLack?: (v: MealView, e: EaterView) => string | null; requirements: Requirement[] };

export type ItemKind = "plates" | "activities";
/** A plate or a session to score: its key (its kind and exact input), `at` (the meal or session and its plate: the latest answer
 *  there), its input and its date. */
export type ScoreItem = { kind: ItemKind; key: string; at: string; input: Record<string, unknown>; day: string };

const PLATES_SYSTEM = [
  "You score each person's plate at a household's planned meals, for each item given.",
  "For each item judge the plate as one meal for this person: does it feel complete for them at this meal, do its dishes go well together on one plate, and does it keep this person's needs and the requirements given?",
  "What makes a plate complete and its dishes compatible is your judgement, as someone who cooks for this family would see it: dishes nobody would serve together on one plate are not compatible, unless the family's words or the requirements say they eat them so.",
  "score: 0 to 10, the plate for this person overall (10: complete, goes well together, keeps their needs; 0: not a meal for them). complete: 0 to 10 (10: a full plate as they eat it; 0: clearly missing what they always have, or dishes that do not go together). compatible: false when its dishes do not go well together. rules: 0 to 10 (10: keeps this person's hard food rules; 0: a dish on it goes against one). breaks: the ids of the requirements given that this plate breaks (none: an empty list).",
  "Judge each item only from what it gives (the family's own words where given); never assume more about the family.",
  FINDINGS_NOTE_NO_ASK,
  "Answer {items:[{id, score, complete, compatible, rules, breaks, why: a few plain words}]} with every id once.",
].join("\n");
const ACTIVITIES_SYSTEM = [
  "You judge the effort of each cooking session of a household's planned meals, for each item given.",
  "A session is the meals made in one go by whoever cooks (a cook's visit, a family's morning): judge its dishes together, with what can cook at the same time, against the minutes there are.",
  "score: 0 to 10 (10: fits the time easily; 0: cannot be done in the time). why: a few plain words, naming what makes it too much when it is.",
  "Answer {items:[{id, score, why}]} with every id once.",
].join("\n");
const VARIETY_SYSTEM = [
  "You judge the variety of a household's planned meals as a whole.",
  "What the family said must come back (the requirements and how_often given) comes as often as they said: that is never a fault, and a required repeat that does not come as often as they said is a problem.",
  "Everything else varies: the same dish or the same main vegetable not again too soon, never at two meals of one day, nothing on most days unless they said so; earlier meals are given for context.",
  "score: 0 to 10 for the whole plan. issues: each problem, with the ids of the meals involved (for a required repeat missing, the meals best changed to bring it), its own score 0 to 10 and why (none: an empty list).",
  "Answer {score, why, issues:[{meals:[ids], score, why}]}.",
].join("\n");
const REQUIREMENTS_SYSTEM = [
  "You check a household's planned meals against their checklist of requirements, each in the family's own words.",
  "For each requirement: met (true or false) by the plan as a whole, why in a few plain words, and meals: the ids of the meals involved (where it is broken; for one not met, the meals best changed to meet it).",
  "Judge only from the plan and the words given; never assume more about the family.",
  "Answer {items:[{id, met, why, meals:[ids]}]} with every requirement id once.",
].join("\n");
export const SECTION_SYSTEMS = { plates: PLATES_SYSTEM, activities: ACTIVITIES_SYSTEM, variety: VARIETY_SYSTEM, requirements: REQUIREMENTS_SYSTEM };

const ITEMS_SCHEMA = (props: Record<string, object>, required: string[]) => ({ type: "object", required: ["items"], properties: { items: { type: "array",
  items: { type: "object", required: ["id", ...required], properties: { id: { type: "string" }, why: { type: "string" }, ...props } } } } });
const SCHEMAS = {
  plates: ITEMS_SCHEMA({ score: { type: "number" }, complete: { type: "number" }, compatible: { type: "boolean" }, rules: { type: "number" }, breaks: { type: "array", items: { type: "string" } } }, ["score"]),
  activities: ITEMS_SCHEMA({ score: { type: "number" } }, ["score"]),
  variety: { type: "object", required: ["score", "issues"], properties: { score: { type: "number" }, why: { type: "string" }, issues: { type: "array", items: { type: "object",
    required: ["meals", "score"], properties: { meals: { type: "array", items: { type: "string" } }, score: { type: "number" }, why: { type: "string" } } } } } },
  requirements: ITEMS_SCHEMA({ met: { type: "boolean" }, meals: { type: "array", items: { type: "string" } } }, ["met"]),
};

const uniq = <T>(xs: T[]) => [...new Set(xs)];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const inRange = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 10;
const round1 = (x: number) => Math.round(x * 10) / 10;
const plateOf = (dishes: { name: string; kind: string | null }[]) => dishes.map((d) => (d.kind ? `${d.name} (${d.kind.toLowerCase()})` : d.name));
/** A meal's id in the whole-plan sections, and its key in the plan (date|slot). */
export const mealIdOf = (v: Pick<MealView, "date" | "slot">) => `${v.date}|${v.slot}`;
const mealKeyOf = (v: Pick<MealView, "date" | "slot">) => `${v.date}|${v.slot.toLowerCase()}`;
/** Everyone's plate at a meal: what a whole-plan answer is kept against (a meal chosen again is a new answer). */
const platesSig = (v: MealView) => JSON.stringify(v.eaters.map((e) => [e.name, e.plate.map((d) => d.name)]));
const sharedOf = (v: MealView) => v.dishes.filter((d) => !d.forPeople.length).map((d) => d.name);
/** A cooking session's key in a day: its date and its group (window.ts). */
const sessionOf = (v: MealView) => `${v.date}|${v.window.group}`;

/** What code noticed about a meal beside its rules and plates (a dish or main food at another meal that day, one dish twice on a
 *  plate, a dish no one is down to eat, a dish that reads as a kind of dish): neutral sentences. */
export function noticedOf(v: MealView, week: MealView[]): string[] {
  const same = (x: MealView) => x !== v && x.date === v.date;
  const at = (d: MealView["dishes"][number]) => week.find((x) => same(x) && x.dishes.some((y) => y.key === d.key || (!!d.id && y.id === d.id)))?.slot ?? null;
  const repeats = new Set((v.dishRepeats ?? []).filter((r) => r.days === 0).map((r) => r.name));
  return findingTexts([...[...repeats].map((n) => { const d = v.dishes.find((x) => x.name === n); return sameDayFinding(n, d ? at(d) : null); }), ...(v.foodToday ?? []).map((f) => sameDayFinding(f, null)),
    ...v.eaters.flatMap((e) => e.plate.flatMap((a, i) => e.plate.slice(i + 1).filter((b) => !!a.id && a.id === b.id).map((b) => twiceFinding(e.name, a.name, b.name)))),
    ...v.dishes.filter((d) => !d.forPeople.length && v.eaters.length > 0 && v.eaters.every((e) => d.notFor.includes(e.name))).map((d) => forNobodyFinding(d.name)),
    ...dishTypesOf(v).map(typeFinding)]);
}

const item = (kind: ItemKind, input: Record<string, unknown>, at: string, day: string): ScoreItem => ({ kind, key: `${kind}:${JSON.stringify(input)}`, at: `@${kind}:${at}`, input, day });

/** Each person's plate at a meal, as a plate item. */
export function plateItems(v: MealView, week: MealView[], c: SectionContext): ScoreItem[] {
  const noticed = noticedOf(v, week), others = c.otherPlates?.(v.slot) ?? {};
  return v.eaters.map((e) => {
    const plate = plateOf(e.plate), lack = c.plateLack?.(v, e);
    const findings = uniq([...(e.ruleFindings ?? []), ...(lack ? [`${e.name}'s plate reads as lacking: ${lack}.`] : []), ...noticed]);
    const reqs = requirementsFor(c.requirements, e.name, v.slot);
    return item("plates", { meal: v.slot, day: v.weekday, person: e.name, plate, their_plates: c.plates(v.slot), ...(Object.keys(others).length ? { their_other_meals: others } : {}),
      their_words: c.wordsOf(v.slot), needs: [...e.goals.map((g) => g.replace(/_/g, " ")), ...e.shoulds.map((s) => s.quote)], likes: e.likes, dislikes: e.dislikes,
      hard_rules: e.hardRules ?? [], ...(reqs.length ? { requirements: requirementLines(reqs) } : {}), ...(findings.length ? { findings } : {}) },
      `${mealKeyOf(v)}|${e.name}:${JSON.stringify(plate)}`, v.date);
  });
}

/** Each cooking session of the views (the meals of a day made in one go), as an activity item; a session nobody's time is known
 *  for is not asked. */
export function activityItems(views: MealView[]): ScoreItem[] {
  return uniq(views.filter((v) => !!v.window.reason).map(sessionOf)).map((s) => {
    const at = views.filter((v) => sessionOf(v) === s), w = at[0].window;
    const meals = at.map((v) => ({ meal: v.slot, dishes: v.dishes.filter((d) => !d.made).map((d) => ({ name: d.name,
      ...(d.work ? { work_minutes: (d.work.base?.minutes ?? 0) + (d.work.finish_minutes ?? 0), utensils: d.work.utensils } : {}) })) }));
    return item("activities", { day: at[0].weekday, who: `${w.cook ?? "the family"}: ${w.reason}`, minutes_available: w.minutes, estimated_minutes: w.groupPrep, meals },
      `${s}:${JSON.stringify(meals)}`, at[0].date);
  });
}

/** The whole plan's two sections' inputs: the meals (with each person's plate where it differs), how often the family said
 *  dishes come, the meals not cooked at home, and the checklist. */
export type NotCooked = { date: string; meal: string; skip: string };
function planInputs(views: MealView[], c: SectionContext, notCooked: NotCooked[]) {
  const meals = views.map((v) => { const shared = sharedOf(v), own = v.eaters.filter((e) => e.plate.map((d) => d.name).join() !== shared.join());
    return { id: mealIdOf(v), day: v.weekday, meal: v.slot, dishes: shared, ...(own.length ? { plates: Object.fromEntries(own.map((e) => [e.name, e.plate.map((d) => d.name)])) } : {}) }; });
  const howOften = uniq(views.flatMap((v) => sharedOf(v).flatMap((n) => { const h = c.howOften(n); return h ? [`${n}: ${h}`] : []; })));
  const reqs = requirementLines(c.requirements);
  return {
    variety: { meals, ...(howOften.length ? { how_often: howOften } : {}), ...(reqs.length ? { requirements: reqs.filter((r) => r.scope === "frequency" || r.scope === "days") } : {}),
      ...(notCooked.length ? { not_cooked: notCooked } : {}) },
    requirements: reqs.length ? { requirements: reqs, meals, ...(notCooked.length ? { not_cooked: notCooked } : {}) } : null,
  };
}

const request = (kind: keyof typeof SECTION_SYSTEMS, input: unknown, items = 1): ModelRequest => ({ tier: tierOf(SECTION_PURPOSE[kind]), task: "plan", purpose: SECTION_PURPOSE[kind],
  system: SECTION_SYSTEMS[kind], schema: SCHEMAS[kind], maxTokens: 2000 * Math.max(1, Math.ceil(items / ITEMS_PER_ROOM)), user: JSON.stringify(input) });
const itemsRequest = (kind: ItemKind, batch: ScoreItem[]) => request(kind, { items: batch.map((x, i) => ({ id: String(i), ...x.input })) }, batch.length);

/** An item answer's shape and range checked: a number 0 to 10 for an item asked; anything else is no answer. */
export function readItems(asked: ScoreItem[], r: ModelResult): Map<string, Answer> {
  const out = new Map<string, Answer>();
  if (!r.ok || !isObj(r.json) || !Array.isArray(r.json.items)) return out;
  for (const x of r.json.items.filter(isObj)) {
    const i = typeof x.id === "string" ? Number(x.id) : NaN;
    if (!Number.isInteger(i) || !asked[i] || !inRange(x.score)) continue;
    const why = typeof x.why === "string" ? x.why.slice(0, 200) : "";
    out.set(asked[i].key, { score: round1(x.score), why, ...(asked[i].kind === "plates" ? {
      complete: inRange(x.complete) ? round1(x.complete) : round1(x.score), compatible: x.compatible !== false, rules: inRange(x.rules) ? round1(x.rules) : 10, breaks: strs(x.breaks) } : {}) });
  }
  return out;
}
/** The whole plan's answers read: meal ids it never gave and requirement ids not asked dropped. null: not answered. */
export function readVariety(ids: Set<string>, r: ModelResult): PlanVerdict["variety"] {
  if (!r.ok || !isObj(r.json) || !inRange(r.json.score)) return null;
  const issues = (Array.isArray(r.json.issues) ? r.json.issues.filter(isObj) : []).map((x) => ({ meals: strs(x.meals).filter((m) => ids.has(m)),
    score: inRange(x.score) ? round1(x.score) : 0, why: typeof x.why === "string" ? x.why.slice(0, 200) : "" })).filter((x) => x.meals.length);
  return { score: round1(r.json.score), why: typeof r.json.why === "string" ? r.json.why.slice(0, 200) : "", issues };
}
export function readRequirementsMet(ids: Set<string>, reqIds: Set<string>, r: ModelResult): PlanVerdict["requirements"] {
  if (!r.ok || !isObj(r.json) || !Array.isArray(r.json.items)) return null;
  const out = r.json.items.filter(isObj).filter((x) => typeof x.id === "string" && reqIds.has(x.id) && typeof x.met === "boolean")
    .map((x) => ({ id: x.id as string, met: x.met as boolean, why: typeof x.why === "string" ? x.why.slice(0, 200) : "", meals: strs(x.meals).filter((m) => ids.has(m)) }));
  return out.length ? out : null;
}

/** The items split into requests by days: whole days together up to QUESTIONS_PER_CALL a request (a bigger day on its own). */
export function itemCalls(todo: ScoreItem[]): ScoreItem[][] {
  const calls: ScoreItem[][] = [];
  let now: ScoreItem[] = [];
  for (const day of uniq(todo.map((x) => x.day)).sort()) {
    const xs = todo.filter((x) => x.day === day);
    if (now.length && now.length + xs.length > QUESTIONS_PER_CALL) { calls.push(now); now = []; }
    for (const x of xs) { if (now.length === QUESTIONS_PER_CALL) { calls.push(now); now = []; } now.push(x); }
  }
  if (now.length) calls.push(now);
  return calls;
}

const STOPS = ["not_declared", "daily_budget", "out_of_credits", "rate_limited", "bad_request"];
/** One scoring run's outcome: requests made, items asked and answered, the plan's verdict, a stop if any. */
export type ScoreRun = { calls: number; asked: number; answered: number; verdict: PlanVerdict; stop: ModelResult | null };

/** The plan scored: every plate and session of `views` not answered yet (those of `only` when given: the meals that changed), and
 *  the whole plan's variety and requirements when the plan changed since they were answered, in one request (split by days past
 *  QUESTIONS_PER_CALL, the whole-plan sections with the first part); answers kept. `beside`: other questions joined to the first
 *  request. `retry`: what is left unanswered asked once more, then unknown. */
export async function scoreSections(o: { views: MealView[]; only?: ReadonlySet<string>; context: SectionContext; cache: ScoreCache; notCooked?: NotCooked[];
  ask: (req: ModelRequest) => Promise<ModelResult>; beside?: Joint; retry: boolean; /** Asked before in this run: never again. */ tried?: Set<string> }): Promise<ScoreRun> {
  const scored = o.only ? o.views.filter((v) => o.only!.has(mealKeyOf(v))) : o.views;
  const items = uniq([...scored.flatMap((v) => plateItems(v, o.views, o.context)), ...activityItems(o.views).filter((x) => scored.some((v) => x.at.startsWith(`@activities:${sessionOf(v)}:`)))]);
  const planKey = JSON.stringify([o.views.map((v) => [mealIdOf(v), platesSig(v)]), o.context.requirements.map((r) => r.id), o.notCooked ?? []]);
  const ids = new Set(o.views.map(mealIdOf)), reqIds = new Set(o.context.requirements.map((r) => r.id));
  const inputs = planInputs(o.views, o.context, o.notCooked ?? []);
  let verdict: PlanVerdict = o.cache.plans.get(planKey) ?? { variety: null, requirements: null };
  let stop: ModelResult | null = null, calls = 0, answered = 0;
  const askOnce = async (todo: ScoreItem[], plan: { variety: boolean; requirements: boolean }, first?: Joint) => {
    const parts = itemCalls(todo);
    if (!parts.length && (plan.variety || plan.requirements)) parts.push([]);
    if (!parts.length) { await first?.send(); return; }
    let next = 0;
    const worker = async () => {
      while (next < parts.length && !stop) {
        const i = next++, joint = (i === 0 && first) || jointAsk(o.ask, SCORES_PURPOSE), xs = parts[i];
        const kinds = (["plates", "activities"] as const).map((k) => xs.filter((x) => x.kind === k)).filter((b) => b.length);
        const answers = kinds.map((b) => joint.ask(itemsRequest(b[0].kind, b)));
        const v = i === 0 && plan.variety && o.views.length ? joint.ask(request("variety", inputs.variety)) : null;
        const q = i === 0 && plan.requirements && inputs.requirements ? joint.ask(request("requirements", inputs.requirements)) : null;
        await joint.send();
        calls++;
        for (const [j, r] of (await Promise.all(answers)).entries()) {
          if (!r.ok && STOPS.includes(r.code)) { stop = r; continue; }
          for (const [k, a] of readItems(kinds[j], r)) { o.cache.answers.set(k, a); answered++; for (const x of kinds[j].filter((y) => y.key === k)) o.cache.answers.set(x.at, a); }
        }
        if (v) { const r = await v; const got = readVariety(ids, r); if (got) verdict = { ...verdict, variety: got }; else if (!r.ok && STOPS.includes(r.code)) stop = r; }
        if (q) { const r = await q; const got = readRequirementsMet(ids, reqIds, r); if (got) verdict = { ...verdict, requirements: got }; else if (!r.ok && STOPS.includes(r.code)) stop = r; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SCORE_CONCURRENCY, parts.length) }, worker));
  };
  const tried = o.tried ?? new Set<string>(), planTried = tried.has(`plan:${planKey}`);
  const todo = () => uniq(items.filter((x) => !o.cache.answers.has(x.key) && !tried.has(x.key)));
  const askedNow = new Set(todo().map((x) => x.key)), asked = askedNow.size;
  for (const k of askedNow) tried.add(k);
  tried.add(`plan:${planKey}`);
  const planWanted = () => ({ variety: !planTried && !verdict.variety, requirements: !planTried && !!inputs.requirements && !verdict.requirements });
  if (asked || planWanted().variety || planWanted().requirements) await askOnce([...askedNow].flatMap((k) => items.filter((x) => x.key === k).slice(0, 1)), planWanted(), o.beside);
  else await o.beside?.send();
  const unanswered = () => uniq(items.filter((x) => !o.cache.answers.has(x.key) && askedNow.has(x.key)));
  if (o.retry && !stop && (unanswered().length || planWanted().variety || planWanted().requirements)) {
    await askOnce(unanswered(), planWanted());
    for (const x of unanswered()) { o.cache.answers.set(x.key, UNKNOWN); o.cache.answers.set(x.at, UNKNOWN); }
  }
  if (verdict.variety || verdict.requirements) o.cache.plans.set(planKey, verdict);
  keepPerMeal(o.views, verdict, o.cache);
  return { calls, asked, answered, verdict, stop };
}

/** The whole plan's answers kept by meal and plate, for each meal's score to read: the variety's problems a meal is in (its
 *  lowest), and the requirements it is named in as not met. */
function keepPerMeal(views: MealView[], verdict: PlanVerdict, cache: ScoreCache): void {
  for (const v of views) {
    const id = mealIdOf(v), sig = platesSig(v);
    if (verdict.variety) {
      const hits = verdict.variety.issues.filter((x) => x.meals.includes(id));
      cache.answers.set(`@variety:${mealKeyOf(v)}:${sig}`, hits.length ? { score: Math.min(...hits.map((x) => x.score)), why: hits.map((x) => x.why).join("; ") }
        : { score: 10, why: verdict.variety.score >= VARIETY_BAR ? "varied" : "not one of the meals named" });
    }
    if (verdict.requirements) {
      const unmet = verdict.requirements.filter((r) => !r.met && r.meals.includes(id));
      cache.answers.set(`@requirements:${mealKeyOf(v)}:${sig}`, unmet.length ? { score: 2, why: unmet.map((r) => `${r.id}: ${r.why}`).join("; "), breaks: unmet.map((r) => r.id) }
        : { score: 10, why: "the requirements are met here", breaks: [] });
    }
  }
}

/** The factors each answer stands for: a plate's score for the person's factors and its completeness for the full plate; a
 *  session's for the cook's work; the variety's for the repeats; the requirements' for how often. */
const PLATE_FACTORS: FactorId[] = ["goals", "shoulds", "likes", "dislikes"];
const WORK_FACTORS: FactorId[] = ["prep_fit", "dishes_to_make"];
const VARIETY_FACTORS: FactorId[] = ["dish_repeat", "meal_repeat", "category_repeat", "ingredient_repeat"];
const REQUIREMENT_FACTORS: FactorId[] = ["frequency_fit"];

/** A meal's judged measures from the kept answers (the latest for its meal, people and plates), for its score (mealScore.ts). */
export function judgedOf(v: MealView, week: MealView[], cache: ScoreCache): NonNullable<MealView["judged"]> {
  const meal: Partial<Record<FactorId, Measure>> = {}, person: Record<string, Partial<Record<FactorId, Measure>>> = {};
  const rules: Record<string, Measure | "unknown"> = {}, incompatible: { who: string; why: string }[] = [];
  let missed = 0, noticed: Measure | "unknown" = null;
  const breaks: string[] = [];
  const measure = (a: Answer, x = a.score): Measure => ({ value: x, reason: `judged: ${a.why}` });
  const hasNoticed = noticedOf(v, week).length > 0;
  for (const e of v.eaters) {
    const a = cache.answers.get(`@plates:${mealKeyOf(v)}|${e.name}:${JSON.stringify(plateOf(e.plate))}`);
    if (!a) { missed++; continue; }
    if (isUnknown(a)) { rules[e.name] = "unknown"; if (hasNoticed && !noticed) noticed = "unknown"; continue; }
    for (const f of PLATE_FACTORS) (person[e.name] ??= {})[f] = measure(a);
    (person[e.name] ??= {}).plate_full = measure(a, a.complete ?? a.score);
    rules[e.name] = measure(a, a.rules ?? 10);
    if (a.compatible === false) incompatible.push({ who: e.name, why: a.why });
    breaks.push(...(a.breaks ?? []));
    if (hasNoticed && (noticed === null || noticed === "unknown" || (a.complete ?? a.score) < noticed.value)) noticed = measure(a, a.complete ?? a.score);
  }
  const session = [...cache.answers.entries()].find(([k]) => k === activityAt(v, week));
  if (session && !isUnknown(session[1])) for (const f of WORK_FACTORS) meal[f] = measure(session[1]);
  const sig = platesSig(v), variety = cache.answers.get(`@variety:${mealKeyOf(v)}:${sig}`), reqs = cache.answers.get(`@requirements:${mealKeyOf(v)}:${sig}`);
  if (variety) for (const f of VARIETY_FACTORS) meal[f] = measure(variety);
  if (reqs) { for (const f of REQUIREMENT_FACTORS) meal[f] = measure(reqs); breaks.push(...(reqs.breaks ?? [])); }
  return { meal, person, missed, ...(Object.keys(rules).length ? { rules } : {}), ...(noticed ? { noticed } : {}),
    ...(incompatible.length ? { incompatible } : {}), ...(breaks.length ? { breaks: uniq(breaks) } : {}) };
}
/** The `at` of the session a meal is made in, as its items were asked. */
const activityAt = (v: MealView, week: MealView[]): string | null => activityItems(week.filter((x) => sessionOf(x) === sessionOf(v))).find((x) => x.at.startsWith(`@activities:${sessionOf(v)}:`))?.at ?? null;
