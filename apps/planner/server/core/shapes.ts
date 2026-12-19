// Rule shapes and slot fills: the few structured forms a family's firm rules and box layouts are stored as, checked in code.
// This module stands alone (no loop.ts): the check module that uses it is imported by loop.ts.
import { kindNamed, kindOf, norm } from "./catalog";
import { FOOD_GROUPS, containsFood, dishHas, groupsOf, words } from "./contents";
import { chatName } from "./names";
import type { RoutineMeal, Shape, SlotFill, Target, TreeNode, Need } from "./types";

export const COUNT = /^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|half|\d+)\s+/;
/** A dish's name as a removal is matched (catalog.norm, then no count before it and no plural s): "Four boiled eggs", "One boiled
 *  egg" and "Boiled eggs" are one dish; "Egg Satti Soru" is not "Egg curry". */
export const dishKey = (d: string): string => norm(d).replace(COUNT, "").split(" ").map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)).join(" ");

const isGroup = (g: string): boolean => Object.prototype.hasOwnProperty.call(FOOD_GROUPS, g);

/** A word the family used as a target: a food group, else a catalog kind, else a dish by its words. */
export const targetOf = (word: string): Target => {
  const w = norm(word);
  if (isGroup(w)) return { group: w };
  const k = kindNamed(word);
  return k ? { kind: k } : { dish: word };
};

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const countOk = (c: unknown): boolean => c === undefined || (typeof c === "number" && Number.isInteger(c) && c >= 1);

/** Shape-checks one raw target; null when it is not one, names an unknown kind or group, or has a bad count. */
export const validTarget = (t: unknown): Target | null => {
  if (!isObj(t)) return null;
  if (typeof t.dish === "string" && t.dish.trim()) {
    if (!countOk(t.count)) return null;
    return t.count === undefined ? { dish: t.dish } : { dish: t.dish, count: t.count as number };
  }
  if (typeof t.kind === "string") { const k = kindNamed(t.kind); return k ? { kind: k } : null; }
  if (typeof t.group === "string") return isGroup(t.group) ? { group: t.group } : null;
  return null;
};

const targets = (x: unknown, optional = false): Target[] | null => {
  if (x === undefined && optional) return [];
  if (!Array.isArray(x) || !x.length) return null;
  const out: Target[] = [];
  for (const t of x) { const v = validTarget(t); if (!v) return null; out.push(v); }
  return out;
};

export const validShape = (s: unknown): Shape | null => {
  if (!isObj(s)) return null;
  if ("exclude" in s) { const t = targets(s.exclude); return t ? { exclude: t } : null; }
  if ("include" in s) {
    const t = targets(s.include);
    if (!t || !countOk(s.count)) return null;
    return s.count === undefined ? { include: t } : { include: t, count: s.count as number };
  }
  if ("max_dishes" in s) return typeof s.max_dishes === "number" && Number.isInteger(s.max_dishes) && s.max_dishes >= 1 ? { max_dishes: s.max_dishes } : null;
  if ("when" in s && isObj(s.when)) {
    const has = targets(s.when.has), then = targets(s.when.then, true), not = targets(s.when.not, true);
    if (!has || !then || !not || (!then.length && !not.length)) return null;
    return { when: { has, ...(then.length ? { then } : {}), ...(not.length ? { not } : {}) } };
  }
  return null;
};

export const validFill = (f: unknown): SlotFill | null => {
  if (!isObj(f)) return null;
  const out: SlotFill = {};
  if (f.from !== undefined) {
    if (!isObj(f.from) || typeof f.from.meal !== "string" || !f.from.meal.trim()) return null;
    const when = targets(f.from.when, true);
    if (!when) return null;
    out.from = when.length ? { meal: f.from.meal, when } : { meal: f.from.meal };
  }
  for (const k of ["own", "always"] as const) {
    if (f[k] === undefined) continue;
    const t = targets(f[k]);
    if (!t) return null;
    out[k] = t;
  }
  return out.from || out.own || out.always ? out : null;
};

const hasWords = (hay: string, needle: string): boolean => !!needle && ` ${hay} `.includes(` ${needle} `);

/** Common fruits by name: a named fruit is a "fruit" (owner, 10 Dec: a Banana in the box met no "1 fruit"). */
const FRUITS = ["apple", "banana", "orange", "mango", "grape", "papaya", "pear", "guava", "pomegranate", "chikoo", "chiku", "sapota",
  "watermelon", "melon", "muskmelon", "pineapple", "kiwi", "strawberry", "berry", "blueberry", "plum", "peach", "litchi", "lychee",
  "cherry", "mosambi", "sweet lime", "custard apple", "sitaphal", "jamun", "fig", "anjeer", "dates", "date", "apricot", "dragon fruit"];
/** Words a fruit dish's name may have besides the fruit ("Apple slices", "2 bananas", "Cut papaya"). */
const FRUIT_FILLER = new Set(["slice", "slices", "piece", "pieces", "wedge", "wedges", "cut", "fresh", "seasonal", "sliced", "chopped", "whole", "small", "bowl", "of", "a", "and"]);
/** A dish that is only fruit by its name: every word a fruit (or a filler word), one at least a fruit. */
const isFruit = (dish: string): boolean => {
  let rest = ` ${dishKey(dish)} `;
  let found = false;
  for (const f of [...FRUITS].sort((a, b) => b.length - a.length)) {
    const k = ` ${dishKey(f)} `;
    if (rest.includes(k)) { found = true; rest = rest.split(k).join(" "); }
  }
  return found && rest.trim().split(/\s+/).filter(Boolean).every((w) => FRUIT_FILLER.has(w));
};
/** Whether a dish is of a kind: the catalog's item of that kind, its kind's name in the dish's words ("2 paratha rolls with
 *  beans sabzi and cheese" has sabzi in it), or for Fruit a named fruit (isFruit). */
