// The model chooses the meals' dishes (owner, round 17: "as little code-made judgement as possible"; exp.4: "plan the whole set
// of days at once first"). Code prepares, for each meal (breakfast, lunch...), a broad list of candidates (their own dishes of
// that meal and their others, the dishes their plates name or their words call, catalog dishes of the kinds their plates hold,
// and what the fill would have put there), each with what code knows of it, and the context a person would need: the family's
// words for that meal, who eats each day, each person's needs, who code noticed a dish may go against a hard rule of, how often
// the family said dishes come, the meals planned around them and the cook's visit. ONE request holds every meal of every day of
// the range (a longer range is split by days, never by meal, and those requests run at once). What code notices about an answer
// (a dish not listed, one dish twice, someone left with nothing code reads as theirs, a new dish past the week's) is a finding
// (judge/findings.ts, owner exp.6): the meals with new findings are asked once more with them, and the model's answer then is
// applied as it is, its findings logged. A meal the model never answers keeps the fill's plate only where a test allows it. The
// repair asks the same way for one unit (a person's plate, a meal, a day), the rest fixed, and applies the answer.
import { catalogDishId, catalogKind, isItemsPart, isKindPart, suggestable, type MealTemplate } from "../kinds";
import { dishKey } from "../dishText";
import { weekdayLong } from "../dates";
import { plannable as notAType } from "../dishType";
import { isDropped, placeOfDish, type Week } from "../planChecks";
import { CANDIDATE_NOTES, askedChangeFinding, emptyFinding, findingTexts, forNobodyFinding, keptMissingFinding, newPastFinding, notListedFinding, nothingFinding, ruleFindingsOf,
  ruleWho, twiceFinding, typeFinding, FINDINGS_NOTE_NO_ASK, type Finding } from "./findings";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import { READ_MAX_TOKENS, STOP_CODES, type ModelRequest, type ModelResult } from "../model";
import { SKIPS } from "../db/constants";
import { ruleImpact } from "../ruleImpact";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** How a meal is had that day: cooked at home, not cooked (db SKIPS: eaten out, ordered in, leftovers), or not had at all. */
export const SERVED = ["cooked", ...SKIPS, "skipped"] as const;
export type Served = (typeof SERVED)[number];
/** How code reads a day's meal is had (the choice's fallback): its skip, else skipped when no one is at it, else cooked. */
export const noticedServed = (d: Pick<PlanDay, "skip" | "people">): Served => d.skip ?? (d.people.length ? "cooked" : "skipped");

/** A dish the model may choose for a meal. `yours`: the family's own (their library row there, a dish their plates name, or a
 *  catalog dish of a category they named there); else a catalog dish of a kind their plates hold: a new dish. */
export type Candidate = { dish: string; kind: string | null; sub: string | null; yours: boolean; how_often?: string;
  /** The family's meal it is theirs at, when another meal: context for the model, never a limit. */ at?: string;
  /** What code knows of it that may matter (CANDIDATE_NOTES): information, never a limit. */ notes?: string[] };
/** One meal of the request (breakfast, lunch...): the family's words of it, their plates, the candidates, last week's dishes. */
export type MealInfo = { meal: string; words: string[]; plates: string[]; candidates: Candidate[]; last_week: string[] };
/** One meal of one day to choose for. `not_for`: who code noticed a candidate may go against a hard rule of (a finding's data);
 *  `keep`: dishes that stay (the answer is the whole plate, these in it); `only_for`: one person's plate only; `findings`: what
 *  code noticed (about the meal, or about `chosen_before`, the model's earlier plate there). */
export type ChoiceDay = { id: string; date: string; weekday: string; meal: string; people: { name: string; needs: string[] }[]; guests: string[]; why: string[];
  not_for: Record<string, string[]>; cook: string | null; keep?: string[]; only_for?: string; findings?: string[]; chosen_before?: string[];
  /** A meal planned again by a change: its dishes as they were, and the dishes the change keeps off it. */ was?: string[]; not_again?: string[];
  /** How code reads the meal is had when not cooked at home (none: cooked). */ served?: Exclude<Served, "cooked">;
  /** A box, an add-on or someone's own meal: the plate code filled from the family's plates for it. */ proposed?: string[] };
/** `change`: the family's change a re-plan is for, in words (none: a new plan). */
export type ChoiceInput = { meals: MealInfo[]; days: ChoiceDay[]; planned_around: Record<string, Record<string, string[]>>; new_allowed: number; change?: string };

