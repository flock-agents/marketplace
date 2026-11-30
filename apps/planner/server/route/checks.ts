// The save point's checks of a meal as saved (route/savePoint.ts): each person's plate, a double plate, a hard rule broken.
import { dishKey } from "../dishText";
import type { Db } from "../family";
import { catalogDishId, catalogKind } from "../kinds";
import type { PlanDay } from "../planDays";
import { placeOfDish, ruleBreaks, slotFacts, type Week } from "../planChecks";
import { listLibrary, listRules, listSlots, slotHistory, type SlotDay } from "../slotStore";
import { typesOf } from "../dishType";

/** Who eats what at a meal: each person's plate (the dishes for everyone they are not off, and their own). */
export const plateOf = (d: SlotDay, who: string) => d.dishes.filter((x) => (x.for_people.length ? x.for_people.includes(who) : d.people.includes(who) && !x.not_for.includes(who)));

/** The week the plan's checks read, for these meals: the family's dishes, rules and each meal's facts. */
export function weekFor(db: Db, days: SlotDay[]): Week {
  const library = listLibrary(db), slots = listSlots(db, { all: true });
  const planDays: PlanDay[] = days.map((d) => ({ date: d.date!, slot: d.slot, people: d.people, guests: d.guests, occasion: d.occasion, new_dishes_allowed: d.new_dishes_allowed,
    skip: d.skip, edited: d.edited, fixed: true, why: [], fasting: [], dishes: d.dishes.map((x) => x.dish), note: d.note }));
  const w: Week = { days: planDays, slots: new Map(), rules: listRules(db), library, facts: new Map(), done: new Set(), newDishes: new Map() };
  const first = days.map((d) => d.date!).sort()[0];
  for (const s of slots) if (days.some((d) => d.slot.toLowerCase() === s.name.toLowerCase())) w.slots.set(s.name.toLowerCase(), slotFacts(s, library, first ? slotHistory(db, s.name, first) : []));
  return w;
}

/** The kind of a dish at a meal (the family's, else the catalog's). */
export const kindOfDish = (w: Week, slot: string, dish: string): string | null => placeOfDish(w, slot, dish).kind ?? null;

/** One dish twice: the same catalog dish ("Oats porridge" and "Oats"), or two staples of one kind ("Steamed rice" and
 *  "Rice", two breads). Someone's own dish beside the family's of its kind (ragi dosa beside dosa, curd rice beside rice) is
 *  theirs to have: no double. */
export function sameDishTwice(w: Week, slot: string, a: string, b: string): boolean {
  const ka = kindOfDish(w, slot, a), kb = kindOfDish(w, slot, b);
  if (catalogDishId(a, { kind: ka }) === catalogDishId(b, { kind: kb })) return true;
  return !!ka && ka === kb && !!catalogKind(ka)?.staple;
}
/** The people with one dish twice on their plate at a meal (the family's and their own, or two of one staple). */
export function doublePlatesIn(w: Week, days: SlotDay[]): string[] {
  return days.filter((d) => d.dishes.length && !d.skip).flatMap((d) => d.people.flatMap((p) => {
    const plate = plateOf(d, p).map((x) => x.dish);
    const twice = plate.flatMap((a, i) => plate.slice(i + 1).filter((b) => sameDishTwice(w, d.slot, a, b)).map((b) => `${a} and ${b}`));
    return twice.length ? [`${d.date} ${d.slot}: ${p} has one dish twice (${twice.join("; ")})`] : [];
  }));
}
export const doublePlatesOf = (db: Db, days: SlotDay[]): string[] => (days.length ? doublePlatesIn(weekFor(db, days), days) : []);

/** A dish on someone's plate that breaks their hard food rule (an allergy, an avoid, a fast, a diet), in words. */
export function hardBreaksOf(db: Db, days: SlotDay[]): string[] {
  const live = days.filter((d) => d.dishes.length && !d.skip);
  if (!live.length || !listRules(db).some((r) => r.hard)) return [];
  const w = weekFor(db, live);
  return live.flatMap((d) => {
    const pd = w.days.find((x) => x.date === d.date && x.slot === d.slot)!;
    return d.people.flatMap((p) => plateOf(d, p).flatMap((x) => ruleBreaks(w, { ...pd, people: [p] }, x.dish).map((why) => `${d.date} ${d.slot}: ${why}`)));
  });
}

/** Who each dish of a meal set by hand is not for: those of its people a hard rule keeps off it (they are off it, never served
 *  it; the plan then gives them their own). By dish key. */
export function offByRules(db: Db, d: Pick<SlotDay, "date" | "slot" | "people" | "guests" | "occasion">, dishes: string[]): Map<string, string[]> {
  const day = { ...d, id: "", new_dishes_allowed: null, skip: null, status: "planned", edited: true, note: null, created_at: "",
    dishes: dishes.map((dish, position) => ({ id: "", position, dish, new: false, feedback_asked: false, note: null, not_for: [], for_people: [], ingredients: [] })) } as SlotDay;
  if (!listRules(db).some((r) => r.hard) || !d.people.length) return new Map();
  const w = weekFor(db, [day]), pd = w.days[0];
  return new Map(dishes.map((dish) => [dishKey(dish), d.people.filter((p) => ruleBreaks(w, { ...pd, people: [p] }, dish).length > 0)] as const).filter(([, ps]) => ps.length));
}

/** A dish type planned as a dish ("Sabzi", a food the model judged a kind of dish there: "Aloo" on a lunch's sabzi), in words:
 *  never saved, whatever path planned it (exp.3: a fallback plate had a vegetable's name alone as its sabzi). A meal the family
 *  set by hand is theirs as they named it (their "Papad"), never planned. */
export function typesAsDishesOf(db: Db, days: SlotDay[]): string[] {
  const live = days.filter((d) => d.dishes.length && !d.skip && !d.edited);
  if (!live.length) return [];
  const types = typesOf(listSlots(db, { all: true }), listLibrary(db));
  return live.flatMap((d) => d.dishes.filter((x) => types.isType(x.dish)).map((x) => `${d.date} ${d.slot}: ${x.dish} is a kind of dish, not a dish`));
}
