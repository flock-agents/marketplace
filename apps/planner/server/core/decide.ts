// The decision scorer: the same four criteria as the LLM scorer (score.ts), asked of Flock's decision model (one pass, a level or
// a yes-probability per question, no text). Code's findings on a meal (loop.ts: a rule a dish breaks, a target's day totals, a
// dish taken off still there, a slot list, the new dishes) are read into that meal's plate questions as text, never as verdicts;
// a changed meal also gets one check of its own: did it change something the family did not ask for (owner, 20 Dec). Every
// question is narrowed to what it judges:
//   - meal questions: each present person's plate at each meal (a score, with only that person's plate and the plate needs that
//     hold for them there: their own and their groups', scoped by meal and dates in presence.ts, and a need about a dish only
//     when that dish is on their plate), each plate need at each meal it holds at (yes or no, with the plates of the people it
//     holds for), and each cooking session's effort against the cook's time;
//   - range questions, on a window view (the recent days and the planned days, as dates, meals and dishes) with code's findings
//     (automatic observations, not rules): variety, and each range need (how often, repeats).
// Every state carries the family's usual food (slots' usual words and range needs), so a plate is judged as this family eats and
// variety against what they expect to repeat. Plate questions never judge range needs. Each kind goes in as few calls as the decision model's question cap allows, in
// parallel. The decision model gives no reasons, so one small text call writes short reasons for the items below the household's
// bars only (types.ts Bars), with the meals to change; when everything passes there is no text call. The answer has the LLM
// scorer's shape, so the loop and the reply are the same. A decision model that is not there is said plainly, never another scorer.
import { addDays, weekdayOf } from "../dates";
import type { Decide, DecisionAnswer, DecisionQuestion } from "../model";
import type { Ask, Asked } from "./ask";
import { dishesLine, nameOf, needsText, needText } from "./context";
import { findingsSection } from "./findings";
import { addedNote, baselineNote, DESCRIBED_MEAL, familyWordsAt, PORTION_SANE, plateNumbersNote, portionChangeNote, targetsText, type DishNumbers } from "./nutrition";
import { needsFor, platesFor, presentAt } from "./presence";
import { notesFor, wantText, type Finding, type MealScore, type Note, type Scorer, type ScoreInput, type Scores } from "./score";
import { allNeeds, DEFAULT_BARS, holdsFor, mealKey, scopeOf, type Bars, type Household, type Need, type PlannedMeal } from "./types";

/** The most questions the decision model takes in one call (Flock's System One check). */
export const MAX_QUESTIONS = 20;
/** How many recent days the range questions see before the planned days. */
export const WINDOW_DAYS = 7;

/** The levels, lowest first (0 to 4). */
export const PLATE_LEVELS = ["breaks a need of theirs, or is not a meal for them", "incomplete for them, or its dishes do not go together",
  "acceptable, with a small issue", "good", "fits them well: complete, goes together, keeps their needs"];
export const SESSION_LEVELS = ["cannot be done in the time that cook has", "too much for that time", "tight but doable", "fits", "fits easily"];
export const VARIETY_LEVELS = ["a repeat that is clearly a problem (same day, back-to-back days, or a dish they swapped out)",
  "repeats something too soon", "a little repetitive", "varied", "varied, with the repeats they asked for"];
const TOP = 4;

export const MEAL_GUIDE = `How to judge one meal of an Indian family's plan, as someone who cooks for them would see it (the family's own words first):
- A plate is one person's plate at one meal. It is complete as this family eats that meal (their own words for the meal define
  complete), its dishes go together, it keeps the needs listed for that person there, and every dish is one specific dish someone
  can cook from its name (a category such as "Dal", "Sabzi" or "Curry" fails the plate). During a fast the plate is what the fast
  allows. A note that only restates a standing need is a small issue, never a failure. ${PORTION_SANE} Judge only the
  plate and needs given.
- ${DESCRIBED_MEAL}
- A need is kept at a meal when the plates it holds for keep it. A need that does not apply on that day or at that meal is kept.
- A cooking session is the meals one cook makes in one go. Its effort is judged by what its dishes share (a variation from the
  same dough, batter or pot adds little), against the time the family said that cook has.`;

