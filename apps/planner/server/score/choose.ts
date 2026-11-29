// The meal score in generation (design 07): for a slot-day, the few templates the week's variety puts first are each scored as
// the meal they would make, with the day's other meals so far for the day's Ease checked together; the best valid one is
// kept (any valid one, when none of the first is). The variety's own first stays unless another valid one beats it clearly, or it
// fails a gate. Pure.
import { bareDish, catalogKind, prepOf, isItemsPart, isKindPart, isLinkedPart, type MealTemplate, type TemplatePart } from "../kinds";
import { weekdayOf } from "../dates";
import type { TemplateChoice } from "../fillWeek";
import type { PlanDay } from "../planDays";
import type { Week } from "../planChecks";
import type { Slot } from "../slotStore";
import type { ScoreContext } from "./context";
import { scoreMeal } from "./mealScore";
import type { DishView, MealScore, MealView } from "./types";
import { dishView, foodOf, roleOfKind } from "./views";
import { dayWindows, earlyBox, mealCategory, mealMinutes, windowBase } from "./window";

/** How many of the variety's first templates are scored. */
export const CANDIDATES = 3;
/** How much better (overall, out of 10) another valid template must be to take the variety's first's place. */
export const MARGIN = 1;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const plain = (name: string) => ({ name, new: false, not_for: [], for_people: [] });

/** The dish a template's part would bring, before it is filled: its named dish, else the kind's one dish, else the kind. */
function partDish(w: Week, s: Slot, p: TemplatePart): DishView {
  if (isItemsPart(p)) return dishView(w, s.name, plain(p.items[0] ?? "dish"));
  if (isLinkedPart(p)) return { ...dishView(w, s.name, plain(p.kind ?? p.from)), kind: p.kind ?? null, role: p.kind ? roleOfKind(p.kind) : "complete", made: true };
  const name = isKindPart(p) ? p.dish ?? bareDish(p.kind, p.sub) ?? p.kind : "dish";
  const v = dishView(w, s.name, plain(name));
  const kind = catalogKind(p.kind)?.name ?? p.kind;
  return { ...v, kind, role: roleOfKind(kind), prep: v.prep ?? prepOf({ name, kind, sub: p.sub ?? null }) };
}
export const templateDishes = (w: Week, s: Slot, t: MealTemplate): DishView[] => t.parts.map((p) => partDish(w, s, p));

export type ChooserInput = { w: Week; days: PlanDay[]; ctx: ScoreContext; today: string | null };

/** The meal a template would make at a slot-day, with the day's other meals so far in its window. */
export function prospect(o: ChooserInput, c: TemplateChoice, t: MealTemplate): MealView {
  const slots = o.ctx.kitchen.slots, day = weekdayOf(c.date);
  const peopleAt = (s: Slot) => o.days.find((x) => x.date === c.date && same(x.slot, s.name))?.people ?? [];
  const dishes = templateDishes(o.w, c.slot, t);
  const meals = [...c.day.map((x) => ({ slot: x.slot, dishes: templateDishes(o.w, x.slot, x.template) })), { slot: c.slot, dishes }];
  const ws = dayWindows(meals.map((x) => ({ base: windowBase(o.ctx.kitchen, c.date, x.slot), prep: mealMinutes(x.dishes, o.ctx.profile.cook_times),
    earlyBox: mealCategory(x.slot, slots) === "tiffin" && earlyBox(o.ctx.kitchen.weekly, day, peopleAt(x.slot)) })));
  const eaters = peopleAt(c.slot).map((name) => ({ name, plate: dishes, breaks: [], shoulds: [], relaxedBefore: false, ...foodOf(o.ctx, name) }));
  return { date: c.date, weekday: day, slot: c.slot.name, meal: mealCategory(c.slot, slots), eaters, dishes, window: ws[ws.length - 1],
    sinceSame: null, sinceKind: null, frequency: [], cuisines: o.ctx.cuisines, today: o.today };
}

/** The template kept among scored ones (the variety's order): the first while it is valid and none beats it by MARGIN, else
 *  the best valid; none valid: the least bad (fewest gates failed, then the easiest). */
export function pickBest(xs: { i: number; s: MealScore }[]): number {
  const valid = xs.filter((x) => x.s.valid);
  if (!valid.length) {
    const failed = (x: { s: MealScore }) => x.s.gates.filter((g) => !g.ok).length;
    return [...xs].sort((a, b) => failed(a) - failed(b) || b.s.scores.ease - a.s.scores.ease)[0].i;
  }
  const best = valid.reduce((a, b) => (b.s.overall > a.s.overall ? b : a));
  return xs[0].s.valid && best.s.overall - xs[0].s.overall < MARGIN ? xs[0].i : best.i;
}

/** fillWeek's chooseTemplate: the variety's first few templates scored, the best kept; when none of them is valid, the rest are
 *  scored too, so a meal that fails a gate is planned only when no template of the meal makes it work. */
export function templateChooser(o: ChooserInput): (c: TemplateChoice) => number {
  return (c) => {
    if (c.candidates.length < 2) return c.candidates[0];
    const scored = (is: number[]) => is.map((i) => ({ i, s: scoreMeal(prospect(o, c, c.slot.templates![i]), o.ctx.profile) }));
    const tops = scored(c.candidates.slice(0, CANDIDATES));
    return pickBest(tops.some((x) => x.s.valid) ? tops : [...tops, ...scored(c.candidates.slice(CANDIDATES))]);
  };
}
