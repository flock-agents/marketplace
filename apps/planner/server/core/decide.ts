// The plan scorer (5.7.0-beta.8; owner, 20 Dec: "code finds, the scorer decides"; the rounds eval and the Opus judge). One question
// behind every item: would this family object? Code builds the items and gives each an id; one model call answers every item, each
// with pass or fail, the reason and what to change in the same answer, keyed by that id (never by a name the model writes). An id it
// leaves out is asked once more; still missing, the item passes, with a warning in the log. Minor issues are overlooked.
//   - Each meal (one item a meal, naming whose plate fails): a hard rule broken, and each plate against what that person said, the
//     parts this family always has at that meal (their own recent days), a main dish with a base their cuisine does not eat it with,
//     and their usual portion. An empty or leftovers meal is judged too. A quality of 0 to 4 per meal only breaks ties.
//   - The plan: the ask (a change run only: not made, far bigger than their words, or others' food changed when sharing did not need
//     it; a change another item asked for is never charged to it; a like left out passes only on the planner's reason, a rule or a
//     target every fitting meal would break) and variety (code's findings: a dish, not a staple, more often than in any recent week
//     of theirs; in a change run only the repeats it brought or made worse, the rest context; a new plan always asks it, over
//     the whole week with the week as a grid, fix round 6).
//   - Each person with a target, day by day (fix round 3): a stated limit exceeded by more than about 5% on 2+ days or about 10% on one (fix round 4), a day this request took
//     about a tenth of the target further from it (against the plan before the request, or a new plan's first version; a new plan's
//     first version is judged against the target itself), a target told out of reach chased with odd plates. Code's 5% mean rule is
//     one more fact.
//   - A meal unchanged since an earlier scoring this run keeps that verdict (`known`, fix round 3): never asked again.
// The rubric is principles grounded in the family's own data code passes in (their recent days, words, code's numbers and findings,
// which are facts to weigh, not verdicts): no word lists, dish names or example meals. Pass = no item fails; the loop keeps the round
// with fewer failing items, then the higher quality. A call that fails is asked once more (fix round 2, 21 Dec).
import { dayLabel } from "../dates";
import { STOP_CODES } from "../model";
import type { Ask, Asked } from "./ask";
import { dishesLine, nameOf } from "./context";
import { staplesText } from "./findings";
import { addedNote, baselineNote, dayNumbers, LABEL, plateNumbers, portionChangeNote, servingsOf, targetsText, tracked, type DayNumbers, type Nutrient, type NutritionTarget } from "./nutrition";
import { needsFor, platesFor, presentAt } from "./presence";
import type { Scorer, ScoreInput, Scores, Verdict } from "./score";
import { allNeeds, holdsFor, mealKey, scopeOf, type Household, type PlannedMeal } from "./types";

/** How many recent days the scorer is shown before the plan: the family's own days are what "always" and "usual" mean. */
export const RECENT_DAYS = 14;
/** The bar the rubric states for a meal's quality (0 to 4; fix round 6, ruling 6): a meal fails only below it. The fail flag decides;
 *  a quality on the other side of the bar is only logged. */
export const QUALITY_BAR = 2;

/** Code's margin for a target's day going down (fix round 2, 21 Dec): the mean a day over the plan's days moved at least 5% of the
 *  target further from it (a minimum's or else a maximum's number). No single-day rule. */
export const MARGIN_SHARE = 0.05;
export function marginOf(t: Pick<NutritionTarget, "nutrient" | "min" | "max">): { mean: number } {
  return { mean: ((t.min ?? t.max ?? 0) || 0) * MARGIN_SHARE };
}

