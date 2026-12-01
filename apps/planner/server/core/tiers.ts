// Which model each call purpose uses: the one table, purpose to tier. Owner: balanced and fast only for now. A purpose not in
// the table is asked on balanced and logged, never failed. Scoring can instead go to the decision model (one pass, levels and
// probabilities, no text): PLANNER_SCORING=decide, for evals; balanced (the LLM scorer) stays the default.
import type { ModelRequest } from "../model";

export type Tier = ModelRequest["tier"];
export type Purpose = "read" | "plan" | "revise" | "score" | "reasons" | "reply";

export const TIERS: Readonly<Record<Purpose, Tier>> = { read: "balanced", plan: "balanced", revise: "balanced", score: "balanced", reasons: "balanced", reply: "balanced" };
export const DEFAULT_TIER: Tier = "balanced";

/** How the plan is scored: by the LLM on the balanced tier, or by the decision model with one small LLM call for the reasons of
 *  what failed. */
export type Scoring = "balanced" | "decide";
export const scoringOf = (v: string | undefined): Scoring => (v === "decide" ? "decide" : "balanced");

/** The tier of a purpose; an unknown one is balanced, logged. */
export function tierOf(purpose: string, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Tier {
  const t = (TIERS as Record<string, Tier>)[purpose];
  if (t) return t;
  log(`tier: no tier for purpose "${purpose}", asked on ${DEFAULT_TIER}`);
  return DEFAULT_TIER;
}
