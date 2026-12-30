// One Gmail search's results view, opened and read. Imported by the scripts that list a search (searchEmails, listInbox with
// a query); no entrypoint of its own.
import { urlencode, persistentCreate, persistentClose } from "../../_shared/_google_helpers";
import { gmailViewUrl, pollInPageScript, parsePollResult, searchViewReadyExpr } from "./_gmailNav";

/** How long the results may take to show: with the page's own load before it, inside the callers' timeoutMs (manifest.json). */
const RESULTS_WAIT_MS = 50_000;
/** What the platform gives the script beyond its own wait, so that it answers "not ready" itself. */
const READ_GRACE_MS = 3_000;

/**
 * The URL for a search view. `gmailViewUrl`, not a bare `#search/...`: a
 * persistent session reuses its page, and two URLs differing only in the
 * fragment are ONE document to `page.goto` -- it resolves immediately and the
 * scrape reads whatever search was on screen before (see _gmailNav.ts).
 */
export function searchViewUrl(query: string, nonce: string | number = Date.now()): string {
  return gmailViewUrl(`#search/${urlencode(query)}`, nonce);
}

/** The in-page wait for `query`'s own results (never another view's rows still on screen), then `resultExpr`. */
export function searchReadScript(query: string, resultExpr: string, waitMs = RESULTS_WAIT_MS): string {
  return pollInPageScript(searchViewReadyExpr(query), resultExpr, waitMs);
}

/**
 * Opens `query`'s results and reads `resultExpr` there. ONE wait, for the results themselves: a fast page answers as soon as
 * they show, and on a slow connection every part of Gmail's start may use what the others left. `ready: false`: they never
 * showed, which is not a search with no results.
 */
export async function readSearch(query: string, resultExpr: string): Promise<{ ready: boolean; result: string | null }> {
  let psId = "";
  try {
    const opened = await persistentCreate(searchViewUrl(query), [
      { action: "evaluate", script: searchReadScript(query, resultExpr), delay: RESULTS_WAIT_MS + READ_GRACE_MS },
    ]);
    psId = opened?.persistentSessionId || "";
    return parsePollResult<string>(opened?.content);
  } finally {
    if (psId) await persistentClose(psId).catch(() => {});
  }
}

/** What a search that never showed its results is told as. */
export const searchUnfinished = (query: string): string =>
  `Gmail search for "${query}" did not finish rendering: refusing to report it as no results.`;
