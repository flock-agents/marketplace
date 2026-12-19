// The plan scorer (5.7.0-beta.8; owner, 20 Dec: "code finds, the scorer decides"; the rounds eval and the Opus judge). One question
// behind every item: would this family object? Code builds the items and gives each an id; one model call answers every item, each
// with pass or fail, the reason and what to change in the same answer, keyed by that id (never by a name the model writes). An id it
// leaves out is asked once more; still missing, the item passes, with a warning in the log. Minor issues are overlooked.
//   - Each meal (one item a meal, naming whose plate fails): a hard rule broken (code's findings are facts), and each plate against
//     what that person said, the parts this family always has at that meal (their own recent days), how their cuisine pairs dishes,
//     and their usual portion. An empty or leftovers meal is judged too. A quality of 0 to 4 per meal only breaks ties.
//   - The plan: the ask (a change run only: not made, far bigger than their words, or others' food changed when sharing did not need
//     it) and variety (code's findings: a dish, not a staple, more often than in any recent week of theirs).
//   - Each person with a target: their day went down because of this change (code's before and now, with its margin), or a target
//     already told out of reach is chased with oversized or odd plates. Being short is no failure.
// The rubric is principles grounded in the family's own data code passes in (their recent days, saved dishes, words, code's numbers
// and findings): no word lists, dish names or example meals. Pass = no item fails; the loop keeps the round with fewer failing items,
// then the higher quality.
import { dayLabel } from "../dates";
import type { Ask, Asked } from "./ask";
import { dishesLine, nameOf } from "./context";
import { staplesText } from "./findings";
import { addedNote, baselineNote, dayNumbers, familyWordsAt, LABEL, plateNumbers, plateNumbersNote, portionChangeNote, servingsOf, targetsText, tracked, type DayNumbers, type Nutrient, type NutritionTarget } from "./nutrition";
import { needsFor, platesFor, presentAt } from "./presence";
import type { Scorer, ScoreInput, Scores, Verdict } from "./score";
import { allNeeds, holdsFor, mealKey, scopeOf, type Household, type PlannedMeal } from "./types";

/** How many recent days the scorer is shown before the plan: the family's own days are what "always" and "usual" mean. */
export const RECENT_DAYS = 14;
/** The most saved dishes listed. */
const DISHES_SHOWN = 120;

/** Code's margin for a target's day going down (owner, 20 Dec): for protein a mean drop of 4 g a day, or 10 g on one day; for any
 *  other nutrient the same shares of its target (4 and 10 of an 80 g aim). */
export const PROTEIN_MARGIN = { mean: 4, day: 10 } as const;
export const MARGIN_SHARE = { mean: 4 / 80, day: 10 / 80 } as const;
export function marginOf(t: Pick<NutritionTarget, "nutrient" | "min" | "max">): { mean: number; day: number } {
  if (t.nutrient === "protein_g") return { ...PROTEIN_MARGIN };
  const aim = (t.min ?? t.max ?? 0) || 0;
  return { mean: aim * MARGIN_SHARE.mean, day: aim * MARGIN_SHARE.day };
}

