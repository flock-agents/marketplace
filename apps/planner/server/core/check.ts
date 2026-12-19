// Check in code, fix by the model (spec 5.3): one problem per plate that breaks a family's firm rule (a need's shape) or a slot's
// list (its fill), worded exactly for the revise round. Pure, no model calls, and it never changes a plate: the model fixes.
// It also holds the older "no X" check for hard needs without a shape (hardNeedBreakList, moved here from loop.ts, which
// re-exports it). This module never imports loop.ts (loop.ts imports it).
import { dayLabel, weekdayOf } from "../dates";
import { isStaple, norm } from "./catalog";
import { containsFood, dishHas, words } from "./contents";
import { findPerson, relationWord } from "./edits";
import { DAY_WORDS, namedParents, speakerRelation } from "./keep";
import { lineage, needsFor, platesFor, presentAt } from "./presence";
import { andTargets, COUNT, counted, dishKey, matches, shapeBody, targetWords } from "./shapes";
import { holdsFor, mealKey, scopeOf, type Household, type Need, type PlannedMeal, type RoutineMeal, type Target, type TreeNode } from "./types";

/** One place a plan breaks a rule: `key` the meal (mealKey), `who` the person whose plate it is (null: the meal as a whole),
 *  `need` the need's id (a slot's: "fill:<slot>"), `text` the revise line, `exclude` when it is a food kept off a plate. */
export type Problem = { key: string; who: string | null; need: string; text: string; exclude: boolean };

