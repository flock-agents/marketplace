// A person's day in the Week page's person tabs (owner, 18 Dec; mockup "Meal Planner — plates and nutrition (v2)"): the day's
// calories as one number, protein, carbs, fat and fibre as tiles, a bar only for a number the family stated (amber short of it,
// green met), then a card per meal with the dishes on that person's plate. No React and no library import here, so the maths and
// the words are tested on their own.
import { convert, measureWord, type Measure } from "../../server/core/measures";
import type { AddedDish, Nutrient, Numbers, NutritionTarget, PlateNumbers } from "../../server/core/nutrition";
import type { OwnDish, PlateDish } from "../../server/core/plateDishes";
import { countText } from "./portions";

/** A person of the house as GET /api/plan/nutrition names them: tracked (with the family's switch on, everyone), the targets
 *  they stated, and the life stage their portions are sized for (null: none known). */
export type NutritionPerson = { who: string; name: string; tracked: boolean; targets: NutritionTarget[]; stage?: string | null };
/** A plate as the route gives it: its numbers, and dish by dish with the person's portions and their own dishes. */
export type PlateView = PlateNumbers & { dishes?: PlateDish[]; own?: OwnDish[]; packed?: boolean };
/** GET /api/plan/nutrition's answer, as far as the page reads it. */
export type NutritionAnswer = { plates: PlateView[]; people?: NutritionPerson[] };

/** "2,158": a whole number with thousands marked. */
export const whole = (n: number): string => new Intl.NumberFormat("en-IN").format(Math.round(n));
/** Calories as the page says them: to the nearest ten ("1,820"), as the mockup does, so a quarter step does not jitter the number. */
export const kcalText = (n: number): string => whole(Math.round(n / 10) * 10);

// ── A person's day ──

/** A meal of the day as the page has it: its slot, whether it is cooked at home, and why not. */
export type DayMeal = { slot: string; ordered_in: boolean; skip: string | null; dishes: readonly unknown[] };
/** One meal for a person: their plate's numbers and its dishes with their portions, or why there are none ("Eaten out", "Away",
 *  …); `box` when it is a packed box (drawn as a two-part tiffin). */
export type MealCell = { slot: string; numbers: Numbers | null; note: string | null; dishes: PlateDish[]; own: OwnDish[]; box: boolean };
/** A stated number for one nutrient, worked out for the day: the bar's value and its end, and its verdict ("6 g short of her 80 g",
 *  "Aim met · 82 of 80 g"); `judged` false (not every meal counted): no verdict, only why. */
export type AimBar = { nutrient: Nutrient; label: string; value: number; limit: number; text: string;
  state: "short" | "met" | "over" | "within" | "calm"; verdict: string };
/** A person's picked day: the total, each meal, whether only home meals are counted, the bars for their stated numbers, and the
 *  tab's dot. */
export type PersonDay = { person: NutritionPerson; total: Numbers; meals: MealCell[];
  /** Nothing of theirs is planned that day (no plate, and no meal away from home): no numbers, only "Nothing planned". */ empty: boolean;
  /** Plates, but not one dish of them counted yet (no portion or numbers): no 0s, only "Numbers not ready yet". */ notReady: boolean;
  homeOnly: boolean; partial: boolean; bars: AimBar[];
  /** The tab's dot: off a stated number that day (amber), meeting every one (green), else none. */ dot: "off" | "ok" | null };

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

const NUTRIENT_WORD: Record<Nutrient, string> = { kcal: "Calories", protein_g: "Protein", carbs_g: "Carbs", fat_g: "Fat", fibre_g: "Fibre" };
const unitOf = (n: Nutrient) => (n === "kcal" ? " kcal" : " g");
const said = (n: Nutrient, v: number) => (n === "kcal" ? kcalText(v) : whole(v));
/** Her, his or their, by the life stage the page knows (a woman or a girl: her; a man or a boy: his). */
export function pronounOf(stage: string | null | undefined): "her" | "his" | "their" {
  const s = (stage ?? "").toLowerCase();
  return /\b(woman|girl)\b/.test(s) ? "her" : /\b(man|boy)\b/.test(s) ? "his" : "their";
}

/** The bars for the numbers the person stated (owner, 18 Dec: a bar only for a number the family said): one per nutrient, its
 *  "at least" (else its "at most") as the bar's end. Short of an at-least, or over an at-most: amber; met, or within: green. A day
 *  not judged (not every meal counted) draws the bar with no verdict. */
