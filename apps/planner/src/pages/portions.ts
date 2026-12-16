// A person's portions on their plates in the Week page's person tabs (owner, 16 Dec: "portions can be edited and those portions
// should become the default for next meals as well"; mockup "Week page — person tabs"): each dish a chip ("1 bowl paneer
// bhurji", "2 toast"), tapped open into a − n + stepper that saves on each tap as their portion of the dish at every meal from
// now (POST /api/plan/portions). The plate drawings' dollops are here too. No React here, so the steps and the words are tested.
import type { Measure, Numbers } from "../../server/core/nutrition";
import type { OwnDish } from "../../server/core/plateDishes";
import type { PlateView } from "./rings";

export const PORTION_MAX = 50;

/** A dish's step on the stepper (live run 7: portions are sized in quarters of a bowl, the stepper moved in halves): half a piece
 *  for a dish counted in pieces (or with no measure known), a quarter of a bowl, cup or spoon. */
export const stepOf = (unit: Measure | null): number => (unit === null || unit === "piece" ? 0.5 : 0.25);
/** The least a stepper goes down to: one step (the route keeps no 0). */
export const portionMin = (unit: Measure | null): number => stepOf(unit);

/** One step up or down: from none, up starts at 1 and down stays none; never below one step or above 50; a count that is off the
 *  step (a model's) lands on one. */
export function stepPortion(count: number | null, dir: 1 | -1, unit: Measure | null): number | null {
  if (count === null) return dir > 0 ? 1 : null;
  const step = stepOf(unit), next = Math.round((count + dir * step) / step) * step;
  return Math.min(PORTION_MAX, Math.max(portionMin(unit), next));
}

/** A count is shown on its dish's step (live run 7: a ¾ bowl showed as ½): a bowl, cup or spoon in quarters, as portions are sized
 *  (server/core/stages.ts); a piece, or a dish with no measure known, in halves. */
const FRACTION: Record<number, string> = { 0: "", 1: "¼", 2: "½", 3: "¾" };
/** "1¾", "¾", "2½", "2": a count as it is said, on its measure's step (the nearest one, a tie down, as portions round). */
export function countText(count: number, unit: Measure | null): string {
  const step = stepOf(unit), on = Math.max(0, Math.ceil(count / step - 0.5 - 1e-9) * step);
  const whole = Math.floor(on), part = FRACTION[Math.round((on - whole) * 4)] ?? "";
  return whole === 0 ? part || "0" : `${whole}${part}`;
}

const PLURAL: Record<Measure, string> = { piece: "pieces", bowl: "bowls", cup: "cups", tbsp: "tbsp", tsp: "tsp" };
/** The measure's word for a count: "bowl" for one or less, "bowls" for more; tbsp and tsp never change. */
export const measureWord = (count: number | null, unit: Measure): string => (count !== null && count > 1 ? PLURAL[unit] : unit);

/** A chip's words: the count (empty when none yet) and the rest, "bowl paneer bhurji"; a dish counted in pieces has no measure
 *  word ("2 toast"). */
export function chipWords(dish: string, count: number | null, unit: Measure | null): { q: string; label: string } {
  const name = dish.trim().toLowerCase();
  return { q: count === null ? "" : countText(count, unit), label: unit && unit !== "piece" ? `${measureWord(count, unit)} ${name}` : name };
}

/** The toast after a change: "Ekta's phulka: 3 at every meal from now"; "Ekta's dal: 1½ bowls at every meal from now". */
export function savedText(name: string, dish: string, count: number, unit: Measure | null): string {
  return `${name}’s ${dish.trim().toLowerCase()}: ${countText(count, unit)}${unit && unit !== "piece" ? ` ${measureWord(count, unit)}` : ""} at every meal from now`;
}

/** The line for a person's own dishes at a meal: "Own dish: vegetable pulao instead of the soup" (no pronouns). */
export function ownText(own: readonly OwnDish[]): string | null {
  if (!own.length) return null;
  return own.map((o) => `Own dish: ${o.dish.trim().toLowerCase()}${o.instead ? ` instead of the ${o.instead.trim().toLowerCase()}` : ""}`).join(" · ");
}

/** A changed portion's key: the person and the dish. */
export const portionKey = (who: string, dish: string): string => `${who}|${dish.trim().toLowerCase()}`;

