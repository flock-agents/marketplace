// The Week page's person tabs (owner, 16 Dec; mockup "Week page — person tabs"): one tab per person of the house, each the
// picked day for them: one ring set (calories outside, protein inside) split into meal arcs, then their plates. A person with a
// stated aim gets a pale track the arcs fill toward, red when off it (calories over a max, protein short of an "at least") on a
// day that is judged, green when met; no aim: the arcs close the circle, the day's total split by meal, never red or green.
// No React and no library import here, so the maths and the words are tested on their own.
import type { Numbers, NutritionTarget, PlateNumbers } from "../../server/core/nutrition";
import type { OwnDish, PlateDish } from "../../server/core/plateDishes";

/** A person of the house as GET /api/plan/nutrition names them: tracked (with the family's switch on, everyone), the targets
 *  they stated, and the life stage their portions are sized for (null: none known). */
export type NutritionPerson = { who: string; name: string; tracked: boolean; targets: NutritionTarget[]; stage?: string | null };
/** A plate as the route gives it: its numbers, and dish by dish with the person's portions and their own dishes. */
export type PlateView = PlateNumbers & { dishes?: PlateDish[]; own?: OwnDish[]; packed?: boolean };
/** GET /api/plan/nutrition's answer, as far as the page reads it. */
export type NutritionAnswer = { plates: PlateView[]; people?: NutritionPerson[] };

/** The two rings, outer first. */
export type RingNutrient = "kcal" | "protein_g";
/** A person's aim for one nutrient: the lowest it may be, the highest, or both (a range). */
export type Aim = { min: number | null; max: number | null };

/** The aim for a nutrient from a person's targets: the first min and the first max said for it, above 0; none: null. */
export function aimOf(targets: readonly NutritionTarget[], nutrient: RingNutrient): Aim | null {
  const mine = targets.filter((t) => t.nutrient === nutrient);
  const min = mine.find((t) => t.min != null && t.min > 0)?.min ?? null, max = mine.find((t) => t.max != null && t.max > 0)?.max ?? null;
  return min == null && max == null ? null : { min, max };
}

/** "2,158": a whole number with thousands marked. */
export const whole = (n: number): string => new Intl.NumberFormat("en-IN").format(Math.round(n));
const unitOf = (n: RingNutrient) => (n === "kcal" ? "kcal" : "g");

/** The meal arcs step down in tone from the day's first meal, so a meal's dot beside its numbers matches its arc (no legend). */
export const MEAL_TONES = [1, 0.8, 0.62, 0.46, 0.34];
export const toneOf = (i: number): number => MEAL_TONES[Math.min(i, MEAL_TONES.length - 1)]!;
/** The words under a ring with no aim, and under one with an aim on a day that is not judged. */
export const NO_AIM = "No aim · split by meal";
export const NOT_JUDGED = "Not judged: not every meal counted";

/** One arc of a ring, in degrees clockwise from the top, and the tone of its meal. */
export type Arc = { from: number; to: number; tone: number };
/** One ring, worked out: the meal arcs; with an aim its pale track, the part still missing (red, short of an "at least") and the
 *  part past a max (red); its words. `judged` false (not every meal counted): no red, no green, no verdict. */
export type Ring = {
  nutrient: RingNutrient; value: number; aim: Aim | null; track: boolean;
  arcs: Arc[]; missing: [number, number] | null; past: [number, number] | null;
  over: boolean; short: boolean; state: "good" | "bad" | "calm";
  /** "2,158"; "67". */ valueText: string;
  /** "kcal"; "g of ≥80 g"; "kcal of max 2,000". */ unitText: string;
  /** The verdict ("13 g short", "158 over", "625 left", "Aim met"), else why there is none. */ sub: string;
};

/** A ring from the day's value at each meal (in the meals' order; 0 for a meal with none). */
export function ringOf(nutrient: RingNutrient, perMeal: readonly number[], targets: readonly NutritionTarget[], judged: boolean): Ring {
  const total = Math.round(perMeal.reduce((s, v) => s + Math.max(0, v), 0));
  const aim = aimOf(targets, nutrient), u = nutrient === "kcal" ? "" : " g";
  const full = aim ? (aim.max ?? aim.min!) : null;
  const scale = full ? Math.max(full, total) : total || 1;
  const gap = nutrient === "kcal" ? 4 : 6;
  const arcs: Arc[] = [];
  let at = 0;
  perMeal.forEach((v, i) => {
    if (!(v > 0)) return;
    const span = (v / scale) * 360;
    if (span - gap > 0.2) arcs.push({ from: at + gap / 2, to: at + span - gap / 2, tone: toneOf(i) });
    at += span;
  });
  const over = !!aim && aim.max != null && total > aim.max;
  const short = !!aim && aim.min != null && total < aim.min;
  const state = !judged || !aim ? "calm" : over || short ? "bad" : "good";
  const aimText = !aim ? null : aim.min != null && aim.max != null ? `${whole(aim.min)}–${whole(aim.max)}${u}`
    : aim.min != null ? `≥${whole(aim.min)}${u}` : `max ${whole(aim.max!)}${u}`;
  const sub = !aim ? NO_AIM : !judged ? NOT_JUDGED : over ? `${whole(total - aim.max!)}${u} over` : short ? `${whole(aim.min! - total)}${u} short`
    : aim.max != null ? `${whole(aim.max - total)}${u} left` : "Aim met";
  return { nutrient, value: total, aim, track: !!aim, arcs,
    missing: state === "bad" && short && at + gap / 2 < 360 - gap / 2 ? [at + gap / 2, 360 - gap / 2] : null,
    past: state === "bad" && over ? [(aim!.max! / scale) * 360, 360 - gap / 2] : null,
    over, short, state, valueText: nutrient === "kcal" ? whole(total) : String(total), unitText: aimText ? `${unitOf(nutrient)} of ${aimText}` : unitOf(nutrient), sub };
}

