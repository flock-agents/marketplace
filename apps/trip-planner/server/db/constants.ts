// Plain constants, no imports: both the server schema and the browser pages read these.
export const STOP_KINDS = ["flight", "train", "transit", "stay", "activity", "food"] as const;
export const COORD_KINDS = ["exact", "approximate", "none"] as const;
export const STOP_STATUSES = ["planned", "changed", "cancelled"] as const;
export const BOOKING_KINDS = ["flight", "train", "stay", "other"] as const;
export const BOOKING_STATUSES = ["booked", "changed", "cancelled"] as const;
export const BOOKING_SOURCES = ["chat", "email", "pnr"] as const;
export const CHECK_STATUSES = ["on_time", "delayed", "cancelled", "rescheduled", "unknown"] as const;

/** The app's owner-facing settings: passed to mountKit and repeated without checks in flock.app.json "settings". */
export const SETTINGS = [
  { key: "destination", type: "string" as const, default: "", scope: "owner" as const, learnable: true,
    label: "Main town of the trip, used when a place cannot be found" },
  { key: "timezone", type: "string" as const, default: "Asia/Kolkata", scope: "owner" as const,
    label: "Time zone used for \"now\"" },
  { key: "trip_name", type: "string" as const, default: "", scope: "owner" as const, learnable: true,
    label: "The trip's name, short and warm (\"Eurotrip in summer\", \"Christmas in Varkala\"); never a list of places" },
  { key: "currency", type: "string" as const, default: "INR", scope: "owner" as const,
    label: "Currency prices are shown in (ISO code, e.g. INR); the agent is asked for prices in it" },
];

/** What a private table's route hint says (mountKit privateTables). */
export const PRIVATE_TABLES = {
  bookings: "write through POST <api>/bookings/import (operation add_booking)",
  places: "the app's geocode cache",
  status_checks: "write through operation record_status",
  brief: "the trip brief: GET/POST <api>/brief (operation set_brief)",
  search_runs: "server-only record of each search run",
  candidates: "server-only options a search found",
  rejections: "server-only options the family said no to",
  route_rows: "the trip's route: GET <api>/route; written through operations set_route and change_route",
  asks: "server-only record of asks the agent has not answered yet",
  change_log: "what changed on the route and who changed it; read through operation changes_since",
  calendar_pushes: "server-only outbox of the trip's items for the family's calendar",
  event_puts: "server-only outbox of the trip's items for Flock's event store",
  setup_items: "the trip's setup questions, known or confirmed: read through operation status; written through set_brief, set_route, setup_confirm and setup_skip",
  setup_asks: "when each setup question was asked: written by the setup routes",
};

/** The columns the server derives, never the page or an import. */
export const SERVER_COLUMNS = { stops: ["booking_id"] };
