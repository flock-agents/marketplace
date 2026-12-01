// A plan's meals as the score reads them (design 07): each main slot-day with its add-ons, each box or own meal; every eater's
// plate (the common dishes they can eat and their own), what of it breaks their critical needs, their likes and shoulds; the
// day's prep windows checked together; repeats and how often within the week. Reads only what it is given (the plan's Week,
// the people's food, the kitchen); used by scorePlan and by make_plan after its fill.
import { judgedOf, type ScoreCache, type SectionContext } from "./sections";
import { findingTexts, ruleFindingsOf } from "../judge/findings";
import { addDays, weekdayOf } from "../dates";
import { dishKey } from "../dishText";
import { CATALOG, catalogDishId, catalogItem, catalogKind, prepOf } from "../kinds";
import { HOUSE, portionForAge, tagOf, type DietProfile } from "../profiles";
import { DIET_FORBIDS, FOOD_FAMILIES } from "../db/constants";
import { dishHits, frequencyRange, isFastMeal, isPartialFast, placeOfDish, ruleBinds, ruleBreaks, weekSlots, type Week } from "../planChecks";
import { fastFoods, fastKind, type PlanDay } from "../planDays";
import { resolveTargets, targetsOf } from "../targets";
import type { Rule, Slot } from "../slotStore";
import { keepsGoal, likesAt, noteKeepsGoal, REGULARS, says } from "./factors";
import { workOf } from "../blocks";
import { visitKey, type VisitEstimate } from "../visitTime";
import { cappedFoods, foodDays, mainFoods } from "../mainFoods";
import type { ScoreProfile } from "./profile";
import type { DishView, EaterView, MealView, Role } from "./types";
import { boxLeavesEarly, dayWindows, mealCategory, mealMinutes, windowBase, type Kitchen } from "./window";

/** A dish as planned: its stored fields. */
export type PlannedDish = { name: string; new: boolean; not_for: string[]; for_people: string[]; note?: string | null };
/** A slot-day as planned, with its dishes. */
export type PlannedMeal = { day: PlanDay; dishes: PlannedDish[] };
/** What came before the scored days, by date and meal: for repeats and how often. */
export type PastMeal = { date: string; slot: string; dishes: string[] };
export type ViewInput = { w: Week; meals: PlannedMeal[]; past: PastMeal[]; people: { name: string; age: number | null }[]; profiles: DietProfile[];
  kitchen: Kitchen; profile: ScoreProfile; cuisines: string[]; today: string | null;
  /** The cook's visits as the model estimated them (visitTime.ts), by visit key; one not there keeps its summed minutes. */ visits?: Map<string, VisitEstimate>;
  /** The model's answers kept, and what their questions read beside the views (score/sections.ts). */ sections?: { cache: ScoreCache; context: SectionContext } };
/** A cooking session of a day as the model is asked to estimate it: its key, who cooks and their minutes, its meals and dishes,
 *  and its minutes summed dish by dish (the fallback). */
export type Visit = { key: string; date: string; group: string; minutes: number; summed: number; reason: string; meals: { slot: string; dishes: DishView[] }[] };

/** How far back a repeat is looked for, and the days a said frequency counts over. */
const LOOK_BACK = 7;
/** A busy meal's relaxed likes come back within this many days. */
const MAKE_UP_DAYS = 2;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** A dish's place on the plate, by its catalog kind (a dish of no known kind is a main). */
export function roleOfKind(kind: string | null): Role {
  const part = kind ? catalogKind(kind)?.part : null;
  if (part === "staple") return "staple";
  if (part === "complete" || part === "snack") return "complete";
  if (part === "side" || part === "drink" || part === "sweet") return "side";
  return "main";
}

