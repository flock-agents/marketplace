// The model chooses the meals' dishes (owner, round 17: "as little code-made judgement as possible"; exp.4: "plan the whole set
// of days at once first"). Code prepares, for each meal (breakfast, lunch...), a short list of candidates that all pass the
// family's hard rules (their own dishes of that meal, the dishes their plates name or their words call, a few catalog dishes of
// the kinds their plates hold, and what the fill would have put there), with the context a person would need: the family's
// words for that meal, who eats each day, each person's needs, how often the family said dishes come, the meals planned around
// them and the cook's visit. ONE request holds every meal of every day of the range (a longer range is split by days, never by
// meal, and those requests run at once), so a day and the week read in one view. Code checks the answer (only listed dishes,
// everyone at the table has food, no dish twice on a plate, the week's new dishes): a meal that does not
// check out is asked again once, with why, alone (an extra new dish: only that dish, the meal's other dishes kept); an extra new
// dish still there gives way to the fill's dish of its kind, and a meal still wrong keeps the fill's plate, logged: the last
// resort, never the usual path. The repair asks the same way for one unit (a person's plate, a meal, a day), the rest fixed.
import { catalogDishId, catalogKind, isItemsPart, isKindPart, suggestable, type MealTemplate } from "../kinds";
import { dishKey } from "../dishText";
import { weekdayLong } from "../dates";
import { plannable as notAType } from "../dishType";
import { isDropped, placeOfDish, plannable, ruleBreaks, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import { READ_MAX_TOKENS, STOP_CODES, type ModelRequest, type ModelResult } from "../model";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** A dish the model may choose for a meal. `yours`: the family's own (their library row there, a dish their plates name, or a
 *  catalog dish of a category they named there); else a catalog dish of a kind their plates hold: a new dish. */
export type Candidate = { dish: string; kind: string | null; sub: string | null; yours: boolean; how_often?: string;
  /** The family's meal it is theirs at, when another meal: context for the model, never a limit. */ at?: string };
/** One meal of the request (breakfast, lunch...): the family's words of it, their plates, the candidates, last week's dishes. */
export type MealInfo = { meal: string; words: string[]; plates: string[]; candidates: Candidate[]; last_week: string[] };
/** One meal of one day to choose for. `keep`: dishes that stay (the answer is the whole plate, these in it); `only_for`: one
 *  person's plate only; `fix`: why an earlier choice there was not right. */
export type ChoiceDay = { id: string; date: string; weekday: string; meal: string; people: { name: string; needs: string[] }[]; guests: string[]; why: string[];
  not_for: Record<string, string[]>; cook: string | null; keep?: string[]; only_for?: string; fix?: string[];
  /** A meal planned again by a change: its dishes as they were, and the dishes the change keeps off it. */ was?: string[]; not_again?: string[] };
/** `change`: the family's change a re-plan is for, in words (none: a new plan). */
export type ChoiceInput = { meals: MealInfo[]; days: ChoiceDay[]; planned_around: Record<string, Record<string, string[]>>; new_allowed: number; change?: string };

/** How many catalog dishes of one kind are offered (the family's own dishes are all offered). */
export const CATALOG_PER_KIND = 3;
/** The most days one request holds (owner: one call for the range; a longer one is split by days, asked at once): a range of
 *  up to 4 days is one request, a week two (4 days and 3). */
export const CHOICE_DAYS_PER_CALL = 4;

export const MEAL_CHOICE_SCHEMA = { type: "object", required: ["meals"], properties: { meals: { type: "array", items: { type: "object", required: ["id", "dishes"],
  properties: { id: { type: "string" }, dishes: { type: "array", items: { type: "string" } }, why: { type: "string" } } } } } };
