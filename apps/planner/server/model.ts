// The model call Flock gives an app (the manifest's top-level `"model"`, with its per-task limits): one structured request, answered with JSON
// that fits a schema, metered to the family by Flock. Everything in the app that asks a model goes through ModelCall, so a
// test hands in a fake and the wiring to the SDK is the one line in sdkModel.

/** The task a model call is for: Flock holds each to its own limits (flock.app.json `model.tasks`), so a busy setup never
 *  spends the plan's or the cart's. setup: the reads of what the family tells; plan: planning
 *  and its reads; update: update's and feedback's after setup; shopping: carts, products, ingredients for orders; recipes:
 *  recipe and reel reads; other: anything else. */
export type ModelTask = "setup" | "plan" | "update" | "shopping" | "recipes" | "other";
/** What the app asks. `tier`: "fast" for cheap, many-times work (a day's ingredients), "balanced" for the week's menu,
 *  "balanced-reasoning" for a step that needs more thought than balanced at less than best's cost (Flock 0.25.0-beta.12). */
export type ModelRequest = { system: string; user: string; schema?: object; tier: "fast" | "balanced" | "balanced-reasoning" | "best"; task: ModelTask; maxTokens?: number; purpose?: string };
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
const countCall = (req: Pick<ModelRequest, "purpose"> & { tier: string }) => {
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

// ── Web search (Flock's platform.search, kind "web"; the manifest's top-level `"search": true`) ──

/** One web search: a goal sentence and 1 to 3 short queries; the results' titles, links and snippets. */
export type WebSearchRequest = { objective?: string; search_queries?: string[]; num?: number };
export type WebSearchResult = { ok: true; results: { title: string; url: string; snippet: string }[] } | { ok: false; code: string; message: string };
export type WebSearch = (req: WebSearchRequest) => Promise<WebSearchResult>;

/** A platform with no search (an older Flock's SDK): every search answers unavailable. */
export const NO_SEARCH: WebSearch = async () => ({ ok: false, code: "unavailable", message: "this Flock gives the app no search" });

/** The SDK's web search on a platform context (`platform.search?.("web", body)`, optional on the SDK's PlatformContext): wired
 *  here and nowhere else, next to sdkModel. A missing call, a thrown one or an answer that is not a search result is unavailable. */
export function sdkSearch(platform: unknown): WebSearch {
  const search = (platform as { search?: (kind: "web", body: WebSearchRequest) => Promise<unknown> } | null | undefined)?.search;
  if (typeof search !== "function") return NO_SEARCH;
  return async (req) => {
    try {
      const r = (await search.call(platform, "web", req)) as { ok?: boolean; data?: { results?: unknown }; code?: string; message?: string } | null;
      if (r?.ok === true && Array.isArray(r.data?.results)) return { ok: true, results: (r.data!.results as Record<string, unknown>[]).map((x) => ({ title: String(x?.title ?? ""), url: String(x?.url ?? ""), snippet: String(x?.snippet ?? "") })) };
      return { ok: false, code: String(r?.code ?? "unavailable"), message: String(r?.message ?? "the platform's answer was not a search result") };
    } catch (e) { return { ok: false, code: "unavailable", message: e instanceof Error ? e.message : String(e) }; }
  };
}

// ── The decision model (Flock's System One, `platform.model.decide`): typed questions answered with probabilities, no text ──

export type ChoiceQuestion = { type: "choice"; instructions: string; criteria: Record<string, string> };
export type NoulQuestion = { type: "noul"; instructions: string };
/** criteria: the levels, lowest first; the answer's score is the expected level (0 = the lowest, it can fall between two). */
export type ScoreQuestion = { type: "score"; instructions: string; criteria: string[] };
export type DecisionQuestion = ChoiceQuestion | NoulQuestion | ScoreQuestion;
export type DecisionAnswer = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: "noul"; noul: number } | { type: "score"; score: number; probabilities: Record<string, number>; confidence: number };
/** `purpose`: counted here only (modelStats), never sent. */
export type DecideRequest = { state: string; questions: Record<string, DecisionQuestion>; task: ModelTask; purpose?: string };
export type DecideResult = { ok: true; answers: Record<string, DecisionAnswer>; model: string } | { ok: false; code: ModelFailure; message: string };
export type Decide = (req: DecideRequest) => Promise<DecideResult>;

/** A platform with no decision call (an SDK or a Flock before decisions for apps). */
export const NO_DECIDE: Decide = async () => ({ ok: false, code: "unavailable", message: "this Flock gives the app no decision model" });

/** The same decision call, counted in modelStats under its purpose, as tier "decide". */
export const countedDecide = (decide: Decide): Decide => (req) => {
  countCall({ tier: "decide", purpose: `${req.purpose ?? "decide"} (decide)` });
  return decide(req);
};

/** The SDK's decision call on a platform context (`platform.model.decide`, optional on the SDK's PlatformContext): wired here
 *  and nowhere else. */
export function sdkDecide(platform: unknown): Decide {
  const model = (platform as { model?: { decide?: (req: { state: string; questions: object; task?: string }) => Promise<DecideResult> } } | null | undefined)?.model;
  if (typeof model?.decide !== "function") return NO_DECIDE;
  return countedDecide(async ({ state, questions, task }) => {
    try { return await model.decide!({ state, questions, task }); } catch (e) { return { ok: false, code: "unavailable", message: e instanceof Error ? e.message : String(e) }; }
  });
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
