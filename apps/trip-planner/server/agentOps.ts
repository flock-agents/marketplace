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
  // Flock's receive call (manifest "receives"): an Email Desk push's items, worked out in code (receive.ts).
  booking_changed: (p) => ({ method: "POST", path: "/api/booking-changed", body: p }),
  ...SEARCH_ROUTES,
  ...ROUTE_ROUTES,
  ...DAYS_ROUTES,
  ...SETUP_ROUTES,
};

/** The writes that change what the setup still needs. */
const SETUP_SAVES = new Set(["set_route", "set_brief", "add_booking", "change_route", "setup_confirm", "setup_skip"]);

type Multi = (p: Record<string, unknown>, call: (c: Call) => Promise<{ status: number; body: any }>) => Promise<unknown>;
const MULTI: Record<string, Multi> = {
  guide: async () => ({ guide }),
};

/** The operation names, for the manifest test: every declared operation has a handler. */
export const OPERATION_NAMES = [...Object.keys(ROUTES), ...Object.keys(MULTI)];

export function agentOps(hono: () => Hono<any>): Record<string, OpHandler> {
  // The agent turn the call is made in (SDK 0.8.1 ctx.turnId, Flock's x-flock-turn-id) goes on to the route: the setup's
  // status keys "already asked" on it.
  const caller = (agentId: string | null, turnId?: string) => async (c: Call) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (agentId) headers["x-flock-agent"] = agentId;
    if (turnId) headers["x-flock-turn-id"] = turnId;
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
      const res = await caller(ctx.agentId, ctx.turnId)(c);
      // The app's own refusal is its `say` line: passed on word for word.
      if (res.status >= 400) return { error: typeof res.body === "object" && res.body ? (res.body.say ?? res.body.reason ?? res.body.error ?? "refused") : String(res.body), code: "APP_REFUSED", status: res.status, detail: res.body };
      // A save while the setup is open answers with the setup as it stands after it (Task 6 sim): the turn's setup-focus
      // block was read before the save, and a booking just added changes what is still needed.
      if (SETUP_SAVES.has(name) && res.body && typeof res.body === "object" && !Array.isArray(res.body)) {
        const now = await caller(ctx.agentId)({ method: "POST", path: "/api/setup/status", body: { peek: true } }).catch(() => null);
        const st = now?.status === 200 ? now.body as { done?: boolean; focus?: string } : null;
        if (st && !st.done && st.focus) return { ...res.body, setup_now: `The setup as it stands after this save (ask from this, not from an earlier setup-focus block):\n${st.focus}` };
      }
      return res.body;
    };
  }
  for (const [name, run] of Object.entries(MULTI)) ops[name] = (payload, ctx) => run(payload ?? {}, caller(ctx.agentId)) as Promise<unknown>;
  return ops;
}
