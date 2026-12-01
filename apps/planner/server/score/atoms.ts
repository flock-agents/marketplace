// Atomic scores judged by the model (owner, round 17: "the model scores at as atomic a level as possible; the combination for
// the final score and the decisions is code"). Each question is narrow (one person's needs against one plate; one plate against
// the week's earlier meals; one plate against the family's words of how often), a range's questions asked in one request (each
// kind its own section with its own instructions: jointCall.ts; split by days past QUESTIONS_PER_CALL), the fast tier, and kept
// by its exact inputs: the same question is never asked twice in a process. Code checks each answer's shape and range and hands the factor it answers to the meal score (mealScore.ts), which combines the
// factors with the household's weights; a question with no answer is measured by the old formula (logged as a fallback).
// Three questions carry what code noticed (owner, exp.6 and exp.8: findings, judge/findings.ts): each eater's hard rules against
// their plate (the critical gate's word: gates.ts), each eater's plate against what code reads it lacks (the full plate gate's
// word), and the meal's other findings (a dish at another meal that day, one dish twice on a plate, a dish no one is down to eat,
// a dish that reads as a kind of dish): whether they matter, the repair's word (repair.ts passes) and the real dish gate's.
import { FINDINGS_NOTE_NO_ASK, findingTexts, forNobodyFinding, sameDayFinding, twiceFinding, typeFinding } from "../judge/findings";
import { dishTypesOf } from "./gates";
import type { FactorId } from "./factors";
import type { EaterView, MealView, Measure } from "./types";
import type { ModelRequest, ModelResult } from "../model";
import { jointAsk, type Joint } from "../jointCall";

/** The kinds of question, each one prompt. */
export const ATOM_KINDS = ["needs", "liked", "full_plate", "rules", "repeat", "ingredient", "usual", "work", "noticed"] as const;
export type AtomKind = (typeof ATOM_KINDS)[number];
/** The factors an answer stands for: a person's (needs, liked, full_plate) or the meal's. The rule question stands for the
 *  critical gate, and the noticed question for the meal's findings, no factor. */
export const ATOM_FACTORS: Record<AtomKind, FactorId[]> = {
  needs: ["goals", "shoulds"], liked: ["likes", "dislikes"], full_plate: ["plate_full"], rules: [],
  repeat: ["dish_repeat", "meal_repeat", "category_repeat"], ingredient: ["ingredient_repeat"], usual: ["frequency_fit", "regulars"], work: ["prep_fit", "dishes_to_make"], noticed: [],
};
const PERSON_KINDS: AtomKind[] = ["needs", "liked", "full_plate", "rules"];
/** The kinds whose items carry findings: their prompt says what findings are. */
const WITH_FINDINGS: AtomKind[] = ["rules", "full_plate", "noticed"];
/** How many questions go in one request at most: a range's questions are one request, split by days past this. */
export const QUESTIONS_PER_CALL = 120;
/** The answer room a section gets per this many of its questions. */
const ITEMS_PER_ROOM = 15;
/** The purpose of a request of scores (its sections each a kind's own question). */
export const SCORES_PURPOSE = "meal plan: scores";
/** Requests in flight at once: Flock's gateway takes 6 streams at once for the whole install, and the plan reads how dishes
 *  are made and their ingredients beside the scores (exp.3: "too_many_streams" waits at 8). */
export const ATOM_CONCURRENCY = 4;

/** A question: its kind, its key (the kind and the exact inputs), and `at`: the meal, person and plate it is about, under which
 *  the latest answer is also kept (the saved plan re-scored reads the answer its plan was made with, whatever views beside it). */
export type AtomItem = { kind: AtomKind; key: string; at: string; input: Record<string, unknown>; /** The meal's date. */ day: string };
export type Atom = { score: number; why: string };
/** A decision question (DECIDING) still unanswered after it was asked once more: its score unknown (owner, exp.6: no code reading
 *  stands in for it; an unknown score never fails a gate nor sends a meal to repair). */
export const UNKNOWN: Atom = { score: Number.NaN, why: "unknown: the model did not answer" };
export const isUnknown = (a: Atom): boolean => Number.isNaN(a.score);
/** The questions whose answer decides (the critical gate, whether what code noticed matters): asked once more when unanswered. */
export const DECIDING: readonly AtomKind[] = ["rules", "noticed"];
/** The answers kept, by question key (its kind and exact inputs). */
export type AtomCache = Map<string, Atom>;
const caches = new WeakMap<object, AtomCache>();
/** A household's kept answers (one per database, for the process's life). */
export const atomCache = (db: object): AtomCache => { let c = caches.get(db); if (!c) { c = new Map(); caches.set(db, c); } return c; };