export const SCORER_SYSTEM = `You check a family's meal plan as a sensible person who cooks for this family would. Behind every item is
one question: would this family object? Overlook minor issues (a taste nitpick, a slightly unusual combination, a small number off):
fail an item only for what this family would really object to, or for a broken rule or target. Judge from this family's own data
given below (their recent days, their words, code's numbers), never from a general idea of what a meal should be. Code's findings
are facts to weigh, not verdicts: you decide whether each one makes its item fail. Give each item a quick, sensible verdict. The
rest of the plan, when listed, is no item: read it only for variety and for what the plan already has around the meals you judge.

A meal item fails when:
- a hard rule is broken on any plate;
- a person's plate goes against what that person, or the family for them, said, or does not give what the family asked for that
  meal. Their words describe the kind of meal they have, not a closed list: a dish of the same kind and weight, or one their recent
  days show them eating at that meal, fits. A wish about a nutrient with no number is met over their day and week, never at each
  meal: one meal low in it is no failure. A wish about a nutrient is judged day by day against the plan before this change: a
  change that undoes most of what the wish gained on any day is an objection, even when the week's mean still looks kept. A wish
  for a light meal: a light meal is smaller and simpler, still a complete meal of
  the family's usual kind; a simple plate of their own staple with a lentil dish, as they make it, is no failure by itself;
- a person's plate misses a part this family always has at that meal: "always" is what their own recent days show at that meal
  for that person, nearly every day, never a general template; a meal the family described for someone (light, small, only one or
  two things) is complete as described;
- a main dish is served with a base it is not eaten with in this family's cuisine. Judge it by how the family's own cuisine serves
  that dish, the same test for every cuisine: a gravy their cuisine eats with rice, served with bread, fails just as a dish eaten
  with bread fails served with plain rice. Only a main dish and its base are judged here: accompaniments, condiments and side
  dishes never fail a plate's pairing;
- a dish added for one person's like is at a meal where this family does not eat that kind of dish (their own days and words for
  that meal show what they eat there), or sits on a plate beside a dish of the same role (two bases, two mains) instead of
  replacing one; a dish one person likes is made for everyone at that meal unless someone strongly dislikes it, so the same
  holds on every plate;
- a portion is far from that person's usual (their usual is given; a small step is fine);
- an empty or leftovers meal leaves someone without a real meal they would eat then.
Name whose plate fails and why. It is one item for the whole meal: never answer per person.

The ask item (only when the family asked for a change now) fails when the change was not made (judge by code's "what changed" and
numbers: a note on a plate changes no amount), when it is far bigger than their words imply (small words ask for a small change), or
when other people's food changed although cooking one meal for all did not need it. A change marked as asked for by another item
(variety, a target, a meal's own check) is never charged to the ask. A dish they like, naming no meal, that is on no meal fails the
ask, unless the planner left it out with a reason naming the rule or target that every meal it could go in would break, and that
reason holds for this family's meals. A meal changed although nobody asked is judged as a meal like any other, not here.

The variety item is about the dishes that make each meal what it is. It fails when one of them comes at the same meal so often the
family would tire of it: at that meal on about every other day of the week or more, clearly past what their recent days show, or
when one meal's days fall into a short cycle of the same two or three meals, or when a dish comes right after they just had it. A
dish spread over different meals of the week tires far less than one at the same meal; a dish coming once or twice more than in
their recent days is the normal give of a week and no failure. Their staples, the bases and sides eaten alongside the main dish,
and repeats they asked for are never repeats. Read the week's grid for a cycle as well as for counts: a meal whose days run
through the same two or three dishes in turn is a cycle even when no one dish comes often. On a new plan the whole week is judged
in every round, the repeats code lists and any you see in the grid, and meals names every meal of a failing repeat that may
change. In a change run only a repeat this change brought or made worse can fail; the ones listed as already in the plan before
the request are context.

A target item (one person's daily target, with the family's own words for it) is judged day by day from code's numbers. For an
"at most" target only days over the limit count: a day under it, or lower than before, is never a miss. It fails when the limit
is exceeded by more than about 5% on two or more days, or by more than about 10% on any one day; less than that is minor and
passes. For a target the family aims at (their words say about or around a number, or it has both a least and a most), days far
under count as well as days far over, on the same scale. Any target fails when this request took a day noticeably further from
it, about a tenth of the target or more (against the plan before this request, or for a new plan its first version), or when a
target the family was told is out of reach is chased with oversized portions or odd plates. On a new plan's first version each day
is judged against the target itself. Being short of a minimum is no failure by itself, and never when the family was told it is out
of reach; a day far below that person's other days, with nothing in it dense in that nutrient that they eat, is. Code's mean rule
(the days' mean moving 5% of the target further from it) is one more fact to weigh, not the verdict. A failing target's what to
change names only the meals its item says code sends back, or meals you list under meals from the ones it allows.

What to change, for any failing item, never takes a target holder's day further from their target or pushes a day over a limit
(their days are given): name a swap as dense in that nutrient, or for a limit no heavier in it.

Answer every item id exactly once: why (one or two plain sentences: what is wrong and whose, or why it is fine), fail (true or
false), change (for a failing item: what to change, for the planner who will fix it; else empty), meals (for a failing ask, variety
or target item: the ids of the meals to change), quality (meal items only: 0 to 4 for the meal as a whole, 4 fits everyone well, 2
acceptable, 0 not a meal for them; 2 is the bar: a meal fails only below the bar (quality under 2), so a meal at 2 or more is no
fail; a broken hard rule is always fail with quality 0). Return JSON.`;

export const SCORER_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  id: { type: "string" }, why: { type: "string" }, fail: { type: "boolean" }, change: { type: "string" },
  meals: { type: "array", items: { type: "string" } },
  quality: { type: ["number", "null"], description: "Meal items: 0 to 4; 2 is the bar: a meal fails only below 2; a broken hard rule is fail with 0. Other items: null." } }, required: ["id", "why", "fail", "change"] } } }, required: ["items"] };

