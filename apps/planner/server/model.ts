// The model call Flock gives an app (the manifest's top-level `"model"`, with its per-task limits): one structured request, answered with JSON
// that fits a schema, metered to the family by Flock. Everything in the app that asks a model goes through ModelCall, so a
// test hands in a fake and the wiring to the SDK is the one line in sdkModel.

/** The task a model call is for: Flock holds each to its own limits (flock.app.json `model.tasks`), so a busy setup never
 *  spends the plan's or the cart's. setup: apply_setup's reads, and update's and feedback's while setup is open; plan: make_plan
 *  and its reads; update: update's and feedback's after setup; shopping: carts, products, ingredients for orders; recipes:
 *  recipe and reel reads; other: anything else. */
export type ModelTask = "setup" | "plan" | "update" | "shopping" | "recipes" | "other";
/** What the app asks. `tier`: "fast" for cheap, many-times work (a day's ingredients), "balanced" for the week's menu. */
export type ModelRequest = { system: string; user: string; schema?: object; tier: "fast" | "balanced" | "best"; task: ModelTask; maxTokens?: number; purpose?: string };
/** A stop that is the family's to fix (no credits, the day's budget spent, too many calls): never tried again in a run. */
export const STOP_CODES = ["not_declared", "daily_budget", "out_of_credits", "rate_limited", "bad_request"] as const;
/** bad_request: Flock refused the request's shape (a bug here, never tried again). Flock's daily cap comes as rate_limited. */
export type ModelFailure = "not_declared" | "daily_budget" | "out_of_credits" | "rate_limited" | "bad_request" | "invalid_output" | "timeout" | "unavailable";
export type ModelResult = { ok: true; json?: unknown; text?: string; model: string } | { ok: false; code: ModelFailure; message: string };
export type ModelCall = (req: ModelRequest) => Promise<ModelResult>;

/** Room for a structured read's answer (Flock's cap): a read on a reasoning tier spends most of it thinking, and one with
 *  less room came back as reasoning only, no JSON (an update's profile read on 4000: 97% of its output was reasoning). */
export const READ_MAX_TOKENS = 16384;

/** A call's purpose without its batch number ("setup: contains 1/3" is "setup: contains"): what calls are counted by. */
export const purposeKey = (req: Pick<ModelRequest, "purpose">): string => (req.purpose ?? "other").replace(/\s+\d+\/\d+$/, "");
/** Model calls made by this process so far, in all and by purpose: an operation's answer says how many it made (agentOps
 *  `timing`). */
export const modelStats = { calls: 0, byPurpose: {} as Record<string, number>, byTier: {} as Record<string, number> };
const countCall = (req: ModelRequest) => {
  modelStats.calls++;
  const k = purposeKey(req);
  modelStats.byPurpose[k] = (modelStats.byPurpose[k] ?? 0) + 1;
  modelStats.byTier[req.tier] = (modelStats.byTier[req.tier] ?? 0) + 1;
};
/** The calls made since `before` (a copy of modelStats.byPurpose, or of `counts` taken then), by purpose (or by what `counts` keys). */
export function callsSince(before: Record<string, number>, counts: Record<string, number> = modelStats.byPurpose): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, n - (before[k] ?? 0)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]));
}
/** The same model call, counted in modelStats. */
export const counted = (model: ModelCall): ModelCall => (req) => { countCall(req); return model(req); };

/** A platform with no model call on it (an older Flock's SDK, a run with no platform): Flock's contract maps it to unavailable. */
export const NO_MODEL: ModelCall = async () => ({ ok: false, code: "unavailable", message: "this Flock gives the app no model call" });

/** The SDK's model call on a platform context (an operation's `ctx.platform`, a routine's `ctx.platform`, `flock.platform`):
 *  `platform.model?.json(req)`, optional on the SDK's PlatformContext. Wired here and nowhere else. */
export function sdkModel(platform: unknown): ModelCall {
  const model = (platform as { model?: { json?: (req: ModelRequest) => Promise<ModelResult> } } | null | undefined)?.model;
  if (typeof model?.json !== "function") return NO_MODEL;
  return async (req) => {
    countCall(req);
    try { return await model.json!(req); } catch (e) { return { ok: false, code: "unavailable", message: e instanceof Error ? e.message : String(e) }; }
  };
}

// ── The decision model (System One): typed questions answered with probabilities in one pass, no text ──

export type ChoiceQuestion = { type: "choice"; instructions: string; criteria: Record<string, string> };
export type NoulQuestion = { type: "noul"; instructions: string };
/** criteria: the levels, lowest first; the answer's score is the expected level (0 = the lowest). */
export type ScoreQuestion = { type: "score"; instructions: string; criteria: string[] };
export type DecisionQuestion = ChoiceQuestion | NoulQuestion | ScoreQuestion;
export type DecisionAnswer = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: "noul"; noul: number } | { type: "score"; score: number; probabilities: Record<string, number>; confidence: number };
export type DecideRequest = { state: string; questions: Record<string, DecisionQuestion>; task: ModelTask; purpose?: string };
export type DecideResult = { ok: true; answers: Record<string, DecisionAnswer> } | { ok: false; code: ModelFailure; message: string };
export type Decide = (req: DecideRequest) => Promise<DecideResult>;

/** A platform with no decision call on it. */
export const NO_DECIDE: Decide = async () => ({ ok: false, code: "unavailable", message: "this Flock gives the app no decision model" });

/** The SDK's decision call on a platform context (`platform.model.decide`, when the SDK has it): wired here and nowhere else.
 *  The answers are taken from `answers` (or `data.answers`). */
export function sdkDecide(platform: unknown): Decide {
  const model = (platform as { model?: { decide?: (req: DecideRequest) => Promise<unknown> } } | null | undefined)?.model;
  if (typeof model?.decide !== "function") return NO_DECIDE;
  return async (req) => {
    try {
      const r = (await model.decide!(req)) as { ok?: boolean; code?: ModelFailure; message?: string; answers?: unknown; data?: { answers?: unknown } } | null;
      if (r?.ok === false) return { ok: false, code: r.code ?? "unavailable", message: r.message ?? "the decision model refused" };
      const answers = r?.answers ?? r?.data?.answers;
      return answers && typeof answers === "object" ? { ok: true, answers: answers as Record<string, DecisionAnswer> } : { ok: false, code: "invalid_output", message: "no answers" };
    } catch (e) { return { ok: false, code: "unavailable", message: e instanceof Error ? e.message : String(e) }; }
  };
}

/** Does this platform give the app a model call at all (an older Flock's SDK does not). */
export const hasModel = (platform: unknown): boolean =>
  typeof (platform as { model?: { json?: unknown } } | null | undefined)?.model?.json === "function";

/** The line the family reads when a stop leaves the week unplanned. */
export function stopSaid(code: ModelFailure): string {
  switch (code) {
    case "out_of_credits": return "I couldn't plan next week's meals: your Flock credits have run out. Top them up and tell me \"plan the week\".";
    case "daily_budget": return "I couldn't plan next week's meals: today's spending limit is reached. Tell me \"plan the week\" tomorrow, or raise the limit.";
    case "rate_limited": return "I couldn't plan next week's meals just now: too many requests at once. Tell me \"plan the week\" in a little while.";
    case "not_declared": return "I couldn't plan next week's meals: this version of Flock can't plan them yet. Update Flock and tell me \"plan the week\".";
    default: return "I couldn't plan next week's meals just now. Tell me \"plan the week\" in a little while.";
  }
}