const QUESTION: Record<AtomKind, string> = {
  needs: "How well does this plate keep this person's needs, as the family said them? 10: fully kept; 0: goes against them.",
  liked: "How much would this person like this plate, given what the family said they like and dislike? 10: a dish they like, nothing they dislike; 0: something they dislike.",
  full_plate: "Is this a full meal for this person at this meal, judged only against the family's own words and the plates they said they eat there (a dish they say they sometimes eat alone is a full meal then; their other meals are given for information, never as a standard)? 10: full; 0: clearly missing a part they said they always have.",
  repeat: "Does this plate repeat too soon, against the meals around it given (the days before, the same day's other meals, the planned days after) and how often the family said the dish comes (the same dish too close together, the same food at two meals of one day, or the same dish on most days)? 10: fresh; 0: the same as just before, at another meal that day, or on most days.",
  ingredient: "Is the main food of this plate repeated at the other meals given (that day and the day before)? 10: not repeated; 0: the same main food again.",
  usual: "Do the family's usual dishes come at a sensible frequency, against their own words of how often and the week's counts given? 10: as they said; 0: far from it (too often or missing).",
  work: "Is this plate a sensible amount of work for whoever cooks it in the time given (the cook's visit and the other meals made with it)? 10: easy to fit; 0: cannot be done.",
  rules: "Does this plate keep this person's hard food rules (an allergy, a food they avoid, a diet, a fast), as the family said them? 10: kept; 0: a dish on it goes against one of them for this person.",
  noticed: "Do the things code noticed about this meal matter for this family, judged by their own words and the plates given? 10: nothing that matters, the meal is right as it is; 0: the meal is not right as it is.",
};
export const ATOM_SCHEMA = { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["id", "score"],
  properties: { id: { type: "string" }, score: { type: "number" }, why: { type: "string" } } } } } };
export const atomSystem = (kind: AtomKind): string => [
  "You score one narrow question about a household's planned meals, for each item given.",
  QUESTION[kind],
  "Judge each item only from what it gives (the family's own words where given); never assume more about the family.",
  ...(WITH_FINDINGS.includes(kind) ? [FINDINGS_NOTE_NO_ASK] : []),
  "Answer {items:[{id, score: 0 to 10, why: a few plain words}]} with every id once.",
].join("\n");

const plateOf = (dishes: { name: string; kind: string | null }[]) => dishes.map((d) => (d.kind ? `${d.name} (${d.kind.toLowerCase()})` : d.name));
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const keyOf = (kind: AtomKind, input: Record<string, unknown>) => `${kind}:${JSON.stringify(input)}`;
const itemOf = (day: string) => (kind: AtomKind, input: Record<string, unknown>, at: string): AtomItem => ({ kind, key: keyOf(kind, input), at: `@${kind}:${at}:${JSON.stringify(input.plate ?? null)}`, input, day });

/** What the meal's questions need beside the views: the family's words of each meal, and of how often their dishes come. */
export type AtomContext = { wordsOf: (slot: string) => string[]; howOften: (dish: string) => string | null; plates: (slot: string) => string[];
  /** The plates of the household's other meals, by meal: the context a full plate is judged in. */ otherPlates?: (slot: string) => Record<string, string[]>;
  /** What code reads an eater's plate as lacking to be a full meal (gates.ts plateLackOf): a finding; null: nothing. */ plateLack?: (v: MealView, e: EaterView) => string | null;
  /** Who cooks the meal and when, with the other meals of that visit, in words; null when nobody's time is known. */ visitOf: (v: MealView) => string | null };

