// The search lane's agent operations: thin doors onto this lane's routes (same Route shape as the planner's agentOps).
export type Call = { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; body?: unknown };
export type Route = (p: Record<string, unknown>) => Call | { error: string; code: string; status: number };

export const SEARCH_ROUTES: Record<string, Route> = {
  set_brief: (p) => ({ method: "POST", path: "/api/brief", body: p }),
};
