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
};

export type RowEvent =
  | { kind: "find" }
  | { kind: "options_added"; forDates: string }
  | { kind: "choose"; candidateId: string }
  | { kind: "change" }
  | { kind: "book" }
  | { kind: "booked"; bookingId: string }
  | { kind: "nights_changed" }
  | { kind: "timeout" };