/** One dish as the score reads it, at a slot of the week. A dish of the family's own is of their cuisine by their word. */
export function dishView(w: Week, slot: string, d: PlannedDish): DishView {
  const place = placeOfDish(w, slot, d.name), key = dishKey(d.name);
  const row = w.library.find((x) => x.key === key && same(x.slot, slot)) ?? w.library.find((x) => x.key === key);
  const theirs = !!row && !row.suggested && row.origin !== "planner_suggested";
  return { name: d.name, key, kind: place.kind, role: roleOfKind(place.kind), isNew: d.new, forPeople: d.for_people, notFor: d.not_for,
    prep: prepOf({ name: d.name, prep: row?.prep ?? null, catalog_item: row?.catalog_item ?? place.item, kind: place.kind, sub: place.sub }),
    cuisines: theirs || !place.item ? [] : catalogItem(place.item)?.item.cuisines ?? [], made: false, note: d.note ?? null, ...(row?.keeps?.length ? { keeps: row.keeps } : {}),
    id: catalogDishId(d.name, { item: row?.catalog_item ?? place.item, kind: place.kind }), work: workOf(d.name, w.work?.get(key)) };
}

/** A meal before the day is checked: its main slot-day, its add-ons, its dishes with the day each came from. */
type Unit = { main: PlanDay; slot: Slot; days: PlanDay[]; dishes: { view: DishView; day: PlanDay }[]; eaters: string[] };

function unitsOf(i: ViewInput): Unit[] {
  const slots = weekSlots(i.w), slotOf = (n: string) => slots.find((s) => same(s.name, n));
  const eaten = i.meals.filter((m) => !m.day.skip && m.dishes.length && slotOf(m.day.slot));
  const isAddon = (m: PlannedMeal) => slotOf(m.day.slot)!.kind === "addon";
  const mainOf = (m: PlannedMeal) => eaten.find((x) => !isAddon(x) && x.day.date === m.day.date && same(x.day.slot, slotOf(m.day.slot)!.addon_of ?? ""));
  const units: Unit[] = [];
  for (const m of eaten.filter((x) => !isAddon(x) || !mainOf(x))) {
    const addons = eaten.filter((x) => isAddon(x) && mainOf(x) === m);
    const dishes = [m, ...addons].flatMap((x) => x.dishes.map((d) => ({ d: addons.includes(x) && !d.for_people.length ? { ...d, for_people: x.day.people } : d, day: x.day })));
    units.push({ main: m.day, slot: slotOf(m.day.slot)!, days: [m.day, ...addons.map((x) => x.day)], eaters: uniq([m, ...addons].flatMap((x) => x.day.people)),
      dishes: dishes.map(({ d, day }) => ({ view: dishView(i.w, day.slot, d), day })) });
  }
  return units.sort((a, b) => a.main.date.localeCompare(b.main.date) || a.slot.order - b.slot.order);
}

/** A planned leftover: a dish the meal before made extra (the profile's leftovers) counts as made here. */
function markLeftovers(units: Unit[], p: ScoreProfile): void {
  for (let n = 1; n < units.length; n++) {
    const prev = units[n - 1];
    const extra = p.leftovers.filter((l) => same(l.slot, prev.slot.name) && prev.dishes.some((x) => x.view.key === dishKey(l.dish))).map((l) => dishKey(l.dish));
    for (const x of units[n].dishes) if (extra.includes(x.view.key)) x.view = { ...x.view, made: true };
  }
}

/** A person's plate at a meal: the common dishes they can eat and their own; someone at their own add-on only, not at the
 *  family's meal (Nana's ragi dosa in place of the breakfast, planDays ownMealInstead), has only their own. */
const plateOf = (u: Unit, e: string) => { const atMain = u.main.people.some((p) => same(p, e));
  return u.dishes.filter((x) => !x.view.notFor.some((p) => same(p, e)) && (x.view.forPeople.length ? x.view.forPeople.some((p) => same(p, e)) : atMain)); };

/** The hard rules a person keeps at a meal that the plate breaks, and a total fast held there. */
function breaksOf(w: Week, u: Unit, e: string, plate: Unit["dishes"]): string[] {
  const slots = weekSlots(w);
  const fast = w.rules.filter((r) => r.hard && r.what === "fasting" && fastKind(r) === "total" && (!r.who || same(r.who, e))
    && ruleBinds(r, u.main.date, u.slot, u.slot.name, slots, u.eaters)).map((r) => `${e} fasts then ("${r.quote}")`);
  return uniq([...fast, ...plate.flatMap((x) => ruleBreaks(w, { ...x.day, people: [e] }, x.view.name))]);
}
/** The hard rules a person keeps at a meal, in the family's words, and what code notices of their plate against them (neutral
 *  findings, judge/findings.ts): what the score's rule question reads (score/sections.ts). */
