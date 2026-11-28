import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { stopDates } from "./nights";
import { setRoute, changeRoute, routeView, changesSince } from "./ops";

/** Who wrote: an agent op carries x-flock-agent (agentOps.ts); anything else is the person. */
const who = (get: (n: string) => string | undefined): { actor: "person" | "agent"; by: string } => {
  const a = get("x-flock-agent")?.trim(); if (a) return { actor: "agent", by: `agent:${a}` };
  const u = get("x-flock-user")?.trim();
  return { actor: "person", by: u ? `user:${u}` : "app" };
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<unknown> => { try { return await c.req.json(); } catch { return null; } };

export function routeRoutes(hono: Hono<any>, kit: Kit) {
  hono.get("/api/route", (c) => {
    const rows = routeView(kit);
    const start = rows.find((r) => r.type === "start"), end = rows.find((r) => r.type === "end");
    const from = start?.depart_at ?? start?.arrive_at, to = end?.arrive_at ?? end?.depart_at;
    return c.json({ rows, stops: from && to ? stopDates(rows, from, to) : {} });
  });
  hono.post("/api/route", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the route as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const res = setRoute(kit, body, w.actor, w.by);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/route/change", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the change as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const res = changeRoute(kit, body, w.actor, w.by);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.get("/api/route/changes", (c) => c.json({ changes: changesSince(kit, c.req.query("since") ?? "") }));
}
