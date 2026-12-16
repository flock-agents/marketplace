// A dish's portions in its panel on the Week page (owner, 16 Dec: "portions can be edited and those portions should become the
// default for next meals as well"): each tracked person with the dish on their plate, their count in halves and the dish's
// measure. No React here, so the steps and the words are tested on their own.
import type { Measure } from "../../server/core/nutrition";

/** GET /api/plan/portions's answer: the dish's measure (null: its numbers are not read yet) and each tracked person with it on
 *  their plate at that meal, with their count (null: none yet). */
export type PortionsAnswer = { dish: string; unit: Measure | null; people: { who: string; name: string; count: number | null }[] };

export const PORTION_STEP = 0.5;
export const PORTION_MAX = 50;

/** One step up or down, in halves: from none, up starts at 1 and down stays none; never below a half or above the most. */
export function stepPortion(count: number | null, dir: 1 | -1): number | null {
  if (count === null) return dir > 0 ? 1 : null;
  const next = Math.round((count + dir * PORTION_STEP) * 2) / 2;
  return Math.min(PORTION_MAX, Math.max(PORTION_STEP, next));
}

/** "1½", "½", "2": a count in halves as it is said. */
export function halves(count: number): string {
  const whole = Math.floor(count), half = count - whole >= 0.5;
  return whole === 0 ? (half ? "½" : "0") : `${whole}${half ? "½" : ""}`;
}

const PLURAL: Record<Measure, string> = { piece: "pieces", bowl: "bowls", cup: "cups", tbsp: "tbsp", tsp: "tsp" };
/** The measure's word for a count: "piece" for one or less, "pieces" for more; tbsp and tsp never change. */
export const measureWord = (count: number | null, unit: Measure): string => (count !== null && count > 1 ? PLURAL[unit] : unit);

/** "1½ bowls"; no count: "Not set yet"; no measure: the count alone. */
export function portionText(count: number | null, unit: Measure | null): string {
  if (count === null) return "Not set yet";
  return unit ? `${halves(count)} ${measureWord(count, unit)}` : halves(count);
}

/** The people whose count was changed from what was read, as the route takes each one: { who, count, unit? }. A count back
 *  to what it was is no change; a count left at none is never sent. */
export function portionsToSave(read: PortionsAnswer["people"], now: Record<string, number | null>, unit: Measure | null, dish: string):
  { who: string; dish: string; count: number; unit?: Measure }[] {
  return read.flatMap((p) => {
    const c = now[p.who];
    return c === undefined || c === null || c === p.count ? [] : [{ who: p.who, dish, count: c, ...(unit ? { unit } : {}) }];
  });
}