function hardRulesOf(w: Week, u: Unit, e: string, plate: Unit["dishes"]): { hardRules: string[]; ruleFindings: string[] } {
  const slots = weekSlots(w);
  const hardRules = uniq(w.rules.filter((r) => r.hard && (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, slots, u.eaters)).map((r) => r.quote));
  return { hardRules, ruleFindings: hardRules.length ? findingTexts(plate.flatMap((x) => ruleFindingsOf(w, { ...x.day, people: [e] }, [x.view.name]))) : [] };
}
/** A person's soft rules that hold at the meal, and whether their plate keeps each (a swap with nothing to swap says nothing). */
function shouldsOf(w: Week, u: Unit, e: string, plate: Unit["dishes"]): EaterView["shoulds"] {
  const slots = weekSlots(w);
  // A food by its ingredients too (FOOD_FAMILIES: ragi flour is millet), for what is good for them.
  const madeOf = (name: string, tag: string) => (catalogItem(name)?.item.ingredients ?? []).some((g) => (FOOD_FAMILIES[tag] ?? [tag]).includes(g.name.toLowerCase()));
  const has = (ts: ReturnType<typeof targetsOf>) => plate.some((x) => ts.some((t) => dishHits(w, x.day.slot, x.view.name, t) || (t.type === "ingredient" && madeOf(x.view.name, t.tag))));
  const hits = (ts: ReturnType<typeof targetsOf>) => plate.some((x) => ts.some((t) => dishHits(w, x.day.slot, x.view.name, t)));
  // A person's own dish the family named for them (Nana's ragi dosa at his own breakfast) is never held against what they should
  // have less of: the family chose it for them.
  const ownSlot = (slot: string) => { const s = slots.find((x) => same(x.name, slot)); return !!s && s.kind !== "main" && s.usual_people.some((p) => same(p, e)); };
  const hitsShared = (ts: ReturnType<typeof targetsOf>) => plate.some((x) => !ownSlot(x.day.slot) && ts.some((t) => dishHits(w, x.day.slot, x.view.name, t)));
  const binds = (r: Rule) => (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, slots, u.eaters);
  // A food to have less of, kept by a portion note on the dish that has it ("less rice": his smaller serving of rice).
  // The note's foods as its words name them ("less rice": rice and every rice dish).
  const noteFoods = (n: Rule) => [...targetsOf(n), ...(n.items ?? []).flatMap(resolveTargets)];
  const portioned = (ts: ReturnType<typeof targetsOf>) => w.rules.some((n) => n.what === "note" && binds(n) && noteFoods(n).length
    && plate.filter((x) => ts.some((t) => dishHits(w, x.day.slot, x.view.name, t))).every((x) => noteFoods(n).some((t) => dishHits(w, x.day.slot, x.view.name, t))));
  // A food the dish data cannot judge (a tag no catalog dish carries: "less spicy", a whole sentence read as a food) is left out
  // of the score, never a should missed (round 14: a child failing every meal on "0 of 1 kept").
  const judged = (t: ReturnType<typeof targetsOf>[number]) => t.type !== "ingredient" || CATALOG.tags.includes(t.tag) || !!FOOD_FAMILIES[t.tag]
    || Object.keys(CATALOG.ingredients ?? {}).includes(t.tag.replace(/_/g, " "));
  return w.rules.filter((r) => !r.hard && binds(r)).flatMap((r) => {
    const ts = targetsOf(r).filter(judged);
    // A food good for them is kept by any meal of the day that has it (markShouldsNear).
    // A food to have now and then ("rice maybe once a week", "dosa every week": no meal of its own) is kept by the week; one kept
    // to a meal, by that meal or one of the two days before (round 14: every meal without rice failed a should).
    // A food a hard rule keeps off them there is no should of theirs (round 15: "eggs at dinner sometimes" for visitors who
    // never eat eggs); one said "sometimes" or so many a week is kept by the week, as one with no meal of its own.
    const forbidden = (t: ReturnType<typeof targetsOf>[number]) => w.rules.some((h) => h.hard && h.what === "avoid" && binds(h) && targetsOf(h).some((x) => JSON.stringify(x) === JSON.stringify(t)));
    if (r.what === "require") { const own = ts.filter((t) => !forbidden(t));
      return own.length ? [{ quote: r.quote, kept: has(own), need: own.map((t) => JSON.stringify(t)), within: r.slots?.length && !r.frequency ? 2 : 6 }] : []; }
    if (r.what === "avoid") return ts.length ? [{ quote: r.quote, kept: !hitsShared(ts) || portioned(ts) }] : [];
    if (r.what === "swap") {
      if (!hits(ts)) return [];
      const noted = (x: Unit["dishes"][number]) => !!r.to && !!x.view.note && x.view.note.toLowerCase().includes(r.to.toLowerCase()) && x.view.note.includes(e);
      const gave = (!!r.gives && hits([r.gives])) || (!!r.to && plate.some((x) => says(r.to!, x.view) || noted(x)));
      return [{ quote: r.quote, kept: gave }];
    }
    return [];
  });
}
/** What a person said about food (theirs and the house's) and their portion form (said, else by their age). */
export function foodOf(i: Pick<ViewInput, "people" | "profiles">, e: string): Pick<EaterView, "likes" | "dislikes" | "goals" | "portionForm"> {
  const own = i.profiles.find((p) => same(p.who, e)), house = i.profiles.find((p) => p.who === HOUSE);
  const age = i.people.find((p) => same(p.name, e))?.age ?? null;
  const words = (k: "likes" | "dislikes" | "goals") => uniq([...(own?.[k] ?? []), ...(house?.[k] ?? [])]);
  return { likes: words("likes"), dislikes: words("dislikes"), goals: words("goals"), portionForm: own?.portion_form ?? portionForAge(age) ?? null };
}
/** A faster's own fasting food where a fast binds and nothing on their plate is a fast's meal (isFastMeal: the common dishes are not
 *  for them): their plate is that food, as the plan's note says, theirs alone and no cooking. */