export const SCORER_SYSTEM = `You check a family's meal plan as a sensible person who cooks for this family would. Behind every item is
one question: would this family object? Overlook minor issues (a taste nitpick, a slightly unusual combination, a small number off):
fail an item only for what this family would really object to, or for a broken rule or target. Judge from this family's own data
given below (their recent days, their saved dishes, their words, code's numbers and findings), never from a general idea of what a
meal should be. Code's findings and numbers are facts it computed; you decide whether each one makes the item fail.

A meal item fails when:
- a hard rule is broken on any plate (code's hard-rule findings are facts: a hard rule broken is a failure);
- a person's plate goes against what that person, or the family for them, said (their needs and words are given with the plate),
  or does not give what the family asked for that meal. Their words describe the kind of meal they have, not a closed list: a
  dish of the same kind and weight, or one their recent days show them eating at that meal, fits. A wish about a nutrient with no
  number is met over their day and week, never at each meal: one meal low in it is no failure;
- a person's plate misses a part this family always has at that meal: "always" is what their own recent days show at that meal
  for that person, nearly every day, never a general template; a meal the family described for someone (light, small, only one or
  two things) is complete as described;
- the dishes on a plate do not go together the way this family's cuisine serves them: in their cuisine each dish is eaten with a
  certain kind of staple or base, and a dish put with a base it is not eaten with fails, as does a plate whose parts people of
  this cuisine would not serve together;
- a portion is far from that person's usual (their usual is given; a small step is fine);
- an empty or leftovers meal leaves someone without a real meal they would eat then.
Name whose plate fails and why. It is one item for the whole meal: never answer per person.

The ask item (only when the family asked for a change now) fails when the change was not made (judge by code's "what changed" and
numbers: a note on a plate changes no amount), when it is far bigger than their words imply (small words ask for a small change), or
when other people's food changed although cooking one meal for all did not need it. A like that names no meal may be left out when
no meal fits it; that is no failure. A meal changed although nobody asked is judged as a meal like any other, not here.

The variety item is about the dishes that make each meal what it is. It fails when one of them comes at the same meal so often the
family would tire of it: at that meal on about every other day of the week or more, clearly past what their recent days show (code
gives both counts and the meals), or when one meal's days fall into a short cycle of the same two or three meals, or when a dish
comes right after they just had it. A dish spread over different meals of the week tires far less than one at the same meal; a
dish coming once or twice more than in their recent days is the normal give of a week and no failure. Their staples, the bases
and sides eaten alongside the main dish, and repeats they asked for are never repeats.

A target item (one person's daily target) fails when their day went down because of this change: code gives the day totals before
the change (for a new plan, its first version) and now, and whether the drop passes its margin; a drop within the margin is no
failure. It also fails when a target the family was already told is out of reach is chased with oversized portions or odd plates.
Being short is no failure when the family has been told the target is not reachable.

Answer every item id exactly once: why (one or two plain sentences: what is wrong and whose, or why it is fine), fail (true or
false), change (for a failing item: what to change, for the planner who will fix it; else empty), meals (for a failing ask, variety
or target item: the ids of the meals to change), quality (meal items only: 0 to 4 for the meal as a whole, 4 fits everyone well, 2
acceptable, 0 not a meal for them). Return JSON.`;

export const SCORER_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  id: { type: "string" }, why: { type: "string" }, fail: { type: "boolean" }, change: { type: "string" },
  meals: { type: "array", items: { type: "string" } }, quality: { type: ["number", "null"] } }, required: ["id", "why", "fail", "change"] } } }, required: ["items"] };

/** One item to judge: `id` code's (M1.. a meal, ASK, VARIETY, T1.. a target), `key` what the verdict is kept under (the meal's key,
 *  "ask", "variety", "<who>:<nutrient>"), `meals` a meal item's own key, `fallback` the meals to change when a failing plan or
 *  target item names none. */
export type ScoreItem = { id: string; kind: Verdict["kind"]; key: string; text: string; meals: string[]; fallback: string[]; who?: string };

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const r0 = (n: number) => Math.round(n);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A target's distance from its aim on a day: under a minimum, over a maximum. */
const offAim = (t: Pick<NutritionTarget, "min" | "max">, v: number) => (t.min != null ? Math.max(0, t.min - v) : 0) + (t.max != null ? Math.max(0, v - t.max) : 0);

export type TargetCheck = { who: string; target: NutritionTarget; days: { date: string; before: number | null; now: number | null }[];
  meanBefore: number | null; meanNow: number | null; worse: number; worst: { date: string; by: number } | null; drop: boolean; told: string | null };

/** Each tracked person's targets on the plan now against the days before (code's numbers only; full days only): how far each day
 *  moved away from the aim, the mean of that over the days both have, the worst day, and whether it passes the margin. */
