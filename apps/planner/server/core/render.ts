// Step 5, the plain list: code renders saved meals for the chat, one line a meal: its dishes in order, a dish made especially for
// someone as for them ("Ragi dosa for Grandpa", "Curd rice for Riya"). Plates, boxes and packing are internal and never shown;
// nothing else internal is rendered either: no scores, ids, reasons or rules. The Week page reads the same view (dishesFor).
import { dayName, weekdayOf } from "../dates";
import { chatName } from "./names";
import { ASSISTANT } from "./householdStore";
import { mealRank } from "./slots";
import { addedAt, knownDays, tracked, type DayNumbers, type DishNumbers, type NutritionTarget } from "./nutrition";
import { lineage, platesFor, presentAt } from "./presence";
import { numbersRun } from "./nutritionText";
import type { Household, PlannedMeal, RoutineMeal, SlotOff, TreeNode } from "./types";

/** A meal is planned or it is not; why is only a note (owner, 24 Dec: "arent they just notes for not planned"). A status saved by
 *  the read, the plan or before then ("order_in") is that note when the family gave none of their own. */
const STATUS_NOTE: Record<SlotOff["how"], string | null> = { eat_out: "eating out", order_in: "ordering in", leftovers: "leftovers", skip: null };
export const offNote = (how: SlotOff["how"], reason: string | null | undefined): string | null => reason?.trim() || STATUS_NOTE[how];
const awayText = (m: PlannedMeal): string => {
  const why = m.status === "cook" ? null : offNote(m.status, m.note);
  return why ? `not planned (${why})` : "not planned";
};

/** Names joined, each once: one person can be two entries of an old household. */
const andNames = (all: string[]): string => {
  const xs = [...new Set(all)];
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
};

/** Whom each of a meal's dishes is for: null for a dish most of the people eating it have (it reads as the meal's), else the
 *  names of those who do ("Missi roti for Evani"). Packed or not makes no difference to the family: a box is a plate. One view
 *  for the message and the Week page. */
export function dishesFor(m: PlannedMeal, tree: readonly TreeNode[]): { dish: string; for: string[] | null }[] {
  // A person with no name of their own is said as the owner says them ("your husband", "the kids"): names.ts chatName.
  const name = (who: string) => chatName(tree, who);
  return dishesForIds(m).map((d) => ({ dish: d.dish, for: d.for ? d.for.map(name) : null }));
}
/** dishesFor by node id: null for the meal's own dish, else the ids of the plates it is on. */
function dishesForIds(m: PlannedMeal): { dish: string; for: string[] | null }[] {
  return m.dishes.map((dish) => {
    const on = m.plates.filter((p) => p.dishes.includes(dish));
    // A dish on nobody's plate (its plate's person not at this meal) is named for no one, never "for " with a blank.
    return { dish, for: !m.plates.length || !on.length || on.length * 2 > m.plates.length || on.some((p) => p.who === "household") ? null : on.map((p) => p.who) };
  });
}

/** A person's short instruction ("two phulkas, no rice for Appa"): the only notes the family reads, and only on a plate that
 *  differs from the meal's shared dishes (a dish of their own, or one of the shared dishes left out). A note on a plate like
 *  everyone else's restates a standing need and never shows. */
export function notesFor(m: PlannedMeal, tree: readonly TreeNode[]): string[] {
  return notedPlates(m, tree).map((n) => n.text);
}

function notedPlates(m: PlannedMeal, tree: readonly TreeNode[]): { text: string; ownDish: boolean }[] {
  const shared = new Set(dishesFor(m, tree).filter((d) => !d.for).map((d) => d.dish));
  const differs = (dishes: string[]) => { const own = new Set(dishes); return own.size !== shared.size || [...own].some((d) => !shared.has(d)); };
  return m.plates.filter((p) => p.note && differs(p.dishes)).map((p) => ({ ownDish: p.dishes.some((d) => !shared.has(d)),
    text: `${p.note!.trim().replace(/[.!;,]+$/, "")} for ${chatName(tree, p.who)}` }));
}

