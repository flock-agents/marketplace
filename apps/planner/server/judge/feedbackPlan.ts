// The family's feedback on the plan, planned before it is acted on (owner, exp.9: "the agent should first create a plan of
// action and then act on it"). Two model halves beside the edit read (judge/planEdit.ts, the act):
// - the action plan: every point of their message, what it means (relative days resolved to dates), the meals it touches, what
//   is done about it and what must stay as it is;
// - the check: after saving, each point read against the saved plan, done or not, and what is still missing in plain words.
// Code builds both requests and reads both answers in shape; their meaning is the model's.
import type { ModelRequest, ModelTask } from "../model";
import type { EditMeal, PlanEditInput } from "./planEdit";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** Tiers of the two calls: one constant each, easy to change. */
export const ACTION_PLAN_TIER: ModelRequest["tier"] = "balanced";
export const DONE_CHECK_TIER: ModelRequest["tier"] = "fast";

export const POINT_ACTIONS = ["edit", "remember", "fact", "no_change", "ask"] as const;
export type PointAction = (typeof POINT_ACTIONS)[number];
/** One point the family made, as the plan of action has it. */
export type ActionPoint = { id: string; quote: string; means: string; dates: string[]; meals: string[]; people: string[]; actions: PointAction[]; keep: string[] };

/** What the plan of action is made from: the edit read's input without the candidates, with today's weekday and the dates ahead. */
export type ActionPlanInput = Omit<PlanEditInput, "candidates" | "findings" | "action_plan" | "not_done"> & { weekday: string; calendar: { date: string; weekday: string }[] };

const POINT_SCHEMA = { type: "object", required: ["id", "quote", "means", "actions"], properties: {
  id: { type: "string" }, quote: { type: "string" }, means: { type: "string" }, dates: { type: "array", items: { type: "string" } },
  meals: { type: "array", items: { type: "string" } }, people: { type: "array", items: { type: "string" } },
  actions: { type: "array", items: { type: "string", enum: [...POINT_ACTIONS] } }, keep: { type: "array", items: { type: "string" } } } };
export const ACTION_PLAN_SCHEMA = { type: "object", required: ["points"], properties: { points: { type: "array", items: POINT_SCHEMA } } };

export const ACTION_PLAN_SYSTEM = [
  "A family said something about their planned meals. You are their planner. Before anything is changed, make the plan of action: what each point of their message means and what will be done about it. Someone else then acts on your plan exactly as written.",
  "You get what they said (`said`, by `by`) and the chat lines it answers; today (`today`, a `weekday`) and the dates ahead (`calendar`); the planned meals (id, weekday, meal, who eats, the dishes for everyone, each person's own dishes, `made` when already cooked); the family's hard rules, their words about each meal, how often dishes and habits come, the people and the meals.",
  "Every point of their message gets exactly one entry, in the order they said them, including praise and things that need no change. A point is one thing they want or tell you; one sentence may hold two.",
  "Each entry: id (p1, p2, ...); quote: their own words for it, copied exactly; means: one plain line saying what they want, with the actual dates and meals; dates: every date it is about, as listed in `calendar`; meals: the ids of the planned meals it changes or is about (from `meals`), as few as does it; people: who it is about; actions; keep: what must stay as it is for this point (meals, dishes, people), in a few words each.",
  "Dates: resolve every day they name against `today` and `calendar`. A weekday alone or \"this\" weekday is the next one from today; \"next\" weekday is that weekday in the week after this one (weeks start on Monday); \"tomorrow\" is the day after today; a stay \"for 10 days\" runs from its first day for that many days. Write the dates out; never leave a day unresolved.",
  "actions, one or more: edit (planned meals change: name them in meals; when they leave the meal to you, choose it here, the one that keeps the rest of the plan as it is, never a dish they asked for elsewhere or a meal they set); remember (they want it kept from now on: a rule, a like or dislike, a visit or stay, how often something comes, who shops); fact (a name corrected, two meals that are one, a meal stopped, a dish not made, a rating); no_change (the planned meals already do what they ask, as `meals` shows now, or it is praise); ask (only when you truly cannot tell what they want).",
  "A point about how often something comes (\"twice a week\") is remember and edit: count it in the planned meals; when the count is short, name the meals that change to make it.",
  "Answer JSON only: {points:[{id, quote, means, dates, meals, people, actions, keep}]}.",
].join("\n");