/** The nodes a family's wish for one meal names: by id or name, as whole words (plumbing, no meaning). */
export const namedIn = (want: string, tree: readonly TreeNode[]): Set<string> => {
  const text = ` ${want.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const has = (w: string) => { const k = w.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); return !!k && text.includes(` ${k} `); };
  return new Set(tree.filter((n) => n.kind !== "household" && (has(n.id) || has(n.name))).map((n) => n.id));
};

/** A clause that is only "no X" (or "avoids / without / doesn't eat / never / allergic to X"), X a list of one- or two-word
 *  foods joined by "or", "and", "nor" or commas, then at most "for him / her / them / <name>". */
const NO_X = /^(?:strictly |absolutely |)(?:no|avoids?|without|never|doesn'?t eat|does not eat|cannot eat|can'?t eat|allergic to|allergy to)\s+(?:any\s+)?(.+?)(?:\s+for\s+[a-z-]+(?:\s+[a-z-]+)?)?$/;
/** A hint the need has a condition or an exception code cannot judge: such a need is left to the scorer. */
const CONDITION = /\b(except|unless|only|but|allowed|ok|okay|fine|occasional|occasionally|sometimes|less|limit|limited|reduce|small|much|too|after|before|when|while|if|on|at|in|during|daily|week|weekdays?|weekends?|days?|night|morning|evening|lunch|dinner|breakfast|fried|raw|extra)\b/;
/** The foods a hard need keeps off a plate, as word lists; [] when its words are not a plain "no X" (the scorer still judges it). */
export function forbiddenBy(text: string): string[][] {
  const out: string[][] = [];
  for (const clause of text.toLowerCase().replace(/\([^)]*\)/g, " ").split(/[.;:!\n]+/).map((c) => c.trim()).filter(Boolean)) {
    const m = NO_X.exec(clause.replace(/\s+/g, " "));
    if (!m) continue;
    if (CONDITION.test(m[1])) return [];
    const items = m[1].split(/\s*(?:,|\bor\b|\band\b|\bnor\b|\/)\s*/).map((x) => x.trim()).filter(Boolean).map(words);
    if (!items.length || items.some((x) => !x.length || x.length > 2)) return [];
    out.push(...items);
  }
  return out;
}

/** What goes with a dish keeps off the meal: each plain "no X" part of a soft need with `when` ("When there is Egg Satti Soru, no
 *  egg curry or boiled eggs, and steamed rice for Grandpa": egg curry, boiled egg), as word lists, with whom it is for. The words
 *  before its first comma, when they start "When", are its condition; any other part is left to the planner and the scorer.
 *  `who`: null for everyone the need holds for; a node id when the part names someone ("no boiled egg for grandpa": that
 *  person, found in the tree by findPerson, a parent word from whoever said it, or him / her on a person's own need);
 *  `unresolved`: the words of someone named whom the tree does not hold (that part is never enforced, on anyone). */
export function pairingParts(x: Pick<Need, "text"> & { node?: string; said?: Need["said"] }, tree: readonly TreeNode[]): { foods: string[][]; who: string | null; unresolved?: string }[] {
  const rest = /^\s*when\b[^,]*,(.+)$/i.exec(x.text)?.[1] ?? x.text;
  const out: { foods: string[][]; who: string | null; unresolved?: string }[] = [];
  for (const part of rest.split(/[,;.]+/).map((y) => y.trim().replace(/^(?:and|but|also|so)\s+/i, "")).filter(Boolean)) {
    const m = /^(.*?)\s+for\s+(.+?)\s*$/i.exec(part);
    const foods = forbiddenBy(m ? m[1] : part);
    if (!foods.length) continue;
    if (!m) { out.push({ foods, who: null }); continue; }
    const named = m[2].trim().replace(/^(?:my|our|the|their)\s+/i, "");
    const own = tree.find((n) => n.id === x.node);
    if (/^(everyone|everybody|all|all of us|us|the family|family|the whole family)$/i.test(m[2].trim())) { out.push({ foods, who: null }); continue; }
    if (/^(him|her|them)$/i.test(named)) { own && own.kind !== "household" ? out.push({ foods, who: own.id }) : out.push({ foods, who: null, unresolved: m[2] }); continue; }
    const parent = namedParents(named, tree, speakerRelation(tree, { name: x.said?.by })).find((p) => p.word.toLowerCase() === named.toLowerCase());
    const node = parent ? parent.node : findPerson(tree, { name: named, relation: relationWord(named) })
      ?? tree.find((n) => n.kind !== "household" && (n.name.toLowerCase() === named.toLowerCase() || n.id === named.toLowerCase())) ?? null;
    out.push(node ? { foods, who: node.id } : { foods, who: null, unresolved: m[2] });
  }
  return out;
}
/** Is a need what goes with a dish (soft, with `when`): code holds its "no X" on every plate of a meal that has the dish. */
export const isPairing = (x: Need): boolean => !x.hard && !!x.when?.length;

/** The dishes on a person's plate that a hard "no X" need of theirs keeps off (a dish everyone had went onto the plate of someone
 *  whose need says "No eggs or mushrooms", and the scorer passed it). The needs are those the scorer is given for
 *  that plate (presence.ts needsFor, plate scope, holdsFor); a need whose words are not a plain "no X" is left to the scorer.
 *  What goes with a dish (a soft need with when, no days) counts the same way when the dish is anywhere on that meal: "no egg
 *  curry or boiled eggs" beside Egg Satti Soru is off every plate of a meal with it; "no boiled egg for grandpa" only off
 *  grandpa's (pairingParts). A plain "no X" also breaks on a dish whose contents have X (`has`: what a dish contains, null when
 *  unknown; contents.ts containsFood, an ingredient word or a food group): "Plain omelette" (catalog: egg) is off a "No eggs"
 *  plate; `found` says what it has. What goes with a dish is checked by name only. */
export type HardBreak = { key: string; who: string; need: Need & { node: string }; dishes: string[]; found?: string[] };
export function hardNeedBreakList(meals: readonly PlannedMeal[], h: Household, log: (l: string) => void = () => {}, has?: (dish: string) => string[] | null): HardBreak[] {
  const out: HardBreak[] = [];
  const logged = new Set<string>();
  for (const m of meals) {
    if (m.status !== "cook") continue;
    const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
    const onMeal = [...m.dishes, ...m.plates.flatMap((p) => p.dishes)];
    for (const p of platesFor(m, present, h.tree)) {
      for (const x of needsFor(h.tree, p.who, present, m.date, m.meal)) {
        if (scopeOf(x) !== "plate" || x.days) continue;
        if (isPairing(x)) {
          if (!holdsFor(x, onMeal)) continue;
          // A part said for someone holds on their plate only (or their group's); someone the tree does not hold: never enforced.
          const parts = pairingParts(x, h.tree);
          for (const u of parts.filter((y) => y.unresolved)) {
            const line = `pairing "${x.text}": "${u.unresolved}" is no one in the household, that part is left to the planner`;
            if (!logged.has(line)) { logged.add(line); log(line); }
          }
          const mine = new Set(lineage(h.tree, p.who).map((n) => n.id));
          const foods = parts.filter((y) => !y.unresolved && (y.who === null || mine.has(y.who))).flatMap((y) => y.foods);
          const dishes = p.dishes.filter((d) => !holdsFor(x, [d]) && foods.some((f) => dishHas(d, f)));
          if (dishes.length) out.push({ key: mealKey(m), who: p.who, need: x, dishes });
          continue;
        }
        if (!x.hard || !holdsFor(x, p.dishes)) continue;
        const foods = forbiddenBy(x.text);
        const found: string[] = [];
        const dishes = p.dishes.filter((d) => {
          if (foods.some((f) => dishHas(d, f))) return true;
          const inside = foods.length && has ? has(d) : null;
          const f = inside ? foods.find((g) => containsFood(inside, g)) : undefined;
          if (f) found.push(`${d} has ${f.join(" ")}`);
          return !!f;
        });
        if (dishes.length) out.push({ key: mealKey(m), who: p.who, need: x, dishes, ...(found.length ? { found } : {}) });
      }
    }
  }
  return out;
}

/** Whether the family's rules keep a dish off this person's plate at this meal: checkPlan on that one plate, as the revise's list
 *  reads them (a food kept off, theirs or the meal's). `has`: what a dish contains. `own`: only the person's own rules (on them or
 *  a group of theirs), never a household's or the meal's: the Week page's menu edit is the family's meal-wide decision itself
 *  (re-review 7 R7-1). */
export const keptOffPlate = (h: Household, who: string, date: string, meal: string, has?: (dish: string) => string[] | null, o: { own?: boolean } = {}) => (dish: string): boolean => {
  const m: PlannedMeal = { date, meal, status: "cook", dishes: [dish], plates: [{ who, dishes: [dish] }], cook: null, note: null };
  const holder = (need: string) => h.tree.find((n) => n.needs?.some((x) => x.id === need));
  return checkPlan([m], h, { locked: new Set(), ...(has ? { has } : {}) }).some((p) => p.exclude
    && (o.own ? p.who === who && (holder(p.need)?.kind ?? "household") !== "household" : p.who === null || p.who === who));
};

/** Whether this person said something of their own for this meal: a need of theirs or a group's (never the household's) naming
 *  the meal, holding on that date ("I mostly have soup for dinner"). The Week page's menu edit keeps a dish it only adds off a
 *  plate of that person's own at this meal (owner, 19 Dec: cook once, "unless it breaks someone's rule"). Code reads no words. */
export const ownNeedAt = (h: Household, who: string, date: string, meal: string): boolean =>
  needsFor(h.tree, who, [], date, meal).some((n) => n.meals.length > 0 && (h.tree.find((x) => x.id === n.node)?.kind ?? "household") !== "household");

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY = "(mon|tue|wed|thu|fri|sat|sun)[a-z]*";
/** Does a need's `days` (the family's words) hold on this weekday ("Tue" or "Tuesday"): true for no days or every day, true or
 *  false for words code reads (weekday names and ranges, "weekdays", "school days", "working days", "weekends"), null for
 *  anything else ("alternate days", "except Sunday"): such a need is left to the scorer. */
export function daysHold(days: string | null | undefined, weekday: string): boolean | null {
  const d = (days ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!d) return true;
  const day = WEEK.findIndex((w) => w.toLowerCase() === weekday.trim().slice(0, 3).toLowerCase());
  if (day < 0) return null;
  if (/\b(except|not|no|but|alternate|other|some|every other|odd|even|holidays?)\b/.test(d)) return null;
  if (/^(every ?day|daily|all days|each day|all week)$/.test(d)) return true;
  const on = new Set<number>();
  let rest = d;
  const take = (re: RegExp, add: () => void) => { if (re.test(rest)) { add(); rest = rest.replace(re, " "); } };
  take(/\b(week ?days?|school ?days?|working ?days?|work ?days?|office ?days?)\b/g, () => [0, 1, 2, 3, 4].forEach((i) => on.add(i)));
  take(/\bweek ?ends?\b/g, () => { on.add(5); on.add(6); });
  for (const m of [...rest.matchAll(new RegExp(`\\b${DAY}\\s*(?:-|–|to|till|until|through|thru)\\s*${DAY}\\b`, "g"))]) {
    const a = WEEK.findIndex((w) => w.toLowerCase() === m[1]), b = WEEK.findIndex((w) => w.toLowerCase() === m[2]);
    for (let i = a; ; i = (i + 1) % 7) { on.add(i); if (i === b) break; }
    rest = rest.replace(m[0], " ");
  }
  for (const [i, long] of Object.keys(DAY_WORDS).entries()) if (DAY_WORDS[long].test(rest)) { on.add(i); rest = rest.replace(new RegExp(DAY_WORDS[long].source, "gi"), " "); }
  // Every word must be read: what is left may only join the days ("on", "and", commas).
  if (!on.size || rest.replace(/\b(on|and|or|only|the|all|every|each|days?)\b|[,&/]/g, " ").trim()) return null;
  return on.has(day);
}

/** Whether code can read a need's days on every weekday (no days, or words daysHold reads): a need whose days it cannot read is
 *  left to the scorer. */
export const daysReadable = (days: string | null | undefined): boolean => WEEK.every((w) => daysHold(days, w) !== null);
/** A need code checks itself (checkPlan, spec 5.3): hard, a plate need, with a shape, and days code can read. The scorer is told
 *  so and its word on it is ignored; any other need stays the scorer's. */
export const codeChecked = (x: Pick<Need, "shape" | "hard" | "scope" | "days">): boolean => !!x.shape && x.hard && scopeOf(x) === "plate" && daysReadable(x.days);

const NUMBER: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5 };
/** A count after the dish's name: "Plain paratha x2", "Plain parathas (2)". A bare number is a name ("Chicken 65"), never a count. */
const TRAILING = /(?:\s*[x×]\s?(\d+)|\s*\((\d+)\))\s*$/i;
/** How many of a dish its name says: the leading number in words or digits, or a trailing "x2" / "(2)"; 1 when none
 *  ("Four boiled eggs": 4). */
export function dishCount(dish: string): number {
  const t = TRAILING.exec(dish.trim());
  if (t) return Number(t[1] ?? t[2]);
  const w = COUNT.exec(norm(dish))?.[1];
  if (!w) return 1;
  return /^\d+$/.test(w) ? Number(w) : NUMBER[w] ?? 1;
}
/** A dish as counted on a plate, in lower case: "1 plain paratha", "4 boiled eggs". */
const asCounted = (dish: string): string => counted(dishCount(dish), norm(dish.trim().replace(TRAILING, "")).replace(COUNT, ""));

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const orList = (ts: readonly Target[]): string => ts.map(targetWords).join(" or ");
const list = (ds: readonly string[]): string => ds.join(", ");
const anyOf = (dishes: readonly string[], ts: readonly Target[], has?: (dish: string) => string[] | null): boolean =>
  dishes.some((d) => ts.some((t) => matches(d, t, has)));

/** What one shape finds wrong on a set of dishes (a person's plate, or the meal's for a household rule), as the words after
 *  "the plate has"; null when the dishes keep it. `meal`: every dish of the meal, for `when`'s condition. */
function shapeBreak(n: Need, dishes: readonly string[], meal: readonly string[], has?: (dish: string) => string[] | null): { says: string; exclude: boolean } | null {
  const s = n.shape!;
  if ("exclude" in s) {
    const bad = dishes.filter((d) => s.exclude.some((t) => matches(d, t, has)));
    return bad.length ? { says: list(bad), exclude: true } : null;
  }
  if ("include" in s) {
    // Kept when one target is on the plate, at least its count (the target's own, else the shape's) summed over its dishes.
    const kept = s.include.some((t) => {
      const on = dishes.filter((d) => matches(d, t, has));
      const need = ("dish" in t ? t.count : undefined) ?? s.count;
      return on.length > 0 && (!need || on.reduce((a, d) => a + dishCount(d), 0) >= need);
    });
    if (kept) return null;
    const near = dishes.filter((d) => s.include.some((t) => matches(d, t, has)));
    return { says: near.length ? near.map(asCounted).join(", ") : list(dishes), exclude: false };
  }
  if ("max_dishes" in s) {
    const counted = dishes.filter((d) => !isStaple(d));
    return counted.length > s.max_dishes ? { says: `${counted.length}: ${list(counted)}`, exclude: false } : null;
  }
  const w = s.when;
  if (!anyOf(meal, w.has, has)) return null;
  const lacks = !!w.then?.length && !anyOf(dishes, w.then, has);
  const still = w.not?.length ? dishes.filter((d) => w.not!.some((t) => matches(d, t, has))) : [];
  return lacks || still.length ? { says: list(dishes), exclude: false } : null;
}

/** A dish a person's own shape at this meal puts on their plate (an `include`, or a `when`'s `then`). */
const setByShape = (needs: readonly Need[], dish: string, has?: (dish: string) => string[] | null): boolean =>
  needs.some((n) => n.shape && ("include" in n.shape ? n.shape.include : "when" in n.shape ? n.shape.when.then ?? [] : []).some((t) => matches(dish, t, has)));

/** Every problem in a plan (spec 5.3), worded for the revise round: "Tue 15 Dec Lunch, the child: the rule says 2 plain
 *  parathas; the plate has 1 plain paratha." What it checks:
 *  - a hard need's shape on each person's plate (presence.ts needsFor, plate scope; a need with day words is left to the
 *    scorer, as the "no X" check does); a household's shape on the meal's dishes as a whole;
 *  - a hard need without a shape, by its "no X" words (hardNeedBreakList, as before);
 *  - a slot's fill: each of its dishes (staples and `always` ones aside) is the `from` meal's dish that day (matched by `when`)
 *    or an `own` dish, and every `always` item is there; a `from` meal not cooked that day (skipped, out, ordered in) expects
 *    an `own` dish;
 *  - a dish another slot names in its `own` list, on this meal (not one a person's own shape puts on their plate).
 *  Never flagged: a locked meal; on a meal the family asked for in this message (`asked`: meal key to their words), the plates
 *  of the people the ask names (every plate, and the meal-wide checks, when it names no one). `has`: what a dish contains. */
export function checkPlan(meals: readonly PlannedMeal[], h: Household, o: { locked: ReadonlySet<string>; asked?: ReadonlyMap<string, string>; has?: (dish: string) => string[] | null }): Problem[] {
  const out: Problem[] = [];
  const name = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  const household = new Set(h.tree.filter((n) => n.kind === "household").map((n) => n.id));
  const slots = h.routine.meals;
  const slotOf = (meal: string): RoutineMeal | undefined => slots.find((s) => same(s.name, meal));
  const oneMealNote = (who: string) => (h.routine.oneMeal ? ` This rule is ${name(who)}'s own: it holds on their plate even though the family eats one meal together.` : "");
  const push = (p: Problem) => { if (!out.some((q) => q.key === p.key && q.text === p.text)) out.push(p); };

  for (const m of meals) {
    const key = mealKey(m);
    if (m.status !== "cook" || o.locked.has(key)) continue;
    const label = `${dayLabel(m.date)} ${m.meal}`;
    const want = o.asked?.get(key);
    const named = want === undefined ? null : namedIn(want, h.tree);
    // The family's ask for this meal wins on the plates it names (all of them when it names no one).
    const askedFor = (who: string | null): boolean => named !== null && (!named.size || who === null || lineage(h.tree, who).some((n) => named.has(n.id)));
    const present = presentAt(h.tree, h.routine.where, m.date, m.meal, slots);
    const plates = platesFor(m, present, h.tree);
    const onMeal = [...new Set([...m.dishes, ...m.plates.flatMap((p) => p.dishes)])];

    // Shapes: a person's (or their group's) on their plate; the household's on the meal.
    // A rule's days are read where code can (daysHold); days it cannot read leave the rule to the scorer, as before.
    const weekday = weekdayOf(m.date);
    const shaped = (x: Need): boolean => codeChecked(x) && daysHold(x.days, weekday) === true;
    const mealWide = new Set<string>();
    for (const p of plates) {
      const needs = needsFor(h.tree, p.who, present, m.date, m.meal).filter(shaped);
      for (const x of needs) {
        if (household.has(x.node)) { mealWide.add(x.id); continue; }
        if (askedFor(p.who)) continue;
        // A `when` reads the dishes this person is served when the meal has plates; the whole meal only when it is one shared plate.
        const b = shapeBreak(x, p.dishes, m.plates.length ? p.dishes : onMeal, o.has);
        if (b) push({ key, who: p.who, need: x.id, exclude: b.exclude,
          text: `${label}, ${name(p.who)}: the rule says ${shapeBody(x)}; the plate has ${b.says}.${oneMealNote(p.who)}` });
      }
    }
    if (!askedFor(null)) for (const x of h.tree.filter((n) => household.has(n.id)).flatMap((n) => n.needs.filter((y) => mealWide.has(y.id)))) {
      const b = shapeBreak(x, onMeal, onMeal, o.has);
      if (b) push({ key, who: null, need: x.id, exclude: b.exclude, text: `${label}: the rule says ${shapeBody(x)}; the meal has ${b.says}.` });
    }

    // Needs without a shape: the "no X" check, as before (a shaped hard need is checked by its shape only).
    for (const b of hardNeedBreakList([m], h, undefined, o.has)) {
      if (b.need.shape && b.need.hard) continue;
      push({ key, who: b.who, need: b.need.id, exclude: true,
        text: `${label}, ${name(b.who)}: the rule says "${b.need.text.trim()}"; the plate has ${list(b.dishes)}${b.found ? ` (${b.found.join("; ")})` : ""}.` });
    }

    if (askedFor(null)) continue;
    // This slot's own list.
    const slot = slotOf(m.meal);
    const f = slot?.fill;
    if (f) {
      const always = f.always ?? [];
      // A slot for some people only (a child's tiffin) reads only their plates.
      const slotDishes = slot!.for?.length && m.plates.length ? [...new Set(plates.flatMap((p) => p.dishes))] : onMeal;
      const main = slotDishes.filter((d) => !isStaple(d) && !always.some((t) => matches(d, t, o.has)));
      const from = f.from && meals.find((x) => x.date === m.date && same(x.meal, f.from!.meal));
      const fromCooked = !!from && from.status === "cook";
      const fromWhen = f.from?.when ?? [];
      const fromDishes = fromCooked ? [...new Set([...from!.dishes, ...from!.plates.flatMap((p) => p.dishes)])]
        .filter((d) => !fromWhen.length || fromWhen.some((t) => matches(d, t, o.has))) : [];
      const own = f.own ?? [];
      const ok = (d: string) => fromDishes.some((b) => dishKey(b) === dishKey(d)) || own.some((t) => matches(d, t, o.has));
      // With nothing it can be that day (no own list, and no dish of the meal it shares fits), only its `always` items are checked.
      const checkMain = own.length > 0 || fromDishes.length > 0;
      const bad = checkMain ? main.filter((d) => !ok(d)) : [];
      const missing = always.filter((t) => !slotDishes.some((d) => matches(d, t, o.has)));
      const empty = checkMain && !main.length;
      if (bad.length || missing.length || empty) {
        const should = [fromCooked ? `the ${f.from!.meal.toLowerCase()}'s dish${f.from!.when?.length ? ` (${orList(f.from!.when)})` : ""}` : "", own.length ? orList(own) : ""]
          .filter(Boolean).join(" or ");
        const has = [bad.length ? list(bad) : empty ? "no main dish" : "", ...missing.map((t) => `no ${targetWords(t)}`)].filter(Boolean).join(" and ");
        const skipped = f.from && !fromCooked ? ` (no ${f.from.meal.toLowerCase()} is cooked that day)` : "";
        push({ key, who: null, need: `fill:${slot!.id ?? slot!.name}`, exclude: false,
          text: `${label}: should be ${[should + skipped, always.length ? `plus ${andTargets(always)}` : ""].filter((x) => x.trim()).join(", ")}; it has ${has}.` });
      }
      // A target with a count: the slot's plate(s) carry that dish at least that many times (a target that is not there at all is said above).
      const short = [...own, ...always].flatMap((t) => {
        if (!("dish" in t) || !t.count) return [];
        const count = t.count, on = slotDishes.filter((d) => matches(d, t, o.has));
        return on.length && on.reduce((a, d) => a + dishCount(d), 0) < count ? [{ dish: t.dish, count, on }] : [];
      });
      if (short.length) {
        const noun = slot!.name.toLowerCase();
        push({ key, who: null, need: `fill:${slot!.id ?? slot!.name}`, exclude: false,
          text: `${label}: the ${noun} should have ${short.map(({ dish, count }) => counted(count, dish)).join(" and ")}; it has ${short.map(({ on }) => on.map(asCounted).join(", ")).join(" and ")}.` });
      }
    }

    // Another slot's own dishes stay off this meal, by the named dish only; a person's own shape may still put one on their plate.
    for (const other of slots) {
      // A box that takes this meal's dish (from) and sometimes its own claims none of this meal's dishes: they are the family's.
      if (same(other.name, m.meal) || !other.fill?.own?.length || (other.fill.from && same(other.fill.from.meal, m.meal))) continue;
      for (const d of onMeal) {
        // By the named dish only (`exact`): a dish of the same kind as an own-list item ("Bhindi sabzi" beside a box's "dry
        // sabzi") is no dish of that list.
        if (!other.fill.own.some((t) => matches(d, t, o.has, { exact: true })) || f?.own?.some((t) => matches(d, t, o.has))) continue;
        const on = m.plates.length ? m.plates.filter((p) => p.dishes.includes(d)) : [{ who: "", dishes: [d] }];
        const shared = on.filter((p) => {
          const person = h.tree.find((n) => n.id === p.who);
          return !(person?.kind === "person" && setByShape(needsFor(h.tree, p.who, present, m.date, m.meal).filter(shaped), d, o.has));
        });
        if (shared.length) push({ key, who: null, need: `fill:${other.id ?? other.name}`, exclude: false,
          text: `${label}: ${d} belongs to the ${other.name} list, not to ${m.meal}.` });
      }
    }
  }
  return out;
}
