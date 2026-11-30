// The factor catalog (design 07): the measurable inputs code computes for a meal, each 0 to 10 with its reason, or null when
// it says nothing about that meal. Fixed in code: a new factor is added here, never at run time. Each names the scores it may
// count for; a household's profile picks which count and how much (profile.ts). Pure.
import { catalogIngredients, catalogItem, catalogKind, kindProtein, matchDish, norm, proteinDays, proteinOf, proteinPlaces } from "../kinds";
import { FOOD_WEEK_DAYS } from "../mainFoods";
import { LIGHT_GOALS } from "../db/constants";
import { plateFullness } from "./plates";
import { addedShare, mealWork } from "../blocks";
import { workDish } from "./window";
import type { ScoreProfile } from "./profile";
import type { DishView, EaterView, MealView, Measure, ScoreName } from "./types";

type MealFactor = { scores: readonly ScoreName[]; about: string; meal: (m: MealView, p: ScoreProfile) => Measure };
type PersonFactor = { scores: readonly ScoreName[]; about: string; person: (m: MealView, e: EaterView, p: ScoreProfile) => Measure };
export type Factor = MealFactor | PersonFactor;
export const isPersonFactor = (f: Factor): f is PersonFactor => "person" in f;

const clamp = (x: number) => Math.max(0, Math.min(10, Math.round(x * 10) / 10));
const m = (value: number, reason: string): Measure => ({ value: clamp(value), reason });
const names = (ds: DishView[]) => ds.map((d) => d.name).join(", ");

/** How much a goal kept at another meal that day or the day before counts at a meal that does not keep it. */
const NEAR_SHARE = 0.5;
/** How easy a number of dishes to make is: one or none 10, then falling. */
const EASE_BY_COUNT = [10, 10, 8, 5, 3, 1];
/** A side (curd, a chutney) is half a dish to make; each dish counts for the share of its own work it adds to the meal
 *  (blocks.ts: a variant of a dish on the same dough, few shared ingredients in the same pan add little). */
const dishUnit = (d: DishView) => (d.role === "side" ? 0.5 : 1);
const dishCount = (ds: DishView[]) => { const made = ds.filter((d) => !d.made), works = made.map((d) => workDish(d));
  const alone = works.reduce((n, w) => n + mealWork([w]), 0);
  // The dishes, each at its weight, scaled by how much of their work alone the meal really is (shared work counted once).
  return Math.floor((alone ? (made.reduce((n, d) => n + dishUnit(d), 0) * mealWork(works)) / alone : 0) + 1e-9); };
/** Does a dish add under half of its own work to a meal beside these dishes (their chapati from the family's roti dough). */
const MOSTLY_SHARED = 0.5;
const sharesWork = (d: DishView, ds: DishView[]) => addedShare([...ds, d].map((x) => workDish(x))).at(-1)! < MOSTLY_SHARED;
/** How many days back a repeat counts, by the meal's variety place. */
export const PLACE_GAP = { low: 1, medium: 2, high: 3 } as const;
/** Kinds that make a day feel special (beside sweets and new dishes). */
const SPECIAL_KINDS = ["Paratha", "Puri", "Biryani", "Pulao", "Pav meal", "Chaat", "Pasta", "Noodles", "Fried rice", "Manchurian", "Kachori"].map(norm);
/** What keeps each goal, as catalog data (planner 4.5.0-exp.2: no dish name is read for a word): its kinds, its sub-kinds
 *  ("Gravy/Paneer"), and the main ingredients of a catalog item ("paneer" in palak paneer). A family's own dish keeps a goal
 *  when the read said so of it (the library's `keeps`). */
/** Protein from the catalog's data (round 14: each item's protein sources, scripts/kinds/ingredients.js): the kinds and
 *  sub-kinds whose every item brings one, and any item that does. */
const PROTEIN_PLACES = proteinPlaces();
const GOALS: Record<string, { kinds: string[]; subs: string[]; foods: string[] }> = {
  high_protein: { kinds: PROTEIN_PLACES.filter((x) => !x.sub).map((x) => x.kind), subs: PROTEIN_PLACES.filter((x) => x.sub).map((x) => `${x.kind}/${x.sub}`), foods: [] },
  high_calorie: { kinds: ["Paratha", "Puri", "Kheer", "Halwa", "Ladoo"], subs: ["Gravy/Paneer"], foods: ["paneer", "ghee", "butter"] },
  high_fibre: { kinds: ["Sabzi", "Salad", "Dal", "Porridge", "Sundal"], subs: [], foods: ["millet", "ragi flour", "oats"] },
};

