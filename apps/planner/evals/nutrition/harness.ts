// What every nutrition eval boots with: prod's models per tier and prod's scorer (lib/prod.ts; 5.7.0-beta.8 the plan scorer, one call on the score tier), the household's facts
// with ages, the stubbed web search, a temp home removed after; or, with --fake, the fake models (no paid call).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../../server/testkit";
import type { ModelCall } from "../../server/model";
import { openRouterDecide } from "../../scripts/replay-v5";
import { appModel, spend, type CallRow } from "../lib/model";
import { commitSha, PROD_DECIDE, PROD_UPSTREAM, stubSearch } from "../lib/prod";
import { fakeDecide, fakeJudge, fakePlannerModel } from "./fake";
import { liveJudge, JUDGE_MODEL, type JudgeCall } from "./judge";
import type { NutritionHousehold } from "./types";
import { EVAL_MAX_ROUNDS } from "../../server/core/loop";
// The evals run four revise rounds (owner, 20 Dec); the app runs MAX_REVISE_ROUNDS.
process.env.PLANNER_MAX_ROUNDS ??= String(EVAL_MAX_ROUNDS);

export const SHA = commitSha();
export const decideRows: CallRow[] = [];
export const searches = stubSearch();
export type Home = Awaited<ReturnType<typeof boot>> & { calls: CallRow[]; logs: string[] };

/** A fresh home for one household on its own temp dir; `fn` runs on it and the dir is removed after. Every planner call is in
 *  `calls` (purpose, tier, cost); `capture` sees each answer. */
export async function withHome<T>(h: NutritionHousehold, o: { fake: boolean; now?: string; capture?: (purpose: string, json: unknown, user?: string) => void }, fn: (k: Home) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "flock-test-nutrition-eval-"));
  const calls: CallRow[] = [], logs: string[] = [];
  try {
    const base: ModelCall = o.fake ? fakePlannerModel(h) : appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: calls });
    const model: ModelCall = async (req) => {
      const t0 = Date.now();
      const r = await base(req);
      if (o.fake) calls.push({ purpose: req.purpose ?? "", tier: req.tier, ms: Date.now() - t0, ok: r.ok, attempts: 1, out: 0, think: 0, cost: 0 });
      if (r.ok) o.capture?.(req.purpose ?? "", r.json, req.user);
      return r;
    };
    const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db"), model, now: () => new Date(o.now ?? h.now), log: (l) => logs.push(l), household: async () => h.facts,
      scorer: "decide", decide: o.fake ? fakeDecide : openRouterDecide(PROD_DECIDE, decideRows), search: searches });
    return await fn(Object.assign(k, { calls, logs }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const judgeFor = (fake: boolean): JudgeCall => (fake ? fakeJudge : liveJudge());

/** The models line every report starts with. */
export const modelsLine = (fake: boolean) => fake
  ? "FAKE models (no paid call: plumbing only, scores mean nothing)"
  : `models ${Object.entries(PROD_UPSTREAM).map(([k, v]) => `${k} ${v}`).join(", ")} (prod tiers); scorer: the plan scorer on the score tier; judge ${JUDGE_MODEL}`;
export const runLine = (fake: boolean) => `commit ${SHA.sha}${SHA.dirty ? " (uncommitted changes)" : ""}; ${modelsLine(fake)}; web search STUBBED (${searches.asked.length} searches answered with no results)`;
export const spendLine = () => `spend $${(spend.cost + decideRows.reduce((a, r) => a + r.cost, 0)).toFixed(3)}: ${spend.calls} model/judge calls + ${decideRows.length} decisions`;

export function save(out: string, lines: string[], json: unknown) {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), lines.join("\n"));
  writeFileSync(join(out, "results.json"), JSON.stringify(json, null, 1));
}