export const MEAL_CHOICE_SYSTEM = [
  "You choose the dishes of a household's meals for several days at once: every meal of every day given, in one answer, so the days read together.",
  "You get: for each meal (breakfast, lunch and so on) the family's own words about it, the plates they said they eat there (with how often), a list of candidate dishes (only these may be chosen at that meal, each with its kind, whether it is the family's own, `at`: the family's other meal it is theirs at, and how often the family said it comes) and last week's dishes there; for each day's meal (its id) the people with their needs, who a dish is not for that day, guests or visitors and why, and the cook's visit; the meals planned around these days, kept as they are; how many new dishes (not the family's own) the whole answer may bring.",
  "For each meal choose one plate the family would recognise as their usual meal there: shaped like one of their plates, no more dishes than their plates hold, dishes as often as their words say and spread over the week (a dish they said comes twice a week comes on two days apart, never two days running; nothing comes most days unless they said so), never one dish at two meals of a day, and varied across the days and from last week.",
  "Everyone at the table must have a full plate: when a dish is not for someone, the plate has something of the same place for them, and each person's needs, in the family's words, are kept with dishes on the list.",
  "Prefer the family's own dishes. The whole answer brings at most new_allowed dishes that are not theirs, each only where it fits their plate.",
  "A meal with `keep`: those dishes stay; choose only the rest (the answer is the whole plate, the kept dishes in it). A meal with `only_for`: choose that person's plate only (dishes of the meal they eat, and their own beside them). A meal with `fix`: an earlier choice there was not right for these reasons; choose so they are right.",
  "With `change` (the family's change the plan is made again for), a meal with `was` had those dishes: keep them where the change does not ask for something else there and they still fit (who eats, `not_for`); never a dish in `not_again`.",
  "Answer {meals:[{id, dishes:[names exactly as listed], why}]} with every id once; why is a few plain words.",
].join("\n");

/** A plate in words ("Roti + Sabzi, usually"). */
export const plateText = (t: MealTemplate): string => {
  const parts = t.parts.map((p) => (isKindPart(p) ? p.dish ?? p.words ?? p.kind : isItemsPart(p) ? p.items.join(" or ") : `as ${(p as { from: string }).from}`));
  return `${parts.join(" + ")}${t.share ? `, ${t.share}` : ""}${t.said ? ` ("${t.said}")` : ""}${t.days?.length ? ` on ${t.days.join(", ")}` : ""}`;
};

export type CandidateOpts = { slot: Slot; library: LibraryDish[]; templates: MealTemplate[]; cuisines: string[]; child: boolean; newAllowed: boolean;
  /** The fill's dishes at this meal over the days (always offered: the fallback is a choice too). */ filled: string[];
  /** How often each dish comes, by dish key, in the family's words or as judged. */ howOften: Map<string, string>;
  /** The dish's place at the meal (its kind), when the code knows it. */ placeOf: (name: string) => { kind: string | null; sub: string | null };
  /** The catalog dishes of the categories the family named (fillWeek ownItems), by dish key: theirs, never new. */ ownItems?: ReadonlySet<string> };

/** The catalog's dishes a kind part's words call ("aloo or bhindi": the kind's dishes of aloo, of bhindi), as the catalog names
 *  them, everyday ones first. */
function calledBy(kind: string, sub: string | null, words: string, cuisines: string[], child: boolean): string[] {
  const kindWords = new Set([kind, sub ?? "", ...(catalogKind(kind)?.aka ?? [])].flatMap((x) => norm(x).split(" ")).filter(Boolean));
  const items = suggestable(kind, { sub, cuisines, child });
  return words.split(/\bor\b|,/).map((x) => norm(x).split(" ").filter((w) => w && !kindWords.has(w))).filter((ws) => ws.length)
    .flatMap((ws) => items.filter((it) => { const name = norm(it.name).split(" "); return ws.every((w) => name.includes(w)); })
      .sort((a, b) => Number(b.tier === "everyday") - Number(a.tier === "everyday")).slice(0, CATALOG_PER_KIND).map((it) => it.name));
}