/** The catalog kinds that keep a goal (a dal or curd keeps protein), for a repair that adds what keeps it. */
export const goalKinds = (goal: string): string[] => GOALS[goal]?.kinds ?? [];

/** The sides that keep a goal on a lunch or dinner plate, in the order they take turns (owner, 28 Nov: "extra protein like
 *  paneer or dal on the side"; "rotate dal, paneer, curd or raita, egg, sprouts or chana"); each keeps its goal by GOALS. */
/** A place's protein sources and the days a week the most often of them comes. */
const placeDays = (x: { kind: string; sub?: string | null }) => Math.max(0, ...kindProtein(x.kind, x.sub ?? null).map(proteinDays));
/** The protein sides of a lunch or dinner (a dish beside the plate's main, of a kind that is no whole meal), the everyday
 *  sources first (dal, curd) and the few-days ones after (paneer, rajma): all from the catalog's data. */
const lunchDinner = (ms: readonly string[]) => ms.some((m) => m === "lunch" || m === "dinner");
const PROTEIN_SIDES = PROTEIN_PLACES.filter((x) => { const k = catalogKind(x.kind)!; const sb = x.sub ? k.subs.find((y) => y.name === x.sub) : undefined;
    return (k.part === "main" || k.part === "side") && lunchDinner(sb?.meals ?? k.meals) && (!!x.sub || k.subs.length <= 1); })
  .sort((a, b) => placeDays(b) - placeDays(a)).map((x) => (x.sub ? { kind: x.kind, sub: x.sub } : { kind: x.kind }))
  // One of each source first, in turn (dal, curd, egg, paneer, rajma...), then the rest: the sides rotate across sources.
  .map((x, i, all) => ({ x, n: all.slice(0, i).filter((y) => kindProtein(y.kind, y.sub ?? null)[0] === kindProtein(x.kind, x.sub ?? null)[0]).length }))
  .sort((a, b) => a.n - b.n).map((o) => o.x);
export const GOAL_SIDES: Record<string, { kind: string; sub?: string }[]> = {
  high_protein: PROTEIN_SIDES,
  high_calorie: [{ kind: "Gravy", sub: "Paneer" }],
};

/** A light eater (LIGHT_GOALS, owner 29 Nov) has only light sides for their other goals, a few times a week (dal, curd or raita,
 *  an egg dish), never a rich one (a paneer gravy, rajma or chole) as a second main. */
const RICH_SIDES = PROTEIN_SIDES.filter((x) => placeDays(x) > 0 && placeDays(x) <= 2 && catalogKind(x.kind)?.part === "main").map((x) => ({ kind: x.kind, sub: x.sub }));
/** A rich side (a paneer gravy, rajma or chole). */
export const isRichSide = (o: { kind: string; sub?: string | null }): boolean => RICH_SIDES.some((r) => r.kind === o.kind && r.sub === (o.sub ?? undefined));
/** Does a person eat light (LIGHT_GOALS). */
export const eatsLight = (goals: readonly string[]): boolean => goals.some((g) => LIGHT_GOALS.includes(g));
/** The sides that keep a goal for a person with these goals (`goals`, all of theirs): GOAL_SIDES', only the light ones when they
 *  eat light. */
export const goalSidesOf = (goal: string, goals: readonly string[]): { kind: string; sub?: string }[] => (GOAL_SIDES[goal] ?? [])
  .filter((o) => !goals.some((g) => LIGHT_GOALS.includes(g)) || !RICH_SIDES.some((r) => r.kind === o.kind && r.sub === o.sub));

/** Does a word the family said ("paneer", "dosa") name this dish: a whole word of its name, or its kind. */
export function says(word: string, d: Pick<DishView, "name" | "kind">): boolean {
  const w = norm(word);
  return !!w && (` ${norm(d.name)} `.includes(` ${w} `) || (!!d.kind && norm(d.kind) === w));
}
/** Does a dish keep a goal (GOALS): its kind, its sub-kind (`name` may be a sub-kind's: "Paneer" of Gravy), a main ingredient
 *  of the catalog item it is, or the read's word for it (`keeps`). */
