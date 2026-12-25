// The week as the pages, the reminders and the messages read it: each planned meal of a week by date, its dishes in order, each
// with what it needs bought, its video and how it went last time (dishBook.ts), and its plates as plain lines. The plan is
// written only by the cycle (core/cycle.ts) and the Week page's own edits (POST /api/slot-days, here).
import type { Hono } from "hono";
import { SKIPS, type Skip, type SlotDayStatus } from "./db/constants";
import { addDays, weekDates, weekdayOf } from "./dates";
import { dishKey, type LastTime } from "./dishText";
import { bookOf, lastTime, videoOf, type DishVideo } from "./dishBook";
import { isObject, refuse, writeRoutes, type Db } from "./family";
import { capital, chatName } from "./core/names";
import type { HouseholdStore } from "./core/householdStore";
import type { PlanStore, StoredMeal } from "./core/planStore";
import { dishesFor, namedTree, notesFor, offNote, ownerName } from "./core/render";
import { knownDays, tracked, type Numbers, type NumbersBook, type NutritionTarget } from "./core/nutrition";
import { inSlotOrder, offAt, slotsOnDate } from "./core/slots";
import { ingredientsOf } from "./core/catalog";
import { keptOffPlate, ownNeedAt } from "./core/check";
import type { RoutineMeal, SlotOff, TreeNode } from "./core/types";
import { setPlanned } from "./core/mealDays";

export type IngredientView = { id: string; item: string; amount: number | null; unit: string | null };
/** A planned dish. `video`: the dish's own (the library's, by its name); `last_time`: how it went the last time it was eaten
 *  before this slot-day, when the family said; `portion_note`: the dish's note for someone ("millet rice for Papa"); `new`: a
 *  new suggestion. `for_people`: who the dish is only for (null: the slot-day's people); `recipe_id` and `video_url` are always
 *  null (kept for the pages and the messages, which read the old shape). */
export type DishView = { id: string; name: string; for_people: string[] | null; portion_note: string | null; recipe_id: string | null;
  video_url: string | null; video: DishVideo | null; last_time: LastTime | null; ingredients: IngredientView[]; new: boolean;
  /** The people at the slot-day a hard rule keeps this dish from (none: everyone eats it). */ not_for?: string[];
  /** What it needs the night before (soak_overnight, ferment_overnight, set_curd, marinate); none: nothing. */ prep?: string[] };
/** A slot-day as the pages and messages read it: `ordered_in` is true when it is not planned (`skip`), with why as its `note`. */
export type MealView = { id: string; date: string; slot: string; ordered_in: boolean; skip: Skip | null; note: string | null; people: string[];
  status: SlotDayStatus; dishes: DishView[];
  /** Its people's variations, who is off it, its packed plates: the lines the chat says too (mealNotes.ts). */ notes?: string[] };
/** A week as the pages and the agent read it. `status` is null while the week has no slot-days, else "final" (a plan is a
 *  suggestion, never a draft); `planned_at` is when its meals were last planned or updated, null with none. */
export type WeekView = { week_start: string; status: "draft" | "final" | null; planned_at: string | null;
  /** slots: the family's slots that happen that date (live run 6: no "Snack box · Nothing planned" on a weekend); none before
   *  any slot is saved. */
  days: { date: string; meals: MealView[]; slots?: string[]; nutrition?: DayNutrition[] }[] };
/** A tracked person's day on the Week page: each meal's numbers and the day's, `partial` when a dish had no numbers, their targets. Absent when nobody is tracked. */
export type DayNutrition = { who: string; name: string; numbers: Numbers; meals: Record<string, Numbers>; partial: boolean; targets: NutritionTarget[] };

/** A page's skip as the plan keeps it (the page sends only "skipped"; the others are a page open from before). */
const HOW: Record<Skip, SlotOff["how"]> = { eaten_out: "eat_out", ordered_in: "order_in", leftovers: "leftovers", skipped: "skip" };
/** A meal not planned, as the pages read it: one state, and why as its note. */
const offView = (how: SlotOff["how"], reason: string | null | undefined): { ordered_in: true; skip: Skip; note: string | null } => {
  const note = offNote(how, reason);
  return { ordered_in: true, skip: "skipped", note: note ? capital(note) : null };
};