/** One meal's questions, from its view and the week's other views (the repeat questions read the week before it). */
export function atomItems(v: MealView, week: MealView[], c: AtomContext): { item: AtomItem; who: string | null }[] {
  const out: { item: AtomItem; who: string | null }[] = [];
  const meal = v.slot, here = `${v.date}|${v.slot.toLowerCase()}`, item = itemOf(v.date);
  for (const e of v.eaters) {
    const plate = plateOf(e.plate);
    const needs = [...e.goals.map((g) => g.replace(/_/g, " ")), ...e.shoulds.map((s) => s.quote)];
    if (needs.length) out.push({ item: item("needs", { meal, needs, plate }, `${here}|${e.name}`), who: e.name });
    if (e.likes.length || e.dislikes.length) out.push({ item: item("liked", { meal, likes: e.likes, dislikes: e.dislikes, plate }, `${here}|${e.name}`), who: e.name });
    const others = c.otherPlates?.(meal) ?? {};
    const lack = c.plateLack?.(v, e);
    out.push({ item: item("full_plate", { meal, their_plates: c.plates(meal), ...(Object.keys(others).length ? { their_other_meals: others } : {}), plate,
      ...(lack ? { findings: [`${e.name}'s plate reads as lacking: ${lack}.`] } : {}) }, `${here}|${e.name}`), who: e.name });
    if (e.hardRules?.length) out.push({ item: item("rules", { meal, their_rules: e.hardRules, plate, findings: e.ruleFindings ?? [] }, `${here}|${e.name}`), who: e.name });
  }
  const shared = plateOf(v.dishes.filter((d) => !d.forPeople.length));
  // The meals around this one: the 6 days back, every other meal of its day, and the planned days after it (the range).
  const dayMs = 86_400_000;
  const dishesOf = (x: MealView) => ({ date: x.date, meal: x.slot, dishes: x.dishes.filter((d) => !d.forPeople.length).map((d) => d.name) });
  const earlier = week.filter((x) => x !== v && x.date < v.date && Date.parse(v.date) - Date.parse(x.date) <= 6 * dayMs).map(dishesOf);
  const sameDay = week.filter((x) => x !== v && x.date === v.date).map(dishesOf);
  const later = week.filter((x) => x.date > v.date && Date.parse(x.date) - Date.parse(v.date) <= 6 * dayMs).map(dishesOf);
  const said = uniq(v.dishes.filter((d) => !d.forPeople.length).flatMap((d) => { const h = c.howOften(d.name); return h ? [`${d.name}: ${h}`] : []; }));
  const near = week.filter((x) => x !== v && (x.date === v.date || Date.parse(v.date) - Date.parse(x.date) === dayMs)).map(dishesOf);
  out.push({ item: item("repeat", { meal, plate: shared, earlier, same_day: sameDay, later, ...(said.length ? { how_often: said } : {}) }, here), who: null });
  out.push({ item: item("ingredient", { meal, plate: shared, other_meals: near }, here), who: null });
  const usual = v.dishes.map((d) => ({ dish: d.name, said: c.howOften(d.name), this_week: week.filter((x) => x.date <= v.date && x.dishes.some((y) => y.key === d.key)).length })).filter((x) => !!x.said);
  const words = c.wordsOf(meal);
  if (usual.length || words.length) out.push({ item: item("usual", { meal, plate: shared, their_words: words, dishes: usual }, here), who: null });
  const noticed = noticedOf(v, week);
  if (noticed.length) out.push({ item: item("noticed", { meal, plate: shared, plates: Object.fromEntries(v.eaters.map((e) => [e.name, plateOf(e.plate)])), their_words: words, findings: noticed }, here), who: null });
  const visit = c.visitOf(v);
  if (visit) out.push({ item: item("work", { meal, plate: plateOf(v.dishes), cook: visit, minutes: v.window.minutes, cooking_minutes: v.window.groupPrep }, here), who: null });
  return out;
}

/** What code notices about a meal beside its rules and plates (judge/findings.ts): a dish or main food at another meal that day,
 *  one dish twice on someone's plate, a dish no one at the meal is down to eat, a dish that reads as a kind of dish. Neutral
 *  sentences. */
export function noticedOf(v: MealView, week: MealView[]): string[] {
  const same = (x: MealView) => x !== v && x.date === v.date;
  const at = (d: MealView["dishes"][number]) => week.find((x) => same(x) && x.dishes.some((y) => y.key === d.key || (!!d.id && y.id === d.id)))?.slot ?? null;
  const repeats = new Set((v.dishRepeats ?? []).filter((r) => r.days === 0).map((r) => r.name));
  const fs = [...[...repeats].map((n) => { const d = v.dishes.find((x) => x.name === n); return sameDayFinding(n, d ? at(d) : null); }), ...(v.foodToday ?? []).map((f) => sameDayFinding(f, null)),
    ...v.eaters.flatMap((e) => e.plate.flatMap((a, i) => e.plate.slice(i + 1).filter((b) => !!a.id && a.id === b.id).map((b) => twiceFinding(e.name, a.name, b.name)))),
    ...v.dishes.filter((d) => !d.forPeople.length && v.eaters.length > 0 && v.eaters.every((e) => d.notFor.includes(e.name))).map((d) => forNobodyFinding(d.name)),
    ...dishTypesOf(v).map(typeFinding)];
  return findingTexts(fs);
}

