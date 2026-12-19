// Which model tier each call purpose uses: the one table, purpose to tier. A purpose not in the table is asked on balanced and
// logged, never failed. Scoring is the plan scorer's (decide.ts, 5.7.0-beta.8: one text call on the score tier, every item's pass
// or fail with its reason and what to change in the same answer; on balanced-reasoning since fix round 2, 21 Dec: on all 27 judged
// plans GPT-6.1 Terra low agreed with the judge on 19 at a median 12 s a scoring, DeepSeek V4.1 Flash on 22 but at a median 67 s,
// past the 60 s bound), or the 5.6 LLM scorer the core's tests fake: SCORER, or
// PLANNER_SCORER on the host (an eval's), picks it. Plan and revise are on balanced-reasoning (owner, 2 Dec: GPT-6.1 Terra at low
// thinking matched best's plans at a fraction of its cost); read and verify are on fast (they held up without thinking, and
// balanced's long thinking was the slowest part). The planner writes no reply words (round 4: the Butler writes the reply from its
// facts), so there is no reply purpose. What a new dish contains (contents.ts, once a dish, batched a plan run) is on fast.
import type { ModelRequest } from "../model";

export type Tier = ModelRequest["tier"];
export type Purpose = "read" | "verify" | "plan" | "revise" | "score" | "contents" | "numbers" | "ingredients" | "ingredient_web" | "in_the_way" | "people";

export const TIERS: Readonly<Record<Purpose, Tier>> = { read: "fast", verify: "fast", plan: "balanced-reasoning", revise: "balanced-reasoning", score: "balanced-reasoning", contents: "fast", numbers: "fast",
  // An unknown ingredient (ingredients.ts): which USDA food it is, and its values read from web results; both small, on fast.
  ingredients: "fast", ingredient_web: "fast",
  // What stands in the way of a target still short (inTheWay.ts): at most one call an answer, the family's rules as plate changes.
  in_the_way: "balanced",
  // Who is who for portions in an older home (upgrade 5.7.5): each person's age and sex from their saved notes, once; small, on fast.
  people: "fast" };
export const DEFAULT_TIER: Tier = "balanced";

/** The tier of a purpose; an unknown one is balanced, logged. */
export function tierOf(purpose: string, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Tier {
  const t = (TIERS as Record<string, Tier>)[purpose];
  if (t) return t;
  log(`tier: no tier for purpose "${purpose}", asked on ${DEFAULT_TIER}`);
  return DEFAULT_TIER;
}

/** Who scores a range: "decide" (decide.ts, the plan scorer) or "llm" (score.ts, the 5.6 scorer the tests fake); both on the score tier. */
export type ScorerKind = "llm" | "decide";
export const SCORER: ScorerKind = "decide";
export const SCORER_ENV = "PLANNER_SCORER";

/** The scorer in effect: PLANNER_SCORER when it names one, else SCORER. */
export const scorerOf = (env: string | undefined = process.env[SCORER_ENV]): ScorerKind => (env === "decide" || env === "llm" ? env : SCORER);