// ── Geometry: a 160 × 160 box, the rings round its centre, 0° at the top going clockwise ──

/** A point `deg` round a circle of radius `r` about (c, c). */
export function pointAt(r: number, deg: number, c = 80): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [Number((c + r * Math.sin(t)).toFixed(2)), Number((c - r * Math.cos(t)).toFixed(2))];
}
/** The arc from `from`° to `to`° clockwise, as an SVG path; nothing when it has no length. Never a whole circle (it would not draw). */
export function arcPath(r: number, from: number, to: number, c = 80): string {
  if (to - from <= 0) return "";
  const end = Math.min(to, from + 359.6);
  const [x0, y0] = pointAt(r, from, c), [x1, y1] = pointAt(r, end, c);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${end - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

// ── A person's day ──

/** A meal of the day as the page has it: its slot, whether it is cooked at home, and why not. */
export type DayMeal = { slot: string; ordered_in: boolean; skip: string | null; dishes: readonly unknown[] };
/** One meal for a person: their plate's numbers and its dishes with their portions, or why there are none ("Eaten out", "Away",
 *  …); `box` when it is a packed box (drawn as a two-part tiffin). */
export type MealCell = { slot: string; numbers: Numbers | null; note: string | null; dishes: PlateDish[]; own: OwnDish[]; box: boolean };
/** A person's picked day: the total, each meal, whether only home meals are counted, both rings, and the tab's dot. */
export type PersonDay = { person: NutritionPerson; total: Numbers; meals: MealCell[];
  /** Nothing of theirs is planned that day (no plate, and no meal away from home): no rings, only "Nothing planned". */ empty: boolean;
  /** Plates, but not one dish of them counted yet (no portion or numbers): no 0 rings, only "Numbers not ready yet". */ notReady: boolean;
  homeOnly: boolean; partial: boolean; kcal: Ring; protein: Ring;
  /** The tab's dot: off a stated aim that day (red), meeting it (green), else none. */ dot: "off" | "ok" | null };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const SKIP_WORDS: Record<string, string> = { eaten_out: "Eaten out", ordered_in: "Ordered in", leftovers: "Leftovers", skipped: "Skipped" };
/** A meal not counted for that reason means the day's numbers are not the whole day. A skipped meal is nothing eaten. */
const NOT_ALL_COUNTED = new Set(["Eaten out", "Ordered in", "Leftovers", "Away"]);
const zero = (): Numbers => ({ kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
/** A meal drawn as a box: a packed plate, or a slot named as one ("Snack box", "Tiffin"). */
const isBox = (slot: string, packed: boolean) => packed || /\b(box|tiffin|dabba)\b/i.test(slot);

/** A week's meal as the page has it, with who is at it (the people with a plate). */
export type WeekMeal = DayMeal & { people?: readonly string[] };
/** The slots a person eats at, for their plates: a slot planned somewhere in the week counts for them only when they are at one
 *  of its meals (a plate, or named among its people); a slot planned nowhere that week is kept (nothing to tell). So "Snack box"
 *  is not a plate, nor "Away", for someone who has no snack. */
export function slotsEaten(person: NutritionPerson, slots: readonly string[], week: readonly WeekMeal[], plates: readonly PlateNumbers[]): string[] {
  return slots.filter((slot) => {
    const planned = week.filter((m) => same(m.slot, slot) && (m.ordered_in || m.dishes.length > 0));
    if (!planned.length) return true;
    return plates.some((p) => p.who === person.who && same(p.meal, slot)) || planned.some((m) => (m.people ?? []).some((n) => same(n, person.name)));
  });
}

/** The slots a person's tab shows on one day (live run 8: Anay's tab said "Snack box · Not planned" on a Saturday the box never
 *  happens): the slots the person eats at (slotsEaten), kept to those that happen that day (`daySlots`: the day's own slots, as
 *  the week list shows them; null when the day says none), and any slot the person has a plate in that day. */
export function personSlotsOn(person: NutritionPerson, date: string, slots: readonly string[], daySlots: readonly string[] | null, week: readonly WeekMeal[], plates: readonly PlateNumbers[]): string[] {
  const eaten = slotsEaten(person, slots, week, plates);
  if (!daySlots) return eaten;
  return eaten.filter((s) => daySlots.some((x) => same(x, s)) || plates.some((p) => p.who === person.who && p.date === date && same(p.meal, s)));
}

/** A person's day from the plates: each of the day's slots with their plate (numbers, dishes), else why not (the meal not cooked
 *  at home, they are away from it, or nothing planned). "Home meals only" when any meal they would eat is not counted; `partial`
 *  when a dish on a plate has no numbers. A person away from a meal eats away from home, so that is "home meals only" too (owner:
 *  meals away from home are not tracked). A day with nothing of theirs planned is `empty`; one with a meal not planned yet is
 *  still judged. Any of these: the rings are not judged (no red, no green, no verdict). */
export function personDay(person: NutritionPerson, date: string, slots: readonly string[], meals: readonly DayMeal[], plates: readonly PlateView[]): PersonDay {
  const mine = plates.filter((p) => p.who === person.who && p.date === date);
  const total = zero();
  for (const p of mine) for (const k of Object.keys(total) as (keyof Numbers)[]) total[k] += p.numbers[k];
  const cell = (slot: string, p: PlateView): MealCell => ({ slot, dishes: p.dishes ?? [], own: p.own ?? [], box: isBox(slot, !!p.packed),
    // A plate none of whose dishes is counted yet (no portion or numbers) is not a 0.
    ...(p.unknown.length && Object.values(p.numbers).every((v) => v === 0) ? { numbers: null, note: "Not counted yet" } : { numbers: p.numbers, note: null }) });
  const cells: MealCell[] = slots.map((slot) => {
    const plate = mine.find((p) => same(p.meal, slot));
    if (plate) return cell(slot, plate);
    const m = meals.find((x) => same(x.slot, slot));
    const why = !m || (!m.ordered_in && !m.dishes.length) ? "Not planned" : m.ordered_in ? SKIP_WORDS[m.skip ?? "ordered_in"] ?? "Not at home" : "Away";
    return { slot, numbers: null, note: why, dishes: [], own: [], box: isBox(slot, false) };
  });
  // A plate in a slot the house does not list (an extra meal) still counts, as its own plate.
  for (const p of mine) if (!slots.some((s) => same(s, p.meal))) cells.push(cell(p.meal, p));
  const homeOnly = cells.some((c) => c.note !== null && NOT_ALL_COUNTED.has(c.note));
  const partial = mine.some((p) => p.unknown.length > 0);
  const empty = !mine.length && !homeOnly;
  const notReady = mine.length > 0 && partial && Object.values(total).every((v) => v === 0);
  const judged = !homeOnly && !partial && !empty;
  const kcal = ringOf("kcal", cells.map((c) => c.numbers?.kcal ?? 0), person.targets, judged);
  const protein = ringOf("protein_g", cells.map((c) => c.numbers?.protein_g ?? 0), person.targets, judged);
  const dot = kcal.state === "bad" || protein.state === "bad" ? "off" : kcal.state === "good" || protein.state === "good" ? "ok" : null;
  return { person, total, meals: cells, empty, notReady, homeOnly, partial, kcal, protein, dot };
}

/** What the rings say to a screen reader: each ring's number and its verdict or why there is none. */
export function ringsLabel(d: PersonDay): string {
  if (d.empty) return `${d.person.name}: nothing planned this day.`;
  if (d.notReady) return `${d.person.name}: numbers not ready yet.`;
  const words = (r: Ring, what: string) => `${what} ${r.valueText} ${r.unitText}, ${r.sub}`;
  return `${d.person.name}: ${words(d.kcal, "calories")}; ${words(d.protein, "protein")}.`;
}

/** An infant (owner, 16 Dec): not planned, so their tab shows their plates but no numbers and no portions. */
export const notCounted = (p: NutritionPerson): boolean => p.stage === "infant";

/** The quiet line under the rings: "Woman portions assumed · tap a dish to change"; no stage known: "Portions assumed · …"; an
 *  infant: "Not counted (infant)". */
export function assumedText(stage: string | null | undefined): string {
  const s = stage?.trim();
  if (s === "infant") return "Not counted (infant)";
  return `${s ? `${s[0]!.toUpperCase()}${s.slice(1).toLowerCase()} portions` : "Portions"} assumed · tap a dish to change`;
}

/** The day the page opens on in a week: today when it is in the week, else its first day. */
export const dayToOpen = (weekStart: string, dates: readonly string[], today: string): string => (dates.includes(today) ? today : dates[0] ?? weekStart);