function fastingPlate(w: Week, u: Unit, e: string, plate: Unit["dishes"]): DishView[] {
  const fasts = w.rules.filter((r) => isPartialFast(r) && (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, weekSlots(w), u.eaters));
  if (!fasts.length || plate.some((x) => fasts.every((r) => isFastMeal(w, x.day.slot, x.view.name, r)))) return [];
  const words = uniq(fasts.flatMap(fastFoods)).join(", "), name = words.charAt(0).toUpperCase() + words.slice(1);
  return [{ name, key: dishKey(name), kind: null, role: "complete", isNew: false, forPeople: [e], notFor: [], prep: null, cuisines: [], made: true, note: null }];
}
/** A person's goals their standing notes that hold at the meal keep (noteKeepsGoal: the read said the note keeps it). */
function goalsNotedOf(w: Week, u: Unit, e: string, goals: string[]): string[] {
  const notes = w.rules.filter((r) => r.what === "note" && !r.hard && (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, weekSlots(w), u.eaters));
  return goals.filter((g) => notes.some((r) => noteKeepsGoal(g, r)));
}
function eaterOf(i: ViewInput, u: Unit, e: string, capped: ReadonlySet<string>): EaterView {
  const plate = plateOf(u, e), food = foodOf(i, e);
  return { name: e, plate: [...plate.map((x) => x.view), ...fastingPlate(i.w, u, e, plate)], breaks: breaksOf(i.w, u, e, plate), ...hardRulesOf(i.w, u, e, plate),
    shoulds: shouldsOf(i.w, u, e, plate), relaxedBefore: false, ...food, goalsNoted: goalsNotedOf(i.w, u, e, food.goals) };
}