/** How many catalog dishes of one kind are offered (the family's own dishes are all offered). */
export const CATALOG_PER_KIND = 3;
/** The most days one request holds (owner: one call for the range; a longer one is split by days, asked at once): a range of
 *  up to 4 days is one request, a week two (4 days and 3). */
export const CHOICE_DAYS_PER_CALL = 4;

const PEOPLE_OF = { type: "array", items: { type: "object", required: ["dish", "who"], properties: { dish: { type: "string" }, who: { type: "array", items: { type: "string" } } } } };
export const MEAL_CHOICE_SCHEMA = { type: "object", required: ["meals"], properties: { meals: { type: "array", items: { type: "object", required: ["id", "dishes"],
  properties: { id: { type: "string" }, dishes: { type: "array", items: { type: "string" } }, own: PEOPLE_OF, not_for: PEOPLE_OF, family_plate: { type: "array", items: { type: "string" } },
  served: { type: "string", enum: [...SERVED] }, people: { type: "array", items: { type: "string" } }, why: { type: "string" } } } } } };
export const MEAL_CHOICE_SYSTEM = [
  "You choose the dishes of a household's meals for several days at once: every meal of every day given, in one answer, so the days read together.",
  "You get: for each meal (breakfast, lunch and so on) the family's own words about it, the plates they said they eat there (with how often), a list of candidate dishes (choose from these; each with its kind, whether it is the family's own, `at`: the family's other meal it is theirs at, how often the family said it comes, and `notes`: what code knows of it) and last week's dishes there; for each day's meal (its id) the people with their needs, `not_for`: who code noticed a dish may go against a hard rule of that day, guests or visitors and why, and the cook's visit; the meals planned around these days, kept as they are; how many new dishes (not the family's own) the whole answer may bring.",
  "For each meal choose one plate the family would recognise as their usual meal there: shaped like one of their plates, no more dishes than their plates hold, dishes as often as their words say and spread over the week (a dish they said comes twice a week comes on two days apart, never two days running; nothing comes most days unless they said so), never one dish at two meals of a day, and varied across the days and from last week.",
  "Everyone at the table has a full plate: when a dish is not for someone, the plate has something of the same place for them, and each person's needs, in the family's words, are kept with dishes on the list.",
  "Who eats what is yours to say: `not_for` in your answer lists who a dish is kept off at that meal (leave it out to take the day's `not_for` as noticed); `own` lists a dish only for some people (their own dish beside the family's plate, for a visitor or someone whose rule the family's dish goes against); `family_plate` lists who has the family's plate there, their own dish of that meal left out that day.",
  "Prefer the family's own dishes. The whole answer brings at most new_allowed dishes that are not theirs, each only where it fits their plate.",
  "A meal with `keep`: those dishes stay; choose only the rest (the answer is the whole plate, the kept dishes in it). A meal with `only_for`: choose that person's plate only (dishes of the meal they eat, and their own beside them). A meal with `chosen_before`: your earlier plate there, with what code noticed about it; keep it or change it, as you judge.",
  "How each meal is had and who is at it is yours to say too: a meal with `served` is one code noticed is not cooked at home that day (ordered_in, eaten_out, leftovers, or skipped: not had at all); one without it, cooked. Answer `served` (cooked, ordered_in, eaten_out, leftovers or skipped) when the family's words and the findings say otherwise; leave it out to take what was noticed. A meal not cooked at home needs no dishes. `people` in your answer: who is at the meal, when you judge it otherwise than the day's people (its `why` says who code took off or added); leave it out to take them.",
  FINDINGS_NOTE_NO_ASK,
  "A meal with `proposed` (a box, an add-on or someone's own meal) has the plate code filled from the family's plates for it: keep it or change it as you judge; leaving the meal out of your answer keeps it.",
  "With `change` (the family's change the plan is made again for), a meal with `was` had those dishes: keep them where the change does not ask for something else there and they still fit (who eats, `not_for`); never a dish in `not_again`.",
  "Answer {meals:[{id, dishes:[names exactly as listed], not_for?:[{dish, who:[names]}], own?:[{dish, who:[names]}], family_plate?:[names], served?, people?:[names], why}]} with every id once; why is a few plain words.",
].join("\n");

/** A plate in words ("Roti + Sabzi, usually"). */
export const plateText = (t: MealTemplate): string => {
  const parts = t.parts.map((p) => (isKindPart(p) ? p.dish ?? p.words ?? p.kind : isItemsPart(p) ? p.items.join(" or ") : `as ${(p as { from: string }).from}`));
  return `${parts.join(" + ")}${t.share ? `, ${t.share}` : ""}${t.said ? ` ("${t.said}")` : ""}${t.days?.length ? ` on ${t.days.join(", ")}` : ""}`;
};