export function aimBars(person: NutritionPerson, total: Numbers, judged: boolean): AimBar[] {
  const her = pronounOf(person.stage);
  const out: AimBar[] = [];
  for (const nutrient of ["kcal", "protein_g", "carbs_g", "fat_g", "fibre_g"] as const) {
    const mine = person.targets.filter((t) => t.nutrient === nutrient);
    const min = mine.find((t) => t.min != null && t.min > 0)?.min ?? null, max = mine.find((t) => t.max != null && t.max > 0)?.max ?? null;
    if (min == null && max == null) continue;
    const value = Math.round(total[nutrient]), u = unitOf(nutrient);
    const limit = min ?? max!;
    const text = `${said(nutrient, value)} / ${said(nutrient, limit)}${u}`;
    let state: AimBar["state"], verdict: string;
    if (!judged) { state = "calm"; verdict = "Not judged: not every meal counted"; }
    else if (min != null && value < min) { state = "short"; verdict = `${said(nutrient, min - value)}${u} short of ${her} ${said(nutrient, min)}${u}`; }
    else if (max != null && value > max) { state = "over"; verdict = `${said(nutrient, value - max)}${u} over ${her} ${said(nutrient, max)}${u}`; }
    else if (min != null) { state = "met"; verdict = `Aim met · ${said(nutrient, value)} of ${said(nutrient, min)}${u}`; }
    else { state = "within"; verdict = `Within ${her} ${said(nutrient, max!)}${u} · ${said(nutrient, max! - value)}${u} left`; }
    out.push({ nutrient, label: NUTRIENT_WORD[nutrient], value, limit, text, state, verdict });
  }
  return out;
}

/** The header's pill: the numbers they stated ("Aim: 80 g protein"), else "No aim set". */
export function aimPill(targets: readonly NutritionTarget[]): string | null {
  const parts = targets.flatMap((t) => {
    const u = unitOf(t.nutrient), w = t.nutrient === "kcal" ? "" : ` ${NUTRIENT_WORD[t.nutrient].toLowerCase()}`;
    const n = (v: number) => `${said(t.nutrient, v)}${u}${w}`;
    return t.min != null && t.min > 0 && t.max != null && t.max > 0 ? [`${said(t.nutrient, t.min)}–${n(t.max)}`]
      : t.min != null && t.min > 0 ? [n(t.min)] : t.max != null && t.max > 0 ? [`at most ${n(t.max)}`] : [];
  });
  return parts.length ? `Aim: ${[...new Set(parts)].join(" · ")}` : null;
}

/** A person's day from the plates: each of the day's slots with their plate (numbers, dishes), else why not (the meal not cooked
 *  at home, they are away from it, or nothing planned). "Home meals only" when any meal they would eat is not counted; `partial`
 *  when a dish on a plate has no numbers. A person away from a meal eats away from home, so that is "home meals only" too (owner:
 *  meals away from home are not tracked). A day with nothing of theirs planned is `empty`; one with a meal not planned yet is
 *  still judged. Any of these: the bars carry no verdict. */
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
  const bars = empty || notReady ? [] : aimBars(person, total, judged);
  const dot = bars.some((b) => b.state === "short" || b.state === "over") ? "off" : bars.length && bars.every((b) => b.state === "met" || b.state === "within") ? "ok" : null;
  return { person, total, meals: cells, empty, notReady, homeOnly, partial, bars, dot };
}

/** What the numbers card says under the calories: "home meals only", "some dishes not counted", else how many meals it adds up. */
export function kcalSub(d: PersonDay): string {
  if (d.homeOnly) return "home meals only";
  if (d.partial) return "some dishes not counted";
  const n = d.meals.filter((m) => m.numbers).length;
  return `${n} ${n === 1 ? "meal" : "meals"}`;
}

/** An infant (owner, 16 Dec): not planned, so their tab shows their plates but no numbers and no portions. */
export const notCounted = (p: NutritionPerson): boolean => p.stage === "infant";

/** The quiet line under the numbers: "Woman portions assumed · − and + change her portion every time she has that dish."; no stage
 *  known: "Portions assumed · …"; an infant: "Not counted (infant)". */
export function assumedText(stage: string | null | undefined): string {
  const s = stage?.trim();
  if (s === "infant") return "Not counted (infant)";
  const her = pronounOf(s), she = her === "her" ? "she has" : her === "his" ? "he has" : "they have";
  return `${s ? `${s[0]!.toUpperCase()}${s.slice(1).toLowerCase()} portions` : "Portions"} assumed · − and + change ${her} portion every time ${she} that dish.`;
}

/** The day the page opens on in a week: today when it is in the week, else its first day. */
export const dayToOpen = (weekStart: string, dates: readonly string[], today: string): string => (dates.includes(today) ? today : dates[0] ?? weekStart);

// ── The words on a meal card ──

/** An amount as said: "1 katori", "¾ big bowl", "2 pieces", "1½ glasses", "2 tbsp". */
export const amountText = (count: number, unit: Measure | null): string =>
  `${countText(count, unit)}${unit ? ` ${unit === "piece" && count <= 1 ? "piece" : measureWord(count, unit)}` : ""}`;