/** The non-staple dishes of a plate (what makes it this meal) and their kinds. */
const mainsOf = (ds: Pick<DishView, "key" | "role" | "kind">[]) => ds.filter((d) => d.role === "main" || d.role === "complete");
/** The kinds of dish a meal has on most of its ways of being plated (dal at a family's dinner): their coming back is the usual. */
function usualKinds(w: Week, slot: string): string[] {
  const ts = w.slots.get(slot.toLowerCase())?.slot.templates ?? [];
  const kinds = ts.map((t) => uniq(t.parts.flatMap((p) => ("kind" in p && p.kind && !("from" in p) ? [p.kind.toLowerCase()] : []))));
  return uniq(kinds.flat()).filter((k) => ts.length > 1 && 2 * kinds.filter((ks) => ks.includes(k)).length >= ts.length);
}
type Seen = { date: string; slot: string; keys: string[]; kinds: string[]; /** every kind of its dishes */ all: string[] };
function seenOf(w: Week, past: PastMeal[], units: Unit[]): Seen[] {
  const fromPast = past.map((x) => { const ds = mainsOf(x.dishes.map((n) => dishView(w, x.slot, { name: n, new: false, not_for: [], for_people: [] }))); return { date: x.date, slot: x.slot, ds }; });
  const fromPlan = units.map((u) => ({ date: u.main.date, slot: u.slot.name, ds: mainsOf(u.dishes.map((x) => x.view)) }));
  return [...fromPast, ...fromPlan].map((x) => { const usual = usualKinds(w, x.slot);
    return { date: x.date, slot: x.slot, keys: uniq(x.ds.map((d) => d.key)).sort(), kinds: uniq(x.ds.flatMap((d) => (d.kind && !usual.includes(d.kind.toLowerCase()) ? [d.kind] : []))),
      all: uniq(x.ds.flatMap((d) => (d.kind ? [d.kind] : []))) }; });
}
function sinceOf(seen: Seen[], u: Unit): { same: number | null; kind: number | null } {
  const here = seen.find((s) => s.date === u.main.date && same(s.slot, u.slot.name));
  const before = seen.filter((s) => same(s.slot, u.slot.name) && s.date < u.main.date && daysBetween(s.date, u.main.date) <= LOOK_BACK);
  const nearest = (hit: (s: Seen) => boolean) => { const ds = before.filter(hit).map((s) => daysBetween(s.date, u.main.date)); return ds.length ? Math.min(...ds) : null; };
  if (!here?.keys.length) return { same: null, kind: null };
  return { same: nearest((s) => s.keys.join("|") === here.keys.join("|")), kind: nearest((s) => s.kinds.some((k) => here.kinds.includes(k))) };
}
function frequencyOf(w: Week, seen: Seen[], u: Unit): MealView["frequency"] {
  const from = addDays(u.main.date, -(LOOK_BACK - 1));
  return u.dishes.flatMap(({ view }) => {
    const row = w.library.find((x) => x.key === view.key && same(x.slot, u.slot.name));
    const max = frequencyRange(row?.frequency ?? null)?.[1];
    if (max === undefined || max >= LOOK_BACK) return [];
    const had = seen.filter((s) => same(s.slot, u.slot.name) && s.date >= from && s.date <= u.main.date && s.keys.includes(view.key)).length;
    return [{ dish: view.name, had, max }];
  });
}

/** The likes a busy meal relaxed: an eater with likes and none of them on that plate, by date. */
const relaxedAt = (v: MealView) => (v.window.busy ? v.eaters.filter((e) => { const ls = likesAt(e.likes, v.meal); return ls.length && !e.plate.some((d) => ls.some((l) => says(l, d))); }).map((e) => e.name) : []);
function markRelaxed(views: MealView[]): MealView[] {
  const relaxed: { name: string; date: string }[] = [];
  return views.map((v) => {
    const eaters = v.eaters.map((e) => ({ ...e, relaxedBefore: relaxed.some((r) => same(r.name, e.name) && r.date <= v.date && daysBetween(r.date, v.date) <= MAKE_UP_DAYS) }));
    const out = { ...v, eaters };
    for (const name of relaxedAt(out)) relaxed.push({ name, date: v.date });
    return out;
  });
}

/** Does a home eat eggs: its diet has them, or someone may. */
const eatsEggs = (profiles: DietProfile[]) => { const house = profiles.find((p) => p.who === HOUSE);
  return (!!house?.diet && !DIET_FORBIDS[house.diet].includes("egg")) || profiles.some((p) => (p.may ?? []).some((x) => tagOf(x) === "egg")); };
