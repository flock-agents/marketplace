import { priceText, type ViewRow } from "./route-model";
import { photoSrc } from "./photo";

/** One line of a stop's timeline as GET /api/days/:stopId sends it (the kit's DayPlanItem shape). */
export type ApiLine =
  | { type: "activity"; id: string; time: string; end?: string; title: string; kind?: string; caption?: string; meta?: string; image?: string; lat?: number; lng?: number; state?: "set" | "suggested"; booked?: string;
    /** Where it can be booked (not yet booked). */ offers?: { seller: string; price: string }[];
    /** The agent is booking it, or did not answer in time. */ booking?: "booking" | "no_answer";
    /** Booked, and no longer fits the route: the server's words. */ clash?: boolean; clash_say?: string;
    /** Booked, and the person moved it: "Your ticket is for Thu 29 Oct 10:00." (task 19). */ ticket_note?: string }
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

/** The day a line is on: the stop's first day plus the day headings before it; null for a line not in the list. */
export function dayOfLine(lines: ApiLine[], id: string, from: string): string | null {
  let days = -1;
  for (const l of lines) {
    if (l.type === "day") days++;
    if (l.id === id) return days < 0 ? null : addDays(from, days);
  }
  return null;
}

const toM = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export type DropAt = { onto: string } | { after: string } | { before: string };
/** Where a dragged card lands (task 19, 21): onto a free time, at that free time's start; after a card or before one (a day's first),
 *  named by that card: the server works out the time from it and the way between (it has the places' points). Anything else is
 *  not a place to drop. The server checks the fit. */
export function dropTarget(lines: ApiLine[], from: string, at: DropAt): { day: string; start: string } | { day: string; after: string } | { day: string; before: string } | null {
  if ("onto" in at) {
    const w = slotWindow(lines, at.onto, from);
    return w ? { day: w.day, start: w.start } : null;
  }
  const id = "after" in at ? at.after : at.before;
  const l = lines.find((x) => x.id === id);
  if (!l || l.type !== "activity") return null;
  const day = dayOfLine(lines, l.id, from);
  if (!day) return null;
  return "after" in at ? { day, after: id } : { day, before: id };
}

/** A drop (task 21): the target, the one move op, then the days read again. A refusal comes back with the card's sentence and
 *  nothing is read; a drop on the card itself or on no target does nothing (null). */
export async function moveByDrop(o: { lines: ApiLine[]; from: string; dragged: string; at: DropAt;
  post: (path: string, body: unknown) => Promise<{ warning?: string } | unknown>; refetch: () => Promise<unknown> }): Promise<{ ok: true; warning?: string } | { ok: false; say: string } | null> {
  const ref = "onto" in o.at ? o.at.onto : "after" in o.at ? o.at.after : o.at.before;
  if (ref === o.dragged) return null;
  const t = dropTarget(o.lines, o.from, o.at);
  if (!t) return null;
  try {
    const r = (await o.post(`activities/${encodeURIComponent(o.dragged)}/at`, t)) as { warning?: string } | undefined;
    await o.refetch();
    return r?.warning ? { ok: true, warning: r.warning } : { ok: true };
  } catch (e) {
    return { ok: false, say: (e as { body?: { say?: string } })?.body?.say || (e as Error)?.message || "That move did not work." };
  }
}

const DAY_M = 24 * 60;
/** The editor's end while its start changes (task 21): it keeps the length, past midnight too, until the person touches the end. */
export function followEnd(was: { start: string; end: string }, start: string, endTouched: boolean): string {
  if (endTouched) return was.end;
  return fromM((toM(start) + toM(was.end) - toM(was.start) + DAY_M) % DAY_M);
}

/** The card's time editor (task 19): its own day and times, and the stop's days to pick from; none for a line that is not a placed thing. */
export function timeEditor(lines: ApiLine[], id: string, from: string, to: string): { day: string; start: string; end: string; days: { day: string; label: string }[] } | null {
  const l = lines.find((x) => x.id === id);
  if (!l || l.type !== "activity") return null;
  const day = dayOfLine(lines, id, from);
  if (!day) return null;
  return { day, start: l.time, end: l.end ?? fromM((toM(l.time) + 90) % DAY_M), days: stopDays(from, to) };
}