export const RANGE_GUIDE = `How to judge an Indian family's meals across days (the recent days and the planned days are listed below):
- Variety: what the family said must come back is never a fault; their everyday staple (the roti or rice at every meal) is no
  repeat; dishes named in a meal's usual words (below) repeat on that meal by design and are never a variety failure, however many days
  in a row; otherwise no dish or main vegetable again too soon, never twice in one day, never on back-to-back days, no dish they
  swapped out coming back.
- A need about how often something comes is judged on the days shown, as far as they go: it is broken only when these days go
  against it (too often, too soon, or a day it was promised for passes without it), never for what later days may still bring.`;

type Group = "meal" | "range";
/** One question and what it is about: `ref` is the plate's person or the need's id; `meals` the meals it covers. */
export type Item = { name: string; group: Group; kind: "plate" | "session" | "variety" | "need"; ref: string; text: string; meals: string[]; question: DecisionQuestion };
type Session = { date: string; cook: string; time: string; meals: PlannedMeal[] };
type Reason = { why: string; meals: string[] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const at = (m: Pick<PlannedMeal, "date" | "meal">) => `${weekdayOf(m.date)} ${mealKey(m)}`;

/** The cooking sessions of a plan: one cook's visit on one date (the routine's visit that makes the meal), else one cook's meals
 *  that date. */
export function sessionsOf(h: Household, plan: PlannedMeal[]): Session[] {
  const out = new Map<string, Session>();
  for (const m of plan.filter((x) => x.status === "cook")) {
    const cook = m.cook?.trim() || "whoever cooks";
    const visit = h.routine.cooks.findIndex((v) => same(v.cook, cook) && v.meals.some((x) => same(x, m.meal)));
    const key = `${m.date}|${cook}|${visit}`;
    const s = out.get(key) ?? { date: m.date, cook, time: h.routine.cooks[visit]?.time ?? "", meals: [] };
    s.meals.push(m);
    out.set(key, s);
  }
  return [...out.values()];
}

/** What the family generally eats at a meal, in their words. */
const usualAt = (h: Household, meal: string): string => h.routine.meals.find((s) => same(s.name, meal))?.usual?.trim() ?? "";

/** The meal questions of one meal: a plate per present person and a yes-or-no per plate need that holds for any of them there. */
/** The ref of the check that a meal gives what the family asked for it (not a saved need: it lives only in this run's scores). */
export const ASKED_PREFIX = "asked:";
/** The ref of the check that a changed meal changed nothing the family did not ask for (owner, 20 Dec; this run's scores only). */
export const UNASKED_PREFIX = "unasked:";

function mealItems(h: Household, m: PlannedMeal, want: string | undefined, add: (it: Omit<Item, "name">) => void, numbersOf?: (dish: string) => DishNumbers | null, plan: PlannedMeal[] = [m],
  more: { notes?: readonly Note[]; before?: string; change?: string } = {}): void {
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plates = platesFor(m, present, h.tree);
  const usual = usualAt(h, m.meal);
  // Only the plate needs that hold for this person here: their meals and dates (presence.ts) and, for a need about a dish, that
  // dish on their plate (types.ts holdsFor).
  const needsOf = (p: (typeof plates)[number]) => needsFor(h.tree, p.who, present, m.date, m.meal).filter((x) => scopeOf(x) === "plate" && holdsFor(x, p.dishes));
  const plateText = (p: (typeof plates)[number]) => `${nameOf(h.tree, p.who)}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ") || "(nothing)"}${p.note ? ` [${p.note}]` : ""}`;
  /** The family's own words about this person's meal (owner, 17 Dec), quoted: a range need naming the meal included. */
  const ownWords = (who: string) => { const w = familyWordsAt(needsFor(h.tree, who, present, m.date, m.meal), m.meal); return w.length ? ` The family's own words about ${nameOf(h.tree, who)}'s ${m.meal}: ${w.map((q) => `"${q}"`).join("; ")}.` : ""; };
  for (const p of plates) {
    const shown = plateNumbersNote(m, h, p.who, numbersOf);
    const found = notesFor(h, more.notes ?? [], mealKey(m), p.who);
    const text = `${nameOf(h.tree, p.who)}'s plate at ${at(m)}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ") || "(nothing)"}${p.note ? ` [${p.note}]` : ""}${portionChangeNote(m, h, p.who, numbersOf)}${addedNote(m, h, p.who)}${shown}${found.length ? `. Code found: ${found.join(" ")}` : ""}`;
    const aims = numbersOf ? targetsText(h, p.who) : "";
    add({ group: "meal", kind: "plate", ref: p.who, text, meals: [mealKey(m)], question: { type: "score", criteria: PLATE_LEVELS,
      instructions: `${text}.${usual ? ` What this family generally eats at ${m.meal}: ${usual}.` : ""}${ownWords(p.who)} Their needs here: ${needsOf(p).map((x) => x.text).join("; ") || "none said"}.${aims ? ` Their nutrition targets: ${aims}.` : ""}${wantText(want)} Is this the kind of food this family eats, and how well does this plate fit them?` } });
  }
  // A changed meal: did it change something the family did not ask for (owner, 20 Dec: the scorer sees a change nobody asked for)?
  if (more.before !== undefined) add({ group: "meal", kind: "need", ref: `${UNASKED_PREFIX}${mealKey(m)}`, text: `the change at ${at(m)} (before: ${more.before})`, meals: [mealKey(m)],
    question: { type: "noul", instructions: `At ${at(m)}, before this change: ${more.before}. Now: ${plates.map(plateText).join("; ")}.${more.change ? ` The family asked: "${more.change}".` : ""}${want ? ` For this meal they asked: "${want}".` : ""} Code's findings here: ${notesFor(h, more.notes ?? [], mealKey(m), "").join(" ") || "none"}. Did this meal change only what the family asked for or what its findings need, and nothing else?` } });
  // What the family asked for this meal is a check of its own (live 8 Dec: "change Thursday's dinner to something with paneer"
  // came back khichdi, said as updated): a meal that does not give it fails, so the revise round changes it and the reply says so.
  if (want) add({ group: "meal", kind: "need", ref: `${ASKED_PREFIX}${mealKey(m)}`, text: `what the family asked for at ${at(m)}: "${want}"`, meals: [mealKey(m)],
    question: { type: "noul", instructions: `At ${at(m)}, the plates: ${plates.map(plateText).join("; ")}. The family asked for this meal: "${want}". Does the meal give them what they asked?` } });
  const byNeed = new Map<string, { need: Need & { node: string }; plates: typeof plates }>();
  for (const p of plates) for (const x of needsOf(p)) {
    const e = byNeed.get(x.id) ?? { need: x, plates: [] };
    e.plates.push(p);
    byNeed.set(x.id, e);
  }
  for (const { need, plates: on } of byNeed.values()) {
    const text = `the need ${needText(h, need)} at ${at(m)}`;
    add({ group: "meal", kind: "need", ref: need.id, text, meals: [mealKey(m)], question: { type: "noul",
      instructions: `At ${at(m)}, the plates: ${on.map(plateText).join("; ")}. The need: ${needText(h, need)}.${baselineNote(h, need, plan, numbersOf)} Is this need kept at this meal?` } });
  }
}

/** Every question for a range, in order: meals (plates and plate needs), sessions, variety, range needs. */
export function decisionItems(i: ScoreInput): Item[] {
  const h = i.household;
  const items: Item[] = [];
  const add = (it: Omit<Item, "name">) => items.push({ ...it, name: `${it.kind}_${items.length}` });
  for (const m of i.toScore) mealItems(h, m, i.wants?.[mealKey(m)], add, i.numbersOf, i.plan, { notes: i.notes, before: i.before?.[mealKey(m)], change: i.change });
  for (const s of sessionsOf(h, i.plan)) {
    const text = `${s.cook} cooking on ${weekdayOf(s.date)} ${s.date}: ${s.meals.map((m) => `${m.meal}: ${m.dishes.join(", ")}`).join("; ")}`;
    add({ group: "meal", kind: "session", ref: "", text, meals: s.meals.map(mealKey), question: { type: "score", criteria: SESSION_LEVELS,
      instructions: `${text}. The time this cook has: ${s.time || "as the family said"}. How well does this cooking fit that time?` } });
  }
  add({ group: "range", kind: "variety", ref: "", text: "variety across the days", meals: [], question: { type: "score", criteria: VARIETY_LEVELS,
    instructions: "The recent and planned days, with the repeats in the findings: how varied are they, judged against what this family expects to repeat (their usual food) and the repeats they asked for?" } });
  for (const x of allNeeds(h).filter((n) => scopeOf(n) === "range")) {
    add({ group: "range", kind: "need", ref: x.id, text: `the need ${needText(h, x)}`, meals: [], question: { type: "noul",
      instructions: `The need ${needText(h, x)}.${baselineNote(h, x, i.plan, i.numbersOf)} Do the days shown keep it?` } });
  }
  return items;
}

/** The days the range questions see: the last WINDOW_DAYS of history and the plan, one line a meal with its weekday. */
export function windowText(i: Pick<ScoreInput, "plan" | "history">): string {
  const first = i.plan.map((m) => m.date).sort()[0] ?? "";
  const recent = i.history.filter((m) => !first || m.date >= addDays(first, -WINDOW_DAYS));
  const lines = (ms: PlannedMeal[]) => [...ms].sort((a, b) => a.date.localeCompare(b.date)).map((m) => `${weekdayOf(m.date)} ${dishesLine(m)}`);
  const planned = lines(i.plan);
  return ["Recent days:", ...(recent.length ? lines(recent) : ["(none)"]), "", "Planned days:", ...(planned.length ? planned : ["(none)"])].join("\n");
}

/** The family's usual food and patterns, in their words: each slot's usual and every range need. One line a slot or pattern. */
export function usualFoodText(h: Household): string {
  const slots = h.routine.meals.filter((m) => m.usual?.trim()).map((m) => `${m.name}: ${m.usual!.trim()}`);
  const patterns = allNeeds(h).filter((x) => scopeOf(x) === "range").map((x) => x.text);
  return ["The family's usual food (what they normally eat and expect to repeat):", ...[...slots, ...patterns].map((l) => `- ${l}`)].join("\n");
}

/** Each group's state: the guide and the family's usual food; a range question also sees the window and the findings. */
export const decisionState = (group: Group, i: ScoreInput): string =>
  (group === "meal" ? [MEAL_GUIDE, "", usualFoodText(i.household)] : [RANGE_GUIDE, "", usualFoodText(i.household), "", windowText(i), "", ...findingsSection(i.findings)]).join("\n");

export const REASONS_SYSTEM = `A family's meal plan was checked and the items listed failed. For each item, say in one or two plain sentences exactly
what is wrong and what would fix it, for the planner who will change those meals, and list the meals to change (as "YYYY-MM-DD
Meal"): for effort and variety only meals from "Meals that may change"; for a need, the meals that break it. Do not score anything
and do not judge items not listed. Findings come from code: automatic observations, not rules, and may be wrong. Return JSON.`;
export const REASONS_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  name: { type: "string" }, why: { type: "string" }, meals: { type: "array", items: { type: "string" } } }, required: ["name", "why", "meals"] } } }, required: ["items"] };