/** Is egg kept off someone's plate at a meal: a hard rule of egg for one of its eaters that holds there. */
const eggKept = (w: Week, u: Unit) => w.rules.some((r) => r.hard && r.what === "avoid" && targetsOf(r).some((t) => t.type === "ingredient" && t.tag === "egg")
  && (!r.who || u.eaters.some((e) => same(e, r.who!))) && ruleBinds(r, u.main.date, u.slot, u.slot.name, weekSlots(w), u.eaters));
/** The home's everyday foods that hold at each meal (REGULARS) and when one last came at such a meal, this week and the week
 *  before. */
function regularsOf(i: ViewInput, units: Unit[], seen: Seen[]): Map<Unit, NonNullable<MealView["regulars"]>> {
  const eggs = eatsEggs(i.profiles);
  const mealAt = (slot: string) => { const x = i.kitchen.slots.find((s) => same(s.name, slot)); return x ? mealCategory(x, i.kitchen.slots) : null; };
  const has = (s: Seen, r: (typeof REGULARS)[number]) => r.meals.includes(mealAt(s.slot) ?? "") && s.all.some((k) => same(k, r.kind));
  return new Map(units.map((u) => [u, REGULARS.filter((r) => r.meals.includes(mealCategory(u.slot, i.kitchen.slots)) && (!r.eggs || (eggs && !eggKept(i.w, u)))).map((r) => {
    const back = seen.filter((s) => s.date <= u.main.date && !(s.date === u.main.date && same(s.slot, u.slot.name)) && daysBetween(s.date, u.main.date) <= LOOK_BACK && has(s, r))
      .map((s) => daysBetween(s.date, u.main.date));
    const here = u.dishes.some((x) => !!x.view.kind && same(x.view.kind, r.kind));
    return { kind: r.kind, every: r.every, since: here ? 0 : back.length ? Math.min(...back) : null };
  })]));
}

/** Each meal's main foods had at another meal that day or the day before (the meals scored together), and its capped protein
 *  foods (cappedFoods: egg, paneer) had on more than FOOD_WEEK_DAYS of the 7 days to it (the meals before the plan too). */
function markFoods(w: Week, views: MealView[], past: PastMeal[], capped: ReadonlySet<string>): MealView[] {
  const foods = (slot: string, names: string[]) => uniq(names.flatMap((n) => { const pl = placeOfDish(w, slot, n); return mainFoods(n, pl.item, pl); }));
  const of = new Map(views.map((v) => [v, foods(v.slot, v.dishes.map((d) => d.name))]));
  const had = [...past.map((x) => ({ date: x.date, foods: foods(x.slot, x.dishes) })), ...views.map((v) => ({ date: v.date, foods: of.get(v)! }))];
  const daysOf = (f: string, date: string) => uniq(had.filter((x) => x.date <= date && daysBetween(x.date, date) < LOOK_BACK && x.foods.includes(f)).map((x) => x.date)).length;
  return views.map((v) => {
    const near = views.filter((o) => o !== v && (o.date === v.date || o.date === addDays(v.date, -1) || o.date === addDays(v.date, 1))).flatMap((o) => of.get(o)!);
    const week = of.get(v)!.filter((f) => capped.has(f)).map((food) => ({ food, days: daysOf(food, v.date) }));
    // The same day: the main foods of the dishes that are no staple (rice or bread at two meals is a usual day).
    const mains = (o: MealView) => foods(o.slot, o.dishes.map((d) => d.name).filter((n) => !catalogKind(placeOfDish(w, o.slot, n).kind ?? "")?.staple));
    const today = views.filter((o) => o !== v && o.date === v.date).flatMap(mains);
    return { ...v, foodRepeats: of.get(v)!.filter((f) => near.includes(f)), foodToday: mains(v).filter((f) => today.includes(f)), foodsOverWeek: week.filter((x) => x.days > foodDays(x.food)).map((x) => ({ ...x, most: foodDays(x.food) })) };
  });
}

