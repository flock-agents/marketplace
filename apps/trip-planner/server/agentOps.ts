// The app's operations for its agent: each is a thin door onto the app's own route (planner pattern), so validation
// stays in one place and every write is stamped as the agent's. The full guide is the `guide` operation.
import type { Hono } from "hono";
import type { OpHandler } from "@flock/app-sdk";
import guide from "./agent-guide.md" with { type: "text" };
import { SEARCH_ROUTES, type Call, type Route } from "./search/ops";
import { ROUTE_ROUTES } from "./route/ops";
import { DAYS_ROUTES } from "./days/ops";
import { SETUP_ROUTES } from "./setup/routes";

/** Each operation: where it goes in the app's own API. */
export const ROUTES: Record<string, Route> = {
  add_booking: (p) => ({ method: "POST", path: "/api/bookings/import", body: p }),
  record_status: (p) => ({ method: "POST", path: "/api/status", body: p }),
  set_trip_name: (p) => ({ method: "POST", path: "/api/trip-name", body: { name: p.name } }),
  ...SEARCH_ROUTES,
  ...ROUTE_ROUTES,
  ...DAYS_ROUTES,
  ...SETUP_ROUTES,
};

type Multi = (p: Record<string, unknown>, call: (c: Call) => Promise<{ status: number; body: any }>) => Promise<unknown>;
const MULTI: Record<string, Multi> = {
  guide: async () => ({ guide }),
};

/** The operation names, for the manifest test: every declared operation has a handler. */
export const OPERATION_NAMES = [...Object.keys(ROUTES), ...Object.keys(MULTI)];

export function agentOps(hono: () => Hono<any>): Record<string, OpHandler> {
  const caller = (agentId: string | null) => async (c: Call) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (agentId) headers["x-flock-agent"] = agentId;
    const res = await hono().request(c.path, { method: c.method, headers, body: c.body === undefined ? undefined : JSON.stringify(c.body) });
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* a non-JSON answer is passed on as text */ }
    return { status: res.status, body: body as any };
  };
  const ops: Record<string, OpHandler> = {};
  for (const [name, route] of Object.entries(ROUTES)) {
    ops[name] = async (payload, ctx) => {
      const c = route(payload ?? {});
      if ("error" in c) return c;
      const res = await caller(ctx.agentId)(c);
      // The app's own refusal is its `say` line: passed on word for word.
      if (res.status >= 400) return { error: typeof res.body === "object" && res.body ? (res.body.say ?? res.body.reason ?? res.body.error ?? "refused") : String(res.body), code: "APP_REFUSED", status: res.status, detail: res.body };
      return res.body;
    };
  }
  for (const [name, run] of Object.entries(MULTI)) ops[name] = (payload, ctx) => run(payload ?? {}, caller(ctx.agentId)) as Promise<unknown>;
  return ops;
}
