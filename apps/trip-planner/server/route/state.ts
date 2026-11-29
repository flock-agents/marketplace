import type { RouteRow, RowEvent, RowStatus } from "./types";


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
