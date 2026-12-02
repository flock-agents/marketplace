// How the family wants the plan to feel, from what they say in setup or later (design 07 "Each household's own score"): how
// much variety a meal has, their special days, how much cooking is fine, a dish made extra for the next meal, how long a dish
// takes to cook, and what makes a meal a complete plate. The update's profile read gives it as one field (plan_style); code
// checks every value and turns it into checked profile steps (profileStore.ts logs each). Nothing said: the defaults. Pure.
import { WEEKDAYS, type Weekday } from "../dates";
import { matchDish } from "../kinds";
import type { Slot } from "../slotStore";
import { COOK_MINUTES_MAX, COOK_MINUTES_MIN, PLACES, PLATE_PARTS, type Place, type PlateShape, type ProfileChange } from "./profile";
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
  plates: { type: "array", items: { type: "object", required: ["meal", "needs", "quote"], properties: { meal: { type: "string", enum: [...MEALS] }, who: STR, dish: STR,
    needs: { type: "array", items: STR }, quote: STR } } },
  flexible: { type: "array", items: { type: "object", required: ["who", "quote"], properties: { who: STR, quote: STR } } },
} };
export const PLAN_STYLE_READ = `- plan_style: how they want the plan to feel, only when these lines say it: variety (a meal they like varied, place high: "dinner is usually something different"; or kept to their favourites, place low: "breakfast is the same every day"), special_days (weekdays with something nice: "Fridays something nice"), effort (the whole week's: simple, "nothing elaborate"; elaborate, "we love cooking, elaborate is fine"; tied to days, "simple on weekdays", it is the exceptions' rushed on those days, and elaborate days are special_days), leftovers (a dish made extra for the next meal: "extra dal at dinner for tomorrow's lunch": the dish and the meal it is made at), cook_time (how long a dish takes to cook: minutes when a number is said, "pasta is 15 minutes"; else speed quick or long, "rajma takes long"), plates (what makes a meal a complete plate for them, beside a main dish and their rice or bread: needs, each "${PLATE_PARTS.join('", "')}" or a dish category they name; "dinner is incomplete without dal": meal dinner, needs ["dal"]; with dish when it is about one dish, "pasta is enough on its own": dish "pasta", needs []; "we have salad with pasta": dish "pasta", needs ["side"]; with who when it is one person's, by their name: "at night grandma has her soft rice with the dal": who that person, meal dinner, needs ["main", "roti"]). flexible: each person who says they adjust or eat anything so the others come first ("we're fine with anything, plan for the kids": who those people).`;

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

/** A need as said: a part of the plate, else the catalog kind its word names; neither: null. */
const needOf = (w: string): string | null => PLATE_PARTS.find((p) => same(p, w)) ?? matchDish(w)?.kind ?? null;
/** A complete plate as said: its meal, its person (one of the household's, by name), its dish's catalog kind, its needs; a
 *  word the catalog does not know, or a person not of the household, leaves the plate out. */
function plateChanges(v: unknown, people: string[]): ProfileChange[] {
  return items(v).flatMap((x) => {
    const meal = oneOf<Meal>(MEALS, x.meal), said = str(x.who), dish = str(x.dish);
    const who = said ? people.find((p) => same(p, said)) ?? null : null, kind = dish ? matchDish(dish)?.kind ?? null : null;
    const words = Array.isArray(x.needs) ? x.needs.map(str).filter(Boolean) : [], needs = [...new Set(words.map(needOf))];
    if (!meal || (said && !who) || (dish && !kind) || needs.includes(null)) return [];
    const plate: PlateShape = { meal, who, kind, needs: needs as string[] };
    return [{ change: "plate" as const, meal, plate, quote: quote(x) }];
  });
}

/** The read's plan_style as the profile changes it means, checked; anything not in shape is left out. `people`: the
 *  household's names (a plate of one person's is theirs only by name). */
export function readPlanStyle(v: unknown, slots: Slot[], people: string[]): ProfileChange[] {
  if (!isObj(v)) return [];
  return [...varietyChanges(v.variety), ...dayChanges(v.special_days), ...effortChanges(v.effort), ...leftoverChanges(v.leftovers, slots), ...cookTimeChanges(v.cook_time),
    ...plateChanges(v.plates, people), ...flexChanges(v.flexible, people)];
}
/** The people who say they adjust or eat anything ("we're fine with anything, plan for the others"), by their saved names: the
 *  others come first (round 13, inferred from their words, never asked). */
function flexChanges(v: unknown, people: string[]): ProfileChange[] {
  return items(v).flatMap((x) => { const who = people.find((p) => p.toLowerCase() === String(x.who ?? "").trim().toLowerCase()); return who ? [{ change: "adjusting" as const, who, quote: quote(x) }] : []; });
}