function mealViews(db: Db, meals: StoredMeal[], tree: readonly TreeNode[]): MealView[] {
  const book = bookOf(db, meals.flatMap((m) => m.dishes));
  return meals.map((m) => {
    // Whom a dish is for, the same view the plan's message reads (render.ts).
    const forOf = new Map(dishesFor(m, tree).map((d) => [d.dish, d.for]));
    return {
      id: m.id, date: m.date, slot: m.meal, ...(m.status === "cook" ? { ordered_in: false, skip: null, note: null } : offView(m.status, m.note)),
      people: [...new Set(m.plates.map((p) => capital(chatName(tree, p.who))))], status: "planned" as SlotDayStatus, notes: notesFor(m, tree),
      dishes: m.dishRows.map((x) => ({ id: x.id, name: x.name, for_people: forOf.get(x.name) ?? null, portion_note: null, recipe_id: null, video_url: null, new: x.new,
        video: videoOf(book.get(dishKey(x.name))), last_time: lastTime(book.get(dishKey(x.name)), m.date),
        ingredients: x.ingredients, prep: x.prep })),
    };
  });
}

/** The meals the family said not to plan on a day that is not planned yet (mealDays.ts): shown as such before any plan is made. */
function offViews(meals: readonly RoutineMeal[], date: string, have: readonly MealView[]): MealView[] {
  return meals.flatMap((s): MealView[] => {
    const off = s.planned === false || (s.except ?? []).includes(date) ? null : offAt(s, date);
    if (!off || have.some((m) => m.slot.trim().toLowerCase() === s.name.trim().toLowerCase())) return [];
    return [{ id: `off-${date}-${s.name}`, date, slot: s.name, ...offView(off.how, off.reason), people: [], status: "planned", dishes: [], notes: [] }];
  });
}

/** Reads the week: the plan store and the tree (for names). */
export type WeekDeps = { plans: PlanStore; households: HouseholdStore; /** The dish book's numbers: with them, a tracked house's days carry its people's nutrition. */ numbers?: NumbersBook;
  /** Sizes an edited meal's dishes for its tracked plates, queued behind the turn in flight (cycle.ts sizeMeal); never awaited. */
  sizeMeal?: (date: string, meal: string) => void;
  /** Plans one empty meal, queued the same way (cycle.ts fillMeal); never awaited. */ fillMeal?: (date: string, meal: string) => void };

export function weekView(db: Db, d: WeekDeps, weekStart: string): WeekView {
  const meals = d.plans.list(weekStart, addDays(weekStart, 6));
  const stored = d.households.load();
  const { tree, routine } = stored.household;
  const views = mealViews(db, meals, tree);
  // The week's last re-plan or update (owner, 17 Dec; live run 7 bug 12: the header kept the first plan's time).
  const planned = meals.map((m) => m.updated_at ?? m.created_at).sort().at(-1) ?? null;
  const numbers = d.numbers;
  const known = numbers && tracked(stored.household).length ? knownDays(stored.household, meals, (dish) => numbers.of(dish), namedTree(tree, ownerName(tree, stored.setup.chat))) : [];
  const nutritionOf = (date: string): DayNutrition[] => known.filter((x) => x.date === date).map((x) => ({ who: x.who, name: x.name, numbers: x.numbers, meals: x.meals, partial: x.partial, targets: x.targets }));
  const dayOf = (date: string) => { const have = views.filter((m) => m.date === date); return [...have, ...offViews(routine.meals, date, have)]; };
  // A day's meals in the family's slot order (Lunch before Dinner), not the order they were saved in.
  return { week_start: weekStart, status: meals.length ? "final" : null, planned_at: planned,
    days: weekDates(weekStart).map((date) => ({ date, meals: inSlotOrder(routine.meals, dayOf(date), (m) => m.slot),
      ...(routine.meals.length ? { slots: slotsOnDate(routine.meals, date) } : {}), ...(numbers && tracked(stored.household).length ? { nutrition: nutritionOf(date) } : {}) })) };
}

// ── What was sent, checked ──

/** A real calendar date as "YYYY-MM-DD". */
export const dateOf = (v: unknown, what: string): string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDays(v, 0) === v ? v : refuse(`${what} must be a date as YYYY-MM-DD`);
export const flag = (v: unknown, what: string): boolean => (typeof v === "boolean" ? v : refuse(`${what} must be true or false`));

