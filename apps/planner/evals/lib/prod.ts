// Prod's models and scorer for every planner eval (owner, 10 Dec; core/tiers.ts): one place, so no eval drifts to another map.
//   fast (read, verify, numbers, contents, reasons): DeepSeek V4.1 Flash, reasoning off (appModel prodTiers)
//   balanced (suggest, in the way):                 DeepSeek V4.1 Flash, reasoning low
//   balanced-reasoning (plan, revise, score):       GPT-6.1 Terra, reasoning low
//   best:                                           GPT-6.2 Sol
//   scorer: the plan scorer (tiers.ts SCORER "decide", core/decide.ts), one call on the score tier (balanced-reasoning).
import { execSync } from "child_process";
import type { WebSearch, WebSearchRequest, WebSearchResult } from "../../server/model";

export const PROD_UPSTREAM = { fast: "deepseek/deepseek-v4.1-flash", balanced: "deepseek/deepseek-v4.1-flash", "balanced-reasoning": "openai/gpt-6.1-terra", best: "openai/gpt-6.2-sol" } as const;
export const PROD_DECIDE = "typesafe/jev-1.14";

/** The commit the eval ran on (and whether the tree had changes): every result records it, as the branch keeps moving. */
export function commitSha(): { sha: string; dirty: boolean } {
  try {
    const sha = execSync("git rev-parse HEAD", { cwd: import.meta.dir, encoding: "utf8" }).trim();
    const dirty = execSync("git status --porcelain -- .", { cwd: `${import.meta.dir}/../..`, encoding: "utf8" }).trim().length > 0;
    return { sha, dirty };
  } catch { return { sha: "unknown", dirty: false }; }
}

/** A stand-in for Flock's web search (offline: no search service). It answers every search with no results, so a firm gap's
 *  suggest call runs on the model's own knowledge, as it does on a Flock with search when nothing is found; every search asked is
 *  kept in `asked` for the report ("web search stubbed: n searches"). */
export function stubSearch(): WebSearch & { asked: WebSearchRequest[] } {
  const asked: WebSearchRequest[] = [];
  const s = Object.assign(async (req: WebSearchRequest): Promise<WebSearchResult> => { asked.push(req); return { ok: true, results: [] }; }, { asked });
  return s;
}