export function targetChecks(h: Household, now: readonly DayNumbers[], before: readonly DayNumbers[], told?: ScoreInput["told"]): TargetCheck[] {
  return tracked(h).flatMap((p) => (p.targets ?? []).map((t) => {
    const full = (ds: readonly DayNumbers[]) => new Map(ds.filter((d) => d.who === p.id && !d.partial).map((d) => [d.date, d.numbers[t.nutrient]]));
    const a = full(before), b = full(now);
    const dates = [...new Set([...b.keys(), ...a.keys()])].sort();
    const days = dates.map((date) => ({ date, before: a.get(date) ?? null, now: b.get(date) ?? null }));
    const paired = days.filter((d) => d.before !== null && d.now !== null);
    const moved = paired.map((d) => ({ date: d.date, by: offAim(t, d.now!) - offAim(t, d.before!) }));
    const worse = moved.length ? moved.reduce((s, x) => s + x.by, 0) / moved.length : 0;
    const worst = moved.length ? moved.reduce((m, x) => (x.by > m.by ? x : m)) : null;
    const m = marginOf(t);
    const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    return { who: p.id, target: t, days, meanBefore: mean(paired.map((d) => d.before)), meanNow: mean(paired.map((d) => d.now)), worse, worst,
      drop: moved.length > 0 && (worse >= m.mean - 1e-9 || (worst?.by ?? 0) >= m.day - 1e-9), told: told?.(p.id, t.nutrient) ?? null };
  }));
}

/** The meal before a leftovers meal (the plan's or the history's), for what it stands for. */
function mealBefore(i: ScoreInput, m: PlannedMeal): PlannedMeal | undefined {
  const order = i.household.routine.meals.map((s) => s.name.trim().toLowerCase());
  const rank = (x: PlannedMeal) => `${x.date}|${String(order.indexOf(x.meal.trim().toLowerCase()) + 1 || 99).padStart(2, "0")}`;
  const here = rank(m);
  return [...i.history, ...i.plan].filter((x) => x.status === "cook" && rank(x) < here).sort((a, b) => rank(b).localeCompare(rank(a)))[0];
}

/** One person's plate at a meal: each dish with their portion (in its measure), the plate's note, a portion changed here with their
 *  usual, what the family added, the plate's numbers (for someone with a target or a nutrient wish). */
function plateLine(i: ScoreInput, m: PlannedMeal, who: string, dishes: string[], note?: string, packed?: boolean): string {
  const h = i.household, person = h.tree.find((n) => n.id === who);
  const parts = dishes.map((d) => {
    const n = i.numbersOf?.(d) ?? null;
    const c = person ? servingsOf(d, n, m.meal, person, person.needs ?? [], m.date) : null;
    return c === null ? d : `${d} ${fmt(c)}${n ? ` ${n.unit}` : ""}`;
  });
  return `${nameOf(h.tree, who)}${packed ? " (packed)" : ""}: ${parts.join(", ") || "(nothing)"}${note ? ` [note: ${note}]` : ""}${portionChangeNote(m, h, who, i.numbersOf)}${addedNote(m, h, who)}${plateNumbersNote(m, h, who, i.numbersOf)}`;
}

/** A meal item's text: the meal, what the family has at it in their words, what they asked there, each person's plate with their
 *  needs and words, what changed against the plan before the request, and code's findings on it. */