/** The request for the plan of action. */
export const actionPlanRequest = (input: ActionPlanInput, task: ModelTask): Omit<ModelRequest, "maxTokens"> => ({
  tier: ACTION_PLAN_TIER, task, purpose: "update: feedback action plan", system: ACTION_PLAN_SYSTEM, schema: ACTION_PLAN_SCHEMA, user: JSON.stringify(input) });

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The plan of action as typed: each point in shape, ids made unique, the rest left out. */
export function readActionPlan(json: unknown): ActionPoint[] {
  const points = rows(isObj(json) ? json.points : null).map((x, i) => ({ id: str(x.id) || `p${i + 1}`, quote: str(x.quote), means: str(x.means),
    dates: strs(x.dates).filter((d) => DATE.test(d)), meals: strs(x.meals), people: strs(x.people),
    actions: strs(x.actions).filter((a): a is PointAction => (POINT_ACTIONS as readonly string[]).includes(a)), keep: strs(x.keep) })).filter((p) => p.quote || p.means);
  return points.map((p, i) => (points.findIndex((q) => q.id === p.id) === i ? p : { ...p, id: `p${i + 1}` }));
}

/** What the check is made from: the points, the planned meals as saved now, the meals this message changed (before and after),
 *  what was saved to remember, and the questions asked. */
export type DoneCheckInput = { today: string; points: Omit<ActionPoint, "people">[]; meals: EditMeal[]; changed: { id: string; before: string[]; after: string[] }[];
  remembered: string[]; asked: string[] };
export type PointOutcome = { id: string; done: boolean; missing: string };

export const DONE_CHECK_SCHEMA = { type: "object", required: ["points"], properties: { points: { type: "array", items: { type: "object", required: ["id", "done"],
  properties: { id: { type: "string" }, done: { type: "boolean" }, missing: { type: "string" } } } } } };

export const DONE_CHECK_SYSTEM = [
  "A family's message about their meal plan was planned point by point and acted on. Check each point against the plan as it is saved now.",
  "You get the points (their words, what they mean, the dates, the meals they touch, the actions, what must stay as it is); the planned meals as saved now; the meals this message changed, before and after; what was saved to remember; the questions asked.",
  "A point is done when the saved meals (and what was remembered) now do what it means, at its dates, and nothing it says must stay was changed. A no_change point is done only when the saved meals show it. An ask point is done when its question was asked. Praise is done.",
  "Not done: `missing`, a few plain words for the family naming what is still not in the plan (\"rice in the Thursday tiffin\"), never why.",
  "Answer JSON only: {points:[{id, done, missing}]}, every id once.",
].join("\n");

/** The request for the check. */
export const doneCheckRequest = (input: DoneCheckInput, task: ModelTask): Omit<ModelRequest, "maxTokens"> => ({
  tier: DONE_CHECK_TIER, task, purpose: "update: feedback done check", system: DONE_CHECK_SYSTEM, schema: DONE_CHECK_SCHEMA, user: JSON.stringify(input) });

/** The check's answer as typed: one outcome per point asked about (a point it left out: not known, so not listed). */
export function readDoneCheck(json: unknown, ids: string[]): PointOutcome[] {
  const got = rows(isObj(json) ? json.points : null).map((x) => ({ id: str(x.id), done: x.done === true, missing: str(x.missing) }));
  return ids.flatMap((id) => { const o = got.find((x) => x.id === id); return o ? [o] : []; });
}