/** The plates with portions just changed on the page (`changed`: portionKey → count) already in them, so the chips and the
 *  rings move with the tap, before the read comes back: a counted dish's numbers scale with its count; a dish not counted yet
 *  only shows its count (its numbers come with the read). The plate's numbers move by the same difference. */
export function withChanges(plates: readonly PlateView[], changed: Readonly<Record<string, number>>): PlateView[] {
  if (!Object.keys(changed).length) return [...plates];
  return plates.map((p) => {
    if (!p.dishes?.some((d) => portionKey(p.who, d.dish) in changed)) return p;
    const numbers = { ...p.numbers };
    const dishes = p.dishes.map((d) => {
      const to = changed[portionKey(p.who, d.dish)];
      if (to === undefined || to === d.count) return d;
      if (!d.numbers || !d.count) return { ...d, count: to };
      const scaled = Object.fromEntries(Object.entries(d.numbers).map(([k, v]) => [k, (v / d.count!) * to])) as Numbers;
      for (const k of Object.keys(numbers) as (keyof Numbers)[]) numbers[k] += scaled[k] - d.numbers[k];
      return { ...d, count: to, numbers: scaled };
    });
    return { ...p, numbers, dishes };
  });
}
/** The changes the read has caught up with (the plates now carry that count) are dropped; the rest are kept. */
export function changesLeft(plates: readonly PlateView[], changed: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(changed)) {
    const read = plates.flatMap((p) => (p.dishes ?? []).filter((d) => portionKey(p.who, d.dish) === k));
    if (!read.length || read.some((d) => d.count !== v)) out[k] = v;
  }
  return out;
}

// ── The plate drawings: each dish a dollop in its colour, sized by its kcal ──

/** The object palette a dish's dollop is drawn in, picked by its name (the chip's dot repeats it). */
const DOLLOPS = ["yellow", "orange", "coral", "green", "tan", "brown", "blue", "green-soft", "pink"] as const;
export function dishColour(dish: string): (typeof DOLLOPS)[number] {
  let h = 0x811c9dc5;
  for (const ch of dish.trim().toLowerCase()) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return DOLLOPS[h % DOLLOPS.length]!;
}
/** Where the dollops sit on a round plate and in a two-part box (a 96 × 96 drawing), for one to four dishes. */
const SPOTS = {
  round: [[[48, 48]], [[36, 48], [60, 48]], [[37, 38], [60, 38], [48, 61]], [[36, 36], [60, 36], [36, 60], [60, 60]]],
  box: [[[48, 48]], [[31, 48], [65, 48]], [[30, 48], [65, 37], [65, 60]], [[30, 37], [30, 60], [65, 37], [65, 60]]],
} as const;
export type Dollop = { x: number; y: number; r: number; colour: string; dish: string };
/** The first four dishes as dollops: a counted dish sized by its kcal, one not counted yet at the smallest size. */
export function dollops(dishes: readonly { dish: string; numbers: Numbers | null }[], box: boolean): Dollop[] {
  const shown = dishes.slice(0, 4);
  if (!shown.length) return [];
  const spots = SPOTS[box ? "box" : "round"][shown.length - 1]!;
  const most = box ? 13 : shown.length >= 4 ? 12 : shown.length === 3 ? 13.5 : 16;
  return shown.map((d, i) => ({ x: spots[i]![0], y: spots[i]![1], dish: d.dish, colour: dishColour(d.dish),
    r: Number(Math.min(most, Math.max(7, 5 + Math.sqrt(Math.max(0, d.numbers?.kcal ?? 0)) * 0.62)).toFixed(1)) }));
}

/** The week list's line under a meal for the people with a dish of their own there ("Anay: vegetable pulao"), from their plates;
 *  none: null. `nameOf` names a person by id. */
export function ownLine(plates: readonly PlateView[], date: string, slot: string, nameOf: (who: string) => string): string | null {
  const key = slot.trim().toLowerCase();
  const lines = plates.filter((p) => p.date === date && p.meal.trim().toLowerCase() === key && p.own?.length)
    .map((p) => `${nameOf(p.who)}: ${p.own!.map((o) => o.dish.trim().toLowerCase()).join(", ")}`);
  return lines.length ? [...new Set(lines)].join(" · ") : null;
}
