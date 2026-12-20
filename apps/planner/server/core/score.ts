// The LLM scorer of 5.6 (one call on the criteria of that cycle), kept as the scorer some core tests fake (PLANNER_SCORER=llm): its
// answer is read into the plan scorer's items (decide.ts, 5.7.0-beta.8): one item per meal (a meal fails when any of its plates
// fails, its plates' reasons together), variety, and each need. It asks nothing about cooking sessions (owner, 20 Dec: the cook
// question was dropped from the interview). This file also holds what every scorer shares: the scores' shape, the input, and how
// the loop reads a scoring (failing items, the quality total for ties, the meals to change with their reasons).
import type { Ask, Asked } from "./ask";
import { dishesText, nameOf, needsText, planningText } from "./context";
import { findingsSection } from "./findings";
import { addedNote, baselineNote, DESCRIBED_MEAL, familyWordsAt, PORTION_SANE, plateNumbersNote, portionChangeNote, targetsText, type DayNumbers, type DishNumbers, type Nutrient } from "./nutrition";
import { lineage, needsFor, platesFor, presentAt } from "./presence";
import { allNeeds, mealKey, type Household, type PlannedMeal } from "./types";

/** What an item judges: one meal (all its plates), the change asked (the ask), variety across the plan's days, one person's target,
 *  or one saved need (the 5.6 LLM scorer's checklist only). */
export type ItemKind = "meal" | "ask" | "variety" | "target" | "need";
/** One item's verdict, keyed by the id code gave it (a meal's key, "ask", "variety", a target's person and nutrient, a need's id):
 *  `ok` false when it fails, `why` and what to `change` from the same answer, `meals` the meals to change when it fails (a meal item
 *  its own), `quality` 0 to 4 for a meal (ties only), `who` the person a target item is about. */
export type Verdict = { id: string; kind: ItemKind; ok: boolean; why: string; change: string; meals: string[]; quality: number | null; who?: string;
  /** A target item's meals the scorer itself named (fix round 6, ruling 5), before any fallback: code sends them back too. */
  named?: string[] };
export type Scores = { items: Verdict[] };

export const SCORE_SYSTEM = `You check an Indian family's planned meals, honestly, as someone who cooks for this family would see them. Judge
three things and return JSON. Judge only from the household and the plan given (the family's own words first); never assume more.

1. meals: for each meal under "Plates to score", the plate of every person eating it (listed with their plate and the needs that
   hold for them there). Judge each person on their own: is it a complete meal for them as this family eats it (their own words
   about the meal define complete: a roti and sabzi lunch can be complete without dal; someone skipping roti for health still has a
   full plate)? Do its dishes go well together on one plate (dishes nobody would serve together are not compatible, unless the family
   eats them so)? Does it keep that person's needs, and every hard need that holds for them that day (diet, allergy, health, a fast,
   a box that must travel well)? A dish that suits someone else, who is not at this meal, but goes against this person's needs
   (a ghee-rich paratha for an adult on low oil and high protein) scores low for them. Is every dish one specific dish someone can
   cook from its name? A category of food ("Dal": which dal?, "Sabzi", "Usual sabji", "Curry", "Rice dish", "Salad") fails the
   plate; why names it and asks for a specific dish ("Moong dal", "Bhindi sabzi"). During a fast the plate is what the fast
   allows; accompaniments alone are no plate. Check the plate against every need listed for that person, one by one,
   in its own words: "plain phulka or chapati" is broken by a missi roti or a paratha on their plate; a person's usual dish at a
   meal ("oats in the morning") is kept only when it is on their plate, as their own dish beside the family's. Someone
   listed with no plate at a meal they fast through keeps their fast; someone with no plate who should eat there fails. A
   standing need is kept by the dishes themselves and needs no note: a plate with no note is fine, and why never asks for a
   note ("less spicy", "less salt"): it names the dish to change or set aside for them. A note is only for what is different on that plate at
   that meal (their own dish, or a one-off instruction for this meal); a note that only restates a standing need ("less oil",
   "extra ghee on her chapati"), a prep step or a cooking tip is a minor issue: score the plate a little lower, never fail it for
   that alone. ${DESCRIBED_MEAL} ${PORTION_SANE} who: the person's id as listed. score 0 to 10 (10: complete, goes together, keeps
   their needs; 0: not a meal for them), ok false when it fails, why.
2. variety: the whole plan with the recent meals. What the family said must come back comes as often as they said: never a fault,
   and a required repeat that comes less often than said is a problem. Their everyday staple (the roti or rice they eat at every
   meal) is no repeat. Dishes named in a meal's usual words (the family's own words for what that meal is, such as
   a bread or rice) repeat on that meal by design: that is never a variety failure, however many days in a row, and only the
   other dishes are judged for repeats. Everything else varies: no dish or main vegetable again too soon (a sabzi or a dal twice in three days is
   too soon), never at two meals of one day, never on back-to-back days, no main food twice in a day, no dish they swapped out
   coming back. A dish the family keeps for a set day ("Friday is khichdi night") comes on that day, not on others. Go
   through every repeat in the findings and judge each one. score 0 to 10, ok, why naming each repeat that is a
   problem, and meals: the meals best changed, only from "Meals that may change" (of a repeat between a meal that may change and
   one that may not, name the one that may change).
3. needs: every need on the checklist (each with its id and whose it is), met or not by the plan as a whole, why, and meals: where
   it is broken (for one not met, the meals best changed to meet it).

Meals are written as "YYYY-MM-DD Meal". "why" is for the planner: say exactly what is wrong and what would fix it. Findings come
from code: automatic observations (a rule a dish breaks, a target's day totals, a repeat), never verdicts: you decide whether each
one fails the plate or meal it names. A meal shown with how it was before this change fails the plate of anyone whose plate changed
in a way nobody asked for (what the family asked, and what that meal's findings need, count as asked).`;