function mealText(i: ScoreInput, m: PlannedMeal, id: string): string {
  const h = i.household, key = mealKey(m);
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plates = platesFor(m, present, h.tree);
  const usual = h.routine.meals.find((s) => same(s.name, m.meal))?.usual?.trim();
  const want = i.wants?.[key], removed = i.removed?.[key] ?? [];
  const lines = [`${id}: ${dayLabel(m.date)} ${m.meal} (${key})`];
  if (usual) lines.push(`  What this family has at ${m.meal}, in their words: ${usual}`);
  if (want) lines.push(`  The family asked for this meal: "${want}" (for this meal it beats their standing wishes, never a hard rule)`);
  if (removed.length) lines.push(`  Taken off this meal by the family: ${removed.join(", ")}`);
  if (m.status === "leftovers") {
    const prev = mealBefore(i, m);
    lines.push(`  Leftovers: no dishes cooked; they eat what is left of the meal before${prev ? ` (${dishesLine(prev)})` : ""}.`);
  } else if (m.status !== "cook") lines.push(`  ${m.status.replace("_", " ")}: no dishes cooked at home.`);
  lines.push("  Plates:");
  for (const e of present) {
    const p = plates.find((x) => x.who === e.who);
    const own = needsFor(h.tree, e.who, present, m.date, m.meal);
    const needs = own.filter((x) => scopeOf(x) === "range" || holdsFor(x, p?.dishes ?? []));
    const words = familyWordsAt(own, m.meal);
    const aims = i.numbersOf ? targetsText(h, e.who) : "";
    const plate = m.status === "cook" ? (p?.dishes.length ? plateLine(i, m, e.who, p.dishes, p.note ?? undefined, p.packed) : `${nameOf(h.tree, e.who)}: no plate at this meal`)
      : `${nameOf(h.tree, e.who)}: ${m.status === "leftovers" ? "leftovers" : m.status.replace("_", " ")}`;
    lines.push(`  - ${plate}`);
    if (needs.length) lines.push(`    Their needs here: ${needs.map((x) => `${x.text}${x.hard ? " (hard rule)" : ""}`).join("; ")}`);
    if (words.length) lines.push(`    The family's own words about their ${m.meal}: ${words.map((w) => `"${w}"`).join("; ")}`);
    if (aims) lines.push(`    Their targets: ${aims}`);
  }
  if (!present.length) lines.push("  - nobody eats at home at this meal");
  // Who is away is said, so a person with no plate here is never read as a plate missing (calibration pass 1: a weekday lunch away).
  const away = h.tree.filter((n) => n.kind !== "household" && !present.some((e) => e.who === n.id) && !h.tree.some((c) => c.parent === n.id));
  if (away.length && present.length) lines.push(`  Not at this meal (eating away, by the family's own routine): ${away.map((n) => n.name).join(", ")}`);
  const changed = i.changes?.[key];
  if (changed) lines.push(`  What changed against the plan before this request: ${changed}`);
  const found = [...new Set((i.notes ?? []).filter((n) => n.key === key).map((n) => n.text))];
  if (found.length) lines.push(`  Code found: ${found.join(" ")}`);
  return lines.join("\n");
}

/** Each tracked person's mean a day, before and now, of calories and their targets' nutrients (full days both have): the ask's. */
function meansText(i: ScoreInput, now: readonly DayNumbers[]): string[] {
  if (!i.numbersOf || !i.baseDays?.length) return [];
  return tracked(i.household).flatMap((p) => {
    const ks = [...new Set<Nutrient>(["kcal", ...(p.targets ?? []).map((t) => t.nutrient)])];
    const was = new Map(i.baseDays!.filter((d) => d.who === p.id && !d.partial).map((d) => [d.date, d]));
    const paired = now.filter((d) => d.who === p.id && !d.partial && was.has(d.date));
    if (!paired.length) return [];
    const mean = (f: (d: DayNumbers) => number) => paired.reduce((s, d) => s + f(d), 0) / paired.length;
    const parts = ks.map((k) => {
      const a = mean((d) => was.get(d.date)!.numbers[k]), b = mean((d) => d.numbers[k]);
      const pct = a > 0 ? Math.round(((b - a) / a) * 100) : 0;
      return `${r0(a)} → ${r0(b)} ${LABEL[k]}${pct ? ` (${pct > 0 ? "+" : ""}${pct}%)` : ""}`;
    });
    return [`  - ${p.name}: ${parts.join(", ")} (mean a day over ${paired.length} day${paired.length === 1 ? "" : "s"})`];
  });
}

