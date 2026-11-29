// The setup's own routes: status (Flock reads it each setup turn), and the person's yes or skip. The agent reaches them as
// the operations status, setup_confirm and setup_skip (agentOps.ts).
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import type { Route } from "../search/ops";
import { setupStatus } from "./status";
import { confirmKeys, skipKey } from "./items";
import { who } from "../route/routes";

export const SETUP_ROUTES: Record<string, Route> = {
  status: (p) => ({ method: "POST", path: "/api/setup/status", body: p }),
  setup_confirm: (p) => ({ method: "POST", path: "/api/setup/confirm", body: { keys: p.keys } }),
  setup_skip: (p) => ({ method: "POST", path: "/api/setup/skip", body: { key: p.key } }),
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any>> => {
  try { const b = await c.req.json(); return b && typeof b === "object" ? b as Record<string, any> : {}; } catch { return {}; }
};

export function setupRoutes(hono: Hono<any>, kit: Kit) {
  // status { person? }: the same for everyone on the trip.
  hono.post("/api/setup/status", (c) => c.json(setupStatus(kit)));
  hono.post("/api/setup/confirm", async (c) => {
    const res = confirmKeys(kit, (await readJson(c)).keys, who((n) => c.req.header(n)).by);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/setup/skip", async (c) => {
    const res = skipKey(kit, (await readJson(c)).key, who((n) => c.req.header(n)).by);
    return c.json(res, res.ok ? 200 : 400);
  });
}