export type CandidateOpts = { slot: Slot; library: LibraryDish[]; templates: MealTemplate[]; cuisines: string[]; child: boolean;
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

/** What code knows of a library dish that may matter to the choice (CANDIDATE_NOTES). */
const notesOf = (r: LibraryDish): string[] => [...(r.disliked ? [CANDIDATE_NOTES.disliked] : []), ...(isDropped(r) ? [CANDIDATE_NOTES.dropped] : []),
  ...(r.untried && r.suggested && !isDropped(r) ? [CANDIDATE_NOTES.suggested] : []), ...(!notAType(r) ? [CANDIDATE_NOTES.type] : [])];

/** The candidates of a meal, a broad list (owner, exp.6: what code knows of a dish is information on the list, never a reason
 *  it is left off): the family's own dishes there and at their other meals, the dishes their plates name or their words call,
 *  the fill's choices, then the plain item of each staple kind and a few catalog dishes of each other kind their plates hold or
 *  their dishes are. Each with its notes (disliked, offered and not tried, reads like a kind of dish). */
export function candidatesOf(o: CandidateOpts): Candidate[] {
  const out = new Map<string, Candidate>();
  const own = (n: string) => !!o.ownItems?.has(dishKey(n));
  const add = (dish: string, yours: boolean, kind?: string | null, sub?: string | null, at?: string, notes: string[] = []) => {
    const k = dishKey(dish);
    if (!k || out.has(k)) return;
    const pl = kind !== undefined ? { kind: kind ?? null, sub: sub ?? null } : o.placeOf(dish);
    const all = [...notes, ...(!notAType({ name: dish, catalog_item: null }) && !notes.includes(CANDIDATE_NOTES.type) ? [CANDIDATE_NOTES.type] : [])];
    out.set(k, { dish, kind: pl.kind, sub: pl.sub, yours: yours || own(dish), ...(o.howOften.get(k) ? { how_often: o.howOften.get(k)! } : {}), ...(at ? { at } : {}), ...(all.length ? { notes: all } : {}) });
  };
  // The family's dishes of this meal first, then theirs of every other meal (owner, exp.5: being off a meal's usual list is
  // the model's judgement and the score's, never a refusal).
  const rows = o.library;
  for (const r of [...rows.filter((x) => same(x.slot, o.slot.name)), ...rows.filter((x) => !same(x.slot, o.slot.name))])
    add(r.name, r.origin !== "planner_suggested" && !r.suggested, r.kind ?? null, r.sub ?? null, same(r.slot, o.slot.name) ? undefined : r.slot, notesOf(r));
  for (const t of o.templates) for (const p of t.parts) {
    if (isKindPart(p) && p.dish) add(p.dish, true, p.kind, p.sub ?? null);
    if (isKindPart(p) && !p.dish && p.words) for (const n of calledBy(p.kind, p.sub ?? null, p.words, o.cuisines, o.child)) add(n, true, p.kind, null);
    if (isItemsPart(p)) for (const it of p.items) add(it, true);
  }
  for (const n of o.filled) add(n, o.library.some((r) => r.key === dishKey(n) && r.origin !== "planner_suggested" && !r.suggested));
  const kinds = uniq([...o.templates.flatMap((t) => t.parts.filter(isKindPart).map((p) => `${p.kind}|${p.sub ?? ""}`)),
    ...rows.flatMap((r) => (r.kind ? [`${r.kind}|`] : []))]);
  for (const ks of kinds) {
    const [kind, sub] = ks.split("|"), ck = catalogKind(kind);
    if (!ck) continue;
    if (ck.staple) { const bare = ck.items.find((x) => x.name === ck.bare) ?? ck.items.find((x) => x.tier === "everyday") ?? ck.items[0]; if (bare) add(bare.name, true, ck.name, bare.sub ?? null); continue; }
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

/** One day's meal as the request shows it, with who code noticed a candidate may go against a hard rule of (`not_for`: the
 *  data of the rule findings, judge/findings.ts) and the day's other findings (`findingsOf`: code's notes on the meal). */
export function choiceDay(w: Week, d: PlanDay, candidates: Candidate[], o: { needsOf: (p: string) => string[]; cookAt: (d: PlanDay) => string | null; wasOf?: (d: PlanDay) => string[] | null;
  findingsOf?: (d: PlanDay) => Finding[]; proposedOf?: (d: PlanDay) => string[] | null }): ChoiceDay {
  const fs = ruleFindingsOf(w, d, candidates.map((c) => c.dish));
  const notFor: Record<string, string[]> = {};
  for (const c of candidates) { const off = ruleWho(fs, c.dish); if (off.length) notFor[c.dish] = off; }
  const more = findingTexts(o.findingsOf?.(d) ?? []), served = noticedServed(d), proposed = o.proposedOf?.(d) ?? [];
  return { id: idOf(d), date: d.date, weekday: weekdayLong(d.date), meal: d.slot, people: d.people.map((p) => ({ name: p, needs: o.needsOf(p) })),
    guests: d.guests.map((g) => `${g.count} guest${g.count === 1 ? "" : "s"}${g.as?.length ? ` (${g.as.join(", ")})` : ""}${g.rules?.length ? `: ${g.rules.join("; ")}` : ""}`),
    why: d.why, not_for: notFor, cook: o.cookAt(d), ...(served !== "cooked" ? { served } : {}), ...(proposed.length ? { proposed } : {}), ...(more.length ? { findings: more } : {}), ...(o.wasOf?.(d)?.length ? { was: o.wasOf(d)! } : {}), ...(d.not?.length ? { not_again: d.not } : {}) };
}

const candidatesAt = (input: ChoiceInput, day: ChoiceDay): Candidate[] => input.meals.find((m) => same(m.meal, day.meal))?.candidates ?? [];

/** A meal as the model chose it: the family's dishes, the dishes only for some people (`own`), who it keeps off a dish (`notFor`,
 *  by dish key; null: not said, the day's `not_for` as noticed), who has the family's plate there (their own dish left out), how
 *  the meal is had (`served`) and who is at it (`people`; each null: not said, as noticed). */
export type Choice = { dishes: string[]; own: { dish: string; who: string[] }[]; notFor: Map<string, string[]> | null; familyPlate: string[]; why: string;
  served: Served | null; people: string[] | null };
/** A meal's choice taken as noticed (a meal not cooked that the answer left out). */
const asNoticed = (): Choice => ({ dishes: [], own: [], notFor: null, familyPlate: [], why: "", served: null, people: null });
/** How a meal is had: the model's word, else as noticed. */
export const servedIn = (m: Pick<ChoiceDay, "served">, c: Pick<Choice, "served"> | null): Served => c?.served ?? m.served ?? "cooked";
/** Does a choice keep a meal's proposal as it is (its dishes, nothing else said). */
const keepsProposal = (m: ChoiceDay, c: Choice): boolean => !!m.proposed && !c.own.length && !c.notFor && !c.people && !c.served && !c.familyPlate.length
  && c.dishes.length === m.proposed.length && c.dishes.every((n) => m.proposed!.some((x) => dishKey(x) === dishKey(n)));
/** A meal asked beside the others that never adds a request nor moves the split: one noticed not cooked, or a proposal. */
const besides = (d: ChoiceDay): boolean => !!d.served || !!d.proposed;
/** A day's meal with the people the model says are at it (each known one with their needs). */
const withPeople = (m: ChoiceDay, names: string[]): ChoiceDay => ({ ...m, people: names.map((n) => m.people.find((p) => same(p.name, n)) ?? { name: n, needs: [] }) });

/** Who is off each dish of a choice: the model's word when it said, else the day's `not_for` as noticed. */
export const offIn = (m: Pick<ChoiceDay, "not_for">, c: Pick<Choice, "notFor">, dish: string): string[] =>
  c.notFor ? c.notFor.get(dishKey(dish)) ?? [] : Object.entries(m.not_for).find(([k]) => dishKey(k) === dishKey(dish))?.[1] ?? [];

/** What code notices about a meal's answer (owner, exp.6: findings, never a refusal): a plate with no dishes, a dish not listed,
 *  one asked to change there, one set to stay and missing, a dish for no one, someone with nothing code reads as theirs, one
 *  dish twice, a dish that reads like a kind of dish, a dish on the plate of someone code reads it goes against. */
export function plateFindings(w: Week, cands: Candidate[], m: ChoiceDay, c: Pick<Choice, "dishes" | "notFor" | "own">): Finding[] {
  const dishes = c.dishes, out: Finding[] = [];
  if (!dishes.length && !c.own.length) return [emptyFinding()];
  const by = new Map(cands.map((x) => [dishKey(x.dish), x]));
  const kept = (n: string) => (m.keep ?? []).some((k) => dishKey(k) === dishKey(n));
  for (const n of [...dishes, ...c.own.map((o) => o.dish)]) {
    if (!by.has(dishKey(n)) && !kept(n)) out.push(notListedFinding(n, m.meal));
    if ((m.not_again ?? []).some((x) => dishKey(x) === dishKey(n))) out.push(askedChangeFinding(n));
    if (!notAType({ name: n, catalog_item: null })) out.push(typeFinding(n));
  }
  for (const k of m.keep ?? []) if (!dishes.some((n) => dishKey(n) === dishKey(k))) out.push(keptMissingFinding(k));
  const eaters = m.only_for ? m.people.filter((p) => same(p.name, m.only_for!)) : m.people;
  const off = (n: string) => offIn(m, c, n);
  const plate = (p: string) => [...dishes.filter((n) => !off(n).some((x) => same(x, p))), ...c.own.filter((o) => o.who.some((x) => same(x, p))).map((o) => o.dish)];
  for (const n of dishes) if (eaters.length && eaters.every((p) => off(n).some((x) => same(x, p.name)))) out.push(forNobodyFinding(n));
  for (const p of eaters) if (!plate(p.name).length) out.push(nothingFinding(p.name));
  // A dish the model put on the plate of someone the day's `not_for` names (it said its own not_for, leaving them on).
  if (c.notFor) for (const n of dishes) {
    const noticed = Object.entries(m.not_for).find(([k]) => dishKey(k) === dishKey(n))?.[1] ?? [];
    const on = noticed.filter((p) => !off(n).some((x) => same(x, p)));
    if (on.length) out.push(...ruleFindingsOf(w, { date: m.date, slot: m.meal, people: on } as PlanDay, [n]));
  }
  const kindOf = (n: string) => by.get(dishKey(n))?.kind ?? placeOfDish(w, m.meal, n).kind ?? null;
  for (const p of eaters) {
    const ps = plate(p.name);
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j], ka = kindOf(a), kb = kindOf(b);
      if (catalogDishId(a, { kind: ka }) === catalogDishId(b, { kind: kb }) || (!!ka && ka === kb && !!catalogKind(ka)?.staple)) out.push(twiceFinding(p.name, a, b));
    }
  }
  return out.filter((f, i) => out.findIndex((x) => x.text === f.text) === i);
}

/** Does an answer hold any meal at all (an answer with none is no answer: never asked again here, as a failed call). */
export const answeredAny = (r: ModelResult): boolean => r.ok && isObj(r.json) && Array.isArray(r.json.meals) && r.json.meals.some(isObj);

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);
const peopleOf = (v: unknown) => (Array.isArray(v) ? v.filter(isObj).map((x) => ({ dish: typeof x.dish === "string" ? x.dish.trim() : "", who: strs(x.who) })).filter((x) => x.dish) : []);

