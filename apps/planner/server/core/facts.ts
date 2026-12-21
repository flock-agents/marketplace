// What a chat turn's answer says, built from saved rows in code (no model call writes any of it). After the first plan (owner 19 Dec:
// "After the first plan is made, everything is dynamic") the Butler is given plain facts and answers in its own words (PlanFacts);
// before it, the plan's text (`view`) is the planner's own message, sent as written (routes.ts).
import { dayName, weekdayLong, weekdayOf } from "../dates";
import { amountText, andList } from "../messages";
import { dishesFor, mealText, type MealFact } from "./render";
import { platesFor, presentAt } from "./presence";
import { trackingOf, type DayNumbers, type Gap } from "./nutrition";
import type { Household, PlannedMeal, TreeNode } from "./types";

/** A meal this turn changed: its day, the meal, and its dishes before and after ("Vegetable pulao for <name>" for a dish of one
 *  person's own). `from` is [] for a meal that had no dishes (eaten out, not planned); `to` is [] for one that has none now.
 *  `portions`: a person's portion this turn changed there, in plain words ("Ravi: 4 boiled eggs, usually 2"). */
export type ChangedMeal = { day: string; date: string; meal: string; from: string[]; to: string[]; portions?: string[];
  /** Each person whose own plate changed there, what it gained and lost ("Ravi: added Chapati, Dal; dropped Soup"; live run 8:
   *  the reply claimed a change for someone the run never made). Nobody else's plate changed. */
  people?: string[] };
/** A portion a plan run changed at one meal (owner, 16 Dec), in plain words (cycle.ts planRun). */
export type PortionChanged = { date: string; meal: string; text: string };
/** A tracked person's target still missed on a day: `person` is "you" for whoever sent the message, else their name; `what` the
 *  nutrient in plain words; `have` and `aim` with their unit ("58 g", "at least 75 g"). */
export type Short = { person: string; what: string; day: string; date: string; have: string; aim: string;
  /** Why it stays short, as the revise said (live run 6: meeting it would break what the family said, such as a light dinner). */
  why?: string;
  /** How many whole days of this person's the answer checked against the target, when known (owner, 19 Dec: "let it say it's not
   *  possible": short on every one of them is said as not reachable with the current meals). */
  of?: number;
  /** What stands in the way (inTheWay.ts; owner, 21 Dec): the changes the planner's last round said the family's rules keep out
   *  (who, meal, days, dish, what it replaces), each with the day totals code computed over the days it changes, and with more than
   *  one, the day totals with all of them together. Facts only (facts_say): how to put them is the Butler's; nothing changes unless
   *  the family asks. */
  options?: string[] };
/** A target still missed, as the Butler reads it (owner, 19 Dec: "Keep it as it is. Let it say it's not possible."): one entry a
 *  person and target, never one a day. `have`: their range on the short days ("58–78 g"); `days`: how many days are short, `of`:
 *  of how many checked (when known), `dates` the short days; `fact`: the one plain line said once; `in_the_way`: when the last
 *  round left it short, the family's own rules as the changes that would lift it, each with the day totals it would reach (a
 *  fact: routes.ts factsSay). */
export type ShortFact = { person: string; what: string; aim: string; have: string; days: number; of?: number; dates: string[]; fact: string; in_the_way?: string[] };
/** An open question for the family, as data the Butler asks in its own words. `options`: the two answers of a this-time-or-every-
 *  week choice. `exact`: its words are matched when it comes back (the grocery question), so it is asked as worded. */
export type AskFact = { id: string; text: string; options?: string[]; exact?: true };

/** The facts a chat turn answers with. `saved`: what this message stored, short plain phrases worded in code from the saved rows;
 *  `changed`: the meals changed; `still_short`: targets still missed that bear on this turn; `ask`: the open questions; `view`:
 *  the template text the Butler sends unchanged (the plan's days, a person's portions, a numbered list of saved rules), null when
 *  there is nothing to show; `notes`: anything else that is so ("nothing was kept: no dish of yours fits 'our dal'"). */
