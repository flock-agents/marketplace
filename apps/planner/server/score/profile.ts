// Each household's own score (design 07): which factors count for each score and how much, the score weights, the Ease
// cut-off, the variety place of each meal, special days, planned leftovers, cooking times and what a complete plate is. The
// planner's agent changes it from what the family says; code checks every profile (known factors only, bounds, sums) and
// moves it in small steps. Pure: no database.
import { WEEKDAYS, type Weekday } from "../dates";
import { catalogKind } from "../kinds";
import { FACTORS, type FactorId } from "./factors";
import { MEALS, PARTS, SCORES, type Meal, type PartName, type ScoreName } from "./types";

export const PLACES = ["low", "medium", "high"] as const;
export type Place = (typeof PLACES)[number];
export type Leftover = { dish: string; slot: string };
/** A cooking time the family said ("pasta is 15 minutes"): a dish or kind word and its minutes, over the estimate. */
export type CookTime = { dish: string; minutes: number };
/** What a complete plate needs beside a catalog kind (Dal, Roti): a main dish, rice or bread, a side. */
export const PLATE_PARTS = ["main", "staple", "side"] as const;
/** A complete plate at a meal as the family said it (design 07 "A complete plate is learned"): for the house, or for one person
 *  (`who`) whose plate differs; `kind`: only a plate with a dish of this catalog kind ("pasta is enough on its own": Pasta,
 *  needs nothing more); `needs`: each a PLATE_PARTS or a catalog kind's name ("dinner is incomplete without dal": Dal). */
export type PlateShape = { meal: Meal; who: string | null; kind: string | null; needs: string[] };
/** One situation's own Ease settings, learned from the family's answer or feedback (round 16): a meal on some weekdays, made by
 *  a cook (null: the family) and on a day of an exception kind (null: a usual day). `ease_cutoff`: the Ease bar there;
 *  `ease_weight`: points of Ease weight moved there. `asked`: the question asked about it, once (never asked again). */
export type Situation = { slot: string; days: Weekday[]; cook: string | null; kind: string | null; ease_cutoff?: number | null; ease_weight?: number | null;
  asked?: { ease: number; minutes: number; at: string } | null; quote?: string | null };
export const SITUATIONS_MAX = 40;
export type ScoreProfile = {
  /** Percent of the overall score, each WEIGHT_MIN to WEIGHT_MAX, summing to 100. */ weights: Record<PartName, number>;
  /** For each score, the factors that count and their weights (1 to FACTOR_MAX); a factor not listed does not count. */
  factors: Record<ScoreName, Partial<Record<FactorId, number>>>;
  /** Below this Ease (CUTOFF_MIN to CUTOFF_MAX) a meal is not accepted. */ ease_cutoff: number;
  variety_place: Record<Meal, Place>;
  special_days: Weekday[];
  /** Learned "make extra": that dish at that meal is made extra, and the next meal counts it as made. */ leftovers: Leftover[];
  cook_times: CookTime[];
  /** Learned complete plates; a meal and person with none: a main and their staple, or a dish that is a meal by itself. */ plates: PlateShape[];
  /** A person's lowest score a meal may have before it is repaired (round 13); none: PERSON_MIN. The family saying a meal is
   *  fine for them lowers it a step. */ person_min?: number;
  /** The people who adjust (owner, round 13: "we adjust, plan for the others first"): their score counts half in the meal's
   *  People and their bar is FLEX_MIN. */ flexible?: string[];
  /** Ease learned for one situation only (round 16): its bar and weight there, and the question asked about it. */ situations?: Situation[];
};
export const FLEX_MIN = 5;
export const PERSON_MIN = 7, PERSON_MIN_LOW = 4, PERSON_MIN_STEP = 0.5;

export const WEIGHT_MIN = 10, WEIGHT_MAX = 50, WEIGHT_STEP = 5;
export const CUTOFF_MIN = 2, CUTOFF_MAX = 7, CUTOFF_STEP = 0.5;
export const FACTOR_MAX = 5;
export const LEFTOVERS_MAX = 10;
export const COOK_TIMES_MAX = 30, COOK_MINUTES_MIN = 5, COOK_MINUTES_MAX = 240;
export const PLATES_MAX = 30;