/** Every item for a plan, with code's ids, and the items settled without asking (variety when code found nothing). */
export function scoreItems(i: ScoreInput): { items: ScoreItem[]; settled: Verdict[] } {
  const h = i.household, items: ScoreItem[] = [], settled: Verdict[] = [];
  const order = h.routine.meals.map((s) => s.name.trim().toLowerCase());
  const rank = (m: PlannedMeal) => order.indexOf(m.meal.trim().toLowerCase());
  const meals = [...i.toScore].sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b));
  meals.forEach((m, n) => { const id = `M${n + 1}`; items.push({ id, kind: "meal", key: mealKey(m), text: mealText(i, m, id), meals: [mealKey(m)], fallback: [mealKey(m)] }); });
  const scored = new Set(meals.map(mealKey));
  const changeable = i.changeable.filter((k) => scored.has(k));
  const changedKeys = Object.keys(i.changes ?? {}).filter((k) => changeable.includes(k)).sort();
  const now = i.numbersOf ? dayNumbers(plateNumbers(i.plan, h, i.numbersOf, { leftovers: true })) : [];
  if (i.change) {
    const wishes = allNeeds(h).flatMap((n) => { const t = baselineNote(h, n, i.plan, i.numbersOf).trim(); return t ? [`  - ${nameOf(h.tree, n.node)}, "${n.text}": ${t}`] : []; });
    const means = meansText(i, now);
    items.push({ id: "ASK", kind: "ask", key: "ask", meals: [], fallback: changedKeys.length ? changedKeys : changeable, text: [
      `ASK: what the family asked now: "${i.change}"`,
      "  What changed against the plan before this request (code's):",
      ...(changedKeys.length ? changedKeys.map((k) => `  - ${dayLabel(k.slice(0, 10))} ${k.slice(11)}: ${i.changes![k]}`) : ["  - No meal changed."]),
      ...(means.length ? ["  Each tracked person's day, before → now:", ...means] : []),
      ...(wishes.length ? ["  Their wishes about a nutrient:", ...wishes] : []),
    ].join("\n") });
  }
  if (i.findings.length) {
    const staples = staplesText(i.history);
    const often = allNeeds(h).filter((x) => scopeOf(x) === "range").map((x) => `${nameOf(h.tree, x.node)}: ${x.text}`);
    items.push({ id: "VARIETY", kind: "variety", key: "variety", meals: [], fallback: changeable.filter((k) => i.findings.some((f) => f.includes(k))), text: [
      "VARIETY: the dishes across the plan's days",
      ...(staples.length ? [`  Their staples (what they have at that meal on most of their recent days; never a repeat there): ${staples.join("; ")}`] : []),
      ...(often.length ? [`  What they said about how often things come: ${often.join("; ")}`] : []),
      "  Code found:", ...i.findings.map((f) => `  - ${f}`),
    ].join("\n") });
  } else settled.push({ id: "variety", kind: "variety", ok: true, why: "No dish comes more often than in their recent weeks.", change: "", meals: [], quality: null });
  if (i.numbersOf) targetChecks(h, now, i.baseDays ?? [], i.told).forEach((c, n) => {
    const name = nameOf(h.tree, c.who), k = c.target.nutrient, unit = k === "kcal" ? "kcal" : "g";
    const aim = [c.target.min != null ? `at least ${c.target.min} ${LABEL[k]}` : "", c.target.max != null ? `at most ${c.target.max} ${LABEL[k]}` : ""].filter(Boolean).join(", ");
    const m = marginOf(c.target);
    const daysText = c.days.map((d) => `${dayLabel(d.date)} ${d.before === null ? "–" : r0(d.before)} → ${d.now === null ? "not counted" : r0(d.now)}`).join("; ");
    const dropDays = new Set(c.days.filter((d) => d.before !== null && d.now !== null && offAim(c.target, d.now) > offAim(c.target, d.before)).map((d) => d.date));
    const theirs = changeable.filter((key) => {
      const meal = i.plan.find((x) => mealKey(x) === key);
      return !!meal && presentAt(h.tree, h.routine.where, meal.date, meal.meal, h.routine.meals).some((e) => e.who === c.who) && (!dropDays.size || dropDays.has(meal.date));
    });
    const sized = meals.flatMap((meal) => { const t = portionChangeNote(meal, h, c.who, i.numbersOf); return t ? [`${dayLabel(meal.date)} ${meal.meal}${t}`] : []; });
    const id = `T${n + 1}`;
    items.push({ id, kind: "target", key: `${c.who}:${k}`, who: c.who, meals: [], fallback: theirs, text: [
      `${id}: ${name}: ${aim} a day.${c.told ? ` The family was told on ${dayLabel(c.told)} that this target is not reachable with their meals.` : ""}`,
      `  ${LABEL[k].replace(/^g /, "")} a day, before this change → now: ${daysText || "no full day counted"}${c.meanBefore !== null && c.meanNow !== null ? `; mean ${fmt(c.meanBefore)} → ${fmt(c.meanNow)}` : ""}.`,
      `  Code's margin for a drop: a mean of ${fmt(m.mean)} ${unit} a day, or ${fmt(m.day)} ${unit} on one day. By it: ${c.drop ? `a drop (a mean of ${fmt(c.worse)} ${unit} a day further from the aim${c.worst && c.worst.by > 0 ? `; ${dayLabel(c.worst.date)} ${fmt(c.worst.by)} ${unit}` : ""})` : "no drop"}.`,
      ...(sized.length ? [`  Portions changed for them at a meal: ${sized.join("; ")}`] : []),
    ].join("\n") });
  });
  return { items, settled };
}

const dateBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** What every item reads: the family (people, hard rules, their words for each meal), their saved dishes and their recent days. */
export function familyText(i: ScoreInput): string {
  const h = i.household;
  const people = h.tree.filter((n) => n.kind === "person").map((n) => `- ${n.name}${n.about?.length ? ` (${n.about.join("; ")})` : ""}`);
  const hard = allNeeds(h).filter((x) => x.hard).map((x) => `- ${nameOf(h.tree, x.node)}: ${x.text}`);
  const slots = h.routine.meals.filter((m) => m.usual?.trim()).map((m) => `- ${m.name}: ${m.usual!.trim()}`);
  const first = [...i.plan.map((m) => m.date)].sort()[0] ?? "";
  const recent = i.history.filter((m) => !first || (m.date < first && m.date >= dateBefore(first, RECENT_DAYS))).sort((a, b) => a.date.localeCompare(b.date));
  const dishes = [...new Set((i.dishes ?? []).map((d) => d.trim()).filter(Boolean))].slice(0, DISHES_SHOWN);
  return [
    "The family:", ...people, "",
    ...(hard.length ? ["Hard rules:", ...hard, ""] : []),
    ...(slots.length ? ["Their meals, in their words:", ...slots, ...(h.routine.words ?? []).map((w) => `- ${w}`), ""] : []),
    ...(dishes.length ? ["Their saved dishes:", dishes.join(", "), ""] : []),
    "Their recent days (what they ate):", ...(recent.length ? recent.map((m) => `- ${dayLabel(m.date)} ${dishesLine(m).slice(11)}`) : ["- (none)"]), "",
    ...(i.change ? [`What the family asked now: "${i.change}"`, ""] : []),
  ].join("\n");
}

export function scorerPrompt(i: ScoreInput, items: readonly ScoreItem[], again = false): { system: string; user: string; schema: object } {
  const ids = items.map((x) => x.id);
  return { system: SCORER_SYSTEM, schema: SCORER_SCHEMA, user: [familyText(i), "Items to answer:", "", ...items.map((x) => `${x.text}\n`),
    again ? `Your last answer gave no verdict for these ids: ${ids.join(", ")}. Answer each of them now, with its exact id.` : `Answer each of these ids exactly once: ${ids.join(", ")}.`].join("\n") };
}

