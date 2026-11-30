// The model chooses each meal's dishes (owner, round 17: "as little code-made judgement as possible"). Code prepares, for each
// meal, a short list of candidates that all pass the family's hard rules (their own dishes of that meal, the dishes their plates
// name, a few catalog dishes of the kinds their plates hold, and what the fill would have put there), with the context a person
// would need: the family's words for that meal, who eats, each person's needs, how often the family said dishes come, the week
// so far and the cook's visit. The model chooses; code checks the answer (only listed dishes, everyone at the table has food,
// no dish twice on a plate, the week's new dishes within the family's setting) and places it. A meal whose answer does not check
// out keeps the fill's plate, logged. One request per meal of the week (a meal's days together), meals in planning order so a
// later meal sees the day's earlier ones.
import { catalogDishId, catalogKind, isItemsPart, isKindPart, suggestable, type MealTemplate } from "../kinds";
import { dishKey } from "../dishText";
import { weekdayLong } from "../dates";
import { isDropped, placeOfDish, plannable, ruleBreaks, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import type { ModelRequest, ModelResult } from "../model";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A dish the model may choose for a meal. `yours`: the family's own (their library row there, or a dish their plates name);
 *  else a catalog dish of a kind their plates hold. */
export type Candidate = { dish: string; kind: string | null; sub: string | null; yours: boolean; how_often?: string };
/** One meal to choose for, as the request shows it. */
export type ChoiceMeal = { id: string; date: string; weekday: string; people: { name: string; needs: string[] }[]; guests: string[]; why: string[];
  not_for: Record<string, string[]>; cook: string | null };
export type ChoiceInput = { meal: string; words: string[]; plates: string[]; candidates: Candidate[]; meals: ChoiceMeal[];
  week_so_far: Record<string, Record<string, string[]>>; last_week: string[]; new_allowed: number };
export type Chosen = { id: string; dishes: string[]; why: string };

/** How many catalog dishes of one kind are offered (the family's own dishes are all offered). */
export const CATALOG_PER_KIND = 3;

export const MEAL_CHOICE_SCHEMA = { type: "object", required: ["meals"], properties: { meals: { type: "array", items: { type: "object", required: ["id", "dishes"],
  properties: { id: { type: "string" }, dishes: { type: "array", items: { type: "string" } }, why: { type: "string" } } } } } };
export const MEAL_CHOICE_SYSTEM = [
  "You choose the dishes of a household's meals for a week, one meal of the day at a time (all of its days together).",
  "You get: the meal; the family's own words about it; the plates they said they eat there (with how often); a short list of candidate dishes (only these may be chosen, each with its kind, whether it is the family's own, and how often the family said it comes); each day's people with their needs, who a dish is not for that day, guests or visitors and why; the cook's visit; the dishes already planned that week at the other meals; last week's dishes at this meal; how many new dishes the week may still bring.",
  "For each day choose one plate the family would recognise as their usual meal there: shaped like one of their plates, no more dishes than their plates hold, dishes as often as their words say (a dish they said comes a few times a week comes that often; nothing comes most days unless they said so), and varied across the week and from last week.",
  "Everyone at the table must have a full plate: when a dish is not for someone, the plate has something of the same place for them, and each person's needs, in the family's words, are kept with dishes on the list.",
  "Prefer the family's own dishes; a dish that is not theirs only where it fits their plate and the week's new dishes allow it.",
  "Answer {meals:[{id, dishes:[names exactly as listed], why}]} with every meal id once; why is a few plain words.",
].join("\n");

/** A plate in words ("Roti + Sabzi, usually"). */
export const plateText = (t: MealTemplate): string => {
  const parts = t.parts.map((p) => (isKindPart(p) ? p.dish ?? p.words ?? p.kind : isItemsPart(p) ? p.items.join(" or ") : `as ${(p as { from: string }).from}`));
  return `${parts.join(" + ")}${t.share ? `, ${t.share}` : ""}${t.said ? ` ("${t.said}")` : ""}${t.days?.length ? ` on ${t.days.join(", ")}` : ""}`;
};

export type CandidateOpts = { slot: Slot; library: LibraryDish[]; templates: MealTemplate[]; cuisines: string[]; child: boolean; newAllowed: boolean;
  /** The fill's dishes at this meal over the week (always offered: the fallback is a choice too). */ filled: string[];
  /** How often each dish comes, by dish key, in the family's words or as judged. */ howOften: Map<string, string>;
  /** The dish's place at the meal (its kind), when the code knows it. */ placeOf: (name: string) => { kind: string | null; sub: string | null } };

/** The candidates of a meal: the family's own dishes there, the dishes their plates name, the fill's choices, then a few catalog
 *  dishes of each kind their plates hold (none of a staple kind beyond its plain item; none at all when no new dish is allowed). */
export function candidatesOf(o: CandidateOpts): Candidate[] {
  const out = new Map<string, Candidate>();
  const add = (dish: string, yours: boolean, kind?: string | null, sub?: string | null) => {
    const k = dishKey(dish);
    if (!k || out.has(k)) return;
    const pl = kind !== undefined ? { kind: kind ?? null, sub: sub ?? null } : o.placeOf(dish);
    out.set(k, { dish, kind: pl.kind, sub: pl.sub, yours, ...(o.howOften.get(k) ? { how_often: o.howOften.get(k)! } : {}) });
  };
  for (const r of o.library.filter((x) => same(x.slot, o.slot.name) && plannable(x) && !isDropped(x) && !x.disliked && !(x.untried && x.suggested)))
    add(r.name, r.origin !== "planner_suggested" && !r.suggested, r.kind ?? null, r.sub ?? null);
  for (const t of o.templates) for (const p of t.parts) {
    if (isKindPart(p) && p.dish) add(p.dish, true, p.kind, p.sub ?? null);
    if (isItemsPart(p)) for (const it of p.items) add(it, true);
  }
  for (const n of o.filled) add(n, o.library.some((r) => r.key === dishKey(n) && r.origin !== "planner_suggested" && !r.suggested));
  const kinds = uniq(o.templates.flatMap((t) => t.parts.filter(isKindPart).map((p) => `${p.kind}|${p.sub ?? ""}`)));
  for (const ks of kinds) {
    const [kind, sub] = ks.split("|"), ck = catalogKind(kind);
    if (!ck) continue;
    if (ck.staple) { const bare = ck.items.find((x) => x.name === ck.bare) ?? ck.items.find((x) => x.tier === "everyday") ?? ck.items[0]; if (bare && ![...out.values()].some((c) => same(c.kind ?? "", ck.name))) add(bare.name, true, ck.name, bare.sub ?? null); continue; }
    if (!o.newAllowed && [...out.values()].some((c) => same(c.kind ?? "", ck.name))) continue;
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

export type MealChoiceDeps = { w: Week; slot: Slot; days: PlanDay[]; candidates: Candidate[]; rules: Rule[]; words: string[];
  needsOf: (person: string) => string[]; cookAt: (d: PlanDay) => string | null; weekSoFar: Record<string, Record<string, string[]>>; lastWeek: string[]; newAllowed: number };

/** The request for one meal's days: each day's not-for from the hard rules (a candidate no one at the table may have is not offered). */
export function choiceInput(o: MealChoiceDeps): ChoiceInput {
  const meals = o.days.map((d): ChoiceMeal => {
    const notFor: Record<string, string[]> = {};
    for (const c of o.candidates) {
      const off = d.people.filter((p) => ruleBreaks(o.w, { ...d, people: [p] }, c.dish).length > 0);
      if (off.length) notFor[c.dish] = off;
    }
    return { id: `${d.date}|${d.slot}`, date: d.date, weekday: weekdayLong(d.date), people: d.people.map((p) => ({ name: p, needs: o.needsOf(p) })),
      guests: d.guests.map((g) => `${g.count} guest${g.count === 1 ? "" : "s"}${g.as?.length ? ` (${g.as.join(", ")})` : ""}${g.rules?.length ? `: ${g.rules.join("; ")}` : ""}`), why: d.why, not_for: notFor, cook: o.cookAt(d) };
  });
  return { meal: o.slot.name, words: o.words, plates: (o.slot.templates ?? []).map(plateText), candidates: o.candidates, meals, week_so_far: o.weekSoFar,
    last_week: o.lastWeek, new_allowed: o.newAllowed };
}

/** Why an answer for a meal is not taken (empty: it is good). */
export function choiceProblems(w: Week, input: ChoiceInput, m: ChoiceMeal, dishes: string[]): string[] {
  const out: string[] = [];
  if (!dishes.length) return ["no dishes"];
  const cands = new Map(input.candidates.map((c) => [dishKey(c.dish), c]));
  for (const n of dishes) if (!cands.has(dishKey(n))) out.push(`${n} is not on the list`);
  for (const n of dishes) { const off = m.not_for[cands.get(dishKey(n))?.dish ?? n] ?? []; if (off.length && off.length >= m.people.length) out.push(`${n} is for no one at the table`); }
  for (const p of m.people) if (!dishes.some((n) => !(m.not_for[cands.get(dishKey(n))?.dish ?? n] ?? []).some((x) => same(x, p.name)))) out.push(`${p.name} has nothing`);
  const slot = m.id.split("|")[1];
  const kindOf = (n: string) => cands.get(dishKey(n))?.kind ?? placeOfDish(w, slot, n).kind ?? null;
  for (let i = 0; i < dishes.length; i++) for (let j = i + 1; j < dishes.length; j++) {
    const a = dishes[i], b = dishes[j], ka = kindOf(a), kb = kindOf(b);
    if (catalogDishId(a, { kind: ka }) === catalogDishId(b, { kind: kb }) || (!!ka && ka === kb && !!catalogKind(ka)?.staple)) out.push(`${a} and ${b} are one dish twice`);
  }
  return out;
}

/** The model's answer read: each meal's dishes as listed (names as the list spells them), or why it is not taken. */
export function readChoice(w: Week, input: ChoiceInput, r: ModelResult): { chosen: Map<string, string[]>; refused: Map<string, string[]> } {
  const chosen = new Map<string, string[]>(), refused = new Map<string, string[]>();
  const rows = r.ok && isObj(r.json) && Array.isArray(r.json.meals) ? r.json.meals.filter(isObj) : [];
  const names = new Map(input.candidates.map((c) => [dishKey(c.dish), c.dish]));
  for (const m of input.meals) {
    const row = rows.find((x) => x.id === m.id);
    if (!row) { refused.set(m.id, [r.ok ? "not answered" : `no answer (${r.code})`]); continue; }
    const dishes = uniq((Array.isArray(row.dishes) ? row.dishes : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => names.get(dishKey(x)) ?? x.trim()));
    const problems = choiceProblems(w, input, m, dishes);
    if (problems.length) refused.set(m.id, problems); else chosen.set(m.id, dishes);
  }
  return { chosen, refused };
}

/** The new dishes (not the family's own) chosen across meals, by key. */
export const newChosen = (input: ChoiceInput, chosen: Map<string, string[]>): string[] =>
  uniq([...chosen.values()].flat().filter((n) => input.candidates.some((c) => dishKey(c.dish) === dishKey(n) && !c.yours)).map(dishKey));

/** One request for a meal's days. */
export const choiceRequest = (input: ChoiceInput): ModelRequest => ({ tier: "balanced", task: "plan", purpose: "meal plan: choose dishes", system: MEAL_CHOICE_SYSTEM,
  schema: MEAL_CHOICE_SCHEMA, maxTokens: 4000, user: JSON.stringify(input) });

/** One meal of the week to choose for: its slot, its days (each with the fill's dishes for everyone, the fallback). */
export type MealToChoose = { slot: Slot; days: PlanDay[]; templates: MealTemplate[]; filled: Map<string, string[]> };
export type ChooseWeekDeps = { w: Week; meals: MealToChoose[]; rules: Rule[]; library: LibraryDish[]; cuisines: string[];
  childAt: (d: PlanDay) => boolean; howOften: Map<string, string>; placeOf: (slot: string, name: string) => { kind: string | null; sub: string | null };
  needsOf: (person: string) => string[]; cookAt: (d: PlanDay) => string | null;
  /** The week's other meals as planned so far (kept ones and those chosen before), by date then meal. */ weekSoFar: () => Record<string, Record<string, string[]>>;
  lastWeek: (slot: string) => string[]; newBudget: number;
  ask: (req: ModelRequest) => Promise<ModelResult>;
  /** Each meal's outcome as it comes: chosen (the model's dishes, in place of the fill's) or the fill's kept, with why. */
  placed: (d: PlanDay, chosen: string[] | null, why: string[], c: Candidate[]) => void };

/** The week's meals chosen by the model, one request per meal (its days together), in planning order. A failed call or a meal
 *  whose answer does not check out keeps the fill's plate (placed with null). Returns the calls made and a stop, if any. */
export async function chooseWeek(o: ChooseWeekDeps): Promise<{ calls: number; stop: ModelResult | null }> {
  let calls = 0;
  const usedNew = new Set<string>();
  for (const m of o.meals) {
    const filledAll = uniq([...m.filled.values()].flat());
    const candidates = candidatesOf({ slot: m.slot, library: o.library, templates: m.templates, cuisines: o.cuisines, child: m.days.some(o.childAt), newAllowed: o.newBudget > usedNew.size,
      filled: filledAll, howOften: o.howOften, placeOf: (n) => o.placeOf(m.slot.name, n) });
    const input = choiceInput({ w: o.w, slot: m.slot, days: m.days, candidates, rules: o.rules, words: mealWords(m.slot, o.rules), needsOf: o.needsOf, cookAt: o.cookAt,
      weekSoFar: o.weekSoFar(), lastWeek: o.lastWeek(m.slot.name), newAllowed: Math.max(0, o.newBudget - usedNew.size) });
    // A candidate no one at a meal may have is not offered there; one no one may have on any day is not offered at all.
    input.candidates = input.candidates.filter((c) => input.meals.some((x) => (x.not_for[c.dish]?.length ?? 0) < x.people.length));
    calls++;
    const r = await o.ask(choiceRequest(input));
    if (!r.ok && ["not_declared", "daily_budget", "out_of_credits", "rate_limited", "bad_request"].includes(r.code)) {
      for (const d of m.days) o.placed(d, null, [`no answer (${r.code})`], input.candidates);
      return { calls, stop: r };
    }
    const { chosen, refused } = readChoice(o.w, input, r);
    // The week's new dishes within the family's setting: a meal that would bring one past it keeps the fill's plate.
    for (const x of input.meals) {
      const dishes = chosen.get(x.id);
      if (!dishes) continue;
      const fresh = dishes.filter((n) => input.candidates.some((c) => dishKey(c.dish) === dishKey(n) && !c.yours)).map(dishKey).filter((k) => !usedNew.has(k));
      if (usedNew.size + fresh.length > o.newBudget) { chosen.delete(x.id); refused.set(x.id, ["more new dishes than the week allows"]); continue; }
      for (const k of fresh) usedNew.add(k);
    }
    for (const d of m.days) { const id = `${d.date}|${d.slot}`; o.placed(d, chosen.get(id) ?? null, refused.get(id) ?? [], input.candidates); }
  }
  return { calls, stop: null };
}
