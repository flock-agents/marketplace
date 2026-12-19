// One JSON model call: the purpose picks the tier (tiers.ts), the answer is the model's JSON as it came. A failed call is
// returned as a failure for the caller to say plainly; there is no fallback.
import type { ModelCall, ModelFailure, ModelTask } from "../model";
import { tierOf, type Purpose } from "./tiers";

export type Asked<T> = { ok: true; json: T } | { ok: false; code: ModelFailure; message: string };
export type Ask = <T>(purpose: Purpose, prompt: { system: string; user: string; schema: object }) => Promise<Asked<T>>;

/** Room for an answer and the thinking before it (thinking counts as output): a whole range of meals with plates is long,
 *  and a model that runs out of room answers nothing. Unused room costs nothing. */
export const ANSWER_TOKENS = 32_768;

/** The Flock budget (flock.app.json model.tasks) each purpose counts against: reading what the family said is the setup's and
 *  the update's; planning and scoring are the plan's. */
const TASK_OF: Record<Purpose, ModelTask> = { read: "setup", verify: "setup", plan: "plan", revise: "plan", score: "plan", reasons: "plan", contents: "plan", numbers: "plan", ingredients: "plan", ingredient_web: "plan", in_the_way: "plan", people: "setup" };

/** The ask the cycle uses, over the app's model call. */
export function askWith(model: ModelCall): Ask {
  return async <T>(purpose: Purpose, p: { system: string; user: string; schema: object }): Promise<Asked<T>> => {
    const r = await model({ system: p.system, user: p.user, schema: p.schema, tier: tierOf(purpose), task: TASK_OF[purpose], purpose, maxTokens: ANSWER_TOKENS });
    if (!r.ok) return r;
    if (r.json === undefined || r.json === null || typeof r.json !== "object") return { ok: false, code: "invalid_output", message: "the answer was not JSON" };
    return { ok: true, json: r.json as T };
  };
}
