// Who is viewing, as Flock's proxy SIGNED it (Flock viewer-sig.ts). The proxy stamps a signed-in person's page request with
// X-Flock-User, X-Flock-Role and X-Flock-Viewer-Ts / X-Flock-Viewer-Sig (an HMAC of appId|viewer|ts with Flock's own key). The
// plain headers alone are no proof: the app listens on loopback, and anything on the machine can reach its port with them.
// The app never holds the key, so every route that reads or changes the person's own data (their voice, "Delete my mail
// data", their reading switch) asks Flock: POST /api/apps/:appId/viewer-check answers 200 { person } only when the signature
// is the proxy's, fresh, for this app, and names the person whose copy this is. Anything else is refused (403).
import type { Context } from "hono";
import { createTransport, readAppEnv, type Result } from "@flock/app-sdk";
import { person } from "./voice";

/** The proxy's signature of the viewer, as it stamped the page's request. */
export interface ViewerSig { viewer: string; ts: number; sig: string }

/** The person, with the proxy's signature, as the headers carry them; null for an agent, a shared viewer, nobody, or no signature. */
export function signedViewer(c: Context): ViewerSig | null {
  const viewer = person(c);
  const ts = Number(c.req.header("x-flock-viewer-ts"));
  const sig = (c.req.header("x-flock-viewer-sig") ?? "").trim();
  return viewer && Number.isFinite(ts) && ts > 0 && sig ? { viewer, ts, sig } : null;
}

/** Flock's word on a signature. Default: Flock's route, with the app's own token. */
export type ViewerCheck = (sig: ViewerSig) => Promise<Result<{ person?: unknown }>>;

const flockCheck: ViewerCheck = (viewerSig) => {
  const env = readAppEnv();
  return createTransport(env).request("POST", `/api/apps/${encodeURIComponent(env.appId)}/viewer-check`, { viewerSig });
};
let check: ViewerCheck = flockCheck;
/** Tests: Flock's answer; null restores the real route. */
export function _setViewerCheckForTesting(fn: ViewerCheck | null): void { check = fn ?? flockCheck; }

const UNAVAILABLE = "This Flock can't confirm it's you. Update Flock, then try again.";

/** The copy's own person, when the request is signed for them; else the answer to send (403, or 503 when Flock can't say). */
export async function ownPerson(c: Context, notYours: string): Promise<{ person: string } | { refusal: Response }> {
  const sig = signedViewer(c);
  if (!sig) return { refusal: c.json({ error: notYours }, 403) };
  const r = await check(sig);
  if (r.ok && typeof r.data?.person === "string" && r.data.person) return { person: r.data.person };
  // Unpaired, or a Flock without the check: nobody is let in, and the page says why.
  if (!r.ok && (r.skipped === true || r.status === 404)) return { refusal: c.json({ error: UNAVAILABLE }, 503) };
  if (r.ok || r.status === 403) return { refusal: c.json({ error: notYours }, 403) };
  // Flock unreachable or failing: still nobody is let in.
  return { refusal: c.json({ error: "That did not work. Try again." }, 502) };
}