const KEYS = { type: "array", items: { type: "string" } };
const FINDING = { type: "object", properties: { score: { type: "number" }, ok: { type: "boolean" }, why: { type: "string" }, meals: KEYS }, required: ["score", "ok", "why", "meals"] };
export const SCORE_SCHEMA = {
  type: "object",
  properties: {
    meals: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" },
      plates: { type: "array", items: { type: "object", properties: { who: { type: "string" }, score: { type: "number" }, ok: { type: "boolean" }, why: { type: "string" } },
        required: ["who", "score", "ok", "why"] } } }, required: ["date", "meal", "plates"] } },
    variety: FINDING,
    needs: { type: "array", items: { type: "object", properties: { id: { type: "string" }, met: { type: "boolean" }, why: { type: "string" }, meals: KEYS },
      required: ["id", "met", "why", "meals"] } },
  },
  required: ["meals", "variety", "needs"],
};

/** One of code's findings on a meal (loop.ts): `who` the person whose plate it is about, null for the meal as a whole. */
export type Note = { key: string; who: string | null; text: string };
/** `toScore`: the meals judged, every round the same (the meals in the run's scope); `changeable`: the meals a failure may name
 *  for change; `findings`: code's variety findings across the plan's days; `notes`: code's findings on each meal (a hard rule, a
 *  dish taken off still there, new dishes past the allowance); `changes`: each changed meal's "what changed" line against the plan
 *  before the request, portions included, by key; `change`: what the family asked, in their words. */
export type ScoreInput = { household: Household; plan: PlannedMeal[]; history: PlannedMeal[]; toScore: PlannedMeal[]; changeable: string[]; findings: string[];
  notes?: readonly Note[]; changes?: Readonly<Record<string, string>>; change?: string;
  /** What the family asked for at a meal, by its key ("2026-12-05 Breakfast"): their word for that meal outranks the usual. */
  wants?: Record<string, string>;
  /** The dishes the family asked to take off a meal, by its key: never on any plate of it. */
  removed?: Record<string, readonly string[]>;
  /** Tracked people's dish numbers (nutrition.ts): plates show their numbers and targets. Absent: no numbers anywhere. */
  numbersOf?: (dish: string) => DishNumbers | null;
  /** Tracked people's days before this change (the plan before the request; for a new plan, the run's first plan): each target is
   *  judged on whether this change lowered the day. */
  baseDays?: readonly DayNumbers[];
  /** When the family was told a person's target is not reachable with their meals, else null. */
  told?: (who: string, nutrient: Nutrient) => string | null;
  /** The family's own saved dishes (the dish book's). */
  dishes?: readonly string[];
  /** Meals whose item is unchanged since an earlier scoring this run (fix round 3: dishes, portions and context the same), by key,
   *  with that verdict: carried as it was, never asked again. */
  known?: ReadonlyMap<string, Verdict>;
  /** A new plan (a first or week plan: no change asked, no meal asked for): its variety is always asked, over the whole week, any
   *  meal that may change open to it (fix round 6, ruling 3). Not given: a plan with no change. */
  fresh?: boolean;
  /** A change run's variety findings already in the plan before the request: context, never a failure now (fix round 3). */
  findingsBefore?: readonly string[];
  /** A revise round's variety findings among meals it did not change: the kept plan's, context (fix round 4, ruling 3). */
  findingsKept?: readonly string[];
  /** The kept plan's failing variety verdict, carried when a repeat it named is still there among unchanged meals (ruling 3). */
  varietyKnown?: Verdict;
  /** Target verdicts carried while that target's day numbers are unchanged since an earlier scoring, by key (ruling 6). */
  knownTargets?: ReadonlyMap<string, Verdict>;
  /** Meals a revise changed because another failing item asked for it (variety, a target, the meal's own check), by key, with
   *  which: never charged to the ask (fix round 3). */
  askedBy?: Readonly<Record<string, string>>;
  /** What the planner left out of the change, with its reason (fix round 3: a like left out only for a rule or target). */
  leftOut?: readonly { what: string; why: string }[] };