/** The model's answer read: each meal's choice (names as the list spells them) with what code notices about it; a meal had at
 *  home with no row, or no dish at all, is not answered. A meal not had at home needs no dishes; one noticed so and left out of
 *  the answer is taken as noticed. */
export function readChoice(w: Week, input: ChoiceInput, r: ModelResult): { chosen: Map<string, Choice>; findings: Map<string, Finding[]>; unanswered: Map<string, string> } {
  const chosen = new Map<string, Choice>(), findings = new Map<string, Finding[]>(), unanswered = new Map<string, string>();
  const rows = r.ok && isObj(r.json) && Array.isArray(r.json.meals) ? r.json.meals.filter(isObj) : [];
  for (const m of input.days) {
    const cands = candidatesAt(input, m);
    const names = new Map([...(m.keep ?? []), ...cands.map((c) => c.dish)].map((n) => [dishKey(n), n]));
    const named = (n: string) => names.get(dishKey(n)) ?? n;
    const row = rows.find((x) => x.id === m.id);
    if (!row && m.served) { chosen.set(m.id, asNoticed()); continue; }
    // A proposal left out, or kept as it is: the fill's plate stands (no choice to place).
    if (!row && m.proposed) continue;
    if (!row) { unanswered.set(m.id, r.ok ? "not answered" : `no answer (${r.code})`); continue; }
    const own = peopleOf(row.own).map((o) => ({ dish: named(o.dish), who: o.who }));
    const dishes = uniq(strs(row.dishes).map(named)).filter((n) => !own.some((o) => dishKey(o.dish) === dishKey(n)));
    const people = strs(row.people);
    const c: Choice = { dishes, own, notFor: Array.isArray(row.not_for) ? new Map(peopleOf(row.not_for).map((x) => [dishKey(x.dish), x.who])) : null,
      familyPlate: strs(row.family_plate), why: typeof row.why === "string" ? row.why : "", served: SERVED.find((x) => x === row.served) ?? null, people: people.length ? people : null };
    if (servedIn(m, c) !== "cooked") { chosen.set(m.id, c); continue; }
    if (keepsProposal(m, c)) continue;
    const fs = plateFindings(w, cands, c.people ? withPeople(m, c.people) : m, c);
    if (fs.some((f) => f.kind === "empty")) { unanswered.set(m.id, "no dishes"); continue; }
    chosen.set(m.id, c);
    if (fs.length) findings.set(m.id, fs);
  }
  return { chosen, findings, unanswered };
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
  /** What code noticed of a day's meal before the choice (its fill's plate past the family's plates, an own dish more days than
   *  said): findings shown with it. */ findingsOf?: (d: PlanDay) => Finding[];
  /** A re-plan's change in words, and each meal's dishes as they were (none: a new plan). */ change?: string; wasOf?: (d: PlanDay) => string[] | null;
  /** A box's, an add-on's or someone's own meal's plate as code filled it (none: a family meal): kept where the model leaves it. */
  proposedOf?: (d: PlanDay) => string[] | null;
  /** The planned meals around the ones asked (kept ones, and the fill's for days another request holds), by date then meal. */
  around: () => Record<string, Record<string, string[]>>;
  lastWeek: (slot: string) => string[];
  /** The new dishes the week may bring, and those it has already outside these meals (by dish key). */ newBudget: number; usedNew?: ReadonlySet<string>;
  ask: (req: ModelRequest) => Promise<ModelResult>;
  /** Where a choice's findings are logged. */ log?: (line: string) => void;
  /** Each meal's outcome: chosen (the model's choice, in place of the fill's) or the fill's kept, with why. */
  placed: (d: PlanDay, chosen: Choice | null, why: string[], c: Candidate[]) => void };