/** An answer as its value: a score question's level (0 to 4), a yes-or-no question's chance of yes. */
const valueOf = (a: DecisionAnswer | undefined): number => (a?.type === "noul" ? a.noul : a?.type === "score" ? a.score : 0);

/** Whether an item passes the household's bars. */
export function passes(it: Pick<Item, "kind">, value: number, bars: Bars): boolean {
  const bar = it.kind === "need" ? bars.need : it.kind === "plate" ? bars.plate : it.kind === "session" ? bars.effort : bars.variety;
  return value >= bar;
}
const ratedAs = (it: Item, value: number) => (it.question.type === "score" ? `rated "${it.question.criteria[Math.round(value)]}"` : "not kept");

/** Questions in groups the decision model takes. */
const batches = <T>(xs: T[], n = MAX_QUESTIONS): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, k) => xs.slice(k * n, (k + 1) * n));

/** Every item's value from the decision model: each group in the fewest calls, all in parallel. */
export async function askDecisions(decide: Decide, i: ScoreInput, items: Item[]): Promise<Asked<Map<string, number>> & { calls: number }> {
  const groups = (["meal", "range"] as const).flatMap((g) => batches(items.filter((it) => it.group === g)).map((part) => ({ g, part })));
  const answered = await Promise.all(groups.map(({ g, part }) =>
    decide({ state: decisionState(g, i), questions: Object.fromEntries(part.map((it) => [it.name, it.question])), task: "plan", purpose: "score" })));
  for (const r of answered) if (!r.ok) return { ok: false, code: r.code, message: `The decision model could not score the plan: ${r.message}`, calls: answered.length };
  const answers: Record<string, DecisionAnswer> = Object.assign({}, ...answered.map((r) => (r.ok ? r.answers : {})));
  return { ok: true, json: new Map(items.map((it) => [it.name, valueOf(answers[it.name])])), calls: answered.length };
}