export function keepsGoal(goal: string, d: Pick<DishView, "name" | "kind"> & { keeps?: readonly string[] | null }): boolean {
  const g = GOALS[goal];
  if (!g) return false;
  if (d.keeps?.includes(goal)) return true;
  if (d.kind && (g.kinds.some((k) => norm(k) === norm(d.kind!)) || g.subs.some((x) => norm(x) === norm(`${d.kind}/${d.name}`)))) return true;
  const item = catalogItem(d.name);
  if (item && g.subs.some((x) => norm(x) === norm(`${item.kind.name}/${item.item.sub}`))) return true;
  if (goal === "high_protein" && proteinOf(d.name).length) return true;
  return (catalogIngredients(d.name) ?? []).some((i) => i.main && g.foods.includes(i.name));
}
/** Does a person's standing note keep a goal at every meal it holds, their plate's dishes aside: the read said so of the note
 *  (its `keeps`: "a little extra butter on his toast" keeps high_calorie). */
export const noteKeepsGoal = (goal: string, r: { keeps?: readonly string[] | null }): boolean => !!GOALS[goal] && !!r.keeps?.includes(goal);
/** The likes a meal can keep: a liked dish of a kind the catalog has at other meals only (idli, a breakfast) says nothing of a
 *  lunch (round 16: a child's "idli or dosa" held against every lunch); a like the catalog does not place counts everywhere. */
export const likesAt = (likes: readonly string[], meal: string): string[] => likes.filter((l) => { const m = matchDish(l), ms = m ? catalogKind(m.kind)?.meals : null; return !ms || ms.includes(meal as never); });
const isSpecial = (d: DishView) => d.isNew || (!!d.kind && (SPECIAL_KINDS.includes(norm(d.kind)) || catalogKind(d.kind)?.part === "sweet"));
const since = (days: number | null, gap: number, what: string): Measure =>
  days === null || days > gap ? m(10, `${what} not within ${gap} day${gap === 1 ? "" : "s"}`) : m((10 * (days - 1)) / gap, `${what} ${days} day${days === 1 ? "" : "s"} ago`);

/** A home's everyday foods (owner, 28 Nov): dal comes to an Indian home's lunch or dinner every couple of days; a home that eats
 *  eggs has an egg dish every few days, where everyone at the meal may. `every`: the most days between two. Not a rule: a
 *  measure of how the week feels. */
export const REGULARS: { kind: string; meals: readonly string[]; every: number; eggs?: true }[] = [
  { kind: "Dal", meals: ["lunch", "dinner"], every: 2 },
  { kind: "Egg", meals: ["breakfast", "lunch", "dinner"], every: 3, eggs: true },
];

export const FACTOR_IDS = ["dishes_to_make", "new_dishes", "shared_dishes", "staple_swap", "prep_fit", "overnight_prep", "meal_repeat", "category_repeat",
  "ingredient_repeat", "special_day", "cuisine_match", "frequency_fit", "regulars", "likes", "dislikes", "shoulds", "goals", "liked_back",
  "plate_full", "dish_repeat"] as const;
export type FactorId = (typeof FACTOR_IDS)[number];

