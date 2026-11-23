// The app's operations for its agent (flock.app.json agentInterface.operations): each is a thin door onto the app's own
// route, called as the agent (x-flock-agent), so validation and change events stay in one place.
import type { Hono } from "hono";
import type { OpHandler } from "@flock/app-sdk";
import { SEARCH_ROUTES, type Call, type Route } from "./search/ops";

export const ROUTES: Record<string, Route> = { ...SEARCH_ROUTES };

export const OPERATION_NAMES = Object.keys(ROUTES);

export function agentOps(hono: () => Hono<any>): Record<string, OpHandler> {
  const call = async (agentId: string | null, c: Call) => {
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
      const res = await call(ctx.agentId, c);
      if (res.status >= 400) return { error: res.body?.say ?? res.body?.error ?? "refused", code: "APP_REFUSED", status: res.status, detail: res.body };
      return res.body;
    };
  }
  return ops;
}