/** The candidates of a meal: the family's own dishes there and at their other meals, the dishes their plates name or their
 *  words call, the fill's choices, then a few catalog dishes of each kind their plates hold or their dishes are (none of a staple
 *  kind beyond its plain item; none at all when no new dish is allowed and the kind has one). Never a dish type ("Sabzi", a
 *  food the model judged a kind of dish). */
export function candidatesOf(o: CandidateOpts): Candidate[] {
  const out = new Map<string, Candidate>();
  const own = (n: string) => !!o.ownItems?.has(dishKey(n));
  const add = (dish: string, yours: boolean, kind?: string | null, sub?: string | null, at?: string) => {
    const k = dishKey(dish);
    if (!k || out.has(k) || !notAType({ name: dish, catalog_item: null })) return;
    const pl = kind !== undefined ? { kind: kind ?? null, sub: sub ?? null } : o.placeOf(dish);
    out.set(k, { dish, kind: pl.kind, sub: pl.sub, yours: yours || own(dish), ...(o.howOften.get(k) ? { how_often: o.howOften.get(k)! } : {}), ...(at ? { at } : {}) });
  };
  // The family's dishes of this meal first, then theirs of every other meal (owner, exp.5: being off a meal's usual list is
  // the model's judgement and the score's, never a refusal).
  const usable = o.library.filter((x) => plannable(x) && notAType(x) && !isDropped(x) && !x.disliked && !(x.untried && x.suggested));
  for (const r of [...usable.filter((x) => same(x.slot, o.slot.name)), ...usable.filter((x) => !same(x.slot, o.slot.name))])
    add(r.name, r.origin !== "planner_suggested" && !r.suggested, r.kind ?? null, r.sub ?? null, same(r.slot, o.slot.name) ? undefined : r.slot);
  for (const t of o.templates) for (const p of t.parts) {
    if (isKindPart(p) && p.dish) add(p.dish, true, p.kind, p.sub ?? null);
    if (isKindPart(p) && !p.dish && p.words) for (const n of calledBy(p.kind, p.sub ?? null, p.words, o.cuisines, o.child)) add(n, true, p.kind, null);
    if (isItemsPart(p)) for (const it of p.items) add(it, true);
  }
  for (const n of o.filled) add(n, o.library.some((r) => r.key === dishKey(n) && r.origin !== "planner_suggested" && !r.suggested));
  const kinds = uniq([...o.templates.flatMap((t) => t.parts.filter(isKindPart).map((p) => `${p.kind}|${p.sub ?? ""}`)),
    ...usable.flatMap((r) => (r.kind ? [`${r.kind}|`] : []))]);
  for (const ks of kinds) {
    const [kind, sub] = ks.split("|"), ck = catalogKind(kind);
    if (!ck) continue;
    // Of this meal's own candidates (a dish of theirs from another meal stands in for none here).
    const hasKind = [...out.values()].some((c) => !c.at && same(c.kind ?? "", ck.name));
    if (ck.staple) { const bare = ck.items.find((x) => x.name === ck.bare) ?? ck.items.find((x) => x.tier === "everyday") ?? ck.items[0]; if (bare && !hasKind) add(bare.name, true, ck.name, bare.sub ?? null); continue; }
    if (!o.newAllowed && hasKind) continue;
    const items = suggestable(ck.name, { sub: sub || null, cuisines: o.cuisines, child: o.child }).filter((it) => !out.has(dishKey(it.name)));
    for (const it of items.slice(0, CATALOG_PER_KIND)) add(it.name, false, ck.name, it.sub ?? null);
  }
  return [...out.values()];
}

/** The family's words about a meal: its plates' own words and the rules said of it (or of every meal). */
export function mealWords(slot: Slot, rules: Rule[]): string[] {
  const ofMeal = rules.filter((r) => !r.slots?.length || r.slots.some((s) => same(s, slot.name)));
  return uniq([...(slot.templates ?? []).flatMap((t) => [t.said ?? "", ...t.parts.flatMap((p) => (isKindPart(p) && p.words ? [p.words] : []))]),
    ...ofMeal.map((r) => r.quote)].map((x) => x.trim()).filter(Boolean));
}

