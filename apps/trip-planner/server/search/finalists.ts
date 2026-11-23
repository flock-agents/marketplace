// Finalist selection, pure (no drizzle or kit): shared by deepLook and the eval.
import type { CandidateRow } from "./types";
import { ratingForOrder } from "./rank";

export const FINALISTS = 15;

export const cheapest = (c: CandidateRow) => c.offers.length ? Math.min(...c.offers.map((o) => o.price_total)) : Infinity;

/** Orders by rating (the number, else the tier's proxy) high first, then cheapest; the top `cap` are finalists, the rest dropped as not_top. */
export function selectFinalists(passed: CandidateRow[], cap = FINALISTS): { top: CandidateRow[]; rest: CandidateRow[] } {
  const ordered = [...passed].sort((a, b) => (ratingForOrder(b) ?? -Infinity) - (ratingForOrder(a) ?? -Infinity) || cheapest(a) - cheapest(b));
  return {
    top: ordered.slice(0, cap),
    rest: ordered.slice(cap).map((c): CandidateRow => ({ ...c, state: "dropped", reason: "not_top" })),
  };
}
