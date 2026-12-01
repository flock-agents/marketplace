// Which model tier each call purpose uses: the one table, purpose to tier. Owner: balanced and fast only for now. A purpose not
// in the table is asked on balanced and logged, never failed. Scoring is the LLM's on its tier, or Flock's decision model with
// one small text call (reasons) for what failed: SCORER, or PLANNER_SCORER on the host (an eval's), picks it. The LLM scorer
// stays the default until the evals compare them.
import type { ModelRequest } from "../model";

export type Tier = ModelRequest["tier"];
export type Purpose = "read" | "plan" | "revise" | "score" | "reasons" | "reply";

export const TIERS: Readonly<Record<Purpose, Tier>> = { read: "balanced", plan: "balanced", revise: "balanced", score: "balanced", reasons: "fast", reply: "balanced" };
export const DEFAULT_TIER: Tier = "balanced";

/** The tier of a purpose; an unknown one is balanced, logged. */
export function tierOf(purpose: string, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Tier {
  const t = (TIERS as Record<string, Tier>)[purpose];
  if (t) return t;
  log(`tier: no tier for purpose "${purpose}", asked on ${DEFAULT_TIER}`);
  return DEFAULT_TIER;
}

/** Who scores a range: "llm" (score.ts, on the score tier) or "decide" (decide.ts: the decision model, reasons on the reasons tier). */
export type ScorerKind = "llm" | "decide";
export const SCORER: ScorerKind = "llm";
export const SCORER_ENV = "PLANNER_SCORER";

/** The scorer in effect: PLANNER_SCORER when it names one, else SCORER. */
export const scorerOf = (env: string | undefined = process.env[SCORER_ENV]): ScorerKind => (env === "decide" || env === "llm" ? env : SCORER);