/** One item to judge: `id` code's (M1.. a meal, ASK, VARIETY, T1.. a target), `key` what the verdict is kept under (the meal's key,
 *  "ask", "variety", "<who>:<nutrient>"), `meals` a meal item's own key, `fallback` the meals to change when a failing plan or
 *  target item names none. */
export type ScoreItem = { id: string; kind: Verdict["kind"]; key: string; text: string; meals: string[]; fallback: string[]; who?: string;
  /** The only meals a failing item may name (fix round 4: variety, the meals of the repeats it cites that may change). */
  allowed?: string[] };

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const r0 = (n: number) => Math.round(n);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A target's distance from its aim on a day: under a minimum, over a maximum. */
const offAim = (t: Pick<NutritionTarget, "min" | "max">, v: number) => (t.min != null ? Math.max(0, t.min - v) : 0) + (t.max != null ? Math.max(0, v - t.max) : 0);

export type TargetCheck = { who: string; target: NutritionTarget; days: { date: string; before: number | null; now: number | null }[];
  meanBefore: number | null; meanNow: number | null; worse: number; drop: boolean; told: string | null };

/** Each tracked person's targets on the plan now against the days before (code's numbers only; full days only): how far each day
 *  moved away from the aim, the mean of that over the days both have, and whether it passes the margin (the mean only). */
export function targetChecks(h: Household, now: readonly DayNumbers[], before: readonly DayNumbers[], told?: ScoreInput["told"]): TargetCheck[] {
  return tracked(h).flatMap((p) => (p.targets ?? []).map((t) => {
    const full = (ds: readonly DayNumbers[]) => new Map(ds.filter((d) => d.who === p.id && !d.partial).map((d) => [d.date, d.numbers[t.nutrient]]));
    const a = full(before), b = full(now);
    const dates = [...new Set([...b.keys(), ...a.keys()])].sort();
    const days = dates.map((date) => ({ date, before: a.get(date) ?? null, now: b.get(date) ?? null }));
    const paired = days.filter((d) => d.before !== null && d.now !== null);
    const moved = paired.map((d) => ({ date: d.date, by: offAim(t, d.now!) - offAim(t, d.before!) }));
    const worse = moved.length ? moved.reduce((s, x) => s + x.by, 0) / moved.length : 0;
    const m = marginOf(t);
    const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    return { who: p.id, target: t, days, meanBefore: mean(paired.map((d) => d.before)), meanNow: mean(paired.map((d) => d.now)), worse,
      drop: moved.length > 0 && worse >= m.mean - 1e-9, told: told?.(p.id, t.nutrient) ?? null };
  }));
}

/** The days a failing target item sends back (fix round 4, ruling 5): each day over a limit, and each day this plan took a tenth of
 *  the target or more further from it. */
export function targetSendDays(c: TargetCheck): string[] {
  const tenth = ((c.target.min ?? c.target.max ?? 0) || 0) / 10;
  const over = (d: TargetCheck["days"][number]) => c.target.max != null && d.now !== null && d.now > c.target.max;
  const lowered = (d: TargetCheck["days"][number]) => tenth > 0 && d.now !== null && d.before !== null && offAim(c.target, d.now) - offAim(c.target, d.before) >= tenth - 1e-9;
  return c.days.filter((d) => over(d) || lowered(d)).map((d) => d.date);
}

/** How far a target is from its aim over the plan (fix round 4, ruling 4): over a limit or under a minimum, summed over the days. */
export const targetDistance = (c: TargetCheck): number => c.days.reduce((sum, d) => sum + (d.now === null ? 0 : offAim(c.target, d.now)), 0);

/** Each target on a plan, by its verdict key ("<who>:<nutrient>"), from code's day numbers (fix round 4): `send`, the changeable
 *  meals that person eats on the days it sends back (ruling 5, from this plan, every round); `distance` (ruling 4); `sig`, its days
 *  as numbers, the same while they are unchanged (ruling 6). */
export function targetFacts(h: Household, plan: readonly PlannedMeal[], numbersOf: NonNullable<ScoreInput["numbersOf"]>, baseDays: readonly DayNumbers[],
  changeable: readonly string[], told?: ScoreInput["told"]): Map<string, { send: string[]; distance: number; sig: string }> {
  const now = dayNumbers(plateNumbers([...plan], h, numbersOf, { leftovers: true }));
  return new Map(targetChecks(h, now, baseDays, told).map((c) => {
    const days = new Set(targetSendDays(c));
    const send = changeable.filter((key) => {
      if (!days.has(key.slice(0, 10))) return false;
      const meal = plan.find((x) => mealKey(x) === key);
      return !!meal && presentAt(h.tree, h.routine.where, meal.date, meal.meal, h.routine.meals).some((e) => e.who === c.who);
    });
    const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
    return [`${c.who}:${c.target.nutrient}`, { send, distance: targetDistance(c), sig: JSON.stringify(c.days.map((d) => [d.date, r1(d.before), r1(d.now)])) }];
  }));
}