export const FACTORS: Record<FactorId, Factor> = {
  dishes_to_make: { scores: ["ease"], about: "how many dishes there are to make", meal: (x) => {
    const n = dishCount(x.dishes);
    return m(EASE_BY_COUNT[Math.min(n, EASE_BY_COUNT.length - 1)], `${n} dish${n === 1 ? "" : "es"} to make`);
  } },
  new_dishes: { scores: ["ease", "variety"], about: "dishes the family has not had before", meal: (x) => {
    const n = x.dishes.filter((d) => d.isNew).length;
    return m(n === 0 ? 10 : n === 1 ? 6 : 2, n ? `${n} new: ${names(x.dishes.filter((d) => d.isNew))}` : "nothing new");
  } },
  shared_dishes: { scores: ["ease", "household"], about: "dishes everyone at the meal eats", meal: (x) => {
    if (x.eaters.length < 2 || !x.dishes.length) return null;
    // Each dish by the share of the meal's eaters who have it (round 16: the family's dosa that one person has their own dosa
    // in place of is still the family's dish, never "not shared").
    const share = (d: DishView) => x.eaters.filter((e) => e.plate.some((y) => y.key === d.key)).length / x.eaters.length;
    const shared = x.dishes.filter((d) => share(d) === 1).length;
    return m((10 * x.dishes.reduce((n, d) => n + share(d), 0)) / x.dishes.length, `${shared} of ${x.dishes.length} dishes for everyone`);
  } },
  staple_swap: { scores: ["ease"], about: "one person's own food is a staple swap, not a separate dish", meal: (x) => {
    // An own dish that mostly shares the family dishes' work (their chapati from the family's roti dough) is no separate cooking.
    const own = x.dishes.filter((d) => d.forPeople.length && !sharesWork(d, x.dishes.filter((y) => !y.forPeople.length)));
    if (!own.length) return null;
    const separate = own.filter((d) => d.role !== "staple");
    return m(10 - 3 * separate.length - (own.length - separate.length), separate.length ? `own dishes: ${names(separate)}` : `staple swaps: ${names(own)}`);
  } },
  prep_fit: { scores: ["ease"], about: "the cooking time against the time there is (the meals made together that day)", meal: (x) => {
    const { minutes, groupPrep } = x.window;
    if (!minutes) return m(0, "no time to cook it");
    return m(groupPrep <= minutes ? 10 : (10 * minutes) / groupPrep, `about ${groupPrep} min of cooking in ${minutes} min (${x.window.reason})`);
  } },
  overnight_prep: { scores: ["ease"], about: "a dish that needs the night before", meal: (x) => {
    const ahead = x.dishes.filter((d) => d.prep && !d.made);
    if (!ahead.length) return null;
    if (x.today && x.date <= x.today) return m(0, `${names(ahead)} needs the night before`);
    return m(7, `${names(ahead)}: the night before`);
  } },
  meal_repeat: { scores: ["variety"], about: "the same meal again within a few days", meal: (x, p) => since(x.sinceSame, PLACE_GAP[p.variety_place[x.meal]], "the same meal") },
  category_repeat: { scores: ["variety"], about: "the same kind of dish again within a few days", meal: (x, p) => since(x.sinceKind, PLACE_GAP[p.variety_place[x.meal]], "the same kind of dish") },
  ingredient_repeat: { scores: ["variety"], about: "the same main food (potato, paneer) at another meal that day or the day before, or a protein food (eggs, paneer) on more than a few days of the week", meal: (x) => {
    const fs = x.foodRepeats ?? [], over = x.foodsOverWeek ?? [];
    const why = [...(fs.length ? [`again within a day: ${fs.join(", ")}`] : []), ...over.map((o) => `${o.food} on ${o.days} days this week`)];
    return m(10 - 4 * fs.length - 3 * over.reduce((n, o) => n + o.days - (o.most ?? FOOD_WEEK_DAYS), 0), why.length ? why.join("; ") : "no main food again within a day");
  } },
  special_day: { scores: ["variety", "household"], about: "something special on the family's special days", meal: (x, p) => {
    if (!p.special_days.includes(x.weekday)) return null;
    const sp = x.dishes.filter(isSpecial);
    return sp.length ? m(10, `special ${x.weekday}: ${names(sp)}`) : m(4, `${x.weekday} is special, nothing special on it`);
  } },
  cuisine_match: { scores: ["household"], about: "dishes of the family's cuisines", meal: (x) => {
    if (!x.cuisines.length || !x.dishes.length) return null;
    const own = new Set(x.cuisines.map(norm));
    const fit = x.dishes.filter((d) => !d.cuisines.length || d.cuisines.some((c) => own.has(norm(c))));
    return m((10 * fit.length) / x.dishes.length, `${fit.length} of ${x.dishes.length} of their cuisines`);
  } },
  frequency_fit: { scores: ["household"], about: "dishes no more often than the family said", meal: (x) => {
    if (!x.frequency.length) return null;
    const over = x.frequency.filter((f) => f.had > f.max);
    const by = over.reduce((n, f) => n + f.had - f.max, 0);
    return m(10 - 4 * by, over.length ? `more often than said: ${over.map((f) => `${f.dish} ${f.had}×`).join(", ")}` : "as often as said");
  } },
  regulars: { scores: ["household", "variety"], about: "the home's everyday foods often enough (dal every couple of days, eggs every few)", meal: (x) => {
    const rs = x.regulars ?? [];
    if (!rs.length) return null;
    const value = (r: (typeof rs)[number]) => (r.since === null ? 2 : r.since <= r.every ? 10 : Math.max(2, 10 - 3 * (r.since - r.every)));
    return m(rs.reduce((n, r) => n + value(r), 0) / rs.length, rs.map((r) => `${r.kind.toLowerCase()} ${r.since === null ? "not this week" : r.since === 0 ? "here" : `${r.since} day${r.since === 1 ? "" : "s"} ago`}`).join(", "));
  } },
  likes: { scores: ["person"], about: "a dish they like on their plate", person: (x, e) => {
    const likes = likesAt(e.likes, x.meal);
    if (!likes.length) return null;
    const hit = e.plate.find((d) => likes.some((l) => says(l, d)));
    return hit ? m(10, `${e.name} likes ${hit.name}`) : m(5, `nothing ${e.name} said they like`);
  } },
  dislikes: { scores: ["person"], about: "no dish they dislike on their plate", person: (_x, e) => {
    if (!e.dislikes.length) return null;
    const hit = e.plate.find((d) => e.dislikes.some((l) => says(l, d)));
    return hit ? m(2, `${e.name} dislikes ${hit.name}`) : m(10, `nothing ${e.name} dislikes`);
  } },
  shoulds: { scores: ["person"], about: "their shoulds kept (millets for him, less rice)", person: (_x, e) => {
    if (!e.shoulds.length) return null;
    const kept = e.shoulds.filter((s) => s.kept);
    return m(3 + (7 * kept.length) / e.shoulds.length, `${e.name}: ${kept.length} of ${e.shoulds.length} kept`);
  } },
  goals: { scores: ["person"], about: "their goals on their plate (more protein) or kept by their standing note (more ghee in their portion), or at a meal near it", person: (_x, e) => {
    const known = e.goals.filter((g) => GOALS[g]);
    if (!known.length) return null;
    const onPlate = known.filter((g) => e.plate.some((d) => keepsGoal(g, d)));
    const noted = known.filter((g) => !onPlate.includes(g) && (e.goalsNoted ?? []).includes(g));
    const kept = [...onPlate, ...noted];
    const near = known.filter((g) => !kept.includes(g) && (e.goalsNear ?? []).includes(g));
    const reason = `${e.name}: ${onPlate.length} of ${known.length} goals on the plate${noted.length ? `, ${noted.length} by their note` : ""}${near.length ? `, ${near.length} at a meal near it` : ""}`;
    return m(kept.length === known.length ? 10 : 4 + (6 * (kept.length + NEAR_SHARE * near.length)) / known.length, reason);
  } },
  liked_back: { scores: ["person"], about: "a liked dish back at a freer meal after a busy one", person: (x, e) => {
    const likes = likesAt(e.likes, x.meal);
    if (!e.relaxedBefore || x.window.busy || !likes.length) return null;
    const hit = e.plate.find((d) => likes.some((l) => says(l, d)));
    return hit ? m(10, `${e.name} gets ${hit.name} back`) : m(3, `${e.name} still waits for a dish they like`);
  } },
  dish_repeat: { scores: ["variety"], about: "the same dish (one catalog dish, whatever its name) at another meal that day or within a few days", meal: (x, p) => {
    const rs = x.dishRepeats ?? [];
    const gap = PLACE_GAP[p.variety_place[x.meal]];
    const near = rs.filter((r) => r.days <= gap);
    if (!near.length) return m(10, "no dish again within a few days");
    const worst = near.reduce((a, b) => (b.days < a.days ? b : a));
    return m((10 * (worst.days + 1)) / (gap + 2), near.map((r) => `${r.name} ${r.days ? `${r.days} day${r.days === 1 ? "" : "s"} ago` : "at another meal today"}`).join(", "));
  } },
  plate_full: { scores: ["person"], about: "their plate short of their home's plate (learned, else the usual one of their cuisine); a full one says nothing",
    person: (x, e, p) => { const f = plateFullness(x, e, p.plates); return f && f.value < 10 ? m(f.value, f.reason) : null; } },
};