type Prepared = { infos: Map<string, MealInfo>; days: Map<string, { d: PlanDay; day: ChoiceDay; m: MealToChoose }> };
/** Each meal's request pieces: its info (candidates over all its days, every one offered) and each day's meal. */
function prepare(o: ChooseDeps): Prepared {
  const infos: Prepared["infos"] = new Map(), days: Prepared["days"] = new Map();
  for (const m of o.meals) {
    const filledAll = uniq([...m.filled.values()].flat());
    const candidates = candidatesOf({ slot: m.slot, library: o.library, templates: m.templates, cuisines: o.cuisines, child: m.days.some(o.childAt),
      filled: filledAll, howOften: o.howOften, placeOf: (n) => o.placeOf(m.slot.name, n), ownItems: o.ownItems });
    infos.set(m.slot.name.toLowerCase(), { meal: m.slot.name, words: mealWords(m.slot, o.rules), plates: m.templates.map(plateText), candidates, last_week: o.lastWeek(m.slot.name) });
    for (const d of m.days) { const day = choiceDay(o.w, d, candidates, o); days.set(day.id, { d, day, m }); }
  }
  return { infos, days };
}

/** A request for some days' meals: the meals' infos they need, the planned meals around them (the rest of the range included),
 *  and the new dishes they may bring. */