/** The family's own ask for a meal, and what they took off it, as a scorer reads it: for that meal only, what they asked beats the
 *  standing needs ("egg curry on weekends", each person's boiled eggs); the needs stay for every other meal. */
export const wantText = (want: string | undefined, removed: readonly string[] = []): string =>
  (want ? ` The family asked for this meal: "${want}"; what they asked is right for it, and beats standing needs for this meal only, except hard needs (allergy, diet, health, a fast), which still hold on that person's plate.` : "")
  + (removed.length ? ` Removed here: ${removed.join(", ")}, never on any plate of this meal; what they asked beats standing needs for this meal only, except hard needs (allergy, diet, health, a fast), which still hold on that person's plate.` : "");

/** A meal's plates to score, one per person eating it, each with the needs that hold for them there; someone listed for the meal
 *  with no plate (a fast through it) is shown as having none. */
export function platesText(h: Household, m: PlannedMeal, numbersOf?: (dish: string) => DishNumbers | null, notes: readonly Note[] = [], before?: string): string {
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plates = platesFor(m, present, h.tree);
  const needs = (who: string) => needsFor(h.tree, who, present, m.date, m.meal).map((x) => x.text).join("; ") || "none said";
  const found = (who: string) => notesFor(h, notes, mealKey(m), who);
  return [`${mealKey(m)}:`, ...present.map((e) => {
    const p = plates.find((x) => x.who === e.who);
    const shown = p ? plateNumbersNote(m, h, e.who, numbersOf) : "";
    const plate = p ? `${p.dishes.join(", ")}${p.note ? ` [${p.note}]` : ""}${portionChangeNote(m, h, e.who, numbersOf)}${addedNote(m, h, e.who)}${shown}` : "no plate at this meal";
    const aims = numbersOf ? targetsText(h, e.who) : "";
    const words = familyWordsAt(needsFor(h.tree, e.who, present, m.date, m.meal), m.meal);
    const f = found(e.who);
    return `  - ${e.who} (${nameOf(h.tree, e.who)}${p?.packed ? ", packed" : ""}): ${plate} | needs: ${needs(e.who)}${words.length ? ` | the family's own words about this meal: ${words.map((q) => `"${q}"`).join("; ")}` : ""}${aims ? ` | Their nutrition targets: ${aims}` : ""}${f.length ? ` | code found: ${f.join(" ")}` : ""}`;
  }), ...(before ? [`  before this change: ${before}`] : [])].join("\n");
}

/** Code's findings on one meal that are about a person's plate: the meal's own (no one named), theirs, and their groups'. */
export function notesFor(h: Pick<Household, "tree">, notes: readonly Note[], key: string, who: string): string[] {
  const line = new Set(lineage(h.tree, who).map((n) => n.id));
  return [...new Set(notes.filter((n) => n.key === key && (n.who === null || line.has(n.who))).map((n) => n.text))];
}

/** Each soft nutrient wish's numbers, before it and on the plan now (nutrition.ts baselineNote), for the needs checklist: the
 *  LLM scorer saw none (round 14 fix 8, live run 13: "eat a bit lighter" judged met on an unchanged plan). None: nothing. */
function wishNumbers(i: ScoreInput): string[] {
  const lines = allNeeds(i.household).flatMap((n) => { const t = baselineNote(i.household, n, i.plan, i.numbersOf).trim(); return t ? [`- ${n.id}: ${t}`] : []; });
  return lines.length ? ["Numbers for the wishes about a nutrient (code's, per day):", ...lines, ""] : [];
}

export function scorePrompt(i: ScoreInput): { system: string; user: string; schema: object } {
  const user = [
    "Household (the needs are in the checklist below):", planningText(i.household, { needs: false }), "",
    "The plan (each meal's dishes; the plates to score are below):", dishesText(i.plan), "",
    "Recent meals (history):", dishesText(i.history), "",
    ...(i.change ? [`What the family asked now: "${i.change}"`, ""] : []),
    "Plates to score:", i.toScore.length ? i.toScore.filter((m) => m.status === "cook").map((m) => platesText(i.household, m, i.numbersOf, i.notes, i.changes?.[mealKey(m)]) + wantText(i.wants?.[mealKey(m)], i.removed?.[mealKey(m)])).join("\n") : "(none: their scores are known)", "",
    "Needs checklist:", needsText(i.household), "",
    ...wishNumbers(i),
    "Meals that may change:", i.changeable.join(", ") || "(none)", "",
    ...findingsSection(i.findings),
  ].join("\n");
  return { system: SCORE_SYSTEM, user, schema: SCORE_SCHEMA };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(10, v)) : 0);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const keys = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** A way of scoring a range: the plan scorer (decide.ts) or the 5.6 LLM scorer (scoreStep). One run uses the one it was set to. */