/** The dishes the family added to a meal (owner, 18 Dec), for whom (node ids): exactly those the day's numbers count (nutrition.ts
 *  plateNumbers: a tracked person's, at a cooked meal they have a plate at). */
export type AddedShown = (m: PlannedMeal) => { who: string; dish: string }[];
export function addedShown(h: Household): AddedShown {
  const people = new Map(tracked(h).map((p) => [p.id, p]));
  return (m) => (m.status !== "cook" || !people.size ? [] : platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)
    .flatMap((plate) => { const p = people.get(plate.who); return p ? addedAt(p, m.date, m.meal).map((a) => ({ who: p.id, dish: a.dish })) : []; }));
}

/** One meal as a line, its dishes in the meal's order, a dish made especially for some as for them: "Dinner: Phulka, Missi roti
 *  for Evani, Lauki sabzi". Plates, boxes and packing never show. A dish the family added for someone (`added`) comes last, for them,
 *  marked so (live run 10: "Curd for Ekta (added)"). */
export function mealText(m: PlannedMeal, tree: readonly TreeNode[], boxed?: (dish: string, who: string) => boolean, added?: AddedShown): string {
  if (m.status !== "cook") return `${m.meal}: ${awayText(m)}`;
  // A person with no name of their own is said as the owner says them ("your husband", "the kids"): names.ts chatName.
  const name = (who: string) => chatName(tree, who);
  // A dish made for someone that their own box that day already holds goes only on the box's line (`boxed`), never twice.
  const dishes = dishesForIds(m).flatMap((d) => {
    if (!d.for) return [d.dish];
    const who = boxed ? d.for.filter((w) => !boxed(d.dish, w)) : d.for;
    return who.length ? [`${d.dish} for ${andNames(who.map(name))}`] : [];
  });
  // A plate with a dish of its own already reads as that dish "for them" (its amount in the dish's name); its note would only say it
  // again, so the chat shows notes only of plates that leave out shared dishes. The Week page keeps every note (notesFor).
  const notes = notedPlates(m, tree).filter((n) => !n.ownDish).map((n) => n.text);
  const extra = new Map<string, string[]>();
  for (const a of added?.(m) ?? []) extra.set(a.dish, [...(extra.get(a.dish) ?? []), a.who]);
  dishes.push(...[...extra].map(([dish, who]) => `${dish} for ${andNames(who.map(name))} (added)`));
  return `${m.meal}: ${dishes.join(", ")}${notes.length ? `. ${notes.join(". ")}` : ""}`;
}

/** Meals in the day's order: by date, then as the family's meals of the day come (`order`), any other meal after them. */
export function inDayOrder<T extends Pick<PlannedMeal, "date" | "meal">>(meals: readonly T[], order: readonly string[]): T[] {
  const rank = (m: T) => { const n = order.findIndex((x) => x.toLowerCase() === m.meal.toLowerCase()); return n < 0 ? order.length : n; };
  return [...meals].sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b));
}

const MAIN_MEALS = ["breakfast", "lunch", "dinner"];
const low = (v: string | null | undefined): string => (v ?? "").trim().toLowerCase();

/** A box: a slot for some people only (`for`, a child's tiffin), or a meal whose name says it is one; never a main meal. */
const isBox = (meal: string, slots: readonly RoutineMeal[]): boolean => {
  if (MAIN_MEALS.includes(low(meal))) return false;
  const s = slots.find((x) => low(x.name) === low(meal));
  return !!s?.for?.length || /\b(box|tiffin|dabba)\b/i.test(meal);
};

/** The main meal a box's name says ("Yash lunch box": lunch), by the meal words only, never a person's name; the first one
 *  its name says when it says more than one; null when it says none. */