/** A day's meal's id in the request (its date and meal). */
export const idOf = (d: Pick<PlanDay, "date" | "slot">): string => `${d.date}|${d.slot}`;

/** One day's meal as the request shows it: who a candidate is not for that day (from the hard rules). */
export function choiceDay(w: Week, d: PlanDay, candidates: Candidate[], o: { needsOf: (p: string) => string[]; cookAt: (d: PlanDay) => string | null; wasOf?: (d: PlanDay) => string[] | null }): ChoiceDay {
  const notFor: Record<string, string[]> = {};
  for (const c of candidates) {
    const off = d.people.filter((p) => ruleBreaks(w, { ...d, people: [p] }, c.dish).length > 0);
    if (off.length) notFor[c.dish] = off;
  }
  return { id: idOf(d), date: d.date, weekday: weekdayLong(d.date), meal: d.slot, people: d.people.map((p) => ({ name: p, needs: o.needsOf(p) })),
    guests: d.guests.map((g) => `${g.count} guest${g.count === 1 ? "" : "s"}${g.as?.length ? ` (${g.as.join(", ")})` : ""}${g.rules?.length ? `: ${g.rules.join("; ")}` : ""}`),
    why: d.why, not_for: notFor, cook: o.cookAt(d), ...(o.wasOf?.(d)?.length ? { was: o.wasOf(d)! } : {}), ...(d.not?.length ? { not_again: d.not } : {}) };
}

const candidatesAt = (input: ChoiceInput, day: ChoiceDay): Candidate[] => input.meals.find((m) => same(m.meal, day.meal))?.candidates ?? [];

/** Why an answer for a meal is not taken (empty: it is good). */
export function choiceProblems(w: Week, cands: Candidate[], m: ChoiceDay, dishes: string[]): string[] {
  const out: string[] = [];
  if (!dishes.length) return ["no dishes"];
  const by = new Map(cands.map((c) => [dishKey(c.dish), c]));
  const kept = (n: string) => (m.keep ?? []).some((k) => dishKey(k) === dishKey(n));
  for (const n of dishes) if (!by.has(dishKey(n)) && !kept(n)) out.push(`${n} is not on the list`);
  for (const n of dishes) if ((m.not_again ?? []).some((x) => dishKey(x) === dishKey(n))) out.push(`${n} was asked to change there`);
  for (const k of m.keep ?? []) if (!dishes.some((n) => dishKey(n) === dishKey(k))) out.push(`${k} must stay`);
  const offOf = (n: string) => m.not_for[by.get(dishKey(n))?.dish ?? n] ?? [];
  const eaters = m.only_for ? m.people.filter((p) => same(p.name, m.only_for!)) : m.people;
  for (const n of dishes) { const off = offOf(n); if (off.length && eaters.every((p) => off.some((x) => same(x, p.name)))) out.push(`${n} is for no one at the table`); }
  for (const p of eaters) if (!dishes.some((n) => !offOf(n).some((x) => same(x, p.name)))) out.push(`${p.name} has nothing`);
  const kindOf = (n: string) => by.get(dishKey(n))?.kind ?? placeOfDish(w, m.meal, n).kind ?? null;
  for (let i = 0; i < dishes.length; i++) for (let j = i + 1; j < dishes.length; j++) {
    const a = dishes[i], b = dishes[j], ka = kindOf(a), kb = kindOf(b);
    if (catalogDishId(a, { kind: ka }) === catalogDishId(b, { kind: kb }) || (!!ka && ka === kb && !!catalogKind(ka)?.staple)) out.push(`${a} and ${b} are one dish twice`);
  }
  return out;
}

/** Does an answer hold any meal at all (an answer with none is no answer: never asked again here, as a failed call). */
export const answeredAny = (r: ModelResult): boolean => r.ok && isObj(r.json) && Array.isArray(r.json.meals) && r.json.meals.some(isObj);