export type Scorer = (i: ScoreInput) => Promise<Asked<Scores>>;

/** The 5.6 LLM scorer: one call, its answer read into items. */
export const llmScorer = (ask: Ask): Scorer => (i) => scoreStep(ask, i);

type LlmPlate = { who?: unknown; score?: unknown; ok?: unknown; why?: unknown };
type LlmAnswer = { meals?: { date?: unknown; meal?: unknown; plates?: LlmPlate[] }[]; variety?: { score?: unknown; ok?: unknown; why?: unknown; meals?: unknown };
  needs?: { id?: unknown; met?: unknown; why?: unknown; meals?: unknown }[] };
/** The 5.6 scorer's answer as items: a meal fails when any plate fails (its quality the plates' mean, 0 to 4); variety; each need. */
export function llmItems(j: LlmAnswer): Scores {
  const items: Verdict[] = [];
  for (const m of Array.isArray(j.meals) ? j.meals : []) {
    const key = `${str(m?.date)} ${str(m?.meal)}`;
    const plates = (Array.isArray(m?.plates) ? m.plates : []).map((p) => ({ who: str(p?.who), score: num(p?.score), ok: p?.ok === true, why: str(p?.why) }));
    const bad = plates.filter((p) => !p.ok);
    items.push({ id: key, kind: "meal", ok: !bad.length, why: bad.map((p) => `${p.who}: ${p.why}`).join(" "), change: "", meals: [key],
      quality: plates.length ? (plates.reduce((a, p) => a + p.score, 0) / plates.length) * 0.4 : null });
  }
  const v = j.variety;
  items.push({ id: "variety", kind: "variety", ok: v?.ok === true, why: str(v?.why), change: "", meals: v?.ok === true ? [] : keys(v?.meals), quality: null });
  for (const x of Array.isArray(j.needs) ? j.needs : []) items.push({ id: str(x?.id), kind: "need", ok: x?.met === true, why: str(x?.why), change: "", meals: x?.met === true ? [] : keys(x?.meals), quality: null });
  return { items };
}

export async function scoreStep(ask: Ask, i: ScoreInput): Promise<Asked<Scores>> {
  const r = await ask<LlmAnswer>("score", scorePrompt(i));
  if (!r.ok) return r;
  return { ok: true, json: llmItems(r.json) };
}

/** How many items a scoring fails: a failing meal counts once, then the ask, variety, each target (and a 5.6 need). The keep rule's
 *  first measure (owner, 20 Dec). */
export const failingCount = (s: Scores): number => s.items.filter((x) => !x.ok).length;

/** The meals' quality, 0 to 1 (the mean of each meal's 0 to 4): only to break a tie between rounds with as many failing items.
 *  No meal with a quality: 1. */
export function total(s: Scores): number {
  const q = s.items.filter((x) => x.kind === "meal" && x.quality !== null).map((x) => x.quality! / 4);
  return q.length ? q.reduce((a, b) => a + b, 0) / q.length : 1;
}

/** A failing item's reason for the planner: why, then what to change (the same answer's). */
export const reasonOf = (x: Pick<Verdict, "why" | "change">): string => [x.why, x.change ? `What to change: ${x.change}` : ""].filter(Boolean).join(" ");

/** Every meal a failing item names, with its reasons, by meal key: what revise gets. */
export function failing(s: Scores): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const x of s.items.filter((y) => !y.ok)) {
    const why = reasonOf(x);
    if (why) for (const k of x.meals) out.set(k, [...(out.get(k) ?? []), x.kind === "target" ? `a target: ${why}` : x.kind === "ask" ? `the change asked: ${why}` : x.kind === "variety" ? `variety: ${why}` : why]);
  }
  return out;
}

/** Does anything fail at all (a failure tied to no meal included). */
export const anyFails = (s: Scores): boolean => s.items.some((x) => !x.ok);

/** The scores in a few lines, for the planner's log (internal, never shown to the family). */
export function scoresLog(s: Scores, tree: Household["tree"]): string {
  // A reason kept whole up to 400 characters (live run 8: cut at 90, it could be read only in the db).
  const short = (w: string) => (w.length > 400 ? `${w.slice(0, 397)}...` : w);
  return s.items.map((x) => `${x.kind} ${x.id}${x.who ? ` (${nameOf(tree, x.who)})` : ""}${x.quality !== null ? ` ${Math.round(x.quality * 10) / 10}` : ""}: ${x.ok ? "pass" : `FAIL (${short(reasonOf(x))})${x.meals.length ? ` at ${x.meals.join(", ")}` : ""}`}`).join("\n");
}