/** A dish row's numbers: "240 kcal · 12 g protein". */
export const rowMeta = (n: Numbers): string => `${kcalText(n.kcal)} kcal · ${whole(n.protein_g)} g protein`;
/** The add button at the bottom of a meal card: "Add to Ekta’s dinner". A slot named for the person ("Evening snack for Ekta")
 *  drops its own "for Ekta" (live run 14: "Add to Ekta’s evening snack for ekta"). */
export const addLabel = (name: string, slot: string): string => {
  const meal = slot.trim().replace(new RegExp(`\\s+for\\s+${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "");
  return `Add to ${name}’s ${(meal || slot.trim()).toLowerCase()}`;
};
/** Under an added dish: "Added · this dinner", "Typed · this dinner" for one typed in (its numbers an estimate). Never who added it
 *  (live run 10: the page does not know who is looking, so "Added by Ekta" was wrong when Viru added it). */
export const addedText = (typed: boolean, slot: string): string => `${typed ? "Typed" : "Added"} · this ${slot.trim().toLowerCase()}`;
/** The quiet line under a dish just changed (owner, 18 Dec: a change holds every time they have it): "Ekta’s rice is now ¾ big bowl everywhere". */
export const everywhereText = (name: string, dish: string, count: number, unit: Measure | null): string =>
  `${name}’s ${dish.trim().toLowerCase()} is now ${amountText(count, unit)} everywhere`;
/** The toast after a change: "Rice: ¾ big bowl for Ekta from now on". */
export const changedToast = (name: string, dish: string, count: number, unit: Measure | null): string =>
  `${dish.trim()}: ${amountText(count, unit)} for ${name} from now on`;
/** The toasts for an added dish: "Sprouts salad added to Ekta’s dinner"; "Sprouts salad taken off Ekta’s dinner". */
export const addedToast = (dish: string, name: string, slot: string, off = false): string =>
  `${dish.trim()} ${off ? "taken off" : "added to"} ${name}’s ${slot.trim().toLowerCase()}`;

// ── The add sheet's detail ──

/** A dish's numbers per one `to`, from per one `from` (by millilitres); null when they do not convert (a piece and a katori). */
export function perIn(per: Numbers, from: Measure, to: Measure): Numbers | null {
  const f = convert(1, to, from);
  return f === null ? null : (Object.fromEntries(Object.entries(per).map(([k, v]) => [k, v * f])) as Numbers);
}
/** `count` of a dish at `per` each. */
export const times = (per: Numbers, count: number): Numbers => Object.fromEntries(Object.entries(per).map(([k, v]) => [k, v * count])) as Numbers;

/** What adding a dish does to the person's day (the detail's callout): with a stated protein number, "Adds 8 g protein — Ekta
 *  reaches her 80 g" (green) or "Adds 8 g protein — Ekta gets to 74 of 80 g"; without one, "Adds 120 kcal and 8 g protein". The
 *  line under it: "Her day: 1,940 kcal. Dinner: 500 kcal." `day` and `meal`: the numbers now, before the add. */
export function addEffect(person: NutritionPerson, adds: Numbers, day: Numbers, meal: Numbers | null, slot: string): { title: string; sub: string; reaches: boolean } {
  const her = pronounOf(person.stage), Her = `${her[0]!.toUpperCase()}${her.slice(1)}`;
  const min = person.targets.find((t) => t.nutrient === "protein_g" && t.min != null && t.min > 0)?.min ?? null;
  const p = Math.round(adds.protein_g), after = Math.round(day.protein_g + adds.protein_g);
  const reaches = min !== null && after >= min;
  const title = min === null ? `Adds ${kcalText(adds.kcal)} kcal and ${whole(adds.protein_g)} g protein`
    : `Adds ${whole(p)} g protein — ${reaches ? `${person.name} reaches ${her} ${whole(min)} g` : `${person.name} gets to ${whole(after)} of ${whole(min)} g`}`;
  const sub = `${Her} day: ${kcalText(day.kcal + adds.kcal)} kcal. ${slot.trim()}: ${kcalText((meal?.kcal ?? 0) + adds.kcal)} kcal.`;
  return { title, sub, reaches };
}

/** The detail's line under the measures: "Set for this food. Change it if you serve it differently." until it is changed. */
export const measureLine = (set: Measure, unit: Measure, count: number): string =>
  unit === set ? "Set for this food. Change it if you serve it differently." : `Changed from ${set}. The amount stays ${countText(count, unit)}, the numbers follow the new size.`;

/** An added dish as the read gives it, for the page's own Undo. */
export type Added = AddedDish;
