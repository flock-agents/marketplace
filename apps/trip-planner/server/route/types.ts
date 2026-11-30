export type RouteMode = "fly" | "train" | "bus" | "drive" | "ferry" | "walk";
export type RowStatus = "todo" | "searching" | "options" | "book" | "booking" | "done" | "later" | "clash" | "no_answer";

export type RouteRow = {
  id: string;
  seq: number;
  type: "start" | "leg" | "stop" | "end";
  place: string | null;
  nights: number | null;
  depart_at: string | null;
  arrive_at: string | null;
  mode: RouteMode | null;
  status: RowStatus;
  chosen_id: string | null;
  booking_id: string | null;
  /** While searching or booking: when the agent's answer is due (ISO). Past it the row reads no_answer. */
  deadline_at?: string | null;
  /** A stay: the dates it was booked, or sent to be booked, for ("from|to"). What a moved route is checked against. */
  held_dates?: string | null;
  /** The agent's find came back empty: its one-line note why ("" with none). Cleared by the next find or options. */
  none_found?: string | null;
  /** A stop's landmark photo link (https). */
  photo?: string | null;
  /** The dates that note was for (for_dates); the route read drops the note once the row's dates are others. */
  none_found_for?: string | null;
};

export type RowEvent =
  | { kind: "find" }
  | { kind: "options_added"; forDates: string }
  /** The agent searched and found nothing for these dates. */
  | { kind: "none_found"; forDates: string }
  | { kind: "choose"; candidateId: string }
  | { kind: "change" }
  | { kind: "book" }
  | { kind: "booked"; bookingId: string }
  /** The row's dates no longer match what it was booked (or is being booked) for. */
  | { kind: "nights_changed" }
  /** A booked stay's dates match what was booked again. */
  | { kind: "dates_fit" }
  | { kind: "timeout" };
