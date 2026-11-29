// The search lane's agent operations: thin doors onto this lane's routes (same Route shape as the planner's agentOps).
export type Call = { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; body?: unknown };
export type Route = (p: Record<string, unknown>) => Call | { error: string; code: string; status: number };

export const SEARCH_ROUTES: Record<string, Route> = {
  set_brief: (p) => ({ method: "POST", path: "/api/brief", body: p }),
  search: (p) => ({ method: "POST", path: "/api/search", body: { kind: p.kind } }),
  add_candidates: (p) => {
    // Options for one route row (a row's Find button): filed under the row, for the dates the intent gave.
    if (typeof p.row_id === "string" && p.row_id) {
      return { method: "POST", path: `/api/route/${encodeURIComponent(p.row_id)}/candidates`, body: { for_dates: p.for_dates, items: p.items, ...(typeof p.note === "string" && { note: p.note }) } };
    }
    if (typeof p.run_id !== "string" || !p.run_id) return { error: "run_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/search/${encodeURIComponent(p.run_id)}/candidates`, body: { site: p.site, items: p.items, done: p.done, note: p.note } };
  },
  add_details: (p) => {
    if (typeof p.run_id !== "string" || !p.run_id) return { error: "run_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/search/${encodeURIComponent(p.run_id)}/details`, body: { items: Array.isArray(p.items) ? p.items : [], done: p.done } };
  },
  options: () => ({ method: "GET", path: "/api/options" }),
  suggest_activities: (p) => ({ method: "POST", path: "/api/activities/suggestions", body: { stop_id: p.stop_id, items: p.items, ...(typeof p.swap_for === "string" && { swap_for: p.swap_for }) } }),
};
