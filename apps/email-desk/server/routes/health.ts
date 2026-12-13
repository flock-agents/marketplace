// GET /api/health, the health Flock reads from a kit app (its install waits on it, app-install.ts waitHealthy). Email Desk keeps
// its own store (store.ts) and has no kit tables, so its schema is always "ok" and there is never an import. `appId` names this
// copy, so Flock never takes another process on the port for it.
import { Hono } from "hono";

export function healthRoutes(appId: string): Hono {
  return new Hono().get("/api/health", (c) => c.json({ ok: true, schema: "ok", import: "none", appId }));
}