export function decisionScorer(decide: Decide, ask: Ask, log: (line: string) => void = () => {}): Scorer {
  return async (i: ScoreInput): Promise<Asked<Scores>> => {
    const bars = { ...DEFAULT_BARS, ...i.household.bars };
    const items = decisionItems(i);
    const started = Date.now();
    const r = await askDecisions(decide, i, items);
    if (!r.ok) {
      log(`decide: the decision model did not answer (${r.code}): ${r.message}`);
      return { ok: false, code: r.code, message: r.message };
    }
    const value = r.json;
    const below = items.filter((it) => !passes(it, value.get(it.name)!, bars));
    log(`decide: ${items.length} questions in ${r.calls} call(s), ${below.length} below the bar (${Date.now() - started}ms)`);
    if (!below.length) return { ok: true, json: scoresOf(i.household, items, value, bars, new Map()) };

    const why = await ask<{ items?: { name?: string; why?: string; meals?: string[] }[] }>("reasons", { system: REASONS_SYSTEM, schema: REASONS_SCHEMA,
      user: [windowText(i), "", ...findingsSection(i.findings), "Needs:", needsText(i.household), "", "Meals that may change:", i.changeable.join(", ") || "(none)", "",
        "Failed items (name: what, how it was rated):", ...below.map((it) => `- ${it.name}: ${it.text} (${ratedAs(it, value.get(it.name)!)})`)].join("\n") });
    if (!why.ok) return { ok: false, code: why.code, message: `The reasons for what failed could not be written: ${why.message}` };
    const reasons = new Map<string, Reason>();
    for (const x of why.json.items ?? []) if (x?.name) reasons.set(x.name, { why: String(x.why ?? "").trim(), meals: Array.isArray(x.meals) ? x.meals.map(String) : [] });
    return { ok: true, json: scoresOf(i.household, items, value, bars, reasons) };
  };
}