export type Facts = { saved: string[]; changed: ChangedMeal[]; still_short: Short[]; ask: AskFact[]; view: string | null; notes: string[];
  /** The dates of the days `view` shows, in order, one per day header (re-review 11 R11-1: short days are placed by date). */
  viewDates?: string[];
  /** Days planned this turn (the rest of the setup week, days they asked for): their first and last date. */
  planned?: { from: string; to: string };
  /** Who said each rule the plan follows, for "why is this in the plan?" (context.ts sourcesText). */
  sources?: string;
  /** After the first plan (PlanFacts): the meals a question is about, or the days ahead when the whole plan is the subject; the
   *  Week page link with them; the saved rules as numbered; why nothing could be done; each tracked person's day totals for
   *  `meals`; what this message kept (never before the first plan, never while update_plan is owed: its answer carries it). */
  meals?: MealFact[]; week_link?: string; rules?: string[]; failed?: string; nutrition?: DayTotal[]; kept?: Kept;
  /** A like newly saved that no meal of the plan ahead took: it is saved for the next plan ("<name>: <the like>"). */
  next_plan?: string[];
  /** What the read understood, in its own words, when code worded nothing it kept: for the Butler only, never read back. */
  said?: string[] };

/** What a message kept, for the Butler to answer in its own words (owner 18 Dec: "Planner should send to Butler and Butler can
 *  use its judgement to answer in its own words for these preferences"): `facts`, each thing kept in plain words with its scope
 *  where it has one; `plan`, whether the plan ahead was checked and already fits it, was changed, or is not touched by it (null).
 *  Facts, never a line to send. */
export type Kept = { facts: string[]; plan: "already fits" | "changed" | null };

/** One tracked person's day total for the meals an answer lists (`meals`), as the Week page rounds them: kcal to the nearest 10,
 *  grams whole. `partial`: a dish there has no numbers yet, so the total is low. */
export type DayTotal = { person: string; date: string; day: string; kcal: number; protein_g: number; carbs_g: number; fat_g: number; fibre_g: number; partial?: true };

/** The day totals of `days` (nutrition.ts dayNumbers over the meals listed), by date, then in the household's order; people as the
 *  chat names them (`tree`: render.ts namedTree). */
export function dayTotals(days: readonly DayNumbers[], tree: readonly TreeNode[]): DayTotal[] {
  const rank = (who: string) => { const i = tree.findIndex((n) => n.id === who); return i < 0 ? tree.length : i; };
  // A day with nothing counted yet (its numbers call failed) gives no totals: never a silent 0.
  const counted = days.filter((x) => !x.partial || Object.values(x.numbers).some((v) => v > 0));
  return [...counted].sort((a, b) => a.date.localeCompare(b.date) || rank(a.who) - rank(b.who)).map((x) => ({
    person: tree.find((n) => n.id === x.who)?.name?.trim() || x.who, date: x.date, day: dayName(weekdayOf(x.date)),
    kcal: Math.round(x.numbers.kcal / 10) * 10, protein_g: Math.round(x.numbers.protein_g), carbs_g: Math.round(x.numbers.carbs_g),
    fat_g: Math.round(x.numbers.fat_g), fibre_g: Math.round(x.numbers.fibre_g), ...(x.partial ? { partial: true as const } : {}) }));
}

/** A meal an answer changed, as a fact (render.ts MealFact): its dishes now, and, when the change was about them, each person's
 *  portion changed there (`portions`) and each person whose own plate changed (`people`). */
export type ChangedFact = MealFact & { portions?: string[]; people?: string[] };
/** What an answer after the first plan tells the Butler, as facts, never text to send (owner 19 Dec): `changed`, the meals a change
 *  made; `meals`, the meals a question is about, or the days ahead when the whole plan is the subject; `rules`, the saved rules
 *  as numbered, when asked; `notes`, short fact lines (the plan already fits, an option added, the rest of the week planned, the
 *  first plan's close); `failed`, why nothing could be done; `sources`, who said each rule the plan follows; `week_link`, the Week
 *  page, when the whole plan or the rest of the week is the subject; `nutrition`, each tracked person's day totals for `meals`;
 *  `still_short`, a target still missed, only when new or asked about. */
export type PlanFacts = { changed?: ChangedFact[]; meals?: MealFact[]; rules?: string[]; notes?: string[]; failed?: string; sources?: string; week_link?: string;
  nutrition?: DayTotal[]; still_short?: ShortFact[]; next_plan?: string[] };
export const hasFacts = (f: PlanFacts | undefined): f is PlanFacts => !!f && Object.values(f).some((v) => (Array.isArray(v) ? v.length > 0 : !!v));
/** A changed meal as a fact: its dishes after the change (a meal with none now: "nothing planned"). */
export const changedFact = (c: ChangedMeal): ChangedFact => ({ date: c.date, day: c.day, meal: c.meal, dishes: c.to.length ? c.to.join(", ") : "nothing planned",
  ...(c.portions?.length ? { portions: c.portions } : {}), ...(c.people?.length ? { people: c.people } : {}) });