/** The model's answer read: each meal's dishes as listed (names as the list spells them), or why it is not taken. */
export function readChoice(w: Week, input: ChoiceInput, r: ModelResult): { chosen: Map<string, string[]>; refused: Map<string, string[]> } {
  const chosen = new Map<string, string[]>(), refused = new Map<string, string[]>();
  const rows = r.ok && isObj(r.json) && Array.isArray(r.json.meals) ? r.json.meals.filter(isObj) : [];
  for (const m of input.days) {
    const cands = candidatesAt(input, m);
    const names = new Map([...(m.keep ?? []), ...cands.map((c) => c.dish)].map((n) => [dishKey(n), n]));
    const row = rows.find((x) => x.id === m.id);
    if (!row) { refused.set(m.id, [r.ok ? "not answered" : `no answer (${r.code})`]); continue; }
    const dishes = uniq((Array.isArray(row.dishes) ? row.dishes : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => names.get(dishKey(x)) ?? x.trim()));
    const problems = choiceProblems(w, cands, m, dishes);
    if (problems.length) refused.set(m.id, problems); else chosen.set(m.id, dishes);
  }
  return { chosen, refused };
}

/** One request. Room to think: a reasoning tier that spends its whole reply budget thinking answers nothing (exp.3: Flock
 *  tried again at 8096 tokens and still had no answer, the "unavailable" fallbacks). */
export const choiceRequest = (input: ChoiceInput): ModelRequest => ({ tier: "balanced", task: "plan", purpose: "meal plan: choose dishes", system: MEAL_CHOICE_SYSTEM,
  schema: MEAL_CHOICE_SCHEMA, maxTokens: READ_MAX_TOKENS, user: JSON.stringify(input) });

const stopOf = (r: ModelResult): ModelResult | null => (!r.ok && (STOP_CODES as readonly string[]).includes(r.code) ? r : null);

/** One meal of the range to choose for: its slot, its days (each with the fill's dishes for everyone, the fallback). */
export type MealToChoose = { slot: Slot; days: PlanDay[]; templates: MealTemplate[]; filled: Map<string, string[]> };
export type ChooseDeps = { w: Week; meals: MealToChoose[]; rules: Rule[]; library: LibraryDish[]; cuisines: string[]; ownItems?: ReadonlySet<string>;
  childAt: (d: PlanDay) => boolean; howOften: Map<string, string>; placeOf: (slot: string, name: string) => { kind: string | null; sub: string | null };
  needsOf: (person: string) => string[]; cookAt: (d: PlanDay) => string | null;
  /** A re-plan's change in words, and each meal's dishes as they were (none: a new plan). */ change?: string; wasOf?: (d: PlanDay) => string[] | null;
  /** The planned meals around the ones asked (kept ones, and the fill's for days another request holds), by date then meal. */
  around: () => Record<string, Record<string, string[]>>;
  lastWeek: (slot: string) => string[];
  /** The new dishes the week may bring, and those it has already outside these meals (by dish key). */ newBudget: number; usedNew?: ReadonlySet<string>;
  ask: (req: ModelRequest) => Promise<ModelResult>;
  /** Each meal's outcome: chosen (the model's dishes, in place of the fill's) or the fill's kept, with why. */
  placed: (d: PlanDay, chosen: string[] | null, why: string[], c: Candidate[]) => void };