/** Each eater's goals kept at another meal that day or the day before: on their plate, or by their note there. */
function markGoalsNear(views: MealView[]): MealView[] {
  const keeps = (v: MealView, name: string, g: string) => v.eaters.some((x) => same(x.name, name) && (x.plate.some((d) => keepsGoal(g, d)) || (x.goalsNoted ?? []).includes(g)));
  return views.map((v) => {
    const near = views.filter((o) => o !== v && (o.date === v.date || o.date === addDays(v.date, -1)));
    return { ...v, eaters: v.eaters.map((e) => ({ ...e, goalsNear: e.goals.filter((g) => near.some((o) => keeps(o, e.name, g))) })) };
  });
}

/** The home meals a dish repeat is counted across (a box or a snack is another meal's food carried, never a repeat). */
const REPEAT_MEALS = ["breakfast", "lunch", "dinner"];
/** Each meal's mains (by catalog id) had at another home meal that day (0) or on a day before within a week (days back), the
 *  nearest (round 16: bhindi at lunch and dinner the same day; "Bhindi" and "Bhindi sabzi" one dish). */
function dishRepeatsOf(i: ViewInput, units: Unit[]): Map<Unit, NonNullable<MealView["dishRepeats"]>> {
  const cat = (slot: string) => { const x = i.kitchen.slots.find((s) => same(s.name, slot)); return x ? mealCategory(x, i.kitchen.slots) : null; };
  const ids = (ds: DishView[]) => ds.filter((d) => (d.role === "main" || d.role === "complete") && !d.made).map((d) => ({ id: d.id ?? d.key, name: d.name }));
  const all = [...i.past.map((x) => ({ date: x.date, slot: x.slot, ds: ids(x.dishes.map((n) => dishView(i.w, x.slot, { name: n, new: false, not_for: [], for_people: [] }))) })),
    ...units.map((u) => ({ date: u.main.date, slot: u.slot.name, ds: ids(u.dishes.map((x) => x.view)), u }))].filter((x) => REPEAT_MEALS.includes(cat(x.slot) ?? ""));
  return new Map(units.map((u) => {
    if (!REPEAT_MEALS.includes(mealCategory(u.slot, i.kitchen.slots))) return [u, []];
    const others = all.filter((x) => !("u" in x && x.u === u) && (x.date === u.main.date ? !same(x.slot, u.slot.name) : x.date < u.main.date && daysBetween(x.date, u.main.date) <= LOOK_BACK));
    const reps = ids(u.dishes.map((x) => x.view)).flatMap((d) => {
      const back = others.filter((x) => x.ds.some((y) => y.id === d.id)).map((x) => daysBetween(x.date, u.main.date));
      return back.length ? [{ name: d.name, days: Math.min(...back) }] : [];
    });
    return [u, reps];
  }));
}

/** Each meal's prep window, the day's meals made together checked together; a session the model estimated takes its minutes
 *  (and its why) in place of the sum. Also the sessions, for the model to estimate (makePlan). */
function windowsOf(i: ViewInput, units: Unit[]): { windows: Map<Unit, MealView["window"]>; visits: Visit[] } {
  const windows = new Map<Unit, MealView["window"]>(), visits: Visit[] = [];
  for (const date of uniq(units.map((u) => u.main.date))) {
    const day = units.filter((u) => u.main.date === date);
    const ws = dayWindows(day.map((u) => ({ base: windowBase(i.kitchen, date, u.slot), prep: mealMinutes(u.dishes.map((x) => x.view), i.profile.cook_times),
      earlyBox: boxLeavesEarly(i.kitchen, date, u.slot, u.eaters) })));
    for (const group of uniq(ws.map((x) => x.group))) {
      const at = day.filter((_, n) => ws[n].group === group), w0 = ws[day.indexOf(at[0])];
      const dishes = at.flatMap((u) => u.dishes.map((x) => x.view)).filter((d) => !d.made);
      const key = visitKey(group, w0.minutes, dishes.map((d) => d.id ?? d.key));
      visits.push({ key, date, group, minutes: w0.minutes, summed: w0.groupPrep, reason: w0.reason, meals: at.map((u) => ({ slot: u.slot.name, dishes: u.dishes.map((x) => x.view).filter((d) => !d.made) })) });
      const est = i.visits?.get(key);
      day.forEach((u, n) => { if (ws[n].group === group) windows.set(u, est ? { ...ws[n], groupPrep: est.minutes, reason: est.why ? `${ws[n].reason}; ${est.why}` : ws[n].reason } : ws[n]); });
    }
  }
  return { windows, visits };
}
/** The plan's cooking sessions (each day's meals made together), for the model to estimate. */
export const visitsOf = (i: ViewInput): Visit[] => windowsOf(i, unitsOf(i)).visits;

