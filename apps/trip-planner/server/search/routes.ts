import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { readBrief, setBrief, missingForStay, missingForTravel } from "./brief";

/** Later tasks add their injected dependencies here (api, geocode, ...). */
export interface SearchDeps {}

/** Who wrote: the agent, the signed-in person, or the app, as the kit stamps it. */
const by = (get: (n: string) => string | undefined) => {
  const a = get("x-flock-agent")?.trim(); if (a) return `agent:${a}`;
  const u = get("x-flock-user")?.trim(); if (u) return `user:${u}`;
  return "app";
};

export function mountBriefRoutes(hono: Hono<any>, kit: Kit) {
  hono.get("/api/brief", (c) => {
    const b = readBrief(kit);
    return c.json({ brief: b, missing: { stay: missingForStay(b), travel: missingForTravel(b) } });
  });
  hono.post("/api/brief", async (c) => {
    let body: unknown = null;
    try { body = await c.req.json(); } catch { /* an empty or broken body is refused below */ }
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the brief as JSON." }, 400);
    const res = setBrief(kit, body, by((n) => c.req.header(n)));
    return c.json(res, res.ok ? 200 : 400);
  });
}

/** Everything the search lane serves. */
export function searchRoutes(hono: Hono<any>, kit: Kit, _deps: SearchDeps = {}) {
  mountBriefRoutes(hono, kit);
}
