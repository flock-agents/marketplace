// The search lane's agent operations: thin doors onto this lane's routes (same Route shape as the planner's agentOps).
export type Call = { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; body?: unknown };
export type Route = (p: Record<string, unknown>) => Call | { error: string; code: string; status: number };

export const SEARCH_ROUTES: Record<string, Route> = {
  set_brief: (p) => ({ method: "POST", path: "/api/brief", body: p }),
  search: (p) => ({ method: "POST", path: "/api/search", body: { kind: p.kind } }),
  add_candidates: (p) => {
    if (typeof p.run_id !== "string" || !p.run_id) return { error: "run_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/search/${encodeURIComponent(p.run_id)}/candidates`, body: { site: p.site, items: p.items, done: p.done, note: p.note } };
  },
  add_search_results: (p) => {
    if (typeof p.run_id !== "string" || !p.run_id) return { error: "run_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/search/${encodeURIComponent(p.run_id)}/results`, body: { search_id: p.search_id, kind: p.kind, data: p.data } };
  },
  add_details: (p) => {
    if (typeof p.run_id !== "string" || !p.run_id) return { error: "run_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/search/${encodeURIComponent(p.run_id)}/details`, body: { items: Array.isArray(p.items) ? p.items : [], done: p.done } };
  },
  suggest_activities: (p) => ({ method: "POST", path: "/api/activities/suggestions", body: { items: p.items } }),
};
