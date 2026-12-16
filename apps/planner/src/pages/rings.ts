// The Week page's nutrition rings (owner, 16 Dec; mockup "Meal Planner — Week page, rings"): one ring set per tracked person for
// the picked day, calories outside and protein inside, Apple-Watch style. One full turn is the aim; past it the ring laps over
// itself. Red only when a day is judged (every meal of it eaten at home, every dish counted) and off its aim: calories over a
// max, protein short of an "at least". No React and no library import here, so the maths and the words are tested on their own.
import type { Numbers, NutritionTarget, PlateNumbers } from "../../server/core/nutrition";

/** A person of the house as GET /api/plan/nutrition names them: tracked or not, and a tracked person's targets. */
export type NutritionPerson = { who: string; name: string; tracked: boolean; targets: NutritionTarget[] };
/** GET /api/plan/nutrition's answer, as far as the page reads it: each tracked person's plate at each home meal, and the people. */
export type NutritionAnswer = { plates: PlateNumbers[]; people?: NutritionPerson[] };

/** The two rings, outer first. */
export type RingNutrient = "kcal" | "protein_g";
/** A person's aim for one nutrient: the lowest it may be, the highest, or both (a range). */
export type Aim = { min: number | null; max: number | null };

/** The base ring stops just short of a full circle (an SVG arc cannot close on itself); a lap at most this far round. */
export const FULL_SWEEP = 359.6;
export const LAP_MAX = 350;

/** The aim for a nutrient from a person's targets: the first min and the first max said for it, above 0; none: null. */
export function aimOf(targets: readonly NutritionTarget[], nutrient: RingNutrient): Aim | null {
  const mine = targets.filter((t) => t.nutrient === nutrient);
  const min = mine.find((t) => t.min != null && t.min > 0)?.min ?? null, max = mine.find((t) => t.max != null && t.max > 0)?.max ?? null;
  return min == null && max == null ? null : { min, max };
}

/** "2,158": a whole number with thousands marked. */
export const whole = (n: number): string => new Intl.NumberFormat("en-IN").format(Math.round(n));
const unitOf = (n: RingNutrient) => (n === "kcal" ? "" : " g");

/** One ring, worked out: how far round it goes (`sweep`, degrees), how far its lap goes past the aim (`lap`), and its words.
 *  `judged` false (a meal of the day away from home, or a dish with no numbers): no red, no green, no status. No aim: an
 *  empty track, the value alone, no colour. */
export type Ring = {
  nutrient: RingNutrient; value: number; aim: Aim | null;
  sweep: number; lap: number;
  over: boolean; short: boolean; state: "good" | "bad" | "calm";
  /** The lap is drawn red: calories (or any max) over, on a judged day. */ lapRed: boolean;
  /** The track still missing is drawn red: short of an "at least" aim on a judged day. */ missingRed: boolean;
  valueText: string; aimText: string | null; status: string;
};

export function ringOf(nutrient: RingNutrient, value: number, targets: readonly NutritionTarget[], judged: boolean): Ring {
  const v = Math.round(value), aim = aimOf(targets, nutrient), u = unitOf(nutrient);
  const full = aim ? (aim.max ?? aim.min!) : null;
  const f = full && full > 0 ? v / full : 0;
  const sweep = Math.min(Math.min(f, 1) * 360, FULL_SWEEP);
  const lap = f > 1 ? Math.min((f - 1) * 360, LAP_MAX) : 0;
  const over = !!aim && aim.max != null && v > aim.max;
  const short = !!aim && aim.min != null && v < aim.min;
  const state = !judged || !aim ? "calm" : over || short ? "bad" : "good";
  const aimText = !aim ? null : aim.min != null && aim.max != null ? `${whole(aim.min)}–${whole(aim.max)}${u}`
    : aim.min != null ? `≥${whole(aim.min)}${u}` : `${whole(aim.max!)}${u}`;
  const status = state === "calm" ? "" : over ? `${whole(v - aim!.max!)}${u} over` : short ? `${whole(aim!.min! - v)}${u} short`
    : aim!.max != null ? `${whole(aim!.max - v)}${u} left` : "Met";
  return { nutrient, value: v, aim, sweep, lap, over, short, state, lapRed: state === "bad" && over, missingRed: state === "bad" && short,
    valueText: nutrient === "kcal" ? whole(v) : String(v), aimText, status };
}