const unitOf = (k: Nutrient) => (k === "kcal" ? "kcal" : "g");

/** One day of a target in code's numbers (fix round 3): the value now against the target ("165 (15 over the limit, 10%)", "45 (35
 *  short)", "within", "met"), and with `before` the value before and how far the day moved ("60 → 45 (35 short; 15 further from the
 *  target than before)"). */
export function targetDayText(t: Pick<NutritionTarget, "min" | "max">, d: { date: string; before: number | null; now: number | null }, before: boolean): string {
  if (d.now === null) return `${dayLabel(d.date)} not counted`;
  const now = r0(d.now), parts: string[] = [];
  if (t.max != null && d.now > t.max) parts.push(`${r0(d.now - t.max)} over the limit, ${Math.round(((d.now - t.max) / t.max) * 100)}%`);
  if (t.min != null && d.now < t.min) parts.push(`${r0(t.min - d.now)} short`);
  if (!parts.length) parts.push(t.max != null ? "within" : "met");
  const was = before && d.before !== null ? r0(d.before) : null;
  if (was !== null && d.before !== null) {
    const moved = offAim(t, d.now) - offAim(t, d.before);
    if (Math.abs(moved) >= 0.5) parts[parts.length - 1] += `; ${r0(Math.abs(moved))} ${moved > 0 ? "further from" : "closer to"} the target than before`;
  }
  return `${dayLabel(d.date)} ${was !== null ? `${was} → ` : ""}${now} (${parts.join("; ")})`;
}

/** Each target holder's days in code's numbers, one line a target, for the planner (fix round 3: a revise is told them, so a fix
 *  never lowers a day or pushes one over a limit): the days now against the target, with `before` the days before this request. */
export function targetDayLines(h: Household, now: readonly DayNumbers[], before?: readonly DayNumbers[] | null, told?: ScoreInput["told"]): string[] {
  return targetChecks(h, now, before ?? [], told).flatMap((c) => {
    const k = c.target.nutrient;
    const days = c.days.filter((d) => d.now !== null);
    if (!days.length) return [];
    const aim = [c.target.min != null ? `at least ${c.target.min} ${LABEL[k]}` : "", c.target.max != null ? `at most ${c.target.max} ${LABEL[k]}` : ""].filter(Boolean).join(", ");
    return [`- ${nameOf(h.tree, c.who)}, ${aim} a day${c.told ? " (told not reachable)" : ""}${before?.length ? ", before this request → now" : ""}: ${days.map((d) => targetDayText(c.target, d, !!before?.length)).join("; ")}`];
  });
}

/** The meal before a leftovers meal (the plan's or the history's), for what it stands for. */
function mealBefore(i: ScoreInput, m: PlannedMeal): PlannedMeal | undefined {
  const order = i.household.routine.meals.map((s) => s.name.trim().toLowerCase());
  const rank = (x: PlannedMeal) => `${x.date}|${String(order.indexOf(x.meal.trim().toLowerCase()) + 1 || 99).padStart(2, "0")}`;
  const here = rank(m);
  return [...i.history, ...i.plan].filter((x) => x.status === "cook" && rank(x) < here).sort((a, b) => rank(b).localeCompare(rank(a)))[0];
}

/** A person's portion of a dish at a meal, in its measure ("3 piece"); "" when none is known. */
function portionOf(i: ScoreInput, m: PlannedMeal, who: string, dish: string): string {
  const person = i.household.tree.find((n) => n.id === who);
  const n = i.numbersOf?.(dish) ?? null;
  const c = person ? servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date) : null;
  return c === null ? "" : ` ${fmt(c)}${n ? ` ${n.unit}` : ""}`;
}

/** Things said once for a group of people: "text (Dev, Kavya)", or "(everyone here)" when it is all of them. */
function grouped(by: Map<string, string[]>, everyone: number): string {
  return [...by].map(([text, names]) => `${text} (${names.length === everyone && everyone > 1 ? "everyone here" : names.join(", ")})`).join("; ");
}

/** A meal item's text (fix round 2: each dish once, with who has it and their portion; needs and the family's words once): the
 *  meal, what they asked there, the dishes, what is particular to a plate (a note, packed, a portion changed, an extra the family
 *  added, no plate), who is away, what changed against the plan before the request, and code's findings on it. Hard rules, the
 *  family's words for each meal and each person's targets are in the family text, said once. */
