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
  set_trip_name: (p) => ({ method: "POST", path: "/api/trip-name", body: { name: p.name, ...(p.auto === true && { auto: true }) } }),
  // Flock's receive call (manifest "receives"): an Email Desk push's items, worked out in code (receive.ts).
  booking_changed: (p) => ({ method: "POST", path: "/api/booking-changed", body: p }),
  // The stay-details job's answer for one route row (the Compare stays page).
  add_stay_details: (p) => {
    if (typeof p.row_id !== "string" || !p.row_id) return { error: "row_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/compare/${encodeURIComponent(p.row_id)}/details-in`, body: { items: Array.isArray(p.items) ? p.items : [], done: p.done === true } };
  },
  compare_stays: () => ({ method: "GET", path: "/api/compare" }),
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
  const caller = (agentId: string | null, askerAt?: unknown) => async (c: Call) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (agentId) headers["x-flock-agent"] = agentId;
    // When the person's own message started this turn (Flock's ctx.askerMessageAt): the setup's confirms and skips need it.
    if (typeof askerAt === "string" || typeof askerAt === "number") headers["x-flock-asker-message-at"] = String(askerAt);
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
      const asker = (ctx as { askerMessageAt?: unknown }).askerMessageAt;
      const call = caller(ctx.agentId, asker);
      // shown: this status goes back to the agent as setup_now, so what it lists counts as asked from now.
      const peek = (shown = false) => call({ method: "POST", path: "/api/setup/status", body: { peek: true, ...(shown && { shown: true }) } }).then((r) => (r.status === 200 ? r.body as { done?: boolean; focus?: string } : null)).catch(() => null);
      const closes = SETUP_SAVES.has(name) || name === "apply_setup";
      const wasDone = closes ? (await peek())?.done === true : true;
      const res = await call(c);
      // The app's own refusal is its `say` line: passed on word for word.
      if (res.status >= 400) return { error: typeof res.body === "object" && res.body ? (res.body.say ?? res.body.reason ?? res.body.error ?? "refused") : String(res.body), code: "APP_REFUSED", status: res.status, detail: res.body };
      // A save while the setup is open answers with the setup as it stands after it (Task 6 sim): the turn's setup-focus
      // block was read before the save, and a booking just added changes what is still needed.
      if (closes && res.body && typeof res.body === "object" && !Array.isArray(res.body)) {
        const st = await peek(SETUP_SAVES.has(name));
        // The save that closed the setup (batch live 35895 f): a line to send at once; the intro comes with status later.
        if (st?.done && !wasDone) {
          const closing = await call({ method: "GET", path: "/api/setup/closing" }).catch(() => null);
          if (closing?.status === 200 && closing.body && typeof closing.body === "object") return { ...res.body, ...(closing.body as Record<string, unknown>) };
        }
        if (st && !st.done && st.focus && SETUP_SAVES.has(name)) return { ...res.body, setup_now: `The setup as it stands after this save (ask from this, not from an earlier setup-focus block, unless your setup-focus block says you already asked and nobody has replied):\n${st.focus}` };
      }
      return res.body;
    };
  }
  for (const [name, run] of Object.entries(MULTI)) ops[name] = (payload, ctx) => run(payload ?? {}, caller(ctx.agentId, (ctx as { askerMessageAt?: unknown }).askerMessageAt)) as Promise<unknown>;
  return ops;
}
