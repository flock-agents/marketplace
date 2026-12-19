// What a chat turn's answer says (round 4, owner 15 Dec: the planner no longer writes the chat reply): plain facts the Butler words
// in its own voice, and one code-made template view of the plan (or of a person's portions) that it sends unchanged. Everything
// here is built from saved rows in code; no model call writes any of it.
import { weekdayLong } from "../dates";
import { amountText, andList } from "../messages";
import { dishesFor, mealText } from "./render";
import { platesFor, presentAt } from "./presence";
import { trackingOf, type Gap } from "./nutrition";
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
  /** What stands in the way (inTheWay.ts; owner, 20 Dec): the family's rules, each as a plate change with the day total code
   *  computed it would reach. Said once in the fact as choices; nothing changes until the family picks one. */
  options?: string[] };
/** A target still missed, as the Butler reads it (owner, 19 Dec: "Keep it as it is. Let it say it's not possible."): one entry a
 *  person and target, never one a day. `have`: their range on the short days ("58–78 g"); `days`: how many days are short, `of`:
 *  of how many checked (when known), `dates` the short days; `fact`: the one plain line said once. The days' own lines are inside
 *  the view (routes.ts withShortLines). */
export type ShortFact = { person: string; what: string; aim: string; have: string; days: number; of?: number; dates: string[]; fact: string };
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
  sources?: string };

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
  return h.tree.filter((n) => n.kind === "person").flatMap((n) => {
    const a = plate(was, n.id), b = plate(now, n.id);
    const added = b.filter((d) => !a.includes(d)), dropped = a.filter((d) => !b.includes(d));
    if (!added.length && !dropped.length) return [];
    const name = names.find((x) => x.id === n.id)?.name || n.name;
    return [`${name}: ${[added.length ? `added ${added.join(", ")}` : "", dropped.length ? `dropped ${dropped.join(", ")}` : ""].filter(Boolean).join("; ")}`];
  });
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

/** The gaps as still_short facts, one a person, nutrient and day, in date order: "you" for `speaker` (a node id), else the person's
 *  name as the chat names them (`tree`: render.ts namedTree, so the owner is never "self"). */
export function shortOf(gaps: readonly Gap[], tree: readonly TreeNode[], speaker: string | null,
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
    out.push({ person: speaker && speaker === g.who ? "you" : tree.find((n) => n.id === g.who)?.name?.trim() || g.who, what: NUTRIENT_WORD[g.target.nutrient] ?? g.target.nutrient,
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
    const way = options.length ? ` What is in the way, each of the family's own rules as the change that would lift it: ${options.join("; ")}. Say these once as choices; nothing changes until they pick one.` : "";
    return { person: first.person, what: first.what, aim: first.aim, have, days: s.length, ...(of !== undefined ? { of } : {}), dates: s.map((x) => x.date), fact: fact + way };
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
