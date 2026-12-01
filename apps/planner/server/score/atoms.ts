// Atomic scores judged by the model (owner, round 17: "the model scores at as atomic a level as possible; the combination for
// the final score and the decisions is code"). Each question is narrow (one person's needs against one plate; one plate against
// the week's earlier meals; one plate against the family's words of how often), asked several at a time (up to ATOMS_PER_CALL of
// one kind a request, the fast tier), and kept by its exact inputs: the same question is never asked twice in a process. Code
// checks each answer's shape and range and hands the factor it answers to the meal score (mealScore.ts), which combines the
// factors with the household's weights; a question with no answer is measured by the old formula (logged as a fallback).
import type { FactorId } from "./factors";
import type { MealView, Measure } from "./types";
import type { ModelRequest, ModelResult } from "../model";

/** The kinds of question, each one prompt. */
export const ATOM_KINDS = ["needs", "liked", "full_plate", "repeat", "ingredient", "usual", "work"] as const;
export type AtomKind = (typeof ATOM_KINDS)[number];
/** The factors an answer stands for: a person's (needs, liked, full_plate) or the meal's. */
export const ATOM_FACTORS: Record<AtomKind, FactorId[]> = {
  needs: ["goals", "shoulds"], liked: ["likes", "dislikes"], full_plate: ["plate_full"],
  repeat: ["dish_repeat", "meal_repeat", "category_repeat"], ingredient: ["ingredient_repeat"], usual: ["frequency_fit", "regulars"], work: ["prep_fit", "dishes_to_make"],
};
const PERSON_KINDS: AtomKind[] = ["needs", "liked", "full_plate"];
/** How many questions of one kind go in one request. */
export const ATOMS_PER_CALL = 15;
/** Requests in flight at once: Flock's gateway takes 6 streams at once for the whole install, and the plan reads how dishes
 *  are made and their ingredients beside the scores (exp.3: "too_many_streams" waits at 8). */
export const ATOM_CONCURRENCY = 4;

/** A question: its kind, its key (the kind and the exact inputs), and `at`: the meal, person and plate it is about, under which
 *  the latest answer is also kept (the saved plan re-scored reads the answer its plan was made with, whatever views beside it). */
export type AtomItem = { kind: AtomKind; key: string; at: string; input: Record<string, unknown> };
export type Atom = { score: number; why: string };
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
};
export const ATOM_SCHEMA = { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["id", "score"],
  properties: { id: { type: "string" }, score: { type: "number" }, why: { type: "string" } } } } } };
export const atomSystem = (kind: AtomKind): string => [
  "You score one narrow question about a household's planned meals, for each item given.",
  QUESTION[kind],
  "Judge each item only from what it gives (the family's own words where given); never assume more about the family.",
  "Answer {items:[{id, score: 0 to 10, why: a few plain words}]} with every id once.",
].join("\n");

const plateOf = (dishes: { name: string; kind: string | null }[]) => dishes.map((d) => (d.kind ? `${d.name} (${d.kind.toLowerCase()})` : d.name));
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const keyOf = (kind: AtomKind, input: Record<string, unknown>) => `${kind}:${JSON.stringify(input)}`;
const item = (kind: AtomKind, input: Record<string, unknown>, at: string): AtomItem => ({ kind, key: keyOf(kind, input), at: `@${kind}:${at}:${JSON.stringify(input.plate ?? null)}`, input });

/** What the meal's questions need beside the views: the family's words of each meal, and of how often their dishes come. */
export type AtomContext = { wordsOf: (slot: string) => string[]; howOften: (dish: string) => string | null; plates: (slot: string) => string[];
  /** The plates of the household's other meals, by meal: the context a full plate is judged in. */ otherPlates?: (slot: string) => Record<string, string[]>;
  /** Who cooks the meal and when, with the other meals of that visit, in words; null when nobody's time is known. */ visitOf: (v: MealView) => string | null };