function inputFor(infos: Prepared["infos"], days: ChoiceDay[], around: Record<string, Record<string, string[]>>, newAllowed: number, change?: string): ChoiceInput {
  const meals = uniq(days.map((d) => d.meal.toLowerCase())).flatMap((k) => (infos.get(k) ? [infos.get(k)!] : []));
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

/** The requests' meals: the family's meals noticed cooked split by days (CHOICE_DAYS_PER_CALL), each other meal (noticed not
 *  cooked, or a proposal) with the request that holds its date (else the last one): it never adds a request nor moves the split.
 *  No family meal noticed cooked: none. */
export function partsOf(days: ChoiceDay[]): ChoiceDay[][] {
  const parts = splitByDays(days.filter((d) => !besides(d)));
  for (const d of days.filter(besides)) {
    if (!parts.length) break;
    (parts.find((x) => x.some((y) => y.date >= d.date)) ?? parts[parts.length - 1]).push(d);
  }
  return parts;
}

/** The new dishes of a meal's answer (not the family's own), by key. */
const newIn = (cands: Candidate[], c: Choice) => [...c.dishes, ...c.own.map((o) => o.dish)].filter((n) => cands.some((x) => dishKey(x.dish) === dishKey(n) && !x.yours)).map(dishKey);

/** The new dishes of the answers past the week's setting (date order), as findings by meal id (owner, exp.6: the budget is a
 *  finding, never a dish taken off). */
function pastBudget(p: Prepared, chosen: ReadonlyMap<string, Choice>, budget: number, usedBefore: ReadonlySet<string>): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>(), used = new Set(usedBefore);
  for (const id of [...chosen.keys()].sort()) {
    const day = p.days.get(id)?.day, c = chosen.get(id)!;
    if (!day || servedIn(day, c) !== "cooked") continue;
    for (const k of newIn(p.infos.get(day.meal.toLowerCase())?.candidates ?? [], c)) {
      if (used.has(k)) continue;
      if (used.size < budget) { used.add(k); continue; }
      const n = [...c.dishes, ...c.own.map((o) => o.dish)].find((x) => dishKey(x) === k)!;
      out.set(id, [...(out.get(id) ?? []), newPastFinding(n, budget)]);
    }
  }
  return out;
}
const joinFindings = (...ms: Map<string, Finding[]>[]): Map<string, Finding[]> => {
  const out = new Map<string, Finding[]>();
  for (const m of ms) for (const [k, v] of m) out.set(k, [...(out.get(k) ?? []), ...v]);
  return out;
};
/** A choice's findings, logged: the model's answer is applied as it is. */
const logFindings = (o: ChooseDeps, fs: Map<string, Finding[]>, chosen: ReadonlyMap<string, Choice>) => {
  for (const [id, xs] of fs) {
    const c = chosen.get(id);
    if (!c) continue;
    o.log?.(`${id}: placed as the model chose (${c.why || "no reason given"}), code noticed: ${findingTexts(xs).join(" ")}`);
    ruleImpact({ stage: "plan", rule: "mealChoice.findings", quote: id, before: findingTexts(xs), after: { dishes: [...c.dishes, ...c.own.map((x) => x.dish)], why: c.why }, effect: "added" });
  }
};