/** What goes under an activity's card: the Book card with its sellers, "booking in progress", or nothing (no sellers, or booked). */
export type Aside = { state: "book"; picks: { seller: string; price: string }[] } | { state: "no_answer"; picks: { seller: string; price: string }[] } | { state: "booking" };
export function bookAside(l: ApiLine, currency = "INR"): Aside | null {
  if (l.type !== "activity" || l.booked) return null;
  if (l.booking === "booking") return { state: "booking" };
  if (!l.offers?.length) return null;
  // Task 18: a ticket price written as a bare number is in the person's currency, never shown bare.
  const picks = l.offers.map((o) => ({ ...o, price: priceText(o.price, currency) }));
  return l.booking === "no_answer" ? { state: "no_answer", picks } : { state: "book", picks };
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
export interface Idea { id: string; name: string; place?: string; why?: string; photo?: string | null; state: "suggested" | "kept"; offers?: { seller: string; price: string }[] }

/** An idea's buttons, as on a placed suggestion: "Add to a day" (the slot's Add something, the other way round), Keep while
 *  it is a suggestion, Remove, and Ideas (the agent finds another) while it is a suggestion. */
export function ideaActions(i: Pick<Idea, "state">): ("add" | "keep" | "remove" | "ideas")[] {
  return i.state === "suggested" ? ["add", "keep", "remove", "ideas"] : ["add", "remove"];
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

/** One card (or plain line) of a day in the Places & days list. Travel and arrival lines stay plain text between the cards. */
export type DayCardAction = "Keep" | "Remove" | "Ideas" | "Add something";
export interface DayCard {
  kind: "activity" | "suggestion" | "free" | "travel"; id: string;
  /** "09:00 → 10:00" (a plain line: its own time, or none). */ time: string;
  title: string; subtitle?: string; description?: string; image?: string | null;
  /** A booked activity's tag, where the status sits: "2 tickets · €24". */ booked?: string;
  /** Free time's own icon in its tinted block (never the grey of a missing photo). */ icon?: FreeIcon;
  /** A booked thing moved off the time its ticket is for: said on its card. */ ticketNote?: string;
  actions: DayCardAction[];
}

export type FreeIcon = "coffee" | "sun" | "moon";
/** Free time's icon by when it starts: morning coffee (before 12), afternoon sun (before 18), evening moon. */
export function freeIcon(time: string): FreeIcon {
  const h = Number(/^(\d{1,2}):\d{2}/.exec(time.trim())?.[1] ?? 12);
  return h < 12 ? "coffee" : h < 18 ? "sun" : "moon";
}

const span = (a: string, b?: string) => (b ? `${a} → ${b}` : a);

/** A day's lines as cards: activity (photo, title, its time, one line), a suggestion (dashed, Keep · Remove · Ideas), free time
 *  (dashed, its name and time, Add something · Ideas), and travel as a plain line. Day headings are not cards. */
export function dayCards(lines: ApiLine[]): DayCard[] {
  const out: DayCard[] = [];
  for (const l of daysItems(lines)) {
    if (l.type === "day") continue;
    if (l.type === "move") { out.push({ kind: "travel", id: l.id, time: "", title: l.text, actions: [] }); continue; }
    if (l.type === "point") { out.push({ kind: "travel", id: l.id, time: l.time, title: l.text, actions: [] }); continue; }
    if (l.type === "slot") {
      const t = span(l.time, l.until ?? /^Free until (\d{2}:\d{2})$/.exec(l.text)?.[1] ?? DAY_END);
      out.push({ kind: "free", id: l.id, time: t, title: l.text, subtitle: t, icon: freeIcon(l.time), actions: ["Add something", "Ideas"] });
      continue;
    }
    const t = span(l.time, l.end);
    const suggested = l.state === "suggested" && !l.booked;
    out.push({ kind: suggested ? "suggestion" : "activity", id: l.id, time: t, title: l.title, subtitle: t,
      ...(l.caption && { description: l.caption }), image: photoSrc(l.image), ...(l.booked && { booked: l.booked }), ...(l.ticket_note && { ticketNote: l.ticket_note }),
      actions: suggested ? ["Keep", "Remove", "Ideas"] : [] });
  }
  return out;
}

/** The lines split at their day headings: one group per day, with the heading's title and caption. */
export function dayGroups(lines: ApiLine[]): { id: string; title: string; caption?: string; lines: ApiLine[] }[] {
  const out: { id: string; title: string; caption?: string; lines: ApiLine[] }[] = [];
  for (const l of lines) {
    if (l.type === "day") out.push({ id: l.id, title: l.title, ...(l.caption && { caption: l.caption }), lines: [] });
    else if (out.length) out[out.length - 1].lines.push(l);
    else out.push({ id: `${l.id}:day`, title: "", lines: [l] });
  }
  return out;
}

const longDate = (d: string, withMonth = true) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", ...(withMonth && { month: "long" }), timeZone: "UTC" });

/** The city's title card: its cover photo, the city, "3 nights · 2 – 5 June", and a line about it (none in the data yet). */
export function cityTitleCard(stop: { place: string | null; from: string; to: string; photo?: string | null }): { image: string | null; title: string; subtitle: string; description: string } {
  const nights = Math.round((Date.parse(`${stop.to}T00:00:00Z`) - Date.parse(`${stop.from}T00:00:00Z`)) / 86_400_000);
  const dates = stop.from.slice(0, 7) === stop.to.slice(0, 7) ? `${longDate(stop.from, false)} – ${longDate(stop.to)}` : `${longDate(stop.from)} – ${longDate(stop.to)}`;
  return { image: photoSrc(stop.photo), title: stop.place || "This stop", subtitle: `${nights} night${nights === 1 ? "" : "s"} · ${dates}`, description: "" };
}
