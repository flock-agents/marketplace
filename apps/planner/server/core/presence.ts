// Who is at each meal, from the model's own explicit data: the routine's where (node, meal, weekdays, home / packed / out), each
// node's stays and away dates, and whether it is usually home. Code only looks these up; it reads no words. A person (or a group
// with no person of its own) eats; the household eats as itself only when the tree has nobody else. Each eater's plate is theirs,
// else their group's, else the household's.
import { weekdayOf } from "../dates";
import { allNeeds, type Need, type Plate, type PlannedMeal, type TreeNode } from "./types";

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

/** Who eats this meal and whether their plate is packed. */
export function presentAt(tree: readonly TreeNode[], where: { who: string; meal: string; weekdays?: string[]; where: string }[], date: string, meal: string): Eater[] {
  const day = weekdayOf(date);
  const out: Eater[] = [];
  for (const e of eaters(tree)) {
    if (e.presence.usuallyHome ? covers(e.presence.away, date, meal) : !covers(e.presence.stays, date, meal)) continue;
    // The nearest node's rule wins: the person's own over their group's over the household's.
    const rule = lineage(tree, e.id).map((n) => where.find((w) => w.who === n.id && same(w.meal, meal) && (!w.weekdays?.length || w.weekdays.includes(day)))).find(Boolean);
    if (rule?.where === "out") continue;
    out.push({ who: e.id, packed: rule?.where === "packed" });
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

/** The needs that hold for an eater at a meal: their own and their groups', and every need marked for everyone of a node that is
 *  at the meal; each only at the meals and dates its scope names (its days in words are the model's to judge). */
export function needsFor(tree: readonly TreeNode[], who: string, present: Eater[], date: string, meal: string): (Need & { node: string })[] {
  const mine = new Set(lineage(tree, who).map((n) => n.id));
  const there = new Set(present.flatMap((p) => lineage(tree, p.who).map((n) => n.id)));
  const holds = (x: Need) => (!x.meals.length || x.meals.some((m) => same(m, meal))) && (!x.from || x.from <= date) && (!x.to || date <= x.to);
  return allNeeds({ tree: [...tree] }).filter((x) => (mine.has(x.node) || (x.everyone && there.has(x.node))) && holds(x));
}
