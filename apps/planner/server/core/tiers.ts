// Which model tier each call purpose uses: the one table, purpose to tier. Owner: balanced and fast only for now. A purpose not
// in the table is asked on balanced and logged, never failed.
import type { ModelRequest } from "../model";

export type Tier = ModelRequest["tier"];
export type Purpose = "read" | "plan" | "revise" | "score" | "reply";

export const TIERS: Readonly<Record<Purpose, Tier>> = { read: "balanced", plan: "balanced", revise: "balanced", score: "balanced", reply: "balanced" };
export const DEFAULT_TIER: Tier = "balanced";

/** The tier of a purpose; an unknown one is balanced, logged. */
export function tierOf(purpose: string, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Tier {
  const t = (TIERS as Record<string, Tier>)[purpose];
  if (t) return t;
  log(`tier: no tier for purpose "${purpose}", asked on ${DEFAULT_TIER}`);
  return DEFAULT_TIER;
}
