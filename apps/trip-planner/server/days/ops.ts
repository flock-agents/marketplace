import type { Route } from "../search/ops";

/** The days' agent operations: thin doors onto the days routes. */
export const DAYS_ROUTES: Record<string, Route> = {
  activity_booked: (p) => {
    if (typeof p.activity_id !== "string" || !p.activity_id) return { error: "activity_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/activities/${encodeURIComponent(p.activity_id)}/booked`, body: { booking_id: p.booking_id } };
  },
};