export const noFacts = (): Facts => ({ saved: [], changed: [], still_short: [], ask: [], view: null, notes: [] });

const key = (m: { date: string; meal: string }) => `${m.date}|${m.meal.trim().toLowerCase()}`;
/** A meal's dishes as the family reads them (render.ts dishesFor): a dish of some people's own "for" them. */
const dishesOf = (m: PlannedMeal | undefined, tree: readonly TreeNode[]): string[] => {
  if (!m) return [];
  if (m.status !== "cook") return [mealText(m, tree).replace(/^[^:]*:\s*/, "")];
  return dishesFor(m, tree).map((d) => (d.for ? `${d.dish} for ${d.for.join(" and ")}` : d.dish));
};

/** The meals that differ from `before` to `after` (as saved), among `only` when given (keys date|meal): a meal planned now that had
 *  no row before is a new day planned, not a change, and is left out. In date order, then the order of `after`. */
export function changedMeals(before: readonly PlannedMeal[], after: readonly PlannedMeal[], tree: readonly TreeNode[], only?: ReadonlySet<string>,
  h?: Pick<Household, "tree" | "routine">): ChangedMeal[] {
  const was = new Map(before.map((m) => [key(m), m]));
  const now = new Map(after.map((m) => [key(m), m]));
  const out: ChangedMeal[] = [];
  const shape = (m: PlannedMeal | undefined) => (m ? `${m.status}|${dishesOf(m, tree).join("|")}` : "");
  for (const m of [...after, ...before.filter((b) => !now.has(key(b)))]) {
    const k = key(m);
    if ((only && !only.has(k)) || !was.has(k) || out.some((x) => key(x) === k)) continue;
    if (shape(was.get(k)) === shape(now.get(k))) continue;
    const people = h ? platesChanged(was.get(k), now.get(k), h, tree) : [];
    out.push({ day: weekdayLong(m.date), date: m.date, meal: m.meal, from: dishesOf(was.get(k), tree), to: dishesOf(now.get(k), tree), ...(people.length ? { people } : {}) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Each person eating a meal whose own plate differs before and after, in plain words, in the household's order (named as `names`
 *  names them). */
function platesChanged(was: PlannedMeal | undefined, now: PlannedMeal | undefined, h: Pick<Household, "tree" | "routine">, names: readonly TreeNode[]): string[] {
  const plate = (m: PlannedMeal | undefined, who: string): string[] => {
    if (!m || m.status !== "cook") return [];
    return platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).find((p) => p.who === who)?.dishes ?? [];
  };
  const people = h.tree.filter((n) => n.kind === "person");
  const moved = people.flatMap((n) => {
    const a = plate(was, n.id), b = plate(now, n.id);
    const added = b.filter((d) => !a.includes(d)), dropped = a.filter((d) => !b.includes(d));
    if (!added.length && !dropped.length) return [];
    const name = names.find((x) => x.id === n.id)?.name || n.name;
    return [{ name, what: [added.length ? `added ${added.join(", ")}` : "", dropped.length ? `dropped ${dropped.join(", ")}` : ""].filter(Boolean).join("; ") }];
  });
  // Everyone eating it changed the same way: the meal's dishes say it all, no line a person (5.7.0-beta.7).
  const eating = people.filter((n) => plate(was, n.id).length || plate(now, n.id).length).length;
  if (moved.length === eating && new Set(moved.map((x) => x.what)).size === 1) return [];
  return moved.map((x) => `${x.name}: ${x.what}`);
}

/** The changed meals with each portion change said on its meal (owner, 16 Dec: the Butler can say it); a meal whose dishes stayed
 *  gets its own entry, its dishes as they are (`plan`) before and after. In date order. */
export function withPortionChanges(changed: readonly ChangedMeal[], portions: readonly PortionChanged[], plan: readonly PlannedMeal[], tree: readonly TreeNode[]): ChangedMeal[] {
  const out = changed.map((c) => ({ ...c }));
  for (const p of portions) {
    let at = out.find((c) => key(c) === key(p));
    if (!at) {
      const dishes = dishesOf(plan.find((m) => key(m) === key(p)), tree);
      out.push(at = { day: weekdayLong(p.date), date: p.date, meal: p.meal, from: dishes, to: dishes });
    }
    if (!(at.portions ??= []).includes(p.text)) at.portions.push(p.text);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const NUTRIENT_WORD: Record<string, string> = { kcal: "calories", protein_g: "protein", carbs_g: "carbs", fat_g: "fat", fibre_g: "fibre" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const amount = (n: number, kcal: boolean) => (kcal ? `${Math.round(n / 10) * 10} kcal` : `${Math.round(n)} g`);

/** The gaps as still_short facts, one a person, nutrient and day, in date order: each person by name as the chat names them (`tree`:
 *  render.ts namedTree, so the owner is never "self"), the sender too (5.7.0-beta.8; `_speaker` is no longer read). */
export function shortOf(gaps: readonly Gap[], tree: readonly TreeNode[], _speaker: string | null,
  /** The revise's reasons a person was left short, by person id and date (PlannedMeal.heldShort). */
  why: readonly { who: string; date: string; why: string }[] = [],
  /** The meals the family set themselves (Week page edits, by meal key): never planned over, so a short day says so (live run 11). */
  held: ReadonlySet<string> = new Set(),
  /** How many whole days each person (by id) was checked on (Short.of). */
  checked: ReadonlyMap<string, number> = new Map()): Short[] {
  const seen = new Set<string>();
  // A reason given word for word for an earlier day of the same person is said once, on its first day (owner, 17 Dec: a short
  // day's reason is that day's own, never the same line repeated).
  const told = new Set<string>();
  const out: Short[] = [];
  for (const g of [...gaps].sort((a, b) => a.date.localeCompare(b.date))) {
    const k = `${g.who}|${g.date}|${g.target.nutrient}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const kcal = g.target.nutrient === "kcal";
    const low = typeof g.target.min === "number" && g.have < g.target.min;
    const own = [...new Set(why.filter((x) => x.who === g.who && x.date === g.date).map((x) => x.why.trim()))].filter((w) => !told.has(`${g.who}|${g.target.nutrient}|${w.toLowerCase()}`));
    own.forEach((w) => told.add(`${g.who}|${g.target.nutrient}|${w.toLowerCase()}`));
    // Code's own numbers for the day first (live run 8: no round kept left no reason at all; protein tune T6: the model's sums were
    // off), then the revise's suggested change.
    const by = g.byMeal && Object.keys(g.byMeal).length ? `${cap(NUTRIENT_WORD[g.target.nutrient] ?? g.target.nutrient)} by meal: ${Object.entries(g.byMeal).map(([m, v]) => `${m} ${amount(v, kcal)}`).join(", ")}; ${low ? `${amount(g.target.min! - g.have, kcal)} to go` : `${amount(g.have - (g.target.max ?? g.have), kcal)} over`}.` : "";
    const theirs = g.meals.filter((k) => held.has(k)).map((k) => k.slice(g.date.length + 1));
    const left = theirs.length ? `${cap(andList(theirs))} ${theirs.length === 1 ? "was" : "were"} set by the family, so I left ${theirs.length === 1 ? "it" : "them"} as ${theirs.length === 1 ? "it is" : "they are"}.` : "";
    const because = [by, own.map((w) => cap(/[.!?]$/.test(w) ? w : `${w}.`)).join(" "), left].filter(Boolean).join(" ");
    // Named, never "you" (5.7.0-beta.8: `nutrition` names people, so both say the same person the same way).
    out.push({ person: tree.find((n) => n.id === g.who)?.name?.trim() || g.who, what: NUTRIENT_WORD[g.target.nutrient] ?? g.target.nutrient,
      day: weekdayLong(g.date), date: g.date, have: amount(g.have, kcal), aim: low ? `at least ${amount(g.target.min!, kcal)}` : `at most ${amount(g.target.max ?? g.have, kcal)}`,
      ...(because ? { why: because } : {}), ...(checked.has(g.who) ? { of: checked.get(g.who)! } : {}) });
  }
  return out;
}

const NUM = /\d+(?:\.\d+)?/;
const numOf = (s: string): number => Number(NUM.exec(s)?.[0] ?? NaN);
/** The short days as one plain fact a person and target (owner, 19 Dec: the target is not reachable with the current meals, with
 *  their actual range; live run 13: the Butler said "a couple of days" for all 9, and "nudged up" when it fell). Code's words and
 *  numbers only: all the days checked short is "not reachable with the current meals"; some of them names those days. */
export function shortFacts(short: readonly Short[]): ShortFact[] {
  const groups = new Map<string, Short[]>();
  for (const x of short) { const k = `${x.person}|${x.what}|${x.aim}`; groups.set(k, [...(groups.get(k) ?? []), x]); }
  return [...groups.values()].map((xs) => {
    const s = [...xs].sort((a, b) => a.date.localeCompare(b.date));
    const first = s[0]!, unit = first.have.replace(NUM, "").trim();
    const ns = s.map((x) => numOf(x.have)).filter((n) => Number.isFinite(n));
    const lo = Math.min(...ns), hi = Math.max(...ns);
    const have = !ns.length ? first.have : lo === hi ? `${lo} ${unit}` : `${lo}–${hi} ${unit}`;
    const of = s.every((x) => typeof x.of === "number") ? Math.max(...s.map((x) => x.of!)) : undefined;
    const you = first.person === "you";
    const kcal = unit === "kcal";
    const target = `${you ? "Your" : `${first.person}'s`} target of ${first.aim}${kcal ? "" : ` ${first.what}`} a day`;
    const all = of !== undefined && s.length >= of;
    const fact = all
      ? `${target} is not reachable with the family's current meals: ${have} a day, ${s.length === 1 ? "short on the one day checked" : s.length === 2 ? "short on both days" : `short on all ${s.length} days`}.`
      : `${target} is not reachable on ${of !== undefined ? `${s.length} of ${of} days` : s.length === 1 ? "one day" : `${s.length} days`} with the family's current meals (${andList(s.map((x) => x.day))}): ${have} ${s.length === 1 ? "that day" : "on those days"}.`;
    const options = [...new Set(s.flatMap((x) => x.options ?? []))];
    return { person: first.person, what: first.what, aim: first.aim, have, days: s.length, ...(of !== undefined ? { of } : {}), dates: s.map((x) => x.date), fact,
      ...(options.length ? { in_the_way: options } : {}) };
  });
}

const said = (id: string, speaker: string | null, tree: readonly TreeNode[]) => (speaker === id ? "you" : tree.find((n) => n.id === id)?.name?.trim() || id);
const aimText = (t: { nutrient: string; min?: number | null; max?: number | null }) => {
  const kcal = t.nutrient === "kcal", unit = (n: number) => (kcal ? `${n} kcal` : `${n} g ${NUTRIENT_WORD[t.nutrient] ?? t.nutrient}`);
  return [typeof t.min === "number" ? `at least ${unit(t.min)}` : "", typeof t.max === "number" ? `at most ${unit(t.max)}` : ""].filter(Boolean).join(" and ");
};
const portionWords = (p: { dish: string; extra?: string; meal?: string | null; count: number; unit?: string }) =>
  `${amountText(p.count, p.unit, (p.extra ? `${p.extra} with ${p.dish}` : p.dish).toLowerCase())}${p.meal ? ` at ${p.meal.toLowerCase()}` : ""}`;

/** What a message saved about nutrition, in code's plain words from the tree before and after (`names`: the tree as the chat
 *  names people): the family's tracking turned on or off, a daily target set, changed or removed, and a portion the family gave. */
export function nutritionSaved(before: Household, after: Household, speaker: string | null, names: readonly TreeNode[]): string[] {
  const out: string[] = [];
  const on = !!trackingOf(after)?.on;
  if (on !== !!trackingOf(before)?.on) out.push(`Tracking ${on ? "on" : "off"} for the family.`);
  for (const n of after.tree) {
    if (n.kind !== "person") continue;
    const was = before.tree.find((x) => x.id === n.id);
    const who = said(n.id, speaker, names);
    const t0 = new Map((was?.targets ?? []).map((t) => [t.nutrient, t]));
    for (const t of n.targets ?? []) {
      const had = t0.get(t.nutrient);
      if (!had || aimText(had) !== aimText(t)) out.push(`Daily target for ${who}: ${aimText(t)}.`);
    }
    for (const t of was?.targets ?? []) if (!(n.targets ?? []).some((x) => x.nutrient === t.nutrient)) out.push(`Daily target removed for ${who}: ${aimText(t)}.`);
    const mine = (h?: TreeNode) => (h?.portions ?? []).filter((p) => p.by === "family" && p.dish);
    const had = new Set(mine(was).map((p) => portionWords(p)));
    const now = mine(n).map((p) => portionWords(p)).filter((p) => !had.has(p));
    if (now.length) out.push(`Portion for ${who}: ${now.join(", ")}.`);
  }
  return out;
}