const mainMealOf = (meal: string): string | null => {
  const hits = MAIN_MEALS.map((w) => ({ w, at: meal.search(new RegExp(`\\b${w}\\b`, "i")) })).filter((x) => x.at >= 0);
  return hits.length ? hits.sort((a, b) => a.at - b.at)[0]!.w : null;
};

/** A day's meals as the chat lists them (owner, 10 Dec): by date, the family's meals in the order a person reads them (slots.ts
 *  mealRank: Breakfast, Lunch, Dinner, a brunch or a snack where it falls); each box right after the main meal its name says
 *  ("Yash breakfast box" after Breakfast); a box whose name says no main meal where its own time puts it, else a part of its
 *  name, else with breakfast (slots.ts mealRank; owner, 10 Dec: a "School snack box" never after dinner). */
export function inChatOrder<T extends Pick<PlannedMeal, "date" | "meal">>(meals: readonly T[], slots: readonly RoutineMeal[]): T[] {
  const rank = mealRank(slots);
  const key = (m: T): [number, number, number] => {
    if (!isBox(m.meal, slots)) return [rank(m.meal), 0, 0];
    const main = mainMealOf(m.meal);
    return main ? [rank(main), 1, rank(m.meal)] : [rank(m.meal), 0, 0];
  };
  return [...meals].sort((a, b) => { const x = key(a), y = key(b); return a.date.localeCompare(b.date) || x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
}

/** Each meal line of a chat message starts with this (owner, 10 Dec); a day's header line does not. */
export const MEAL_BULLET = "• ";

/** What each person's boxes hold on one day: person id to the dishes (lower case) of the box meals that are theirs (the box's
 *  plates, else the slot's `for`). */
function boxesOf(day: readonly PlannedMeal[], slots: readonly RoutineMeal[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (who: string, dishes: readonly string[]) => { if (who === "household") return; const set = out.get(who) ?? new Set<string>(); dishes.forEach((d) => set.add(low(d))); out.set(who, set); };
  for (const m of day) {
    if (m.status !== "cook" || !isBox(m.meal, slots)) continue;
    const slot = slots.find((x) => low(x.name) === low(m.meal));
    const people = m.plates.filter((p) => p.who !== "household");
    if (people.length) people.forEach((p) => add(p.who, p.dishes));
    for (const who of slot?.for ?? []) add(who, [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]);
  }
  return out;
}

/** Meals by day: a bold weekday, then a bulleted line a meal. Given the slots (`slots`): in chat order (inChatOrder), and a
 *  person's box dishes only on the box's line, never also "for them" on the family meal's. */
export function daysText(meals: readonly PlannedMeal[], tree: readonly TreeNode[], slots?: readonly RoutineMeal[], nutrition?: DayLines, added?: AddedShown): string {
  const days = [...new Set(meals.map((m) => m.date))].sort();
  return days.map((d) => {
    const day = meals.filter((m) => m.date === d);
    const ordered = slots ? inChatOrder(day, slots) : day;
    const boxes = slots ? boxesOf(day, slots) : new Map<string, Set<string>>();
    const boxed = (m: PlannedMeal) => (slots && !isBox(m.meal, slots) ? (dish: string, who: string) => !!boxes.get(who)?.has(low(dish)) : undefined);
    return [`*${dayName(weekdayOf(d))}*`, ...ordered.map((m) => `${MEAL_BULLET}${mealText(m, tree, boxed(m), added)}`), ...(nutrition?.(d) ?? [])].join("\n");
  }).join("\n\n");
}

/** A day's nutrition lines for the chat: one per tracked person, after that day's meals; none when nobody is tracked. */
export type DayLines = (date: string) => string[];

/** One person's day as the message's line: "Dad's day: 1850 kcal · 62 g protein (aim ≥60 g protein) · 240 g carbs · 31 g fibre"; fat is
 *  on the Week page only; "(partial)" when a dish had no numbers. Labelled the day's (round 5, live: under one meal it read as that
 *  meal's numbers). */
export function dayNumbersLine(name: string, day: DayNumbers, targets: readonly NutritionTarget[] = []): string {
  return `${name}'s day${day.partial ? " (partial)" : ""}: ${numbersRun(day.numbers, targets)}`;
}

/** The nutrition lines of the days a message shows: each tracked person's day from the saved plan of that date (`planOf`), their
 *  name from `names`. A person with nothing known that day has no line. */
export function nutritionLines(h: Household, names: readonly TreeNode[], numbersOf: (dish: string) => DishNumbers | null, planOf: (date: string) => PlannedMeal[]): DayLines {
  if (!tracked(h).length) return () => [];
  return (date) => knownDays(h, planOf(date), numbersOf, names).map((d) => dayNumbersLine(d.name, d, d.targets));
}

/** One meal as a fact for the agent: its date and weekday, the meal and whom it is for when it is not everyone's, all its dishes,
 *  and what its plates need. */
export type MealFact = { date: string; day: string; meal: string; for?: string; dishes: string; notes?: string[];
  /** Each person's plate when the plates differ (fix round 5, live 15 t11: "Paneer pulao" on two of three plates read as one
   *  person's): "Anay: Paneer pulao (shared)", every person eating the meal, a dish on more than one plate marked shared. */
  plates?: string[] };

/** A meal's dishes in full, each with who has it: nothing for a dish everyone at the meal has, "not for Riya" for one most have,
 *  "for Riya" for one only some have. The meal's own plates decide, never what else a person eats that day. */
function dishesInFull(m: PlannedMeal, tree: readonly TreeNode[]): string {
  if (m.status !== "cook") return awayText(m);
  if (!m.dishes.length) return "no dishes yet";
  const names = (plates: PlannedMeal["plates"]) => andNames(plates.map((p) => chatName(tree, p.who)));
  return m.dishes.map((dish) => {
    const on = m.plates.filter((p) => p.dishes.includes(dish)), off = m.plates.filter((p) => !p.dishes.includes(dish));
    // On nobody's plate (its person is not at this meal): the meal's own, named for no one.
    if (!on.length || !off.length) return dish;
    const most = on.some((p) => p.who === "household") || (on.length > off.length && !off.some((p) => p.who === "household"));
    return most ? `${dish} (not for ${names(off)})` : `${dish} for ${names(on)}`;
  }).join(", ");
}

/** Whom a meal is for when at most half of those at home are at it (a dinner one person eats): its plates' people; else none. */
function someOnly(m: PlannedMeal, tree: readonly TreeNode[]): string[] {
  const who = m.status === "cook" ? m.plates.map((p) => p.who) : [];
  if (!who.length || who.includes("household")) return [];
  // Through lineage: a household saved as its own parent is climbed once, never for ever.
  const has = (n: TreeNode): boolean => lineage(tree, n.id).some((x) => who.includes(x.id));
  // By name: the owner's own node and their named one are one person.
  const people = (ns: readonly TreeNode[]) => new Set(ns.map((n) => low(n.name) || n.id)).size;
  const home = tree.filter((n) => n.kind === "person" && n.presence?.usuallyHome !== false);
  return people(home) > 1 && people(home.filter(has)) * 2 <= people(home) ? who : [];
}

/** Meals as facts, in chat order. Nothing the chat's list leaves out to read shorter is left out here (owner, 21 Dec: the agent
 *  decides what to share, so it is given everything): a dish also in someone's box, and the note of every plate that differs from
 *  the shared dishes, one with a dish of its own too. A note on a plate like everyone's is a standing need, never a reminder
 *  (notesFor; owner, v5-6). */
export function mealFacts(meals: readonly PlannedMeal[], tree: readonly TreeNode[], slots: readonly RoutineMeal[]): MealFact[] {
  return inChatOrder(meals, slots).map((m) => {
    const people = slots.find((s) => low(s.name) === low(m.meal))?.for ?? someOnly(m, tree);
    const notes = m.status === "cook" ? notesFor(m, tree) : [];
    return { date: m.date, day: dayName(weekdayOf(m.date)), meal: m.meal, ...(people.length ? { for: andNames(people.map((who) => chatName(tree, who))) } : {}),
      dishes: dishesInFull(m, tree), ...(notes.length ? { notes } : {}), ...platesFact(m, tree) };
  });
}

/** A meal's plates as facts, when they differ: each person with a dish, their dishes in the meal's order, a dish on more than one
 *  plate marked "(shared)". Plates all alike, or one plate: none (the dishes say it). */
function platesFact(m: PlannedMeal, tree: readonly TreeNode[]): { plates?: string[] } {
  const plates = m.plates.filter((p) => p.dishes.length && p.who !== "household");
  if (plates.length < 2) return {};
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  if (plates.every((p) => same(p.dishes, plates[0]!.dishes))) return {};
  const on = (dish: string) => plates.filter((p) => p.dishes.includes(dish)).length;
  return { plates: plates.map((p) => `${chatName(tree, p.who)}: ${p.dishes.map((x) => (on(x) > 1 ? `${x} (shared)` : x)).join(", ")}`) };
}

/** Words that stand for the person who set the planner up, never their name ("self", "Me"). */
const OWNER_WORDS = ["self", "me", "myself", "owner", "i"];
/** A node known by no name of its own: no name, an owner word, or its id written as the name ("self" on "self"). */
const unnamed = (n: Pick<TreeNode, "id" | "name">): boolean => !n.name.trim() || OWNER_WORDS.includes(low(n.name)) || low(n.name) === low(n.id);

/** The owner's own name, for the chat (owner, 10 Dec: "Four boiled eggs for self"): their node's name when it is a name, else
 *  the speaker Flock relays as the owner ("self" / "owner"), else the one family speaker with no relation (Flock gives everyone
 *  else theirs) who is no other person of the tree, else the one person the saved quotes are by who is no other person of the
 *  tree. Null when none of these is clear. Plumbing on stored fields only. */
export function ownerName(tree: readonly TreeNode[], chat: readonly { who: string; relation?: string }[] = []): string | null {
  const node = tree.find((n) => n.kind === "person" && OWNER_WORDS.includes(low(n.id)));
  if (node && !unnamed(node)) return node.name;
  const others = new Set(tree.filter((n) => n.kind === "person" && n !== node && !unnamed(n)).map((n) => low(n.name)));
  const family = chat.filter((l) => l.who?.trim() && l.who !== ASSISTANT && low(l.who) !== "family");
  const own = family.find((l) => ["self", "owner"].includes(low(l.relation)));
  if (own) return own.who.trim();
  const one = (names: (string | null | undefined)[]): string | null => {
    const set = [...new Map(names.filter((x): x is string => !!x?.trim() && !others.has(low(x))).map((x) => [low(x), x.trim()])).values()];
    return set.length === 1 ? set[0]! : null;
  };
  return one(family.filter((l) => !low(l.relation)).map((l) => l.who))
    ?? one(tree.flatMap((n) => [...n.said.map((x) => x.by), ...n.needs.map((x) => x.said?.by)]));
}

/** The tree as people are named in the chat: the owner's node ("self", "Me") by their own name (ownerName), added when the
 *  tree holds their plates or needs but no node for them. */
export function namedTree(tree: readonly TreeNode[], owner: string | null): TreeNode[] {
  if (!owner) return [...tree];
  const at = tree.findIndex((n) => n.kind === "person" && OWNER_WORDS.includes(low(n.id)));
  if (at < 0) return [...tree, { id: "self", kind: "person", name: owner, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }];
  return unnamed(tree[at]!) ? tree.map((n, i) => (i === at ? { ...n, name: owner } : n)) : [...tree];
}

/** A stored plan's days as the chat text (owner, 10 Dec), for any caller that holds the plan rows and the household: each day
 *  Breakfast, Lunch, Dinner, then each box on its own line; a person's box dishes only on the box's line; people by their name
 *  (the owner too: ownerName from the setup chat). No title, words or link: messageText adds those. */
export function planDaysText(meals: readonly PlannedMeal[], household: Pick<Household, "tree" | "routine">, chat: readonly { who: string; relation?: string }[] = []): string {
  return daysText(meals, namedTree(household.tree, ownerName(household.tree, chat)), household.routine.meals);
}

/** "Wednesday to Friday is planned." */
export function rangeTitle(from: string, to: string): string {
  const name = (d: string) => dayName(weekdayOf(d));
  return from === to ? `${name(from)} is planned.` : `${name(from)} to ${name(to)} is planned.`;
}

/** The message the family gets: the title, the meals, the model's short words and question, and the Week page link when given
 *  (owner, 8 Dec: only with the whole plan shown, never under a one-meal answer or a small change). */
/** The most days a chat message lists (owner, 10 Dec): the rest are on the Week page, which they can keep as an app. */
export const MAX_CHAT_DAYS = 5;
/** How the line for the days past MAX_CHAT_DAYS ends; restOnWeekPage names them. */
export const REST_ON_WEEK_PAGE = "on the Week page.";
/** The days a message leaves out, named (owner, 11 Dec: "Monday to Sunday is planned" over five days read as wrong):
 *  "Saturday is on the Week page.", "Saturday and Sunday are on the Week page.", "Friday to Sunday are on the Week page." */
export function restOnWeekPage(dates: readonly string[]): string {
  const d = [...dates].sort(), name = (x: string) => dayName(weekdayOf(x));
  if (d.length === 1) return `${name(d[0])} is ${REST_ON_WEEK_PAGE}`;
  return `${d.length === 2 ? `${name(d[0])} and ${name(d[1])}` : `${name(d[0])} to ${name(d[d.length - 1])}`} are ${REST_ON_WEEK_PAGE}`;
}

/** The message the family gets: the title, the meals (at most MAX_CHAT_DAYS days; past that, a line saying the rest are on the
 *  Week page, with `weekLink` when no `link` is given), the model's short words and question, and the Week page link when
 *  given (owner, 8 Dec: only with the whole plan shown, never under a one-meal answer or a small change). */
export function messageText(o: { title: string; meals: readonly PlannedMeal[]; tree: readonly TreeNode[]; slots?: readonly RoutineMeal[]; nutrition?: DayLines; added?: AddedShown; words?: string | null; question?: string | null; link?: string | null; weekLink?: string | null }): string {
  const all = [...new Set(o.meals.map((m) => m.date))].sort();
  const days = all.slice(0, MAX_CHAT_DAYS);
  const cut = all.length > MAX_CHAT_DAYS;
  const meals = cut ? o.meals.filter((m) => days.includes(m.date)) : o.meals;
  const link = o.link ?? (cut ? o.weekLink ?? null : null);
  return [o.title, "", daysText(meals, o.tree, o.slots, o.nutrition, o.added), ...(cut ? ["", restOnWeekPage(all.slice(MAX_CHAT_DAYS))] : []), ...(o.words ? ["", o.words] : []),
    ...(o.question ? ["", o.question] : []), ...(link ? ["", `[Week page](${link})`] : [])].join("\n");
}

/** The Week page link moved to the message's last line (owner, 10 Dec), whatever was added after the plan. */
export function linkLast(message: string): string {
  const link = /\n*\[Week page\]\([^)]*\)/.exec(message)?.[0];
  return !link || message.endsWith(link) ? message : `${message.replace(link, "").trimEnd()}\n\n${link.trim()}`;
}