function mealText(i: ScoreInput, m: PlannedMeal, id: string): string {
  const h = i.household, key = mealKey(m);
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plates = platesFor(m, present, h.tree);
  const want = i.wants?.[key], removed = i.removed?.[key] ?? [];
  const lines = [`${id}: ${dayLabel(m.date)} ${m.meal} (${key})`];
  if (want) lines.push(`  The family asked for this meal: "${want}" (for this meal it beats their standing wishes, never a hard rule)`);
  if (removed.length) lines.push(`  Taken off this meal by the family: ${removed.join(", ")}`);
  if (m.status === "leftovers") {
    const prev = mealBefore(i, m);
    lines.push(`  Leftovers: no dishes cooked; they eat what is left of the meal before${prev ? ` (${dishesLine(prev)})` : ""}.`);
  } else if (m.status !== "cook") lines.push(`  ${m.status.replace("_", " ")}: no dishes cooked at home.`);
  if (!present.length) lines.push("  Nobody eats at home at this meal.");
  const name = (who: string) => nameOf(h.tree, who);
  if (m.status === "cook" && present.length) {
    const dishes: string[] = [];
    for (const e of present) for (const d of plates.find((x) => x.who === e.who)?.dishes ?? []) if (!dishes.some((x) => same(x, d))) dishes.push(d);
    lines.push("  Dishes (who has each, with their portion):");
    for (const d of dishes) {
      const who = present.filter((e) => (plates.find((x) => x.who === e.who)?.dishes ?? []).some((x) => same(x, d)));
      lines.push(`  - ${d}: ${who.map((e) => `${name(e.who)}${portionOf(i, m, e.who, d)}`).join(", ")}`);
    }
  }
  // Each wish once, with whose it is: a soft need that holds on their plate here (hard rules are in the family text).
  const needs = new Map<string, string[]>();
  for (const e of present) {
    const p = plates.find((x) => x.who === e.who);
    const own = needsFor(h.tree, e.who, present, m.date, m.meal);
    const said = own.filter((n) => !n.hard && (scopeOf(n) === "range" || holdsFor(n, p?.dishes ?? []))).map((n) => n.text.trim());
    for (const w of new Set(said.filter(Boolean))) needs.set(w, [...(needs.get(w) ?? []), name(e.who)]);
    const particular = m.status !== "cook" ? "" : !p?.dishes.length ? " no plate at this meal"
      : `${p.packed ? " packed" : ""}${p.note ? ` [note: ${p.note}]` : ""}${portionChangeNote(m, h, e.who, i.numbersOf)}${addedNote(m, h, e.who)}`;
    if (particular.trim()) lines.push(`  ${name(e.who)}:${particular}`);
  }
  if (needs.size) lines.push(`  Their wishes here: ${grouped(needs, present.length)}`);
  // Who is away is said, so a person with no plate here is never read as a plate missing (calibration pass 1: a weekday lunch away).
  const away = h.tree.filter((n) => n.kind !== "household" && !present.some((e) => e.who === n.id) && !h.tree.some((c) => c.parent === n.id));
  if (away.length && present.length) lines.push(`  Not at this meal (eating away, by the family's own routine): ${away.map((n) => n.name).join(", ")}`);
  const changed = i.changes?.[key];
  if (changed) lines.push(`  What changed against the plan before this request: ${changed}`);
  const found = [...new Set((i.notes ?? []).filter((n) => n.key === key).map((n) => n.text))];
  if (found.length) lines.push(`  Code found: ${found.join(" ")}`);
  return lines.join("\n");
}

/** A meal item as the scorer would read it (fix round 3): the same text means the same dishes, portions and context, so the loop
 *  carries an earlier verdict for it (ScoreInput.known). */
export const mealSig = (i: ScoreInput, m: PlannedMeal): string => mealText(i, m, "M");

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

/** The plan's week as a grid (fix round 6, ruling 3: a cycle shows, not only counts): one line a day, each meal's dishes in the
 *  family's meal order. */
export function weekGrid(i: Pick<ScoreInput, "household" | "plan">): string[] {
  const order = i.household.routine.meals.map((s) => s.name.trim().toLowerCase());
  const rank = (m: PlannedMeal) => { const n = order.indexOf(m.meal.trim().toLowerCase()); return n < 0 ? 99 : n; };
  const dates = [...new Set(i.plan.map((m) => m.date))].sort();
  return dates.map((date) => `  - ${dayLabel(date)}: ${i.plan.filter((m) => m.date === date).sort((a, b) => rank(a) - rank(b))
    .map((m) => `${m.meal}: ${m.status === "cook" ? m.dishes.join(", ") || "(no dishes)" : m.status.replace("_", " ")}`).join(" | ")}`);
}

