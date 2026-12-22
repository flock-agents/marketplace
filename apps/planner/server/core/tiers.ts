// Which model tier each call purpose uses: the one table, purpose to tier. A purpose not in the table is asked on balanced and
// logged, never failed. The plan is on best (owner, 22 Dec: GPT-6.2 Sol at medium thinking plans alone, with nothing scoring or
// revising its plan: the Y' prompt's eval run "version D" scored 16/18 as the judge is, 18/18 for the owner). Read and verify are on
// fast (they held up without thinking, and balanced's long thinking was the slowest part). The planner writes no reply words
// (round 4: the Butler writes the reply from its facts), so there is no reply purpose. What a new dish contains (contents.ts, once
// a dish, batched a plan run) is on fast.
import type { ModelRequest } from "../model";

export type Tier = ModelRequest["tier"];
export type Purpose = "read" | "verify" | "plan" | "contents" | "numbers" | "ingredients" | "ingredient_web" | "people" | "find";

export const TIERS: Readonly<Record<Purpose, Tier>> = { read: "fast", verify: "fast", plan: "best", contents: "fast", numbers: "fast",
  // An unknown ingredient (ingredients.ts): which USDA food it is, and its values read from web results; both small, on fast.
  ingredients: "fast", ingredient_web: "fast",
  // Who is who for portions in an older home (upgrade 5.7.5): each person's age and sex from their saved notes, once; small, on fast.
  people: "fast",
  // New dishes for a need (find.ts search_meal_options, owner 22 Dec): one call naming real dishes for the family, on balanced.
  find: "balanced" };
export const DEFAULT_TIER: Tier = "balanced";

/** The tier of a purpose; an unknown one is balanced, logged. */
export function tierOf(purpose: string, log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Tier {
  const t = (TIERS as Record<string, Tier>)[purpose];
  if (t) return t;
  log(`tier: no tier for purpose "${purpose}", asked on ${DEFAULT_TIER}`);
  return DEFAULT_TIER;
}