export function mountMealRoutes(hono: Hono<any>, db: Db, d: WeekDeps) {
  /** The meal editor's open sessions, by "<date>|<meal>": the session's id and the people whose plates lost a dish in it. */
  const editSessions = new Map<string, { edit: string; lost: ReadonlySet<string>; refilled: ReadonlyMap<string, readonly string[]> }>();
  // The Week page's read: one week, by its Monday.
  hono.get("/api/weeks/:week_start", (c) => {
    const weekStart = c.req.param("week_start");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || addDays(weekStart, 0) !== weekStart) return c.json({ ok: false, reason: "week_start must be a date as YYYY-MM-DD" }, 400);
    if (weekdayOf(weekStart) !== "Mon") return c.json({ ok: false, reason: `week_start must be a Monday: ${weekStart} is a ${weekdayOf(weekStart)}` }, 400);
    return c.json(weekView(db, d, weekStart));
  });

  // The Week page's own edit of one meal: the dishes the family typed (with what they need bought), or not
  // planned, with why. Kept as the family's: the planner never plans over it.
  writeRoutes(hono)("/api/slot-days", (b, by) => {
    const date = dateOf(b.date, "date");
    const meal = typeof b.slot === "string" && b.slot.trim() ? b.slot.trim() : refuse("slot is required: the meal's name");
    const skip = b.skip === undefined ? undefined : b.skip === null ? null : (SKIPS as readonly unknown[]).includes(b.skip) ? (b.skip as Skip) : refuse(`skip must be one of: ${SKIPS.join(", ")}, or null`);
    const dishes = b.dishes === undefined ? undefined : Array.isArray(b.dishes) ? b.dishes.filter(isObject).map((x) => ({
      dish: typeof x.dish === "string" && x.dish.trim() ? x.dish.trim() : refuse("each dish needs its name"),
      note: typeof x.note === "string" ? x.note : null,
      ...(Array.isArray(x.ingredients) ? { ingredients: x.ingredients.filter(isObject).map((i) => ({ item: String(i.item ?? "").trim(), amount: typeof i.amount === "number" ? i.amount : null,
        unit: typeof i.unit === "string" ? i.unit : null })).filter((i) => i.item) } : {}) })) : refuse("dishes must be a list of { dish, note?, ingredients? }");
    if (skip === undefined && dishes === undefined) refuse("send dishes or skip");
    const note = b.reason === undefined || b.reason === null ? null : typeof b.reason === "string" ? b.reason : refuse("reason must be text");
    // Not planned, or planned again: the same mark the Butler's skip_meals sets, with no model call. A dish put on such a meal takes
    // the mark off first.
    const off = d.households.load().household.routine.meals.some((s) => s.name.trim().toLowerCase() === meal.toLowerCase() && offAt(s, date));
    const back = skip === undefined && !off ? [] : setPlanned(d, { meals: [meal], from: date, how: skip ? HOW[skip] : null, reason: note }, date, by).no_dishes;
    // Planned again with no dishes to bring back, on a day that has its plan: planned now, never left blank (owner, 24 Dec).
    const fill = !dishes && skip === null && !!d.fillMeal && back.length > 0;
    if (fill) for (const m of back) d.fillMeal!(m.date, m.meal);
    if (!dishes) return { body: { ok: true, ...(fill ? { planning: true } : {}) } };
    // A dish goes onto no plate the person's own rules keep it off (re-review 6 R6-1: the plan's own check); a household's rule
    // does not hold here, the family's edit is the meal-wide decision (re-review 7 R7-1). A dish only added goes on every plate
    // but a plate of someone's own words for this meal (owner, 19 Dec: cook once).
    const h = d.households.load().household;
    // One edit session of the meal editor (`edit`: the id the page gives it when the meal opens for edit): a dish taken off and one
    // added in it is a swap, though each tap is saved on its own (live run 14): the plates that lost a dish are kept for the
    // session's next add.
    const edit = typeof b.edit === "string" && b.edit.trim() ? b.edit.trim().slice(0, 80) : null, at = `${date}|${meal.toLowerCase()}`;
    const session = edit ? editSessions.get(at) : undefined;
    const same = !!session && session.edit === edit;
    const swapTo = same ? session!.lost : new Set<string>();
    const done = d.plans.saveEdit({ date, meal, ...(dishes ? { dishes } : {}), ...(skip !== undefined ? { skip } : {}) }, by, (who) => keptOffPlate(h, who, date, meal, ingredientsOf, { own: true }),
      (who) => ownNeedAt(h, who, date, meal), swapTo, same ? session!.refilled : new Map());
    if (edit && dishes) {
      const lost = new Set([...(same ? session!.lost : []), ...(done?.lost ?? [])]);
      // The refills still standing: an add that took a refill's place ends it (fix round 5).
      const refilled = new Map([...(same ? session!.refilled : new Map<string, readonly string[]>()), ...(done?.refilled ?? new Map())]);
      editSessions.delete(at);
      if (lost.size) editSessions.set(at, { edit, lost, refilled });
      while (editSessions.size > 50) editSessions.delete(editSessions.keys().next().value!);
    }
    // Its dishes sized for every tracked plate they land on (fix round 10): queued, the edit answers at once.
    if (dishes) d.sizeMeal?.(date, meal);
    return { body: { ok: true } };
  });
}
