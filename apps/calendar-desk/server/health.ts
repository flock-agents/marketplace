// Flock builds this app once per version and every copy shares that build (a kit app, assemble: true). Flock checks a kit
// app's health at GET /api/health: ok, its data ready ("schema": this app keeps its own store, so always "ok"), nothing to
// import, and the id of the copy answering, so a stranger on the port is never taken for it.
import { Hono } from "hono";

export function healthRoutes(appId: string): Hono {
  const routes = new Hono();
  routes.get("/api/health", (c) => c.json({ ok: true, schema: "ok", import: "none", appId }));
  return routes;
}
