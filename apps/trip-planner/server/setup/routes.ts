// The setup's own routes: status (Flock reads it each setup turn), and the person's yes or skip. The agent reaches them as
// the operations status, setup_confirm and setup_skip (agentOps.ts).
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import type { Route } from "../search/ops";
import { setupStatus } from "./status";
import { confirmKeys, skipKey } from "./items";
import { who } from "../route/routes";
import { applySetup, type SetupModel } from "./apply";
import { tripTitleOf } from "../trip-name";
import { tripRoute } from "../route/ops";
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

export type SetupDeps = { model?: SetupModel; now?: () => Date; /** The app's own path ("/a/<id>"), for the dashboard's link. */ basePath?: string };

/** What the save that closes the setup answers (batch live 35895 f, the Meal Planner way): a line to send at once. */
export const CLOSING_SAY = "Give me a minute, I'm putting your trip together.";
export const CLOSING_INSTRUCTIONS = "Send say now, word for word. The app puts the trip's options into this chat itself when they are ready. Then, only in a person's own chat, never in the family group, call status once: it gives the trip's intro to send.";
export const INTRO_INSTRUCTIONS = "Send intro once, word for word, only in a person's own chat (a DM), never in the family group: there the options message alone goes.";
const INTRO_KEY = "setup-intro";

export function setupRoutes(hono: Hono<any>, kit: Kit, deps: SetupDeps = {}) {
  // status { person? }: the same for everyone on the trip.
  hono.post("/api/setup/status", async (c) => {
    const s = setupStatus(kit);
    // A save's own look (agentOps) hands nothing out.
    if ((await readJson(c)).peek === true || !s.done) return c.json(s);
    // Done, and the trip's options message is out (the setup's find said its line): the intro, once (f).
    const asked = (k: string) => kit.sqlite.query("SELECT base FROM asks WHERE key = ?").get(k) as { base?: string } | null;
    let find: { said?: boolean } | null = null;
    try { find = JSON.parse(asked("setup-find")?.base ?? "null"); } catch { find = null; }
    if (!find?.said || asked(INTRO_KEY)) return c.json(s);
    const at = new Date().toISOString();
    kit.sqlite.run("INSERT INTO asks (id, key, asked_at, base, created_at, updated_at, updated_by) VALUES (?, ?, ?, '[]', ?, ?, 'app')", [crypto.randomUUID(), INTRO_KEY, at, at, at]);
    const name = (kit.settings.get<string>("trip_name") ?? "").trim() || tripTitleOf(kit, tripRoute(kit)) || "trip";
    const base = (deps.basePath ?? `/a/${kit.ctx.appId}`).replace(/\/+$/, "");
    return c.json({ ...s, intro: `This is your ${name} dashboard: the route, stays and travel options in one place. Here it is: ${base}/?flock_scope=app#/route`, instructions: INTRO_INSTRUCTIONS });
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