type Prepared = { infos: Map<string, MealInfo>; days: Map<string, { d: PlanDay; day: ChoiceDay; m: MealToChoose }> };
/** Each meal's request pieces: its info (candidates over all its days) and each day's meal. */
function prepare(o: ChooseDeps): Prepared {
  const infos: Prepared["infos"] = new Map(), days: Prepared["days"] = new Map();
  for (const m of o.meals) {
    const filledAll = uniq([...m.filled.values()].flat());
    let candidates = candidatesOf({ slot: m.slot, library: o.library, templates: m.templates, cuisines: o.cuisines, child: m.days.some(o.childAt), newAllowed: o.newBudget > (o.usedNew?.size ?? 0),
      filled: filledAll, howOften: o.howOften, placeOf: (n) => o.placeOf(m.slot.name, n), ownItems: o.ownItems });
    const ds = m.days.map((d) => ({ d, day: choiceDay(o.w, d, candidates, o) }));
    // A candidate no one at a meal may have is not offered there; one no one may have on any day is not offered at all.
    candidates = candidates.filter((c) => ds.some(({ day }) => (day.not_for[c.dish]?.length ?? 0) < day.people.length));
    infos.set(m.slot.name.toLowerCase(), { meal: m.slot.name, words: mealWords(m.slot, o.rules), plates: m.templates.map(plateText), candidates, last_week: o.lastWeek(m.slot.name) });
    for (const x of ds) days.set(x.day.id, { ...x, m });
  }
  return { infos, days };
}

/** A request for some days' meals: the meals' infos they need, the planned meals around them (the rest of the range included),
 *  and the new dishes they may bring (`only`: the candidates offered, when no new dish is). */
function inputFor(infos: Prepared["infos"], days: ChoiceDay[], around: Record<string, Record<string, string[]>>, newAllowed: number, only?: (c: Candidate) => boolean, change?: string): ChoiceInput {
  const meals = uniq(days.map((d) => d.meal.toLowerCase())).flatMap((k) => (infos.get(k) ? [infos.get(k)!] : []))
    .map((i) => (only ? { ...i, candidates: i.candidates.filter(only) } : i));
  const asked = new Set(days.map((d) => `${d.date}|${d.meal.toLowerCase()}`));
  const rest: Record<string, Record<string, string[]>> = {};
  for (const [date, byMeal] of Object.entries(around)) for (const [meal, dishes] of Object.entries(byMeal)) if (!asked.has(`${date}|${meal.toLowerCase()}`)) (rest[date] ??= {})[meal] = dishes;
  return { meals, days, planned_around: rest, new_allowed: Math.max(0, newAllowed), ...(change ? { change } : {}) };
}

/** The meals split for the requests: by date, `per` dates each, never a meal apart from its day. */
export function splitByDays<T extends { date: string }>(xs: T[], per = CHOICE_DAYS_PER_CALL): T[][] {
  const dates = uniq(xs.map((x) => x.date)).sort();
  const out: T[][] = [];
  for (let i = 0; i < dates.length; i += per) { const ds = new Set(dates.slice(i, i + per)); out.push(xs.filter((x) => ds.has(x.date))); }
  return out;
}

/** The new dishes of a meal's answer (not the family's own), by key. */
const newIn = (cands: Candidate[], dishes: string[]) => dishes.filter((n) => cands.some((c) => dishKey(c.dish) === dishKey(n) && !c.yours)).map(dishKey);

/** The week's new dishes kept within the family's setting over the whole answer (date order): each new dish past it is its
 *  meal's to fix alone (the meal's other dishes kept). Answers the extras by meal id; `used` gets the new dishes kept. */
function budgetExcess(p: Prepared, chosen: ReadonlyMap<string, string[]>, budget: number, used: Set<string>): Map<string, string[]> {
  const extra = new Map<string, string[]>();
  for (const id of [...chosen.keys()].sort()) {
    const day = p.days.get(id)?.day, dishes = chosen.get(id)!;
    if (!day) continue;
    for (const k of newIn(p.infos.get(day.meal.toLowerCase())?.candidates ?? [], dishes)) {
      if (used.has(k)) continue;
      if (used.size < budget) { used.add(k); continue; }
      extra.set(id, [...(extra.get(id) ?? []), dishes.find((n) => dishKey(n) === k)!]);
    }
  }
  return extra;
}