export const DEFAULT_PROFILE: ScoreProfile = {
  weights: { household: 20, people: 35, variety: 15, ease: 30 },
  factors: {
    household: { cuisine_match: 1, frequency_fit: 2, shared_dishes: 1, regulars: 1 },
    person: { likes: 2, dislikes: 2, shoulds: 2, goals: 1, liked_back: 1, plate_full: 1 },
    variety: { meal_repeat: 2, category_repeat: 1, ingredient_repeat: 1, special_day: 1, dish_repeat: 2 },
    ease: { dishes_to_make: 2, new_dishes: 1, shared_dishes: 1, staple_swap: 1, prep_fit: 2, overnight_prep: 1 },
  },
  ease_cutoff: 4,
  variety_place: { breakfast: "low", lunch: "medium", dinner: "high", tiffin: "low", snack: "low" },
  special_days: [],
  leftovers: [],
  cook_times: [],
  plates: [],
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const inBounds = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;

function weightErrors(v: unknown): string[] {
  if (!isObj(v)) return ["weights: missing"];
  const errs = PARTS.filter((k) => !inBounds(v[k], WEIGHT_MIN, WEIGHT_MAX)).map((k) => `weights.${k}: ${WEIGHT_MIN} to ${WEIGHT_MAX}`);
  if (Object.keys(v).some((k) => !(PARTS as readonly string[]).includes(k))) errs.push("weights: only household, people, variety, ease");
  if (!errs.length && sum(PARTS.map((k) => v[k] as number)) !== 100) errs.push("weights: must sum to 100");
  return errs;
}
function factorErrors(v: unknown): string[] {
  if (!isObj(v)) return ["factors: missing"];
  const errs: string[] = [];
  for (const s of SCORES) {
    const fs = v[s];
    if (!isObj(fs)) { errs.push(`factors.${s}: missing`); continue; }
    for (const [id, w] of Object.entries(fs)) {
      const f = FACTORS[id as FactorId];
      if (!f) errs.push(`factors.${s}.${id}: no such factor`);
      else if (!f.scores.includes(s)) errs.push(`factors.${s}.${id}: not a ${s} factor`);
      else if (!inBounds(w, 1, FACTOR_MAX) || !Number.isInteger(w)) errs.push(`factors.${s}.${id}: 1 to ${FACTOR_MAX}`);
    }
    if (!Object.keys(fs).length) errs.push(`factors.${s}: at least one factor`);
  }
  return errs;
}
/** Is it a catalog kind, by its own name. */
const isKind = (v: unknown): v is string => typeof v === "string" && catalogKind(v)?.name === v;
const isNeed = (v: unknown) => (PLATE_PARTS as readonly unknown[]).includes(v) || isKind(v);
const plateKey = (x: Pick<PlateShape, "meal" | "who" | "kind">) => `${x.meal}|${(x.who ?? "").toLowerCase()}|${x.kind ?? ""}`;
function plateErrors(v: unknown): string[] {
  const shape = `plates: at most ${PLATES_MAX} { meal, who (a name or null), kind (a catalog kind or null), needs (${PLATE_PARTS.join(", ")} or catalog kinds, each once; some when no kind) }, one per meal, who and kind`;
  if (!Array.isArray(v) || v.length > PLATES_MAX) return [shape];
  return v.some((x) => !plateOk(x)) || new Set(v.map((x) => plateKey(x as PlateShape))).size !== v.length ? [shape] : [];
}
/** One plate in shape: a meal, a name or none, a catalog kind or none, each need once (some, when it is the meal's own). */
function plateOk(x: unknown): boolean {
  if (!isObj(x) || !(MEALS as readonly unknown[]).includes(x.meal) || !(x.who === null || (typeof x.who === "string" && !!x.who.trim()))) return false;
  if (!(x.kind === null || isKind(x.kind)) || !Array.isArray(x.needs) || !x.needs.every(isNeed)) return false;
  return new Set(x.needs).size === x.needs.length && (x.kind !== null || x.needs.length > 0);
}
function restErrors(p: Record<string, unknown>): string[] {
  const errs: string[] = [];
  if (!inBounds(p.ease_cutoff, CUTOFF_MIN, CUTOFF_MAX)) errs.push(`ease_cutoff: ${CUTOFF_MIN} to ${CUTOFF_MAX}`);
  if (p.person_min !== undefined && !inBounds(p.person_min, PERSON_MIN_LOW, 10)) errs.push(`person_min: ${PERSON_MIN_LOW} to 10`);
  const place = p.variety_place;
  if (!isObj(place) || MEALS.some((m) => !(PLACES as readonly string[]).includes(place[m] as string))) errs.push(`variety_place: ${PLACES.join(" | ")} for each of ${MEALS.join(", ")}`);
  if (!Array.isArray(p.special_days) || p.special_days.some((d) => !(WEEKDAYS as readonly string[]).includes(d as string))) errs.push("special_days: weekdays");
  if (!Array.isArray(p.leftovers) || p.leftovers.length > LEFTOVERS_MAX || p.leftovers.some((l) => !isObj(l) || typeof l.dish !== "string" || typeof l.slot !== "string"))
    errs.push(`leftovers: at most ${LEFTOVERS_MAX} { dish, slot }`);
  if (p.situations !== undefined && (!Array.isArray(p.situations) || p.situations.length > SITUATIONS_MAX || p.situations.some((x) => !isObj(x) || typeof x.slot !== "string"
    || !Array.isArray(x.days) || x.days.some((d) => !(WEEKDAYS as readonly string[]).includes(d as string))
    || (x.ease_cutoff != null && !inBounds(x.ease_cutoff, CUTOFF_MIN - 2, CUTOFF_MAX)) || (x.ease_weight != null && !inBounds(x.ease_weight, -WEIGHT_MAX, WEIGHT_MAX)))))
    errs.push(`situations: at most ${SITUATIONS_MAX} { slot, days, cook, kind, ease_cutoff?, ease_weight?, asked? }`);
  if (!Array.isArray(p.cook_times) || p.cook_times.length > COOK_TIMES_MAX
    || p.cook_times.some((t) => !isObj(t) || typeof t.dish !== "string" || !t.dish.trim() || !inBounds(t.minutes, COOK_MINUTES_MIN, COOK_MINUTES_MAX)))
    errs.push(`cook_times: at most ${COOK_TIMES_MAX} { dish, minutes ${COOK_MINUTES_MIN} to ${COOK_MINUTES_MAX} }`);
  return errs;
}

/** What is wrong with a profile (empty: it is good): only known factors in the scores they belong to, every bound, the sums. */
export function profileErrors(p: unknown): string[] {
  if (!isObj(p)) return ["profile: not an object"];
  return [...weightErrors(p.weights), ...factorErrors(p.factors), ...restErrors(p), ...plateErrors(p.plates)];
}

/** What the family's words can change, each in one small step; `variety_place` sets a meal's place, `cook_time` a dish's
 *  cooking time and `plate` a complete plate as the family said them. */
export const PROFILE_CHANGES = ["too_much_work", "happy_to_cook_more", "too_repetitive", "person_unhappy", "make_extra", "special_day", "not_special", "variety_place",
  "cook_time", "plate", "person_fine", "adjusting", "reset"] as const;
export type ProfileChangeKind = (typeof PROFILE_CHANGES)[number];
/** One change as read from the family's words; `meal`: the meal it is about, when said; `place`: the variety place it sets;
 *  `minutes`: the dish's cooking time; `plate`: the complete plate it sets. */
export type ProfileChange = { change: ProfileChangeKind; who?: string | null; meal?: Meal | null; slot?: string | null; dish?: string | null; day?: Weekday | null; place?: Place | null;
  minutes?: number | null; plate?: PlateShape | null; quote?: string | null };
/** A step taken: the profile after it and what moved, in words (empty: nothing could move, at a bound or nothing given). */
export type Step = { profile: ScoreProfile; moved: string[] };

const clone = (p: ScoreProfile): ScoreProfile => JSON.parse(JSON.stringify(p));

/** Move one step of weight to `to` (up) or away from it (down), the other side the score with the most room. */
function moveWeight(w: Record<PartName, number>, to: PartName, up: boolean): string | null {
  const others = PARTS.filter((k) => k !== to);
  if (up) {
    const donor = others.filter((k) => w[k] - WEIGHT_STEP >= WEIGHT_MIN).sort((a, b) => w[b] - w[a])[0];
    if (!donor || w[to] + WEIGHT_STEP > WEIGHT_MAX) return null;
    w[to] += WEIGHT_STEP; w[donor] -= WEIGHT_STEP;
    return `${to} ${w[to] - WEIGHT_STEP}% → ${w[to]}% (from ${donor})`;
  }
  const taker = others.filter((k) => w[k] + WEIGHT_STEP <= WEIGHT_MAX).sort((a, b) => w[a] - w[b])[0];
  if (!taker || w[to] - WEIGHT_STEP < WEIGHT_MIN) return null;
  w[to] -= WEIGHT_STEP; w[taker] += WEIGHT_STEP;
  return `${to} ${w[to] + WEIGHT_STEP}% → ${w[to]}% (to ${taker})`;
}
function moveCutoff(p: ScoreProfile, up: boolean): string | null {
  const next = p.ease_cutoff + (up ? CUTOFF_STEP : -CUTOFF_STEP);
  if (next < CUTOFF_MIN || next > CUTOFF_MAX) return null;
  const was = p.ease_cutoff;
  p.ease_cutoff = next;
  return `ease cut-off ${was} → ${next}`;
}
function placeUp(p: ScoreProfile, meal: Meal | null | undefined): string | null {
  if (!meal) return null;
  const i = PLACES.indexOf(p.variety_place[meal]);
  if (i >= PLACES.length - 1) return null;
  p.variety_place[meal] = PLACES[i + 1];
  return `${meal} variety ${PLACES[i]} → ${PLACES[i + 1]}`;
}
function setPlace(p: ScoreProfile, meal: Meal | null | undefined, place: Place | null | undefined): string | null {
  if (!meal || !place || p.variety_place[meal] === place) return null;
  const was = p.variety_place[meal];
  p.variety_place[meal] = place;
  return `${meal} variety ${was} → ${place}`;
}
function addLeftover(p: ScoreProfile, dish: string | null | undefined, slot: string | null | undefined): string | null {
  if (!dish?.trim() || !slot?.trim()) return null;
  const l = { dish: dish.trim(), slot: slot.trim() };
  if (p.leftovers.some((x) => x.dish.toLowerCase() === l.dish.toLowerCase() && x.slot.toLowerCase() === l.slot.toLowerCase())) return null;
  p.leftovers = [...p.leftovers, l].slice(-LEFTOVERS_MAX);
  return `make extra: ${l.dish} at ${l.slot}`;
}
/** A dish's cooking time as said, in place of one said before for it (the newest of COOK_TIMES_MAX kept). */
function setCookTime(p: ScoreProfile, dish: string | null | undefined, minutes: number | null | undefined): string | null {
  if (!dish?.trim() || !inBounds(minutes, COOK_MINUTES_MIN, COOK_MINUTES_MAX)) return null;
  const t = { dish: dish.trim(), minutes: Math.round(minutes) };
  if (p.cook_times.some((x) => x.dish.toLowerCase() === t.dish.toLowerCase() && x.minutes === t.minutes)) return null;
  p.cook_times = [...p.cook_times.filter((x) => x.dish.toLowerCase() !== t.dish.toLowerCase()), t].slice(-COOK_TIMES_MAX);
  return `cook time: ${t.dish} ${t.minutes} min`;
}
/** A complete plate as said, in place of one said before for the same meal, person and kind (the newest PLATES_MAX kept). */
function setPlate(p: ScoreProfile, x: PlateShape | null | undefined): string | null {
  if (!x || plateErrors([x]).length) return null;
  const had = p.plates.find((y) => plateKey(y) === plateKey(x));
  if (had && had.needs.join("|") === x.needs.join("|")) return null;
  p.plates = [...p.plates.filter((y) => y !== had), x].slice(-PLATES_MAX);
  return `plate: ${x.who ? `${x.who}'s ` : ""}${x.meal}${x.kind ? ` with ${x.kind}` : ""} needs ${x.needs.join(", ") || "nothing more"}`;
}
function setDay(p: ScoreProfile, day: Weekday | null | undefined, on: boolean): string | null {
  if (!day || p.special_days.includes(day) === on) return null;
  p.special_days = on ? [...p.special_days, day] : p.special_days.filter((d) => d !== day);
  return `${day} ${on ? "is" : "is no longer"} a special day`;
}

const STEPS: Record<ProfileChangeKind, (p: ScoreProfile, c: ProfileChange) => (string | null)[]> = {
  too_much_work: (p) => [moveWeight(p.weights, "ease", true), moveCutoff(p, true)],
  happy_to_cook_more: (p) => [moveWeight(p.weights, "ease", false), moveCutoff(p, false)],
  too_repetitive: (p, c) => [moveWeight(p.weights, "variety", true), placeUp(p, c.meal)],
  person_unhappy: (p) => [moveWeight(p.weights, "people", true)],
  make_extra: (p, c) => [addLeftover(p, c.dish, c.slot)],
  special_day: (p, c) => [setDay(p, c.day, true)],
  not_special: (p, c) => [setDay(p, c.day, false)],
  variety_place: (p, c) => [setPlace(p, c.meal, c.place)],
  cook_time: (p, c) => [setCookTime(p, c.dish, c.minutes)],
  plate: (p, c) => [setPlate(p, c.plate)],
  adjusting: (p, c) => { if (!c.who || (p.flexible ?? []).some((x) => x.toLowerCase() === c.who!.toLowerCase())) return [null];
    p.flexible = [...(p.flexible ?? []), c.who]; return [`${c.who} adjusts: the others come first`]; },
  person_fine: (p) => { const was = p.person_min ?? PERSON_MIN, next = Math.max(PERSON_MIN_LOW, was - PERSON_MIN_STEP);
    if (next === was) return [null]; p.person_min = next; return [`a meal is fine for someone from ${next}`]; },
  reset: () => ["back to the defaults"],
};

/** One small step for one change, always within bounds (a change at a bound moves nothing). A reset keeps the plates: what
 *  a complete plate is, the family said, not a tuning. */
export function stepProfile(p: ScoreProfile, c: ProfileChange): Step {
  if (c.change === "reset") return { profile: { ...clone(DEFAULT_PROFILE), plates: clone(p).plates }, moved: STEPS.reset(p, c) as string[] };
  const next = clone(p);
  const moved = STEPS[c.change](next, c).filter((x): x is string => !!x);
  return { profile: moved.length ? next : p, moved };
}