/** The judged measures of a meal from the kept answers: the meal's factors, and each eater's. */
export function judgedOf(v: MealView, week: MealView[], c: AtomContext, cache: AtomCache): NonNullable<MealView["judged"]> {
  const meal: Partial<Record<FactorId, Measure>> = {}, person: Record<string, Partial<Record<FactorId, Measure>>> = {};
  const rules: Record<string, Measure | "unknown"> = {};
  let missed = 0, noticed: Measure | "unknown" = null;
  for (const { item: it, who } of atomItems(v, week, c)) {
    // The latest answer for this meal, person and plate: the loop, the plan saved and its re-score read the same one.
    const a = cache.get(it.at) ?? cache.get(it.key);
    if (!a) { missed++; continue; }
    if (isUnknown(a)) { if (it.kind === "rules" && who) rules[who] = "unknown"; if (it.kind === "noticed") noticed = "unknown"; continue; }
    const m: Measure = { value: a.score, reason: `judged: ${a.why}` };
    if (it.kind === "rules" && who) rules[who] = m;
    if (it.kind === "noticed") noticed = m;
    for (const f of ATOM_FACTORS[it.kind]) { if (who) (person[who] ??= {})[f] = m; else meal[f] = m; }
  }
  // The week question's word on this plate (askWeek): it does not read like the family's own words for the meal.
  const off = cache.get(weekKey(v));
  if (off) noticed = { value: off.score, reason: `judged: ${off.why}` };
  return { meal, person, missed, ...(Object.keys(rules).length ? { rules } : {}), ...(noticed ? { noticed } : {}) };
}

/** The week question (exp.8): does the planned week read like the family's own words for each meal (odd pairings, sameness,
 *  too many meals not cooked)? Fed by their words of each meal (the plates' and the meals' quotes), never by the saved plates;
 *  asked as its own section of the scores' first call. A meal it names is noticed (score 0, its why): the repair's finding. */
export const WEEK_PURPOSE = "meal plan: whole week in their words";
export const WEEK_SYSTEM = [
  "You read one planned week of a household's meals against the family's own words for each meal.",
  "Does each planned meal read like what the family said they eat at that meal? Look at the week as a whole: odd pairings on a plate, the same thing again and again, too many meals not cooked at home.",
  "Judge only by the family's own words given (their_words) and the week given; never assume more about the family.",
  "Answer {off:[{id, why: a few plain words}]} with only the meals that do not read like their words (none: an empty list).",
].join("\n");
const WEEK_SCHEMA = { type: "object", required: ["off"], properties: { off: { type: "array", items: { type: "object", required: ["id", "why"],
  properties: { id: { type: "string" }, why: { type: "string" } } } } } };
/** A meal not cooked at home that week (eaten out, ordered in, leftovers). */
export type NotCooked = { date: string; meal: string; skip: string };
const sharedOf = (v: MealView) => v.dishes.filter((d) => !d.forPeople.length).map((d) => d.name);
/** The week answer's key: the meal and its plate (a plate chosen again is a new question). */
const weekKey = (v: MealView) => `@week:${v.date}|${v.slot.toLowerCase()}:${JSON.stringify(sharedOf(v))}`;

/** The week question's request; null when the family said no words of any of its meals. */
export function weekRequest(views: MealView[], c: AtomContext, notCooked: NotCooked[] = []): ModelRequest | null {
  const words = Object.fromEntries(uniq(views.map((v) => v.slot)).map((m) => [m, c.wordsOf(m)]).filter(([, w]) => w.length));
  if (!views.length || !Object.keys(words).length) return null;
  return { tier: "fast", task: "plan", purpose: WEEK_PURPOSE, system: WEEK_SYSTEM, schema: WEEK_SCHEMA, maxTokens: 2000,
    user: JSON.stringify({ their_words: words, week: views.map((v, i) => ({ id: String(i), date: v.date, day: v.weekday, meal: v.slot, dishes: sharedOf(v) })),
      ...(notCooked.length ? { not_cooked: notCooked } : {}) }) };
}

/** The meals the week answer names, by their week key (an id it never gave is no answer). */
export function readWeek(views: MealView[], r: ModelResult): Map<string, Atom> {
  const out = new Map<string, Atom>();
  const rows = r.ok && r.json && typeof r.json === "object" && Array.isArray((r.json as { off?: unknown }).off) ? (r.json as { off: unknown[] }).off : [];
  for (const x of rows) {
    const { id, why } = (x ?? {}) as { id?: unknown; why?: unknown };
    const v = views[Number(id)];
    if (typeof id === "string" && v) out.set(weekKey(v), { score: 0, why: typeof why === "string" ? why.slice(0, 200) : "" });
  }
  return out;
}