const ofKind = (dish: string, kind: string): boolean =>
  kindOf(dish) === kind || hasWords(norm(dish), norm(kind)) || hasWords(dishKey(dish), dishKey(kind)) || (kind === "Fruit" && isFruit(dish));

/** Whether a dish is what the target names. `has`: the dish's known contents, for a group. A dish target whose words (without
 *  a count) are a catalog kind's name or alias ("dry sabzi", "1 fruit") also takes any dish of that kind (ofKind): a dish that
 *  names the part inside it meets it (owner, 10 Dec). */
export const matches = (dish: string, t: Target, has?: (dish: string) => string[] | null, o: { exact?: boolean } = {}): boolean => {
  if ("dish" in t) {
    if (hasWords(dishKey(dish), dishKey(t.dish))) return true;
    const kind = o.exact ? null : kindNamed(norm(t.dish).replace(COUNT, ""));
    return !!kind && ofKind(dish, kind);
  }
  // `exact`: by the named dish only, as a kind matched before (its item or its name in the dish's words).
  if ("kind" in t) return o.exact ? kindOf(dish) === t.kind || hasWords(norm(dish), norm(t.kind)) : ofKind(dish, t.kind);
  const food = FOOD_GROUPS[t.group];
  // A group's list holds alternatives (each a word or phrase), so each member is checked on its own.
  const known = has?.(dish) ?? [];
  return !!food && (groupsOf(known).includes(t.group) || food.some((m) => containsFood(known, words(m)) || dishHas(dish, words(m))));
};

/** A target in the family's words: "egg", "dosa", "2 plain parathas". */
export const targetWords = (t: Target): string =>
  "dish" in t ? (t.count ? `${t.count} ${t.dish}` : t.dish) : "kind" in t ? t.kind.toLowerCase() : t.group;

const orList = (ts: readonly Target[]): string => ts.map(targetWords).join(" or ");
/** Parts that all go in (a slot's `always`), joined with "and" (owner, 10 Dec): "always roti and sabzi". Lists of options (`own`,
 *  `from.when`, `exclude`) keep "or". */
export const andTargets = (ts: readonly Target[]): string => ts.map(targetWords).join(" and ");
const lc = (s: string): string => s.toLowerCase();

/** A counted word in the plural: "2 plain parathas" (an "s" unless the word ends in one). */
export const counted = (n: number, word: string): string => `${n} ${n > 1 && !/s$/i.test(word) ? `${word}s` : word}`;
const countedTarget = (t: Target, count?: number): string => {
  if ("dish" in t) return t.count ? counted(t.count, t.dish) : count ? counted(count, t.dish) : t.dish;
  return count ? counted(count, targetWords(t)) : targetWords(t);
};

/** A shaped need's rule in the family's words, without whose it is or the meal: "never egg or mushroom", "2 plain parathas",
 *  "one item", "when Lunch is upma, banana and no nuts". */
export const shapeBody = (n: Pick<Need, "shape" | "meals">): string => {
  const s = n.shape;
  if (!s) return "";
  if ("exclude" in s) return `never ${orList(s.exclude)}`;
  if ("include" in s) return s.include.map((t) => countedTarget(t, s.count)).join(" or ");
  if ("max_dishes" in s) return s.max_dishes === 1 ? "one item" : `${s.max_dishes} items`;
  const w = s.when;
  const tail = [w.then ? orList(w.then) : "", w.not ? `no ${orList(w.not)}` : ""].filter(Boolean).join(" and ");
  return `when ${n.meals.join(" or ") || "the meal"} is ${orList(w.has)}, ${tail}`;
};

/** The "Saved: ..." line for a need's stored shape: "Saved: the child's Lunch, 2 plain parathas." */
export const sayShape = (n: Need & { node: string }, tree: readonly TreeNode[]): string => {
  const s = n.shape;
  if (!s) return "";
  // A person with no name of their own is said as the owner says them ("your little one's Lunch"): names.ts.
  const name = n.node === "household" ? tree.find((x) => x.id === n.node)?.name ?? n.node : chatName(tree, n.node);
  const meal = n.meals.length ? n.meals.join(" or ") : "";
  if ("exclude" in s) return `Saved: ${name}, ${shapeBody(n)}.`;
  if ("when" in s) return `Saved: ${shapeBody(n)} for ${name}.`;
  return `Saved: ${meal ? `${name}'s ${meal}` : name}, ${shapeBody(n)}.`;
};

/** The "Saved: ..." line for a slot's stored fill. */
export const sayFill = (slot: RoutineMeal, _tree: readonly TreeNode[]): string => {
  const f = slot.fill;
  if (!f) return "";
  const parts: string[] = [];
  if (f.from) parts.push(`the ${lc(f.from.meal)}${f.from.when?.length ? ` when it's ${orList(f.from.when)}` : ""}`);
  if (f.own?.length) parts.push(f.from ? `otherwise ${orList(f.own)}` : orList(f.own));
  if (f.always?.length) parts.push(`always ${andTargets(f.always)}`);
  return `Saved: ${[slot.name, ...parts].join(", ")}.`;
};
