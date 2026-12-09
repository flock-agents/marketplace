// The planner's setup questions (flock.app.json setup[]) as the Butler's setup reads them, and the rounds they are asked in.
import manifest from "../flock.app.json" with { type: "json" };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `required`: first_plan (asked before the first plan) or later; `core`: the structured part the topic needs, in words. */
export type Question = { id: string; ask: string; recall?: string; reask?: string; fallback?: string; when?: string; default?: unknown; assume?: string;
  required?: "first_plan" | "later"; core?: string; action?: string };
export const QUESTIONS: Question[] = ((manifest as { setup?: unknown[] }).setup ?? []).filter(isObject)
  .filter((q) => typeof q.id === "string" && typeof q.ask === "string" && !q.action) as Question[];

/** Asked after the first plan, never before (grocery apps, then what their orders say). */
export const AFTER_PLAN = new Set(["apps", "mainApp", "connectLater", "orderFindings"]);
/** The setup's rounds before the first plan (spec 2026-11-29 "The flow"), in order, one topic each: cooking (who cooks, the cook's
 *  meals and time, her days off, who takes care of the cooking), who eats where (weekday lunch, the children's food and box),
 *  then every meal together with each box (owner, exp.5: what they generally eat first, the last few days as examples). Then the confirms, with "anything special?" asked among them once (where
 *  differently and ownDish are asked now). Nothing said or saved is read back: the first plan is what the family checks. */
export const ROUNDS: { name: string; ids: string[] }[] = [
  // Who does the cooking, on its own first (owner, 30 Nov: the sign-up page no longer asks about help at home); a home whose
  // facts already name a cook skips it.
  { name: "who cooks", ids: ["whoCooks"] },
  { name: "cooking", ids: ["cook", "otherDays", "roles"] },
  { name: "where", ids: ["lunchWhere", "childSame"] },
  { name: "meals", ids: ["familyBreakfast", "familyLunch", "familyDinner", "childMeals"] },
];
/** "Anything special?" (something someone doesn't eat, an allergy, a fasting day): asked once with the confirms, before the
 *  first plan; any reply closes it. */
export const SPECIAL_ID = "special";
/** The meal each meals-round question is about: a skipped one ("breakfast we can decide later") is not planned until they ask
 *  for it (owner, 7 Dec). */
export const MEAL_QUESTIONS: Record<string, string> = { familyBreakfast: "breakfast", familyLunch: "lunch", familyDinner: "dinner" };
/** Asked by "anything special": done once it is answered. */
export const IN_SPECIAL = new Set(["differently", "ownDish"]);
