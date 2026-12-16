import { timesOfDay, type BeforeWrite } from "@flock/app-kit";

/** The kit's `beforeWrite` for this app: every plan write through `/api/_data/plan` (the pages, the chat, an agent) keeps its
 *  time as 24h HH:MM ("9:30" is kept as "09:30", "7.30 pm" as "19:30"), so each day sorts by time, as the 1.1 Add form did.
 *  Anything that is not a time is kept as typed. */
export const normalisePlanTimes: BeforeWrite = (table, write) => (table === "plan" ? timesOfDay(write, ["time"]) : write);
