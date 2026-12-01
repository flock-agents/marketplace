// The model edits the plan from what the family said about it (owner, exp.5: "the whole plan is in front of the agent and this
// kind of feedback should have led to an exchange of dish from one of the days and then rescoring"). One request: the planned
// meals with each one's candidates (the plan's own candidate builder, judge/mealChoice.ts), the family's hard rules and words,
// how often they said dishes come, and their message. The answer is what the plan needs: the meals to change and their new
// plates, what to remember, the points that need no change (each with what stays, to say), at most one question, and the facts that
// are no plan edit (a name corrected, two meals that are one, a meal stopped, a dish not made, a rating). Code reads the answer
// here, reads what it notices about every edit (planEdits.ts: findings, asked about once, never a refusal) and saves; nothing is
// acted on by kind of point. The plan of action made before it (judge/feedbackPlan.ts) is in front of it; it acts on that.
import { tierOf } from "../modelTiers";
import type { ModelRequest, ModelTask } from "../model";
import type { ActionPoint } from "./feedbackPlan";
import { FINDINGS_NOTE } from "./findings";
import type { Candidate } from "./mealChoice";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** One planned meal as the edit read sees it. `own`: each person's own dishes there, where their plate differs; `not_for`: who
 *  code noticed a candidate (or a dish on it) may go against a hard rule of there (a finding's data). */
export type EditMeal = { id: string; weekday: string; meal: string; people: string[]; dishes: string[]; own?: Record<string, string[]>;
  /** The family's rule a person's own dishes there come from, in their words. */ own_rule?: Record<string, string>;
  not_for?: Record<string, string[]>; made?: true };
/** The request: what they said, the plan, each meal's candidates (by meal name), their rules and words, how often dishes come. */
export type PlanEditInput = { today: string; said: string; by: string | null; chat: string[]; meals: EditMeal[]; candidates: Record<string, Candidate[]>;
  hard_rules: string[]; words: Record<string, string[]>; how_often: { what: string; times_per_week: number; meals: string[] }[]; people: string[]; slots: string[];
  /** What code noticed about edits of an earlier answer (asked once more). */ findings?: { meal: string; dishes: string[]; findings: string[] }[];
  /** The plan of action made first (judge/feedbackPlan.ts): what to do for each point. */ action_plan?: ActionPoint[];
  /** Points the saved plan still does not do, with what is missing: answered again. */ not_done?: { point: string; quote: string; missing: string }[] };

/** A meal to change: its whole plate for everyone, each person's own dishes when the family asked for those, the point of the
 *  plan of action it does. */
export type PlanEdit = { meal: string; dishes: string[]; own: { who: string; dishes: string[] }[];
  /** Who the model keeps off a family dish (none said: who code noticed). */ not_for?: { dish: string; who: string[] }[]; words: string; point?: string };
export type PlanEditAnswer = {
  edits: PlanEdit[];
  remember: { words: string; point?: string }[];
  no_change: { words: string; reason: string; point?: string }[];
  question: string | null;
  rename: { person: string; name: string; words: string }[];
  merge: { meals: string[]; who: string; words: string }[];
  remove: { slot: string; words: string }[];
  not_made: { meal: string; dish: string; words: string }[];
  rating: { dish: string; meal: string; rating: "good" | "okay" | "didnt_work"; words: string }[];
};

const WORDS = { words: { type: "string" }, point: { type: "string" } } as const;
export const PLAN_EDIT_SCHEMA = {
  type: "object", required: ["edits", "remember", "no_change"], properties: {
    edits: { type: "array", items: { type: "object", required: ["meal", "dishes", "words"], properties: { meal: { type: "string" }, dishes: { type: "array", items: { type: "string" } },
      own: { type: "array", items: { type: "object", required: ["who", "dishes"], properties: { who: { type: "string" }, dishes: { type: "array", items: { type: "string" } } } } },
      not_for: { type: "array", items: { type: "object", required: ["dish", "who"], properties: { dish: { type: "string" }, who: { type: "array", items: { type: "string" } } } } },
      ...WORDS } } },
    remember: { type: "array", items: { type: "object", required: ["words"], properties: { ...WORDS } } },
    no_change: { type: "array", items: { type: "object", required: ["words", "reason"], properties: { reason: { type: "string" }, ...WORDS } } },
    question: { type: "string" },
    rename: { type: "array", items: { type: "object", required: ["name", "words"], properties: { person: { type: "string" }, name: { type: "string" }, ...WORDS } } },
    merge: { type: "array", items: { type: "object", required: ["meals", "words"], properties: { meals: { type: "array", items: { type: "string" } }, who: { type: "string" }, ...WORDS } } },
    remove: { type: "array", items: { type: "object", required: ["slot", "words"], properties: { slot: { type: "string" }, ...WORDS } } },
    not_made: { type: "array", items: { type: "object", required: ["meal", "dish", "words"], properties: { meal: { type: "string" }, dish: { type: "string" }, ...WORDS } } },
    rating: { type: "array", items: { type: "object", required: ["dish", "rating", "words"], properties: { dish: { type: "string" }, meal: { type: "string" },
      rating: { type: "string", enum: ["good", "okay", "didnt_work"] }, ...WORDS } } },
  },
};

export const PLAN_EDIT_SYSTEM = [
  "A family said something about their planned meals. You are their planner, with the whole plan in front of you: decide what the plan needs and edit it, as a person who plans their meals would.",
  "You get what they said (`said`, by `by`) and the chat lines it answers; the planned meals (id, weekday, meal, who eats, the dishes for everyone, each person's own dishes where their plate differs with the family's rule they come from (`own_rule`), `made` when already cooked); for each meal the candidate dishes (with kind, whether it is the family's own, how often they said it comes); who code noticed a dish may go against a hard rule of at a meal (`not_for`, a finding); the family's hard rules; their own words about each meal; how often dishes and habits come.",
  "Read every point of their message, and put each in exactly one place:",
  "edits: a meal that should change, with its whole new plate for everyone (`dishes`: the dishes that stay and the new ones). Change only what their words need, as few meals as does it. When they point at something in the plan (a dish too often, a meal too heavy, two alike close together) and leave the fix to you, pick the meal and the dishes yourself: keep how often they said dishes come, spread dishes over the days, and keep each plate shaped like their plates there. A dish they name goes where they said; a choice they leave to you (\"this or that\") is the one that fits. Prefer that meal's candidates and the dishes already on it, each by its name exactly as listed; a dish the family named, or one of theirs from another meal, may go anywhere it fits. Everyone at the table keeps something to eat. A meal already made stays as it was unless their words are about it. `own`: a person's own dishes at that meal, when they ask to change them or when the family's dish does not suit them (a visitor's rule: who, their dishes; none: that person has the family's plate there). That holds for that meal only: when their words change how that person's plate usually is, put that in remember too. `not_for`: who is kept off a family dish there (leave it out to take `not_for` as noticed).",
  "remember: what they tell you to keep from now on (a rule, a like or dislike, someone's time or visit, how often they want something, who shops), in their words. One meal changed is not a rule unless they say it holds from now on.",
  "no_change: a point that needs no change (praise, a meal they say is fine, a worry the plan already answers, something their own words already allow), with `reason`: a few plain words for the family naming what stays as it is (\"Dosa stays on Tuesday\"), empty for praise or thanks; never why, never a rule.",
  "question: only when you truly cannot tell what they want, and nothing you could pick would do; one short question at most. Never ask what you can decide yourself.",
  "rename (a person's name corrected: person as in people, name as they spell it), merge (meals they say are one: their names as in slots; who the one kept is for, when said), remove (a meal they no longer want planned: slot as in slots), not_made (a planned dish they did not make: meal id, dish), rating (how a dish they ate went: good, okay or didnt_work).",
  "`action_plan`: the plan of action for this message, made first: each point they made (id, their words, what it means with its dates, the meals it touches, its actions, what must stay). Act exactly on it: each point in the places its actions say, edits only at the meals its point names, nothing it says must stay changed. Put the point's id in `point` of every edit, remember and no_change.",
  "With `not_done`: points the saved plan still does not do, with what is missing; answer those points again only, with the edits and remember that do them.",
  "With `findings`: what code noticed about edits of your earlier answer; answer those meals again as you judge (keep the edit, change it, or move the point to no_change or question).",
  FINDINGS_NOTE,
  "words: their own words for each point, copied exactly. Answer JSON only: {edits, remember, no_change, question?, rename?, merge?, remove?, not_made?, rating?}.",
].join("\n");

/** The request for one edit read. */
export const planEditRequest = (input: PlanEditInput, task: ModelTask): Omit<ModelRequest, "maxTokens"> => ({
  tier: tierOf("update: plan feedback"), task, purpose: "update: plan feedback", system: PLAN_EDIT_SYSTEM, schema: PLAN_EDIT_SCHEMA, user: JSON.stringify(input) });

const RATINGS = ["good", "okay", "didnt_work"] as const;
const pointOf = (x: Record<string, unknown>): { point?: string } => (str(x.point) ? { point: str(x.point) } : {});
/** The answer as typed: each field's rows in shape, the rest left out. Its meaning is the model's; nothing here judges it. */
export function readPlanEdit(json: unknown): PlanEditAnswer {
  const j = isObj(json) ? json : {};
  return {
    edits: rows(j.edits).map((x) => ({ meal: str(x.meal), dishes: strs(x.dishes), own: rows(x.own).map((o) => ({ who: str(o.who), dishes: strs(o.dishes) })).filter((o) => o.who),
      ...(Array.isArray(x.not_for) ? { not_for: rows(x.not_for).map((o) => ({ dish: str(o.dish), who: strs(o.who) })).filter((o) => o.dish) } : {}),
      words: str(x.words), ...pointOf(x) })).filter((x) => x.meal),
    remember: rows(j.remember).map((x) => ({ words: str(x.words), ...pointOf(x) })).filter((x) => x.words),
    no_change: rows(j.no_change).map((x) => ({ words: str(x.words), reason: str(x.reason), ...pointOf(x) })).filter((x) => x.words || x.reason),
    question: str(j.question) || null,
    rename: rows(j.rename).map((x) => ({ person: str(x.person), name: str(x.name), words: str(x.words) })).filter((x) => x.name),
    merge: rows(j.merge).map((x) => ({ meals: strs(x.meals), who: str(x.who), words: str(x.words) })),
    remove: rows(j.remove).map((x) => ({ slot: str(x.slot), words: str(x.words) })),
    not_made: rows(j.not_made).map((x) => ({ meal: str(x.meal), dish: str(x.dish), words: str(x.words) })).filter((x) => x.meal && x.dish),
    rating: rows(j.rating).map((x) => ({ dish: str(x.dish), meal: str(x.meal), rating: (RATINGS as readonly unknown[]).includes(x.rating) ? x.rating as PlanEditAnswer["rating"][number]["rating"] : "okay",
      words: str(x.words) })).filter((x) => x.dish),
  };
}

/** Did the answer hold anything at all. */
export const answeredSomething = (a: PlanEditAnswer): boolean =>
  !!(a.edits.length || a.remember.length || a.no_change.length || a.question || a.rename.length || a.merge.length || a.remove.length || a.not_made.length || a.rating.length);