/** The aim as the details table says it: "max 2,000", "min 60 g", "1,800–2,000", or a dash with none. */
export function aimCell(aim: Aim | null, nutrient: RingNutrient): string {
  const u = unitOf(nutrient);
  if (!aim) return "—";
  if (aim.min != null && aim.max != null) return `${whole(aim.min)}–${whole(aim.max)}${u}`;
  return aim.min != null ? `min ${whole(aim.min)}${u}` : `max ${whole(aim.max!)}${u}`;
}

// ── Geometry: a 160 × 160 box, the rings round its centre, 0° at the top going clockwise ──

/** A point `deg` round a circle of radius `r` about (c, c), as "x y". */
export function pointAt(r: number, deg: number, c = 80): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [Number((c + r * Math.sin(t)).toFixed(2)), Number((c - r * Math.cos(t)).toFixed(2))];
}
/** The arc from `from`° to `to`° clockwise, as an SVG path; nothing when it has no length. Never a whole circle (it would not draw). */
export function arcPath(r: number, from: number, to: number, c = 80): string {
  if (to - from <= 0) return "";
  const end = Math.min(to, from + FULL_SWEEP);
  const [x0, y0] = pointAt(r, from, c), [x1, y1] = pointAt(r, end, c);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${end - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}
/** The paths of one ring of radius `r`: its sweep, its lap (with where the lap's shadow sits, a little past its end), and the
 *  missing part of its track (only when that part is red). */
export function ringPaths(ring: Pick<Ring, "sweep" | "lap" | "missingRed">, r: number) {
  return {
    base: ring.sweep > 0.5 ? arcPath(r, 0, ring.sweep) : "",
    lap: ring.lap > 0 ? arcPath(r, 0, Math.max(ring.lap, 0.5)) : "",
    shadow: ring.lap > 0 ? pointAt(r, ring.lap + 5) : null,
    missing: ring.missingRed ? arcPath(r, ring.sweep + 1, 359.5) : "",
  };
}

// ── A tracked person's day ──

/** A meal of the day as the page has it: its slot, whether it is cooked at home, and why not. */
export type DayMeal = { slot: string; ordered_in: boolean; skip: string | null; dishes: readonly unknown[] };
/** One meal's row for a person: their plate's numbers, or why there are none ("Eaten out", "Away", …). */
export type MealCell = { slot: string; numbers: Numbers | null; note: string | null };
/** A tracked person's picked day: the total, each meal, whether only home meals are counted, both rings. */
export type PersonDay = { person: NutritionPerson; total: Numbers; meals: MealCell[];
  /** Nothing of theirs is planned that day (no plate, and no meal away from home): no rings' verdict, only "Nothing planned". */ empty: boolean;
  /** Plates, but not one dish of them counted yet (no portion or numbers): no 0 rings and no aim, only "Numbers not ready yet". */ notReady: boolean;
  homeOnly: boolean; partial: boolean; kcal: Ring; protein: Ring };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const SKIP_WORDS: Record<string, string> = { eaten_out: "Eaten out", ordered_in: "Ordered in", leftovers: "Leftovers", skipped: "Skipped" };
/** A meal not counted for that reason means the day's numbers are not the whole day. A skipped meal is nothing eaten. */
const NOT_ALL_COUNTED = new Set(["Eaten out", "Ordered in", "Leftovers", "Away"]);
const zero = (): Numbers => ({ kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });

/** A tracked person's day from the plates: each of the day's slots with their plate's numbers, else why not (the meal not
 *  cooked at home, they are away from it, or nothing planned). "Home meals only" when any meal they would eat is not counted;
 *  `partial` when a dish on a plate has no numbers. A person away from a meal eats away from home, so that is "home meals only"
 *  too (owner: meals away from home are not tracked). A day with nothing of theirs planned is `empty`; one with a meal not planned
 *  yet is still judged. Any of these: the rings are not judged (no red, no green, no status). */
/** A week's meal as the page has it, with who is at it (the people with a plate). */
export type WeekMeal = DayMeal & { people?: readonly string[] };
/** The slots a person eats at, for their rows: a slot planned somewhere in the week counts for them only when they are at one of
 *  its meals (a plate, or named among its people); a slot planned nowhere that week is kept (nothing to tell). So "Snack box" is
 *  not a row, nor "Away", for someone who has no snack. */
export function slotsEaten(person: NutritionPerson, slots: readonly string[], week: readonly WeekMeal[], plates: readonly PlateNumbers[]): string[] {
  return slots.filter((slot) => {
    const planned = week.filter((m) => same(m.slot, slot) && (m.ordered_in || m.dishes.length > 0));
    if (!planned.length) return true;
    return plates.some((p) => p.who === person.who && same(p.meal, slot)) || planned.some((m) => (m.people ?? []).some((n) => same(n, person.name)));
  });
}

export function personDay(person: NutritionPerson, date: string, slots: readonly string[], meals: readonly DayMeal[], plates: readonly PlateNumbers[]): PersonDay {
  const mine = plates.filter((p) => p.who === person.who && p.date === date);
  const total = zero();
  for (const p of mine) for (const k of Object.keys(total) as (keyof Numbers)[]) total[k] += p.numbers[k];
  const cells: MealCell[] = slots.map((slot) => {
    const plate = mine.find((p) => same(p.meal, slot));
    // A plate none of whose dishes is counted yet (no portion or numbers) is not a 0.
    if (plate) return plate.unknown.length && Object.values(plate.numbers).every((v) => v === 0)
      ? { slot, numbers: null, note: "Not counted yet" } : { slot, numbers: plate.numbers, note: null };
    const m = meals.find((x) => same(x.slot, slot));
    if (!m || (!m.ordered_in && !m.dishes.length)) return { slot, numbers: null, note: "Not planned" };
    if (m.ordered_in) return { slot, numbers: null, note: SKIP_WORDS[m.skip ?? "ordered_in"] ?? "Not at home" };
    return { slot, numbers: null, note: "Away" };
  });
  // A plate in a slot the house does not list (an extra meal) still counts, as its own row.
  for (const p of mine) if (!slots.some((s) => same(s, p.meal))) cells.push({ slot: p.meal, numbers: p.numbers, note: null });
  const homeOnly = cells.some((c) => c.note !== null && NOT_ALL_COUNTED.has(c.note));
  const partial = mine.some((p) => p.unknown.length > 0);
  const empty = !mine.length && !homeOnly;
  const notReady = mine.length > 0 && partial && Object.values(total).every((v) => v === 0);
  const judged = !homeOnly && !partial && !empty;
  return { person, total, meals: cells, empty, notReady, homeOnly, partial,
    kcal: ringOf("kcal", total.kcal, person.targets, judged), protein: ringOf("protein_g", total.protein_g, person.targets, judged) };
}

/** What the ring button says to a screen reader: each ring's state in words, and that a tap shows the split. */
export function ringsLabel(d: PersonDay): string {
  const words = (r: Ring, what: string) => !r.aim ? `${what} ${r.valueText}${unitOf(r.nutrient)}, no aim`
    : r.state === "calm" ? `${what} ${r.valueText} of ${r.aimText}` : r.over ? `${what} over aim` : r.short ? `${what} short of aim` : `${what} within aim`;
  if (d.empty) return `${d.person.name}: nothing planned this day.`;
  if (d.notReady) return `${d.person.name}: numbers not ready yet.`;
  const lead = d.homeOnly ? "home meals only, " : d.partial ? "some dishes not counted, " : "";
  return `${d.person.name}: ${lead}${words(d.kcal, "calories")}, ${words(d.protein, "protein")}. Tap for the meal split.`;
}

/** "Arjun", "Arjun and Meera", "Arjun, Meera and Kabir". */
export function namesText(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
/** The line under the rings for the people not tracked: "Kabir and Anya aren't tracked, so no numbers for them."; none: null. */
export function untrackedText(names: readonly string[]): string | null {
  if (!names.length) return null;
  return `${namesText(names)} ${names.length === 1 ? "isn't" : "aren't"} tracked, so no numbers for them.`;
}

/** The day the page opens on in a week: today when it is in the week, else its first day. */
export const dayToOpen = (weekStart: string, dates: readonly string[], today: string): string => (dates.includes(today) ? today : dates[0] ?? weekStart);
