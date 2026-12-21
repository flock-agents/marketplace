// The planner's setup questions (flock.app.json setup[]) as the Butler's setup reads them, and the rounds they are asked in.
import manifest from "../flock.app.json" with { type: "json" };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `required`: first_plan (asked before the first plan) or later; `core`: the structured part the topic needs, in words. */
export type Question = { id: string; ask: string; recall?: string; reask?: string; fallback?: string; when?: string; default?: unknown; assume?: string;
  required?: "first_plan" | "later"; core?: string; action?: string };
export const QUESTIONS: Question[] = ((manifest as { setup?: unknown[] }).setup ?? []).filter(isObject)
  .filter((q) => typeof q.id === "string" && typeof q.ask === "string" && !q.action) as Question[];

/** Asked after the first plan, never before (the grocery question, the connect offer, then what their orders say; the main app
 *  is never asked: setup.ts groceryStep). */
export const AFTER_PLAN = new Set(["apps", "connectLater", "orderFindings"]);
/** The setup's rounds before the first plan, in order, one topic each. One round since 5.6.1-beta.6 (owner, 17 Dec): every meal
 *  together, what they usually eat with the last few days as examples, as ONE question (setup.ts mealsAsk); the three ids stay
 *  apart, so a skipped meal is kept per meal. Who cooks, the cook's days, who decides, who eats where and the children's food
 *  and box are not asked: what the family says about them in their own words is still read and saved, and a box is their
 *  routine only when they mention it. Then "anything special?" once, with the confirms. Nothing said or saved is read back:
 *  the first plan is what the family checks. */
export const ROUNDS: { name: string; ids: string[] }[] = [
  { name: "meals", ids: ["familyBreakfast", "familyLunch", "familyDinner"] },
];
/** "Anything special?" (something someone doesn't eat, an allergy, a fasting day): asked once with the confirms, before the
 *  first plan; a reply that answers it closes it, a bare "no" too (a line about something else does not: cycle.ts closeHandedOut). */
export const SPECIAL_ID = "special";
export const SPECIAL_ASK = QUESTIONS.find((q) => q.id === SPECIAL_ID)!.ask;
/** The meal each meals-round question is about: a skipped one ("breakfast we can decide later") is not planned until they ask
 *  for it (owner, 7 Dec). */
export const MEAL_QUESTIONS: Record<string, string> = { familyBreakfast: "breakfast", familyLunch: "lunch", familyDinner: "dinner" };
/** Asked by "anything special": done once it is answered. */
export const IN_SPECIAL = new Set(["differently", "ownDish"]);
