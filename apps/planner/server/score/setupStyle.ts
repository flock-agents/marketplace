// How the family wants the plan to feel, from what they say in setup or later (design 07 "Each household's own score"): how
// much variety a meal has, their special days, how much cooking is fine, a dish made extra for the next meal, and how long a
// dish takes to cook. The update's profile read gives it as one field (plan_style); code checks every value and turns it into
// checked profile steps (profileStore.ts logs each). Nothing said: the defaults. Pure.
import { WEEKDAYS, type Weekday } from "../dates";
import type { Slot } from "../slotStore";
import { COOK_MINUTES_MAX, COOK_MINUTES_MIN, PLACES, type Place, type ProfileChange } from "./profile";
import { MEALS, type Meal } from "./types";
import { mealCategory } from "./window";

const EFFORTS = ["simple", "elaborate"] as const;
const SPEEDS = ["quick", "long"] as const;
/** A dish's cooking time said as quick or long, in minutes; a time said is kept within the profile's bounds. */
const SPEED_MINUTES: Record<(typeof SPEEDS)[number], number> = { quick: 15, long: 60 };

const STR = { type: "string" };
export const PLAN_STYLE_SCHEMA = { type: "object", properties: {
  variety: { type: "array", items: { type: "object", required: ["meal", "place", "quote"], properties: { meal: { type: "string", enum: [...MEALS] },
    place: { type: "string", enum: [...PLACES] }, quote: STR } } },
  special_days: { type: "array", items: { type: "object", required: ["day", "quote"], properties: { day: { type: "string", enum: [...WEEKDAYS] }, quote: STR } } },
  effort: { type: "object", required: ["level", "quote"], properties: { level: { type: "string", enum: [...EFFORTS] }, quote: STR } },
  leftovers: { type: "array", items: { type: "object", required: ["dish", "slot", "quote"], properties: { dish: STR, slot: STR, quote: STR } } },
  cook_time: { type: "array", items: { type: "object", required: ["dish", "quote"], properties: { dish: STR, minutes: { type: "number" }, speed: { type: "string", enum: [...SPEEDS] },
    quote: STR } } },
} };
export const PLAN_STYLE_READ = `- plan_style: how they want the plan to feel, only when these lines say it: variety (a meal they like varied, place high: "dinner is usually something different"; or kept to their favourites, place low: "breakfast is the same every day"), special_days (weekdays with something nice: "Fridays something nice"), effort (simple: "we keep it simple on weekdays", "nothing elaborate"; elaborate: "we love cooking, elaborate is fine"), leftovers (a dish made extra for the next meal: "extra dal at dinner for tomorrow's lunch": the dish and the meal it is made at), cook_time (how long a dish takes to cook: minutes when a number is said, "pasta is 15 minutes"; else speed quick or long, "rajma takes long").`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const items = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const oneOf = <T extends string>(xs: readonly T[], v: unknown): T | null => xs.find((x) => x === v) ?? null;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const quote = (x: Record<string, unknown>) => str(x.quote) || null;

function varietyChanges(v: unknown): ProfileChange[] {
  return items(v).flatMap((x) => {
    const meal = oneOf<Meal>(MEALS, x.meal), place = oneOf<Place>(PLACES, x.place);
    return meal && place ? [{ change: "variety_place" as const, meal, place, quote: quote(x) }] : [];
  });
}
const dayChanges = (v: unknown): ProfileChange[] =>
  items(v).flatMap((x) => { const day = oneOf<Weekday>(WEEKDAYS, x.day); return day ? [{ change: "special_day" as const, day, quote: quote(x) }] : []; });
function effortChanges(v: unknown): ProfileChange[] {
  if (!isObj(v)) return [];
  const level = oneOf(EFFORTS, v.level);
  return level ? [{ change: level === "simple" ? "too_much_work" : "happy_to_cook_more", quote: quote(v) }] : [];
}
/** A dish made extra at one of the household's meals; a meal it does not have: nothing. */
function leftoverChanges(v: unknown, slots: Slot[]): ProfileChange[] {
  return items(v).flatMap((x) => {
    const slot = slots.find((s) => same(s.name, str(x.slot))), dish = str(x.dish);
    return slot && dish ? [{ change: "make_extra" as const, dish, slot: slot.name, meal: mealCategory(slot, slots), quote: quote(x) }] : [];
  });
}
/** A dish's cooking time: minutes said, kept within the bounds; else quick or long. */
function cookTimeChanges(v: unknown): ProfileChange[] {
  return items(v).flatMap((x) => {
    const dish = str(x.dish), speed = oneOf(SPEEDS, x.speed);
    const said = typeof x.minutes === "number" && Number.isFinite(x.minutes) && x.minutes > 0 ? Math.round(x.minutes) : null;
    const minutes = said !== null ? Math.min(COOK_MINUTES_MAX, Math.max(COOK_MINUTES_MIN, said)) : speed ? SPEED_MINUTES[speed] : null;
    return dish && minutes !== null ? [{ change: "cook_time" as const, dish, minutes, quote: quote(x) }] : [];
  });
}

/** The read's plan_style as the profile changes it means, checked; anything not in shape is left out. */
export function readPlanStyle(v: unknown, slots: Slot[]): ProfileChange[] {
  if (!isObj(v)) return [];
  return [...varietyChanges(v.variety), ...dayChanges(v.special_days), ...effortChanges(v.effort), ...leftoverChanges(v.leftovers, slots), ...cookTimeChanges(v.cook_time)];
}
