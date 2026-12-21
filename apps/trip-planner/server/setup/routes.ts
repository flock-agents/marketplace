// The setup's own routes: status (Flock reads it each setup turn), and the person's yes or skip. The agent reaches them as
// the operations status, setup_confirm and setup_skip (agentOps.ts).
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import type { Route } from "../search/ops";
import { setupStatus, shareStatus } from "./status";
import { confirmKeys, recordAsks, skipKey, syncOwnStays, turnOf } from "./items";
import { who } from "../route/routes";
import { applySetup, type SetupModel } from "./apply";
import { tripTitleOf } from "../trip-name";
import { tripRoute } from "../route/ops";
import { finderOf } from "../route/find";
import { nothingToBook } from "../route/held";

export const SETUP_ROUTES: Record<string, Route> = {
  status: (p) => ({ method: "POST", path: "/api/setup/status", body: p }),
  setup_confirm: (p) => ({ method: "POST", path: "/api/setup/confirm", body: { keys: p.keys } }),
  setup_skip: (p) => ({ method: "POST", path: "/api/setup/skip", body: { key: p.key } }),
  apply_setup: (p) => ({ method: "POST", path: "/api/setup/apply", body: { transcript: p.transcript } }),
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any>> => {
  try { const b = await c.req.json(); return b && typeof b === "object" ? b as Record<string, any> : {}; } catch { return {}; }
};

export type SetupDeps = { model?: SetupModel; now?: () => Date; /** The app's own path ("/a/<id>"), for the dashboard's link. */ basePath?: string };

/** What to do with the closing facts; `link` is the only thing in them that is passed on as it is. */
const CLOSING_NOTE = "The setup is done, and the family does not know it yet. Tell them what helps, in your own words, in this chat: what happens now, and that the trip has a dashboard with its link (the link exactly as given, with nothing after it).";
const CLOSING_NOTE_SEARCHING = `${CLOSING_NOTE} The app is finding options for what is not booked: a minute or so for flights and stays, longer for trains. Any that are found reach you as news; when none are, no news comes, so promise neither options nor a time, and look for none yourself. get_route shows where each part stands.`;
/** Every leg and stay of this trip's own route has nothing to book: the closing save's find searches nothing. With no route
 *  of its own yet, the find builds one from the brief and searches it. */
export function nothingToSearch(kit: Kit): boolean {
  const rows = tripRoute(kit).filter((r) => r.type === "leg" || r.type === "stop");
  return rows.length > 0 && rows.every((r) => nothingToBook(r));
}
/** The facts the save that closes the setup answers (batch live 35895 f): the agent tells the family what helps. A trip with
 *  everything booked (live 35871, Varkala) has nothing to search, so none of it promises options. */
export function closingFacts(kit: Kit, basePath?: string) {
  const name = (kit.settings.get<string>("trip_name") ?? "").trim() || tripTitleOf(kit, tripRoute(kit)) || "trip";
  const base = (basePath ?? `/a/${kit.ctx.appId}`).replace(/\/+$/, "");
  const booked = nothingToSearch(kit);
  return {
    trip: name, everything_booked: booked, finding_options: !booked,
    dashboard: { holds: booked ? "the route, bookings and things to do" : "the route, stays and travel options", link: `${base}/?flock_scope=app#/route` },
    note: booked ? CLOSING_NOTE : CLOSING_NOTE_SEARCHING,
  };
}

export function setupRoutes(hono: Hono<any>, kit: Kit, deps: SetupDeps = {}) {
  // status { person? }: the same for everyone on the trip.
  // A status the agent is shown (Flock's setup-focus block, the status op, a save's setup_now) asks what it lists, from now: a
  // confirm or skip counts only from the person's reply after that. A peek (before a save, to see whether it closes) asks nothing.
  hono.post("/api/setup/status", async (c) => {
    const body = (await readJson(c)) as { peek?: unknown; shown?: unknown; person?: unknown };
    const { asked, ...st } = setupStatus(kit);
    if ((body.peek !== true || body.shown === true) && asked?.length) recordAsks(kit, asked);
    return c.json({ ...st, ...shareStatus(kit, body.person) });
  });
  // The closing facts (agentOps adds them to the save that closed the setup).
  hono.get("/api/setup/closing", (c) => c.json(closingFacts(kit, deps.basePath)));
  // The save that closes the setup (its last needed item confirmed or skipped) finds for the whole trip, once (spec rev 3 §4).
  const wasDone = () => setupStatus(kit).done;
  const closed = (was: boolean, by?: string) => finderOf(kit)?.afterSetupSave(was, by);
  hono.post("/api/setup/confirm", async (c) => {
    const was = wasDone();
    const w = who((n) => c.req.header(n)).by;
    const res = confirmKeys(kit, (await readJson(c)).keys, w, turnOf((n) => c.req.header(n), c.req.raw));
    if (res.ok) { syncOwnStays(kit, w); closed(was, w); }
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/setup/skip", async (c) => {
    const was = wasDone();
    const w = who((n) => c.req.header(n)).by;
    const res = skipKey(kit, (await readJson(c)).key, w, turnOf((n) => c.req.header(n), c.req.raw));
    if (res.ok) { syncOwnStays(kit, w); closed(was, w); }
    return c.json(res, res.ok ? 200 : 400);
  });
  // apply_setup { transcript }: the setup chat read for answers not saved yet; the person's own words, so confirmed.
  hono.post("/api/setup/apply", async (c) => {
    const headers: Record<string, string> = {};
    for (const h of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(h); if (v) headers[h] = v; }
    const today = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
    const was = wasDone();
    const res = await applySetup(hono, kit, deps.model, await readJson(c), headers, today);
    if (res.ok) { syncOwnStays(kit, who((n) => c.req.header(n)).by); closed(was, who((n) => c.req.header(n)).by); }
    return c.json(res, res.ok ? 200 : 400);
  });
}