/** An extra new dish given way to the fill's dish of its kind that day (the last resort: the family's other dishes stay). */
function withoutExtra(p: Prepared, o: ChooseDeps, id: string, dishes: string[], extra: string[]): string[] {
  const { d, m } = p.days.get(id)!, fill = m.filled.get(d.date) ?? [];
  const kindOf = (n: string) => o.placeOf(m.slot.name, n).kind;
  return uniq(dishes.flatMap((n) => {
    if (!extra.includes(n)) return [n];
    const alt = fill.find((f) => !dishes.some((x) => dishKey(x) === dishKey(f)) && !!kindOf(f) && same(kindOf(f) ?? "", kindOf(n) ?? ""));
    return alt ? [alt] : [];
  }));
}

/** The range's meals chosen by the model: one request (or one per CHOICE_DAYS_PER_CALL days, at once), each meal checked; the
 *  meals not right asked again once, together, each with why (an extra new dish: only it, the rest of its meal kept); an extra
 *  new dish still there gives way to the fill's dish of its kind; a meal still not right keeps the fill's plate (placed with
 *  null). Returns the calls made, a stop if any, and how many meals kept the fill's plate. */
export async function chooseRange(o: ChooseDeps): Promise<{ calls: number; stop: ModelResult | null; fallbacks: number; split: number }> {
  const p = prepare(o);
  if (!p.days.size) return { calls: 0, stop: null, fallbacks: 0, split: 0 };
  const all = [...p.days.values()].map((x) => x.day).sort((a, b) => a.date.localeCompare(b.date));
  const parts = splitByDays(all);
  const around = o.around(), budget = o.newBudget, usedBefore = new Set(o.usedNew ?? []);
  // Each request its share of the week's new dishes (by its days), the first the rest of it.
  const left = Math.max(0, budget - usedBefore.size), dates = uniq(all.map((d) => d.date)).length;
  const shares = parts.map((x) => Math.floor((left * uniq(x.map((d) => d.date)).length) / dates));
  shares[0] += left - shares.reduce((a, b) => a + b, 0);
  const inputs = parts.map((x, i) => inputFor(p.infos, x, around, shares[i], undefined, o.change));
  let calls = inputs.length;
  const answers = await Promise.all(inputs.map((x) => o.ask(choiceRequest(x))));
  const chosen = new Map<string, string[]>(), refused = new Map<string, string[]>();
  for (const [i, input] of inputs.entries()) { const r = readChoice(o.w, input, answers[i]); for (const [k, v] of r.chosen) chosen.set(k, v); for (const [k, v] of r.refused) refused.set(k, v); }
  let stop = answers.map(stopOf).find((x) => !!x) ?? null;
  const review = () => { const used = new Set(usedBefore); return { used, extra: budgetExcess(p, chosen, budget, used) }; };
  let { used, extra } = review();
  // Asked again once: every meal not right, with its own why, the others fixed around it.
  // (A request with no answer at all was tried again already, by the caller's model call: not asked once more here.)
  const silent = new Set(inputs.flatMap((x, i) => (answeredAny(answers[i]) ? [] : x.days.map((d) => d.id))));
  const again = stop ? [] : uniq([...refused.keys(), ...extra.keys()]).filter((id) => p.days.has(id) && !silent.has(id));
  if (again.length) {
    const was = new Map(again.map((id) => [id, chosen.get(id)]));
    const fixDays: ChoiceDay[] = again.map((id) => {
      const day = p.days.get(id)!.day, ex = extra.get(id) ?? [], had = was.get(id);
      const fix = [...(refused.get(id) ?? []), ...ex.map((n) => `${n} is a new dish past the ${budget} new dishes the week may bring: one of the family's own in its place`)];
      return { ...day, fix, ...(ex.length && had ? { keep: had.filter((n) => !ex.includes(n)) } : {}) };
    });
    for (const id of again) chosen.delete(id);
    const aroundNow: Record<string, Record<string, string[]>> = JSON.parse(JSON.stringify(around));
    for (const [id, dishes] of chosen) { const { date, meal } = p.days.get(id)!.day; (aroundNow[date] ??= {})[meal] = dishes; }
    const allowNew = Math.max(0, budget - review().used.size);
    const input = inputFor(p.infos, fixDays, aroundNow, allowNew, allowNew > 0 ? undefined : (c) => c.yours || used.has(dishKey(c.dish)), o.change);
    calls++;
    const r = await o.ask(choiceRequest(input));
    stop = stopOf(r);
    const second = readChoice(o.w, input, r);
    for (const id of again) {
      if (second.chosen.has(id)) { chosen.set(id, second.chosen.get(id)!); refused.delete(id); continue; }
      refused.set(id, second.refused.get(id) ?? ["not answered"]);
      // A meal whose first plate checked out but for an extra new dish keeps it: the extra gives way below.
      if (was.get(id)) chosen.set(id, was.get(id)!);
    }
    ({ used, extra } = review());
  }
  // The last resort, with no call more: an extra new dish gives way to the fill's dish of its kind (the family's dishes kept).
  for (const [id, ex] of extra) { const kept = withoutExtra(p, o, id, chosen.get(id) ?? [], ex); if (kept.length) chosen.set(id, kept); else chosen.delete(id); }
  let fallbacks = 0;
  for (const { d, day, m } of p.days.values()) {
    const c = chosen.get(day.id) ?? null;
    if (!c) fallbacks++;
    o.placed(d, c, c ? [] : refused.get(day.id) ?? ["not right"], p.infos.get(m.slot.name.toLowerCase())!.candidates);
  }
  return { calls, stop, fallbacks, split: inputs.length };
}