type Raw = { items?: { id?: unknown; why?: unknown; fail?: unknown; change?: unknown; meals?: unknown; quality?: unknown }[] };
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The verdicts an answer gives, by item id (trimmed, any case); an answer under an id that is no item's is dropped, and one with no
 *  yes-or-no is no answer. A plan or target item's meals are item ids (or meal keys) of scored meals; none, its fallback. */
export function readVerdicts(raw: Raw, items: readonly ScoreItem[], log: (l: string) => void = () => {}): Map<string, Verdict> {
  const byId = new Map(items.map((x) => [x.id.toLowerCase(), x]));
  const mealOf = new Map(items.filter((x) => x.kind === "meal").flatMap((x) => [[x.id.toLowerCase(), x.key], [x.key.toLowerCase(), x.key]] as const));
  const out = new Map<string, Verdict>();
  for (const a of Array.isArray(raw?.items) ? raw.items : []) {
    const it = byId.get(str(a?.id).toLowerCase());
    if (!it) { if (str(a?.id)) log(`decide: an answer under an unknown id ${JSON.stringify(str(a?.id))} dropped`); continue; }
    if (typeof a?.fail !== "boolean" || out.has(it.id)) continue;
    const ok = !a.fail;
    const named = (Array.isArray(a.meals) ? a.meals : []).map((x) => mealOf.get(str(x).toLowerCase())).filter((x): x is string => !!x);
    const q = typeof a.quality === "number" && Number.isFinite(a.quality) ? Math.max(0, Math.min(4, a.quality)) : null;
    out.set(it.id, { id: it.key, kind: it.kind, ok, why: str(a.why), change: ok ? "" : str(a.change),
      meals: ok ? [] : it.kind === "meal" ? it.meals : [...new Set(named.length ? named : it.fallback)],
      quality: it.kind === "meal" ? q : null, ...(it.who ? { who: it.who } : {}) });
  }
  return out;
}

/** The plan scorer: one call for every item, once more for the ids it left out; an item still unanswered passes, logged. */
export function planScorer(ask: Ask, log: (line: string) => void = () => {}): Scorer {
  return async (i: ScoreInput): Promise<Asked<Scores>> => {
    const started = Date.now();
    const { items, settled } = scoreItems(i);
    const got = new Map<string, Verdict>();
    if (items.length) {
      const r = await ask<Raw>("score", scorerPrompt(i, items));
      if (!r.ok) { log(`decide: the scorer did not answer (${r.code}): ${r.message}`); return { ok: false, code: r.code, message: `The plan could not be scored: ${r.message}` }; }
      for (const [k, v] of readVerdicts(r.json, items, log)) got.set(k, v);
      const missing = items.filter((x) => !got.has(x.id));
      if (missing.length) {
        log(`decide: no verdict for ${missing.map((x) => x.id).join(", ")}: asked once more`);
        const again = await ask<Raw>("score", scorerPrompt(i, missing, true));
        if (again.ok) for (const [k, v] of readVerdicts(again.json, missing, log)) got.set(k, v);
        else log(`decide: asking again failed (${again.code})`);
      }
    }
    const verdicts = items.map((x): Verdict => {
      const v = got.get(x.id);
      if (v) return v;
      log(`decide: WARNING no verdict for ${x.id} (${x.key}) after asking again: counted as a pass`);
      return { id: x.key, kind: x.kind, ok: true, why: "", change: "", meals: [], quality: null, ...(x.who ? { who: x.who } : {}) };
    });
    const all = [...verdicts, ...settled];
    log(`decide: ${items.length} items, ${all.filter((x) => !x.ok).length} failing (${Date.now() - started}ms)`);
    return { ok: true, json: { items: all } };
  };
}