/** The range's meals chosen by the model: one request (or one per CHOICE_DAYS_PER_CALL days, at once). The meals whose answer
 *  has findings (judge/findings.ts) are asked once more, together, each with its earlier plate and what code noticed; the answer
 *  then is applied as it is (a meal not answered again keeps its first answer), its findings logged. A meal never answered
 *  keeps the fill's plate (placed with null). Returns the calls made, a stop if any, and how many meals kept the fill's plate. */
export async function chooseRange(o: ChooseDeps): Promise<{ calls: number; stop: ModelResult | null; fallbacks: number; split: number }> {
  const p = prepare(o);
  if (!p.days.size) return { calls: 0, stop: null, fallbacks: 0, split: 0 };
  const all = [...p.days.values()].map((x) => x.day).sort((a, b) => a.date.localeCompare(b.date));
  const parts = partsOf(all);
  const around = o.around(), budget = o.newBudget, usedBefore = new Set(o.usedNew ?? []);
  // Each request its share of the week's new dishes (by its days cooked), the first the rest of it.
  const cookedDates = (xs: ChoiceDay[]) => uniq(xs.filter((d) => !besides(d)).map((d) => d.date)).length;
  const left = Math.max(0, budget - usedBefore.size), dates = cookedDates(all);
  const shares = parts.map((x) => Math.floor((left * cookedDates(x)) / dates));
  if (shares.length) shares[0] += left - shares.reduce((a, b) => a + b, 0);
  const inputs = parts.map((x, i) => inputFor(p.infos, x, around, shares[i], o.change));
  let calls = inputs.length;
  const answers = await Promise.all(inputs.map((x) => o.ask(choiceRequest(x))));
  const chosen = new Map<string, Choice>(), unanswered = new Map<string, string>();
  let noticed = new Map<string, Finding[]>();
  for (const [i, input] of inputs.entries()) {
    const r = readChoice(o.w, input, answers[i]);
    for (const [k, v] of r.chosen) chosen.set(k, v);
    for (const [k, v] of r.unanswered) unanswered.set(k, v);
    noticed = joinFindings(noticed, r.findings);
  }
  noticed = joinFindings(noticed, pastBudget(p, chosen, budget, usedBefore));
  let stop = answers.map(stopOf).find((x) => !!x) ?? null;
  // Asked once more: every meal with findings or with no plate answered, the others fixed around it.
  // (A request with no answer at all was tried again already, by the caller's model call: not asked once more here.)
  const silent = new Set(inputs.flatMap((x, i) => (answeredAny(answers[i]) ? [] : x.days.map((d) => d.id))));
  const again = stop ? [] : uniq([...unanswered.keys(), ...noticed.keys()]).filter((id) => p.days.has(id) && !silent.has(id));
  if (again.length) {
    const askDays: ChoiceDay[] = again.map((id) => {
      const day = p.days.get(id)!.day, had = chosen.get(id);
      const fs = [...(day.findings ?? []), ...findingTexts(noticed.get(id) ?? []), ...(unanswered.has(id) ? [`No plate was answered for this meal (${unanswered.get(id)}).`] : [])];
      return { ...day, findings: uniq(fs), ...(had ? { chosen_before: [...had.dishes, ...had.own.map((x) => x.dish)] } : {}) };
    });
    const aroundNow: Record<string, Record<string, string[]>> = JSON.parse(JSON.stringify(around));
    const settled = [...chosen].filter(([id, c]) => !again.includes(id) && servedIn(p.days.get(id)!.day, c) === "cooked");
    for (const [id, c] of settled) { const { date, meal } = p.days.get(id)!.day; (aroundNow[date] ??= {})[meal] = c.dishes; }
    for (const { day } of p.days.values()) if (day.proposed && !chosen.has(day.id) && !again.includes(day.id)) (aroundNow[day.date] ??= {})[day.meal] = day.proposed;
    const usedOthers = new Set(usedBefore);
    for (const [id, c] of settled) for (const k of newIn(p.infos.get(p.days.get(id)!.day.meal.toLowerCase())?.candidates ?? [], c)) usedOthers.add(k);
    const input = inputFor(p.infos, askDays, aroundNow, Math.max(0, budget - usedOthers.size), o.change);
    calls++;
    const r = await o.ask(choiceRequest(input));
    stop = stopOf(r);
    const second = readChoice(o.w, input, r);
    for (const id of again) {
      if (!second.chosen.has(id)) continue;
      chosen.set(id, second.chosen.get(id)!);
      unanswered.delete(id);
    }
    noticed = joinFindings(second.findings, pastBudget(p, chosen, budget, usedBefore));
  }
  logFindings(o, noticed, chosen);
  let fallbacks = 0;
  for (const { d, day, m } of p.days.values()) {
    const c = chosen.get(day.id) ?? null;
    if (!c && !besides(day)) fallbacks++;
    o.placed(d, c, c ? [] : [unanswered.get(day.id) ?? "not answered"], p.infos.get(m.slot.name.toLowerCase())!.candidates);
  }
  return { calls, stop, fallbacks, split: inputs.length };
}