/** The plan's meals as the score reads them, in date and planning order. */
export function mealViews(i: ViewInput): MealView[] {
  const units = unitsOf(i);
  markLeftovers(units, i.profile);
  const seen = seenOf(i.w, i.past, units);
  const { windows } = windowsOf(i, units);
  const repeats = dishRepeatsOf(i, units);
  const regulars = regularsOf(i, units, seen), capped = cappedFoods(weekSlots(i.w).flatMap((s) => s.templates ?? []));
  const views = markFoods(i.w, markShouldsNear(markGoalsNear(markRelaxed(units.map((u): MealView => {
    const since = sinceOf(seen, u);
    return { date: u.main.date, weekday: weekdayOf(u.main.date), slot: u.slot.name, meal: mealCategory(u.slot, i.kitchen.slots), eaters: u.eaters.map((e) => eaterOf(i, u, e, capped)),
      dishes: u.dishes.map((x) => x.view), window: windows.get(u)!, sinceSame: since.same, sinceKind: since.kind, frequency: frequencyOf(i.w, seen, u), cuisines: i.cuisines, today: i.today, regulars: regulars.get(u),
      dishRepeats: repeats.get(u), ways: waysOfSlot(u.slot, i.kitchen.slots) };
  })))), i.past, capped);
  const sections = i.sections;
  return sections ? views.map((v) => ({ ...v, judged: judgedOf(v, views, sections.cache) })) : views;
}

/** A meal's own ways of plating it, by its templates' kinds; a box that is another meal as made ("same as lunch") has that
 *  meal's ways (round 13: every tiffin failed full_plate against a cuisine's default tiffin). */
export function waysOfSlot(slot: Slot, slots: Slot[], seen: string[] = []): string[][] {
  return (slot.templates ?? []).flatMap((t) => {
    const whole = t.parts.length === 1 && "from" in t.parts[0] && !("kind" in t.parts[0] && (t.parts[0] as { kind?: string }).kind) ? (t.parts[0] as { from: string }).from : null;
    const linked = whole ? slots.find((x) => same(x.name, whole)) : undefined;
    if (linked && !seen.includes(linked.name)) return waysOfSlot(linked, slots, [...seen, slot.name]);
    const kinds = t.parts.flatMap((p) => ("kind" in p && p.kind ? [p.kind] : []));
    return kinds.length ? [kinds] : [];
  });
}

/** A food good for someone ("millets are good for him") kept at one of their meals that day or the two before is kept. */
function markShouldsNear(views: MealView[]): MealView[] {
  const keptOn = new Set(views.flatMap((v) => v.eaters.flatMap((e) => e.shoulds.filter((s) => s.need && s.kept).map((s) => `${v.date}|${e.name.toLowerCase()}|${s.quote}`))));
  const near = (date: string, who: string, q: string, within: number) => Array.from({ length: 2 * within + 1 }, (_, k) => addDays(date, k - within))
    .some((d) => (d <= date || within > 2) && keptOn.has(`${d}|${who.toLowerCase()}|${q}`));
  // A now-and-then food the week has nowhere is the week's shortfall (the fill's to keep), never a miss of every meal of it.
  return views.map((v) => ({ ...v, eaters: v.eaters.map((e) => ({ ...e, shoulds: e.shoulds.map((s) => (s.need && !s.kept && near(v.date, e.name, s.quote, s.within ?? 2) ? { ...s, kept: true } : s))
    .filter((s) => !(s.need && !s.kept && (s.within ?? 2) > 2)) })) }));
}