/** The week question queued on a joint call (sent with it); its answers kept with the scores'. */
export async function askWeek(joint: Joint, views: MealView[], c: AtomContext, cache: AtomCache, notCooked: NotCooked[] = []): Promise<void> {
  const req = weekRequest(views, c, notCooked);
  if (!req) return;
  for (const [k, a] of readWeek(views, await joint.ask(req))) cache.set(k, a);
}

/** An answer's shape and range checked: a number 0 to 10 for an item asked; anything else is no answer. */
export function readAtoms(asked: AtomItem[], r: ModelResult): Map<string, Atom> {
  const out = new Map<string, Atom>();
  if (!r.ok || !r.json || typeof r.json !== "object") return out;
  const rows = Array.isArray((r.json as { items?: unknown }).items) ? (r.json as { items: unknown[] }).items : [];
  for (const x of rows) {
    if (!x || typeof x !== "object") continue;
    const { id, score, why } = x as { id?: unknown; score?: unknown; why?: unknown };
    const i = typeof id === "string" ? Number(id) : NaN;
    if (!Number.isInteger(i) || !asked[i] || typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 10) continue;
    out.set(asked[i].key, { score: Math.round(score * 10) / 10, why: typeof why === "string" ? why.slice(0, 200) : "" });
  }
  return out;
}

export const atomRequest = (kind: AtomKind, batch: AtomItem[]): ModelRequest => ({ tier: "fast", task: "plan", purpose: `meal plan: score ${kind}`, system: atomSystem(kind),
  schema: ATOM_SCHEMA, maxTokens: 2000 * Math.ceil(batch.length / ITEMS_PER_ROOM), user: JSON.stringify({ items: batch.map((x, i) => ({ id: String(i), ...x.input })) }) });

/** The questions split into requests by days: whole days together up to QUESTIONS_PER_CALL a request (a day with more split on
 *  its own). */
export function atomCalls(todo: AtomItem[]): AtomItem[][] {
  const calls: AtomItem[][] = [];
  let now: AtomItem[] = [];
  for (const day of [...new Set(todo.map((x) => x.day))].sort()) {
    const xs = todo.filter((x) => x.day === day);
    if (now.length && now.length + xs.length > QUESTIONS_PER_CALL) { calls.push(now); now = []; }
    for (const x of xs) { if (now.length === QUESTIONS_PER_CALL) { calls.push(now); now = []; } now.push(x); }
  }
  if (now.length) calls.push(now);
  return calls;
}

const STOPS = ["not_declared", "daily_budget", "out_of_credits", "rate_limited", "bad_request"];

/** The questions not answered yet asked: a request of them by days (atomCalls), each kind its own section, ATOM_CONCURRENCY
 *  requests at once; answers kept. `beside`: other questions joined to the first request (sent even with no score to ask). */
export async function askAtoms(items: AtomItem[], cache: AtomCache, ask: (req: ModelRequest) => Promise<ModelResult>, beside?: Joint): Promise<{ calls: number; asked: number; answered: number; stop: ModelResult | null }> {
  const todo = [...new Map(items.filter((x) => !cache.has(x.key)).map((x) => [x.key, x])).values()];
  const calls = atomCalls(todo);
  if (!calls.length) { await beside?.send(); return { calls: 0, asked: 0, answered: 0, stop: null }; }
  let answered = 0, stop: ModelResult | null = null, next = 0;
  const askCall = async (xs: AtomItem[], joint: Joint) => {
    const sections = ATOM_KINDS.map((k) => xs.filter((x) => x.kind === k)).filter((b) => b.length);
    const answers = sections.map((b) => joint.ask(atomRequest(b[0].kind, b)));
    await joint.send();
    for (const [i, r] of (await Promise.all(answers)).entries()) {
      if (!r.ok && STOPS.includes(r.code)) { stop = r; continue; }
      for (const [k, a] of readAtoms(sections[i], r)) { cache.set(k, a); answered++; for (const x of sections[i].filter((y) => y.key === k)) cache.set(x.at, a); }
    }
  };
  const worker = async () => {
    while (next < calls.length && !stop) {
      const i = next++;
      await askCall(calls[i], (i === 0 && beside) || jointAsk(ask, SCORES_PURPOSE));
    }
  };
  await Promise.all(Array.from({ length: Math.min(ATOM_CONCURRENCY, calls.length) }, worker));
  return { calls: Math.min(next, calls.length), asked: todo.length, answered, stop };
}

export const isPersonAtom = (k: AtomKind): boolean => PERSON_KINDS.includes(k);
