import type { ViewRow } from "./route-model";

/** One line of a stop's timeline as GET /api/days/:stopId sends it (the kit's DayPlanItem shape). */
export type ApiLine =
  | { type: "activity"; id: string; time: string; end?: string; title: string; kind?: string; caption?: string; meta?: string; image?: string; state?: "set" | "suggested"; booked?: string;
    /** Where it can be booked (not yet booked). */ offers?: { seller: string; price: string }[];
    /** The agent is booking it, or did not answer in time. */ booking?: "booking" | "no_answer";
    /** Booked, and no longer fits the route: the server's words. */ clash?: boolean; clash_say?: string }
  | { type: "move"; id: string; text: string; icon?: string }
  | { type: "point"; id: string; time: string; text: string; icon?: string }
  | { type: "slot"; id: string; time: string; text: string; /** When the free time ends. */ until?: string }
  | { type: "day"; id: string; title: string; caption?: string };

/** The lines as the timeline draws them: an activity is `set` unless suggested, and an empty booked tag is no tag. */
export function daysItems(lines: ApiLine[]): ApiLine[] {
  return lines.map((l) => {
    if (l.type !== "activity") return l;
    const { booked, ...rest } = l;
    const tag = booked?.trim();
    return { ...rest, state: l.state === "suggested" ? "suggested" : "set", ...(tag && { booked: tag }) };
  });
}

/** One tab per stop of the route, in order. */
export function cityTabs(rows: Pick<ViewRow, "id" | "type" | "place">[]): { id: string; label: string }[] {
  return rows.filter((r) => r.type === "stop").map((r, i) => ({ id: r.id, label: r.place || `Stop ${i + 1}` }));
}

const DAY_END = "22:00";
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The day and free window a slot line stands for (what the Ideas button sends): the day is the stop's first day plus the day headings before the line. */
export function slotWindow(lines: ApiLine[], slotId: string, from: string): { day: string; start: string; end: string } | null {
  let days = -1;
  for (const l of lines) {
    if (l.type === "day") days++;
    if (l.id !== slotId) continue;
    if (l.type !== "slot" || days < 0) return null;
    return { day: addDays(from, days), start: l.time, end: l.until ?? /^Free until (\d{2}:\d{2})$/.exec(l.text)?.[1] ?? DAY_END };
  }
  return null;
}

/** What goes under an activity's card: the Book card with its sellers, "booking in progress", or nothing (no sellers, or booked). */
export type Aside = { state: "book"; picks: { seller: string; price: string }[] } | { state: "no_answer"; picks: { seller: string; price: string }[] } | { state: "booking" };
export function bookAside(l: ApiLine): Aside | null {
  if (l.type !== "activity" || l.booked) return null;
  if (l.booking === "booking") return { state: "booking" };
  if (!l.offers?.length) return null;
  return l.booking === "no_answer" ? { state: "no_answer", picks: l.offers } : { state: "book", picks: l.offers };
}

/** The clash words of a booked activity that no longer fits, else null. */
export function clashOf(l: ApiLine): string | null {
  return l.type === "activity" && l.clash ? l.clash_say || "This no longer fits the rest of the trip." : null;
}

/** A suggestion's own buttons: Keep (it stops being a suggestion), Swap (the agent finds another), Remove. Anything else has none. */
export function activityActions(l: ApiLine): ("keep" | "swap" | "remove")[] {
  return l.type === "activity" && l.state === "suggested" ? ["keep", "swap", "remove"] : [];
}

/** An idea not on a day yet, as GET /api/days/:stopId sends it under `ideas`. */
export interface Idea { id: string; name: string; place?: string; why?: string; state: "suggested" | "kept"; offers?: { seller: string; price: string }[] }

/** An idea's buttons: "Add to a day" (the slot's Add something, the other way round), Keep and Swap while it is a
 *  suggestion, and Remove. */
export function ideaActions(i: Pick<Idea, "state">): ("add" | "keep" | "swap" | "remove")[] {
  return i.state === "suggested" ? ["add", "keep", "swap", "remove"] : ["add", "remove"];
}

/** The same heading the timeline uses: "Sat 26 Dec". */
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");

/** The stop's days, for "Add to a day". */
export function stopDays(from: string, to: string): { day: string; label: string }[] {
  const out: { day: string; label: string }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ day: d, label: dayLabel(d) });
  return out;
}

/** A choice the move endpoint offers when the asked slot is taken: "Sun 27 Dec · 10:00–11:30, instead of Sunset Point". */
export function choiceLabel(c: { day?: string; start: string; end: string; replaces?: string }, asked: string, lines: ApiLine[]): string {
  const what = c.replaces ? lines.find((l) => l.id === c.replaces) : undefined;
  const instead = what && what.type === "activity" ? `, instead of ${what.title}` : c.replaces ? ", instead of something planned" : "";
  return `${dayLabel(c.day ?? asked)} · ${c.start}–${c.end}${instead}`;
}