/** One meal's questions, from its view and the week's other views (the repeat questions read the week before it). */
export function atomItems(v: MealView, week: MealView[], c: AtomContext): { item: AtomItem; who: string | null }[] {
  const out: { item: AtomItem; who: string | null }[] = [];
  const meal = v.slot, here = `${v.date}|${v.slot.toLowerCase()}`;
  for (const e of v.eaters) {
    const plate = plateOf(e.plate);
    const needs = [...e.goals.map((g) => g.replace(/_/g, " ")), ...e.shoulds.map((s) => s.quote)];
    if (needs.length) out.push({ item: item("needs", { meal, needs, plate }, `${here}|${e.name}`), who: e.name });
    if (e.likes.length || e.dislikes.length) out.push({ item: item("liked", { meal, likes: e.likes, dislikes: e.dislikes, plate }, `${here}|${e.name}`), who: e.name });
    const others = c.otherPlates?.(meal) ?? {};
    out.push({ item: item("full_plate", { meal, their_plates: c.plates(meal), ...(Object.keys(others).length ? { their_other_meals: others } : {}), plate }, `${here}|${e.name}`), who: e.name });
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
  const visit = c.visitOf(v);
  if (visit) out.push({ item: item("work", { meal, plate: plateOf(v.dishes), cook: visit, minutes: v.window.minutes, cooking_minutes: v.window.groupPrep }, here), who: null });
  return out;
}

/** The judged measures of a meal from the kept answers: the meal's factors, and each eater's. */
export function judgedOf(v: MealView, week: MealView[], c: AtomContext, cache: AtomCache): NonNullable<MealView["judged"]> {
  const meal: Partial<Record<FactorId, Measure>> = {}, person: Record<string, Partial<Record<FactorId, Measure>>> = {};
  let missed = 0;
  for (const { item: it, who } of atomItems(v, week, c)) {
    // The latest answer for this meal, person and plate: the loop, the plan saved and its re-score read the same one.
    const a = cache.get(it.at) ?? cache.get(it.key);
    if (!a) { missed++; continue; }
    const m: Measure = { value: a.score, reason: `judged: ${a.why}` };
    for (const f of ATOM_FACTORS[it.kind]) { if (who) (person[who] ??= {})[f] = m; else meal[f] = m; }
  }
  return { meal, person, missed };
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
  schema: ATOM_SCHEMA, maxTokens: 2000, user: JSON.stringify({ items: batch.map((x, i) => ({ id: String(i), ...x.input })) }) });

/** The questions not answered yet asked, ATOMS_PER_CALL of one kind a request, ATOM_CONCURRENCY at once; answers kept. */
export async function askAtoms(items: AtomItem[], cache: AtomCache, ask: (req: ModelRequest) => Promise<ModelResult>): Promise<{ calls: number; asked: number; answered: number; stop: ModelResult | null }> {
  const todo = [...new Map(items.filter((x) => !cache.has(x.key)).map((x) => [x.key, x])).values()];
  const batches = ATOM_KINDS.flatMap((k) => { const xs = todo.filter((x) => x.kind === k); return Array.from({ length: Math.ceil(xs.length / ATOMS_PER_CALL) }, (_, j) => xs.slice(j * ATOMS_PER_CALL, (j + 1) * ATOMS_PER_CALL)); });
  let answered = 0, stop: ModelResult | null = null, next = 0;
  const worker = async () => {
    while (next < batches.length && !stop) {
      const b = batches[next++];
      const r = await ask(atomRequest(b[0].kind, b));
      if (!r.ok && ["not_declared", "daily_budget", "out_of_credits", "rate_limited", "bad_request"].includes(r.code)) { stop = r; return; }
      for (const [k, a] of readAtoms(b, r)) { cache.set(k, a); answered++; for (const x of b.filter((y) => y.key === k)) cache.set(x.at, a); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(ATOM_CONCURRENCY, batches.length) }, worker));
  return { calls: Math.min(next, batches.length), asked: todo.length, answered, stop };
}

export const isPersonAtom = (k: AtomKind): boolean => PERSON_KINDS.includes(k);