/** One unit of the plan chosen again (the repair): a person's plate, a meal or a day's meals, each with why it is not right and
 *  what stays, the rest of the plan fixed around it. One request; the answer checked like the range's. `chosen` null: no answer
 *  that checks out (`answered` false: no answer at all; `stop`: the model stopped). `candidates`: each meal's, by meal name. */
export async function chooseUnit(o: ChooseDeps, unit: { id: string; fix: string[]; keep?: string[]; only_for?: string }[]):
  Promise<{ chosen: Map<string, string[]> | null; why: string[]; stop: ModelResult | null; answered: boolean; candidates: Map<string, Candidate[]> }> {
  const p = prepare(o);
  const candidates = new Map([...p.infos].map(([k, v]) => [k, v.candidates]));
  const asked = unit.filter((u) => p.days.has(u.id)).map((u) => ({ ...p.days.get(u.id)!.day, fix: u.fix, ...(u.keep?.length ? { keep: u.keep } : {}), ...(u.only_for ? { only_for: u.only_for } : {}) }));
  if (!asked.length) return { chosen: null, why: ["nothing to ask"], stop: null, answered: false, candidates };
  const used = new Set(o.usedNew ?? []);
  const allowNew = Math.max(0, o.newBudget - used.size);
  const input = inputFor(p.infos, asked, o.around(), allowNew, allowNew > 0 ? undefined : (c) => c.yours || used.has(dishKey(c.dish)), o.change);
  const r = await o.ask(choiceRequest(input));
  if (!answeredAny(r)) return { chosen: null, why: [r.ok ? "no meal answered" : `no answer (${r.code})`], stop: stopOf(r), answered: false, candidates };
  const { chosen, refused } = readChoice(o.w, input, r);
  if (refused.size) return { chosen: null, why: [...refused].map(([id, xs]) => `${id}: ${xs.join("; ")}`), stop: null, answered: true, candidates };
  const extra = budgetExcess(p, chosen, o.newBudget, used);
  if (extra.size) return { chosen: null, why: [...extra].map(([id, xs]) => `${id}: ${xs.join(", ")} new past the week's`), stop: null, answered: true, candidates };
  return { chosen, why: [], stop: null, answered: true, candidates };
}