/** One unit of the plan chosen again (the repair): a person's plate, a meal or a day's meals, each with what code and the score
 *  noticed (`findings`) and what stays, the rest of the plan fixed around it. One request; the answer applied as it is, its
 *  findings logged (the repair's scores judge it). `chosen` null: no answer (`stop`: the model stopped). `candidates`: each
 *  meal's, by meal name. */
export async function chooseUnit(o: ChooseDeps, unit: { id: string; findings: string[]; keep?: string[]; only_for?: string }[]):
  Promise<{ chosen: Map<string, Choice> | null; why: string[]; stop: ModelResult | null; candidates: Map<string, Candidate[]> }> {
  const p = prepare(o);
  const candidates = new Map([...p.infos].map(([k, v]) => [k, v.candidates]));
  const asked = unit.filter((u) => p.days.has(u.id)).map((u) => { const day = p.days.get(u.id)!.day;
    return { ...day, findings: uniq([...(day.findings ?? []), ...u.findings]), ...(u.keep?.length ? { keep: u.keep } : {}), ...(u.only_for ? { only_for: u.only_for } : {}) }; });
  if (!asked.length) return { chosen: null, why: ["nothing to ask"], stop: null, candidates };
  const input = inputFor(p.infos, asked, o.around(), Math.max(0, o.newBudget - (o.usedNew?.size ?? 0)), o.change);
  const r = await o.ask(choiceRequest(input));
  if (!answeredAny(r)) return { chosen: null, why: [r.ok ? "no meal answered" : `no answer (${r.code})`], stop: stopOf(r), candidates };
  const { chosen, findings, unanswered } = readChoice(o.w, input, r);
  if (!chosen.size) return { chosen: null, why: [...unanswered].map(([id, x]) => `${id}: ${x}`), stop: null, candidates };
  logFindings(o, joinFindings(findings, pastBudget(p, chosen, o.newBudget, new Set(o.usedNew ?? []))), chosen);
  return { chosen, why: [], stop: null, candidates };
}
