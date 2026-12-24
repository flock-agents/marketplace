// Who is at each meal, from the model's own explicit data: the routine's where (node, meal, weekdays, home / packed / out), each
// node's stays and away dates, and whether it is usually home. Code only looks these up; it reads no words. A person (or a group
// with no person of its own) eats; the household eats as itself only when the tree has nobody else. Each eater's plate is theirs,
// else their group's, else the household's.
import { weekdayOf } from "../dates";
import { allNeeds, type Need, type Plate, type PlannedMeal, type RoutineMeal, type TreeNode } from "./types";
import { findPerson } from "./edits";

export type Eater = { who: string; packed: boolean };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The nodes that eat: people, and groups with no person under them; the household when there is no one else. */
export function eaters(tree: readonly TreeNode[]): TreeNode[] {
  const out = tree.filter((n) => n.kind === "person" || (n.kind === "group" && !tree.some((c) => c.parent === n.id)));
  return out.length ? out : tree.filter((n) => n.kind === "household");
}

/** A node and the groups above it, nearest first. */
export function lineage(tree: readonly TreeNode[], id: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (let n = tree.find((x) => x.id === id); n && !out.includes(n); n = n.parent ? tree.find((x) => x.id === n!.parent) : undefined) out.push(n);
  return out;
}

const covers = (spans: { from: string; to: string; meals?: string[] }[] | undefined, date: string, meal: string) =>
  (spans ?? []).some((s) => s.from <= date && date <= s.to && (!s.meals?.length || s.meals.some((m) => same(m, meal))));

/** Is this person home for the meal by a dated stay of theirs, though they are usually home (a child on holiday): it holds over the
 *  routine's "out" and "packed" that day. */
export const homeFor = (tree: readonly TreeNode[], who: string, date: string, meal: string): boolean => {
  const n = tree.find((x) => x.id === who);
  return !!n?.presence.usuallyHome && covers(n.presence.stays, date, meal);
};

/** A slot's `for` as node ids (final review I4: the read often writes a name, "Chirag", for node `son`): each entry is a node id,
 *  else the person it names (findPerson, by name or relation), else a node of that name; an entry that is no one is dropped. */
export function forIds(tree: readonly TreeNode[], f: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const x of (f ?? []).map((v) => String(v ?? "").trim()).filter(Boolean)) {
    const n = tree.find((t) => t.id === x) ?? findPerson(tree, { name: x, relation: x })
      ?? tree.find((t) => t.kind !== "household" && same(t.name, x)) ?? null;
    if (n && n.kind !== "household" && !out.includes(n.id)) out.push(n.id);
  }
  return out;
}

/** Who eats this meal and whether their plate is packed. */
export function presentAt(tree: readonly TreeNode[], where: { who: string; meal: string; weekdays?: string[]; where: string }[], date: string, meal: string, slots?: readonly RoutineMeal[]): Eater[] {
  const day = weekdayOf(date);
  const out: Eater[] = [];
  // A slot of their own (a snack box for Chirag) names who it is for: nobody else is at it. No `for`: everyone present.
  // A `for` that names no one in the household keeps the slot everyone's, never no one's.
  const only = forIds(tree, slots?.find((s) => same(s.name, meal))?.for);
  for (const e of eaters(tree)) {
    if (e.presence.usuallyHome ? covers(e.presence.away, date, meal) : !covers(e.presence.stays, date, meal)) continue;
    // The nearest node's rule wins: the person's own over their group's over the household's.
    const rule = lineage(tree, e.id).map((n) => where.find((w) => w.who === n.id && same(w.meal, meal) && (!w.weekdays?.length || w.weekdays.includes(day)))).find(Boolean);
    const home = homeFor(tree, e.id, date, meal);
    // A slot kept for others takes them in only when their stay names it.
    const named = home && (e.presence.stays ?? []).some((s) => s.from <= date && date <= s.to && s.meals?.some((m) => same(m, meal)));
    if ((rule?.where === "out" && !home) || (only.length && !named && !lineage(tree, e.id).some((n) => only.includes(n.id)))) continue;
    out.push({ who: e.id, packed: rule?.where === "packed" && !home });
  }
  return out;
}

/** Each eater's plate at a meal: their own, else their nearest group's, else the household's; the meal's dishes for everyone
 *  only when the model gave no plates at all. Someone the model gave no plate, or a plate with no dishes (a fast through this
 *  meal), has none: the model's plates are kept as given. */
export function platesFor(m: PlannedMeal, present: Eater[], tree: readonly TreeNode[]): Plate[] {
  return present.flatMap((e) => {
    const own = lineage(tree, e.who).map((n) => m.plates.find((p) => p.who === n.id)).find(Boolean);
    const dishes = m.plates.length ? own?.dishes ?? [] : m.dishes;
    return dishes.length ? [{ who: e.who, dishes, ...(e.packed || own?.packed ? { packed: true } : {}), ...(own?.note ? { note: own.note } : {}) }] : [];
  });
}

/** A plate is packed exactly where a routine.where item says "packed" for that person, meal and weekday; a plate the model marked
 *  packed anywhere else is a plain plate (a box is the family's routine, never the model's guess). */
export function packedByWhere(plates: Plate[], where: { who: string; meal: string; weekdays?: string[]; where: string }[], date: string, meal: string): Plate[] {
  const day = weekdayOf(date);
  return plates.map((p) => {
    const { packed: _drop, ...rest } = p;
    const packed = where.some((w) => w.who === p.who && same(w.meal, meal) && (!w.weekdays?.length || w.weekdays.includes(day)) && w.where === "packed");
    return packed ? { ...rest, packed: true } : rest;
  });
}

/** The needs that hold for an eater at a meal: their own and their groups', and every need marked for everyone of a node that is
 *  at the meal; each only at the meals and dates its scope names (its days in words are the model's to judge). */
export function needsFor(tree: readonly TreeNode[], who: string, present: Eater[], date: string, meal: string): (Need & { node: string })[] {
  const mine = new Set(lineage(tree, who).map((n) => n.id));
  const there = new Set(present.flatMap((p) => lineage(tree, p.who).map((n) => n.id)));
  const holds = (x: Need) => (!x.meals.length || x.meals.some((m) => same(m, meal))) && (!x.from || x.from <= date) && (!x.to || date <= x.to);
  return allNeeds({ tree: [...tree] }).filter((x) => (mine.has(x.node) || (x.everyone && there.has(x.node))) && holds(x));
}