/** Every item for a plan, with code's ids, and the items settled without asking (variety on a change run when code found nothing). */
export function scoreItems(i: ScoreInput): { items: ScoreItem[]; settled: Verdict[] } {
  const h = i.household, items: ScoreItem[] = [], settled: Verdict[] = [];
  const order = h.routine.meals.map((s) => s.name.trim().toLowerCase());
  const rank = (m: PlannedMeal) => order.indexOf(m.meal.trim().toLowerCase());
  const meals = [...i.toScore].sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b));
  // A meal's id is its place among the meals in scope, carried or not, so an id means the same meal every round.
  meals.forEach((m, n) => {
    const id = `M${n + 1}`, carried = i.known?.get(mealKey(m));
    if (carried) settled.push(carried);
    else items.push({ id, kind: "meal", key: mealKey(m), text: mealText(i, m, id), meals: [mealKey(m)], fallback: [mealKey(m)] });
  });
  const scored = new Set(meals.map(mealKey));
  const changeable = i.changeable.filter((k) => scored.has(k));
  const changedKeys = Object.keys(i.changes ?? {}).filter((k) => changeable.includes(k)).sort();
  const now = i.numbersOf ? dayNumbers(plateNumbers(i.plan, h, i.numbersOf, { leftovers: true })) : [];
  if (i.change) {
    // Each wish day by day against the plan before this change, never the week's mean alone (fix round 6, ruling 1).
    const wishes = allNeeds(h).flatMap((n) => { const t = baselineNote(h, n, i.plan, i.numbersOf, { before: i.baseDays ?? [], now }).trim(); return t ? [`  - ${nameOf(h.tree, n.node)}, "${n.text}": ${t}`] : []; });
    const means = meansText(i, now);
    // A failing ask that names no meal falls back to the meals this run changed only; none changed, no meal (the loop plans again).
    items.push({ id: "ASK", kind: "ask", key: "ask", meals: [], fallback: changedKeys, text: [
      `ASK: what the family asked now: "${i.change}"`,
      "  What changed against the plan before this request (code's):",
      ...(changedKeys.length ? changedKeys.map((k) => `  - ${dayLabel(k.slice(0, 10))} ${k.slice(11)}: ${i.changes![k]}${i.askedBy?.[k] ? ` (changed because the check's ${i.askedBy[k]} item asked for it, not for the ask)` : ""}`) : ["  - No meal changed."]),
      ...(i.leftOut ?? []).map((x) => `  The planner left out ${x.what}: ${x.why}`),
      ...(means.length ? ["  Each tracked person's day, before → now:", ...means] : []),
      ...(wishes.length ? ["  Their wishes about a nutrient:", ...wishes] : []),
    ].join("\n") });
  }
  // A new plan (no change) always asks variety over the whole week, never settled by code, and any meal that may change may be
  // named (fix round 6, ruling 3); a change run asks only when code found a repeat, naming only the meals of the repeats it cites.
  const fresh = i.fresh ?? !i.change;
  if (i.varietyKnown) settled.push(i.varietyKnown);
  else if (i.findings.length || fresh) {
    const staples = staplesText(i.history);
    const often = allNeeds(h).filter((x) => scopeOf(x) === "range").map((x) => `${nameOf(h.tree, x.node)}: ${x.text}`);
    // Only the meals of the repeats it cites that may change (fix round 4, ruling 3).
    const cited = changeable.filter((k) => i.findings.some((f) => f.includes(k)));
    items.push({ id: "VARIETY", kind: "variety", key: "variety", meals: [], fallback: cited, allowed: fresh ? changeable : cited, text: [
      "VARIETY: the dishes across the plan's days",
      ...(staples.length ? [`  Their staples (what they have at that meal on most of their recent days; never a repeat there): ${staples.join("; ")}`] : []),
      ...(often.length ? [`  What they said about how often things come: ${often.join("; ")}`] : []),
      "  The week, day by day (each meal's dishes):", ...weekGrid(i),
      "  Code found:", ...(i.findings.length ? i.findings.map((f) => `  - ${f}`) : ["  - No dish comes more often than in their recent weeks."]),
      ...(i.findingsBefore?.length ? ["  Already in the plan before this request (context, never a failure now):", ...i.findingsBefore.map((f) => `  - ${f}`)] : []),
      ...(i.findingsKept?.length ? ["  Already in the kept plan, among meals this round did not change (context, never a failure now):", ...i.findingsKept.map((f) => `  - ${f}`)] : []),
    ].join("\n") });
  } else settled.push({ id: "variety", kind: "variety", ok: true, why: "No dish comes more often than in their recent weeks.", change: "", meals: [], quality: null });
  if (i.numbersOf) targetChecks(h, now, i.baseDays ?? [], i.told).forEach((c, n) => {
    // A target whose days are unchanged since an earlier scoring keeps that verdict (fix round 4, ruling 6).
    const carried = i.knownTargets?.get(`${c.who}:${c.target.nutrient}`);
    if (carried) { settled.push(carried); return; }
    const name = nameOf(h.tree, c.who), k = c.target.nutrient, unit = unitOf(k);
    const aim = c.target.min != null && c.target.min === c.target.max ? `around ${c.target.min} ${LABEL[k]}`
      : [c.target.min != null ? `at least ${c.target.min} ${LABEL[k]}` : "", c.target.max != null ? `at most ${c.target.max} ${LABEL[k]}` : ""].filter(Boolean).join(", ");
    const m = marginOf(c.target);
    // Before → now only on a change, or when the plan moved from its first version (fix round 3: a new plan's first version is
    // judged against the target itself, never against itself).
    const paired = c.days.filter((d) => d.before !== null && d.now !== null);
    const showBefore = !!i.change || paired.some((d) => Math.abs(d.before! - d.now!) >= 0.5);
    const daysText = c.days.map((d) => targetDayText(c.target, d, showBefore)).join("; ");
    const over = (d: (typeof c.days)[number]) => c.target.max != null && d.now !== null && d.now > c.target.max;
    const further = (d: (typeof c.days)[number]) => d.before !== null && d.now !== null && offAim(c.target, d.now) > offAim(c.target, d.before) + 1e-9;
    const off = (d: (typeof c.days)[number]) => d.now !== null && offAim(c.target, d.now) > 0;
    const days = [further, over].some((f) => c.days.some(f)) ? c.days.filter((d) => further(d) || over(d)) : c.days.filter(off);
    const on = new Set(days.map((d) => d.date));
    const mine = changeable.filter((key) => {
      const meal = i.plan.find((x) => mealKey(x) === key);
      return !!meal && presentAt(h.tree, h.routine.where, meal.date, meal.meal, h.routine.meals).some((e) => e.who === c.who);
    });
    const theirs = mine.filter((key) => on.has(key.slice(0, 10)));
    const sized = meals.flatMap((meal) => { const t = portionChangeNote(meal, h, c.who, i.numbersOf); return t ? [`${dayLabel(meal.date)} ${meal.meal}${t}`] : []; });
    const id = `T${n + 1}`;
    // The meals code sends back when it fails (fix round 6, ruling 5): its days over a limit or lowered by a tenth (loop.ts), plus
    // any of that person's meals that may change the scorer names; what to change names only those.
    const sendDays = new Set(targetSendDays(c));
    const send = mine.filter((key) => sendDays.has(key.slice(0, 10)));
    const quote = c.target.said?.quote?.trim();
    items.push({ id, kind: "target", key: `${c.who}:${k}`, who: c.who, meals: [], fallback: theirs.length ? theirs : mine, allowed: mine, text: [
      `${id}: ${name}: ${aim} a day${quote ? ` (their words: "${quote}")` : ""}.${c.told ? ` The family was told on ${dayLabel(c.told)} that this target is not reachable with their meals.` : ""}`,
      `  ${LABEL[k].replace(/^g /, "")} a day, code's numbers${showBefore ? ", before this request → now" : ""}: ${daysText || "no full day counted"}.`,
      `  A tenth of the target: ${fmt(((c.target.min ?? c.target.max ?? 0) || 0) / 10)} ${unit}.`,
      ...(showBefore ? [`  Code's mean rule: mean ${c.meanBefore !== null && c.meanNow !== null ? `${fmt(c.meanBefore)} → ${fmt(c.meanNow)}` : "not known"}; a drop is a mean of ${fmt(m.mean)} ${unit} a day further from the target (5% of it). By it: ${c.drop ? `a drop (a mean of ${fmt(c.worse)} ${unit} a day further from it)` : "no drop"}.`] : []),
      ...(sized.length ? [`  Portions changed for them at a meal: ${sized.join("; ")}`] : []),
      ...(mine.length ? [`  Meals code sends back if this fails: ${send.map((key) => `${dayLabel(key.slice(0, 10))} ${key.slice(11)} (${key})`).join(", ") || "none"}. What to change names only these meals, or others you list under meals from: ${mine.join(", ")}.`] : []),
    ].join("\n") });
  });
  return { items, settled };
}

const dateBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** What every item reads, said once: the family (people, hard rules, their words for each meal, each tracked person's targets) and
 *  their recent days (fix round 2: no saved-dish list; the recent days show what they eat). */
export function familyText(i: ScoreInput): string {
  const h = i.household;
  const people = h.tree.filter((n) => n.kind === "person").map((n) => `- ${n.name}${n.about?.length ? ` (${n.about.join("; ")})` : ""}`);
  const hard = allNeeds(h).filter((x) => x.hard).map((x) => `- ${nameOf(h.tree, x.node)}: ${x.text}`);
  const slots = h.routine.meals.filter((m) => m.usual?.trim()).map((m) => `- ${m.name}: ${m.usual!.trim()}`);
  const first = [...i.plan.map((m) => m.date)].sort()[0] ?? "";
  const recent = i.history.filter((m) => !first || (m.date < first && m.date >= dateBefore(first, RECENT_DAYS))).sort((a, b) => a.date.localeCompare(b.date));
  const aims = i.numbersOf ? tracked(h).flatMap((p) => { const t = targetsText(h, p.id); return t ? [`- ${p.name}: ${t}`] : []; }) : [];
  return [
    "The family:", ...people, "",
    ...(hard.length ? ["Hard rules:", ...hard, ""] : []),
    ...(slots.length ? ["Their meals, in their words:", ...slots, ...(h.routine.words ?? []).map((w) => `- ${w}`), ""] : []),
    ...(aims.length ? ["Their daily targets:", ...aims, ""] : []),
    "Their recent days (what they ate):", ...(recent.length ? recent.map((m) => `- ${dayLabel(m.date)} ${dishesLine(m).slice(11)}`) : ["- (none)"]), "",
    ...(i.change ? [`What the family asked now: "${i.change}"`, ""] : []),
  ].join("\n");
}

/** The plan's meals that are no meal item (a change run's meals it did not change, a fresh plan's meals already planned): the
 *  scorer's context for variety and for what goes with what (I2, review 2), one line each. */
export function restText(i: ScoreInput): string[] {
  // A meal carried from an earlier scoring is no item either: read as context.
  const scored = new Set(i.toScore.map(mealKey).filter((k) => !i.known?.has(k)));
  const rest = i.plan.filter((m) => !scored.has(mealKey(m))).sort((a, b) => a.date.localeCompare(b.date));
  return rest.length ? ["The rest of the plan (no items here; for variety and what the plan already has):", ...rest.map((m) => `- ${dayLabel(m.date)} ${dishesLine(m).slice(11)}`), ""] : [];
}

export function scorerPrompt(i: ScoreInput, items: readonly ScoreItem[], again = false): { system: string; user: string; schema: object } {
  const ids = items.map((x) => x.id);
  return { system: SCORER_SYSTEM, schema: SCORER_SCHEMA, user: [familyText(i), ...restText(i), "Items to answer:", "", ...items.map((x) => `${x.text}\n`),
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
    const q = typeof a.quality === "number" && Number.isFinite(a.quality) ? Math.max(0, Math.min(4, a.quality)) : null;
    // The model's fail flag decides (fix round 6, ruling 6 follow-up): a quality that disagrees with it never overrides it, logged.
    const ok = !a.fail;
    if (it.kind === "meal" && q !== null && (q >= QUALITY_BAR) !== ok) log(`decide: WARNING ${it.id} answered fail ${a.fail} at quality ${q} (the bar is ${QUALITY_BAR}): the fail flag is kept`);
    const raw = (Array.isArray(a.meals) ? a.meals : []).map((x) => str(x));
    const named = it.allowed
      ? raw.map((x) => mealOf.get(x.toLowerCase()) ?? it.allowed!.find((k) => k.toLowerCase() === x.toLowerCase())).filter((x): x is string => !!x && it.allowed!.includes(x))
      : raw.map((x) => mealOf.get(x.toLowerCase())).filter((x): x is string => !!x);
    out.set(it.id, { id: it.key, kind: it.kind, ok, why: str(a.why), change: ok ? "" : str(a.change),
      meals: ok ? [] : it.kind === "meal" ? it.meals : [...new Set(named.length ? named : it.fallback)],
      quality: it.kind === "meal" ? q : null, ...(it.who ? { who: it.who } : {}), ...(it.kind === "target" && !ok ? { named: [...new Set(named)] } : {}) });
  }
  return out;
}

/** The meals a failing target sends back (fix round 6, ruling 5): code's days over a limit or lowered (`send`, loop.ts), with the
 *  changeable meals the scorer named for it; code found none, the meals its verdict gives. */
export const sendBack = (v: Pick<Verdict, "meals" | "named">, send: readonly string[]): string[] =>
  send.length ? [...new Set([...send, ...(v.named ?? [])])] : v.meals;

/** The plan scorer: one call for every item, once more for the ids it left out; an item still unanswered passes, logged. */
export function planScorer(ask: Ask, log: (line: string) => void = () => {}): Scorer {
  return async (i: ScoreInput): Promise<Asked<Scores>> => {
    const started = Date.now();
    const { items, settled } = scoreItems(i);
    const got = new Map<string, Verdict>();
    if (items.length) {
      // A call that fails (no JSON, the answer cap reached) is asked once more (fix round 2); a stop (credits, budget) is not.
      let r = await ask<Raw>("score", scorerPrompt(i, items));
      if (!r.ok && !(STOP_CODES as readonly string[]).includes(r.code)) {
        log(`decide: the scorer did not answer (${r.code}): ${r.message}; asked once more`);
        r = await ask<Raw>("score", scorerPrompt(i, items));
      }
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
