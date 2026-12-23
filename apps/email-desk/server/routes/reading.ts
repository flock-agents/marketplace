// The person's switch "Read new mail automatically" on the app's own page (Flock spec 2026-12-24 stop automatic reading;
// owner 24 Dec: "via their own chat or the /apps page email desk settings page"): `GET /api/reading` answers `{ on }`,
// `PUT /api/reading { on }` changes it. The flag is Flock's, per person (the same one their Personal Assistant switches when
// they say "stop reading my email"): this route asks Flock's GET / PUT /api/apps/:appId/email-reading with the app's own
// token, passing on unchanged the proxy's signature of who is viewing (X-Flock-User, X-Flock-Viewer-Ts, X-Flock-Viewer-Sig).
// The headers alone are no proof (anything on the machine can reach this port with them): Flock checks the signature and
// answers only for the person whose copy this is (403 otherwise). Here an agent, a shared viewer, nobody, or a request with
// no signature is refused first (routes/voice.ts person()).
import { Hono } from "hono";
import { createTransport, readAppEnv, type Result } from "@flock/app-sdk";
import { person } from "./voice";

const NOT_YOURS = "Only you can change this here.";
const NOT_AVAILABLE = "This Flock can't change this here yet. Tell your Personal Assistant \"stop reading my email\" instead.";
const TRY_AGAIN = "That did not work. Try again.";

/** The proxy's signature of the viewer, as it stamped the page's request (Flock viewer-sig.ts). */
export interface ViewerSig { viewer: string; ts: number; sig: string }

/** Flock's answer for this copy's own person. Default: Flock's route, with the app's own token. */
export type ReadingCall = (method: "GET" | "PUT", viewerSig: ViewerSig, on?: boolean) => Promise<Result<{ on?: unknown }>>;

const flockReading: ReadingCall = (method, viewerSig, on) => {
  const env = readAppEnv();
  const path = `/api/apps/${encodeURIComponent(env.appId)}/email-reading`;
  const t = createTransport(env);
  if (method === "PUT") return t.request("PUT", path, { viewerSig, on });
  const q = new URLSearchParams({ viewer: viewerSig.viewer, ts: String(viewerSig.ts), sig: viewerSig.sig });
  return t.request("GET", `${path}?${q}`);
};

/** The person the proxy vouched for, with its signature; null for an agent, a shared viewer, nobody, or no signature. */
function signedViewer(c: import("hono").Context): ViewerSig | null {
  const viewer = person(c);
  const ts = Number(c.req.header("x-flock-viewer-ts"));
  const sig = (c.req.header("x-flock-viewer-sig") ?? "").trim();
  return viewer && Number.isFinite(ts) && ts > 0 && sig ? { viewer, ts, sig } : null;
}

export function readingRoutes(call: ReadingCall = flockReading): Hono {
  const app = new Hono();

  const answer = (c: import("hono").Context, r: Result<{ on?: unknown }>) => {
    if (r.ok) return typeof r.data?.on === "boolean" ? c.json({ on: r.data.on }) : c.json({ error: TRY_AGAIN }, 502);
    // Not paired, or a Flock without the route.
    if (r.skipped === true || r.status === 404) return c.json({ error: NOT_AVAILABLE }, 503);
    if (r.status === 403) return c.json({ error: NOT_YOURS }, 403);
    return c.json({ error: TRY_AGAIN }, 502);
  };

  app.get("/api/reading", async (c) => {
    const who = signedViewer(c);
    if (!who) return c.json({ error: NOT_YOURS }, 403);
    return answer(c, await call("GET", who));
  });

  app.put("/api/reading", async (c) => {
    const who = signedViewer(c);
    if (!who) return c.json({ error: NOT_YOURS }, 403);
    const body = await c.req.json().catch(() => null) as { on?: unknown } | null;
    if (typeof body?.on !== "boolean") return c.json({ error: "on is true or false" }, 400);
    return answer(c, await call("PUT", who, body.on));
  });

  return app;
}
