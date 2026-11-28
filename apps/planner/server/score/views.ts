// A plan's meals as the score reads them (design 07): each main slot-day with its add-ons, each box or own meal; every eater's
// plate (the common dishes they can eat and their own), what of it breaks their critical needs, their likes and shoulds; the
// day's prep windows checked together; repeats and how often within the week. Reads only what it is given (the plan's Week,
// the people's food, the kitchen); used by scorePlan and by make_plan after its fill.
import { addDays, weekdayOf } from "../dates";
import { dishKey } from "../dishText";
import { catalogItem, catalogKind, prepOf } from "../kinds";
import { HOUSE, portionForAge, tagOf, type DietProfile } from "../profiles";
import { DIET_FORBIDS } from "../db/constants";
import { dishHits, frequencyRange, isFastMeal, isPartialFast, placeOfDish, ruleBinds, ruleBreaks, weekSlots, type Week } from "../planChecks";
import { fastFoods, fastKind, type PlanDay } from "../planDays";
import { targetsOf } from "../targets";
import type { Slot } from "../slotStore";
import { keepsGoal, noteKeepsGoal, REGULARS, says } from "./factors";
import { cappedFoods, FOOD_WEEK_DAYS, mainFoods } from "../mainFoods";
import type { ScoreProfile } from "./profile";
import type { DishView, EaterView, MealView, Role } from "./types";
import { dayWindows, earlyBox, mealCategory, mealMinutes, windowBase, type Kitchen } from "./window";

/** A dish as planned: its stored fields. */
export type PlannedDish = { name: string; new: boolean; not_for: string[]; for_people: string[]; note?: string | null };
/** A slot-day as planned, with its dishes. */
export type PlannedMeal = { day: PlanDay; dishes: PlannedDish[] };
/** What came before the scored days, by date and meal: for repeats and how often. */
export type PastMeal = { date: string; slot: string; dishes: string[] };
export type ViewInput = { w: Week; meals: PlannedMeal[]; past: PastMeal[]; people: { name: string; age: number | null }[]; profiles: DietProfile[];
  kitchen: Kitchen; profile: ScoreProfile; cuisines: string[]; today: string | null };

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
    cuisines: theirs || !place.item ? [] : catalogItem(place.item)?.item.cuisines ?? [], made: false, note: d.note ?? null };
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

const plateOf = (u: Unit, e: string) => u.dishes.filter((x) => !x.view.notFor.some((p) => same(p, e)) && (!x.view.forPeople.length || x.view.forPeople.some((p) => same(p, e))));

/** The hard rules a person keeps at a meal that the plate breaks, and a total fast held there. */
function breaksOf(w: Week, u: Unit, e: string, plate: Unit["dishes"]): string[] {
  const slots = weekSlots(w);
  const fast = w.rules.filter((r) => r.hard && r.what === "fasting" && fastKind(r) === "total" && (!r.who || same(r.who, e))
    && ruleBinds(r, u.main.date, u.slot, u.slot.name, slots, u.eaters)).map((r) => `${e} fasts then ("${r.quote}")`);
  return uniq([...fast, ...plate.flatMap((x) => ruleBreaks(w, { ...x.day, people: [e] }, x.view.name))]);
}
/** A person's soft rules that hold at the meal, and whether their plate keeps each (a swap with nothing to swap says nothing). */
function shouldsOf(w: Week, u: Unit, e: string, plate: Unit["dishes"]): EaterView["shoulds"] {
  const slots = weekSlots(w);
  const hits = (ts: ReturnType<typeof targetsOf>) => plate.some((x) => ts.some((t) => dishHits(w, x.day.slot, x.view.name, t)));
  return w.rules.filter((r) => !r.hard && (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, slots, u.eaters)).flatMap((r) => {
    const ts = targetsOf(r);
    if (r.what === "require") return ts.length ? [{ quote: r.quote, kept: hits(ts) }] : [];
    if (r.what === "avoid") return ts.length ? [{ quote: r.quote, kept: !hits(ts) }] : [];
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
/** A person's goals their standing notes that hold at the meal keep (noteKeepsGoal: "Evani: add ghee or paneer" is more calories
 *  in her portion at every meal; `capped`: the foods the week keeps to a few days). */
function goalsNotedOf(w: Week, u: Unit, e: string, goals: string[], capped: ReadonlySet<string>): string[] {
  const notes = w.rules.filter((r) => r.what === "note" && !r.hard && (!r.who || same(r.who, e)) && ruleBinds(r, u.main.date, u.slot, u.slot.name, weekSlots(w), u.eaters));
  return goals.filter((g) => notes.some((r) => noteKeepsGoal(g, r.quote, capped)));
}
function eaterOf(i: ViewInput, u: Unit, e: string, capped: ReadonlySet<string>): EaterView {
  const plate = plateOf(u, e), food = foodOf(i, e);
  return { name: e, plate: [...plate.map((x) => x.view), ...fastingPlate(i.w, u, e, plate)], breaks: breaksOf(i.w, u, e, plate), shoulds: shouldsOf(i.w, u, e, plate), relaxedBefore: false,
    ...food, goalsNoted: goalsNotedOf(i.w, u, e, food.goals, capped) };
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
const relaxedAt = (v: MealView) => (v.window.busy ? v.eaters.filter((e) => e.likes.length && !e.plate.some((d) => e.likes.some((l) => says(l, d)))).map((e) => e.name) : []);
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
    return { ...v, foodRepeats: of.get(v)!.filter((f) => near.includes(f)), foodsOverWeek: week.filter((x) => x.days > FOOD_WEEK_DAYS) };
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

/** The plan's meals as the score reads them, in date and planning order. */
export function mealViews(i: ViewInput): MealView[] {
  const units = unitsOf(i);
  markLeftovers(units, i.profile);
  const seen = seenOf(i.w, i.past, units);
  const windows = new Map<Unit, MealView["window"]>();
  for (const date of uniq(units.map((u) => u.main.date))) {
    const day = units.filter((u) => u.main.date === date);
    const ws = dayWindows(day.map((u) => ({ base: windowBase(i.kitchen, date, u.slot), prep: mealMinutes(u.dishes.map((x) => x.view), i.profile.cook_times),
      earlyBox: mealCategory(u.slot, i.kitchen.slots) === "tiffin" && earlyBox(i.kitchen.weekly, weekdayOf(date), u.eaters) })));
    day.forEach((u, n) => windows.set(u, ws[n]));
  }
  const regulars = regularsOf(i, units, seen), capped = cappedFoods(weekSlots(i.w).flatMap((s) => s.templates ?? []));
  return markFoods(i.w, markGoalsNear(markRelaxed(units.map((u): MealView => {
    const since = sinceOf(seen, u);
    return { date: u.main.date, weekday: weekdayOf(u.main.date), slot: u.slot.name, meal: mealCategory(u.slot, i.kitchen.slots), eaters: u.eaters.map((e) => eaterOf(i, u, e, capped)),
      dishes: u.dishes.map((x) => x.view), window: windows.get(u)!, sinceSame: since.same, sinceKind: since.kind, frequency: frequencyOf(i.w, seen, u), cuisines: i.cuisines, today: i.today, regulars: regulars.get(u) };
  }))), i.past, capped);
}