/** The answers in the LLM scorer's shape: each level in tenths, whether it passes the bars, and for a failure its reasons and the
 *  meals to change (the reasons' meals, else the item's own). A need is met when every question about it passes; one asked
 *  nowhere (it held at no meal scored) is met. */
export function scoresOf(h: Household, items: Item[], value: Map<string, number>, bars: Bars, reasons: Map<string, Reason>): Scores {
  const view = (it: Item) => {
    const v = value.get(it.name)!;
    const ok = passes(it, v, bars);
    const r = ok ? undefined : reasons.get(it.name);
    return { score: Math.round((it.kind === "need" ? v : v / TOP) * 100) / 10, ok, why: ok ? "" : r?.why || it.text, meals: r?.meals.length ? r.meals : it.meals };
  };
  const of = (kind: Item["kind"]) => items.filter((x) => x.kind === kind);
  const byMeal = new Map<string, MealScore>();
  for (const it of of("plate")) {
    const key = it.meals[0], sp = key.indexOf(" ");
    const m = byMeal.get(key) ?? { date: key.slice(0, sp), meal: key.slice(sp + 1), plates: [] };
    const v = view(it);
    m.plates.push({ who: it.ref, score: v.score, ok: v.ok, why: v.why });
    byMeal.set(key, m);
  }
  const finding = (it: Item): Finding => view(it);
  const variety = view(of("variety")[0]);
  return {
    meals: [...byMeal.values()],
    sessions: of("session").map(finding),
    variety: { ...variety, meals: variety.ok ? [] : variety.meals },
    needs: [...allNeeds(h).map((x) => {
      const failed = of("need").filter((it) => it.ref === x.id).map(view).filter((v) => !v.ok);
      return { id: x.id, met: !failed.length, why: failed.map((v) => v.why).join(" "), meals: [...new Set(failed.flatMap((v) => v.meals))] };
    }), ...of("need").filter((it) => it.ref.startsWith(ASKED_PREFIX) || it.ref.startsWith(UNASKED_PREFIX)).map((it) => {
      const v = view(it);
      return { id: it.ref, met: v.ok, why: v.ok ? "" : v.why, meals: v.ok ? [] : it.meals };
    })],
  };
}
