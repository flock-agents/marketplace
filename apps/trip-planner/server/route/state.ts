import type { RouteRow, RowEvent, RowStatus } from "./types";

// A leg counts as chosen once it is to book, being booked, or booked.
const CHOSEN: RowStatus[] = ["book", "booking", "done"];

// Pure and total: an event that does not apply to the current status leaves it unchanged.
export function nextStatus(row: RouteRow, event: RowEvent, ctx: { currentDates: string }): RowStatus {
  const s = row.status;
  switch (event.kind) {
    case "find":
      return s === "todo" || s === "options" || s === "no_answer" ? "searching" : s;
    case "options_added":
      if (event.forDates !== ctx.currentDates) return s;
      return s === "todo" || s === "searching" || s === "options" || s === "no_answer" ? "options" : s;
    case "none_found":
      if (event.forDates !== ctx.currentDates) return s;
      return s === "searching" || s === "no_answer" ? "todo" : s;
    case "choose":
      return s === "options" ? "book" : s;
    case "change":
      return s === "book" || s === "done" || s === "clash" ? "options" : s;
    case "book":
      return s === "book" ? "booking" : s;
    case "booked":
      // A clash ends when the agent records the row booked again (after fix-clash).
      return s === "booking" || s === "clash" ? "done" : s;
    case "nights_changed":
      // Booked, or being booked: what is (being) bought no longer matches. To book stays to book (the agent re-checks the price).
      return s === "done" || s === "booking" ? "clash" : s;
    case "dates_fit":
      return s === "clash" && !!row.booking_id ? "done" : s;
    case "timeout":
      return s === "searching" || s === "booking" ? "no_answer" : s;
  }
}

// True until both legs around the stop are chosen. A missing neighbouring leg does not block.
export function blockedStay(rows: RouteRow[], stopId: string): boolean {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  const i = sorted.findIndex((r) => r.id === stopId);
  if (i < 0) return true;
  return [sorted[i - 1], sorted[i + 1]].some((n) => n && n.type === "leg" && !CHOSEN.includes(n.status));
}
