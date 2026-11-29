// The setup's own routes: status (Flock reads it each setup turn), and the person's yes or skip. The agent reaches them as
// the operations status, setup_confirm and setup_skip (agentOps.ts).
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import type { Route } from "../search/ops";
import { setupStatus, serveStatus } from "./status";
import { confirmKeys, skipKey } from "./items";
import { who } from "../route/routes";
import { applySetup, type SetupModel } from "./apply";
import { finderOf } from "../route/find";

export const SETUP_ROUTES: Record<string, Route> = {
  status: (p) => ({ method: "POST", path: "/api/setup/status", body: p }),
  setup_confirm: (p) => ({ method: "POST", path: "/api/setup/confirm", body: { keys: p.keys } }),
  setup_skip: (p) => ({ method: "POST", path: "/api/setup/skip", body: { key: p.key } }),
  apply_setup: (p) => ({ method: "POST", path: "/api/setup/apply", body: { transcript: p.transcript } }),
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any>> => {
  try { const b = await c.req.json(); return b && typeof b === "object" ? b as Record<string, any> : {}; } catch { return {}; }
};

export type SetupDeps = { model?: SetupModel; now?: () => Date };

export function setupRoutes(hono: Hono<any>, kit: Kit, deps: SetupDeps = {}) {
  // status { person? }: the same for everyone on the trip.
  // Served to Butler: what it asks is remembered, so a second turn with no reply between asks nothing again (6b sims s4).
  hono.post("/api/setup/status", async (c) => {
    // A save's own setup_now (agentOps) only looks: it is not a turn handing Butler what to ask.
    if ((await readJson(c)).peek === true) return c.json(setupStatus(kit));
    return c.json(serveStatus(kit, c.req.header("x-flock-turn-id")?.trim() || undefined));
  });
  // The save that closes the setup (its last needed item confirmed or skipped) finds for the whole trip, once (spec rev 3 §4).
  const wasDone = () => setupStatus(kit).done;
  const closed = (was: boolean, by?: string) => finderOf(kit)?.afterSetupSave(was, by);
  hono.post("/api/setup/confirm", async (c) => {
    const was = wasDone();
    const w = who((n) => c.req.header(n)).by;
    const res = confirmKeys(kit, (await readJson(c)).keys, w);
    if (res.ok) closed(was, w);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/setup/skip", async (c) => {
    const was = wasDone();
    const w = who((n) => c.req.header(n)).by;
    const res = skipKey(kit, (await readJson(c)).key, w);
    if (res.ok) closed(was, w);
    return c.json(res, res.ok ? 200 : 400);
  });
  // apply_setup { transcript }: the setup chat read for answers not saved yet; the person's own words, so confirmed.
  hono.post("/api/setup/apply", async (c) => {
    const headers: Record<string, string> = {};
    for (const h of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(h); if (v) headers[h] = v; }
    const today = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
    const was = wasDone();
    const res = await applySetup(hono, kit, deps.model, await readJson(c), headers, today);
    if (res.ok) closed(was, who((n) => c.req.header(n)).by);
    return c.json(res, res.ok ? 200 : 400);
  });
}
