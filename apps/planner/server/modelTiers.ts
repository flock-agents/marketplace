// Which model tier each call purpose uses: one table, purpose to tier; no tier is written anywhere else. Owner, exp.10: no best
// model for now; a call type moves to best (one line here) only when the evals show the lighter models are not good enough. The
// candidates, rare and high-impact, are listed first (the checklist, read only when the saved facts change; a feedback message's
// action plan; a plan that does not settle). balanced is the everyday reading, choosing and scoring; fast is cheap, many-times
// work. A joint call (jointCall.ts) takes the highest tier
// of its sections. A purpose missing from the table never fails: it is asked on balanced and logged (tier.default).
import { purposeKey, type ModelRequest } from "./model";
import { ruleImpact } from "./ruleImpact";

export type Tier = ModelRequest["tier"];
export const TIERS: Readonly<Record<string, Tier>> = {
  // balanced, the first candidates for best: rare, high impact.
  "meal plan: requirements": "balanced",
  "update: feedback action plan": "balanced",
  "meal plan: why the plan does not settle": "balanced",
  // balanced.
  "update: read the new lines": "balanced",
  "update: check meals not cooked": "balanced",
  "update: check new people": "balanced",
  "update: check musts": "balanced",
  "update: check everyday plates": "balanced",
  "update: check stays and visits": "balanced",
  "meal plan: choose dishes": "balanced",
  "update: plan feedback": "balanced",
  "meal plan: score plates": "balanced",
  "meal plan: score variety": "balanced",
  "meal plan: score requirements": "balanced",
  "meal plan: what dishes contain": "balanced",
  "setup: contains": "balanced",
  "meal plan: contains": "balanced",
  "meal plan: the dishes' ingredients": "balanced",
  "meal plan: how dishes are made": "balanced",
  "meal plan: how often habits come": "balanced",
  "meal plan: how often dishes come": "balanced",
  "meal plan: guests' food rules": "balanced",
  "meal plan: calendar entries": "balanced",
  // fast.
  "meal plan: score activities": "fast",
  "meal plan: cooking time per visit": "fast",
  "update: feedback done check": "fast",
  "meal plan: notes to show": "fast",
  "meal plan: dish or kind of dish": "fast",
  "meal plan: a day's ingredients": "fast",
};
/** The tier of a purpose not in the table. */
export const DEFAULT_TIER: Tier = "balanced";
/** The tier of a call's purpose (its batch number aside); one not in the table: DEFAULT_TIER, logged. */
export function tierOf(purpose: string): Tier {
  const t = TIERS[purposeKey({ purpose })];
  if (t) return t;
  ruleImpact({ stage: "plan", rule: "tier.default", quote: purpose, before: null, after: DEFAULT_TIER, effect: "added" });
  return DEFAULT_TIER;
}
