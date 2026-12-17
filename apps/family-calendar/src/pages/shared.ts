export interface Member { id: string; name: string; colour: string; emoji: string | null; created_at: string; updated_at: string; updated_by: string | null; _sample?: boolean }
export interface Event {
  id: string; title: string; date: string; /** the last day of an event over several days (a trip) */ end_date?: string | null; repeat: string; /** a monthly event: null or "date" (the 6th), "weekday" (the 1st Sunday), "last_weekday" */ monthly_by?: string | null; /** days left out of a repeating event (YYYY-MM-DD) */ skipDates?: string[]; /** the last day of a repeating event */ repeatUntil?: string | null; start_time: string | null; end_time: string | null; who: string | null; location: string | null;
  notes: string | null; reminder_minutes: number | null; kind: string; status: string; added_by: string | null; imported: number;
  created_at: string; updated_at: string; updated_by: string | null; _sample?: boolean;
}
/** An event's to-do, as the app keeps it (GET /api/events/extras). */
export interface Todo { key: string; title: string; due: string; show_from: string; done: boolean; /** Flock's words when someone else had done it ("Already done by Ravi.") */ note?: string }
/** Per event id: where it came from (the sources' labels) and its to-dos. */
export type Extras = Record<string, { sources: string[]; todos: Todo[] }>;
/** What the chat is pointed at: the event or member the viewer last picked. */
export type Selected = { table: string; id: string; label: string } | null;

import { useCallback, useEffect, useState } from "react";
import { REPEATS as REPEAT_LIST, MONTHLY_BY as MONTHLY_BY_LIST, COLOURS as COLOUR_LIST, STORE_EVENTS_CHANGE, STORE_MOVE_CHANGE } from "../../server/db/constants";
import { clockLabel, defineTableFields, kitFetch, subscribeEvents, type ColumnSpec, type ToneT } from "../flock/ui";
import { lastDay, shortDate, spanLabel, spanPart, weekday } from "./dates";

export const REPEATS: string[] = [...REPEAT_LIST];
export const COLOURS: string[] = [...COLOUR_LIST];
export const REPEAT_LABELS: Record<string, string> = { none: "Once", daily: "Every day", weekly: "Every week", monthly: "Every month", yearly: "Every year" };
export const MONTHLY_BY: string[] = [...MONTHLY_BY_LIST];
export const MONTHLY_BY_LABELS: Record<string, string> = { date: "On the same date (the 6th)", weekday: "On the same weekday (the 1st Sunday)", last_weekday: "On the last weekday (the last Friday)" };
export const COLOUR_LABELS: Record<string, string> = { accent: "App colour", info: "Blue", success: "Green", warning: "Amber", danger: "Red" };

/** The member's tone, for the dot beside their events; neutral for everyone or a name not in the family. */
export const toneOf = (who: string | null, family: Member[]): ToneT => {
  const names = namesOf(who);
  // An event several people share takes the first one's colour.
  return (family.find((m) => m.name === (names[0] ?? who))?.colour as ToneT | undefined) ?? "neutral";
};
/** The names in `who`: one, or several for an event they share ("Agastya, Amudha"). */
const namesOf = (who: string | null): string[] => (who ?? "").split(",").map((n) => n.trim()).filter(Boolean);
/** "⚽ Aarav" when the member has an emoji; "⚽ Aarav, Amudha" for an event they share. */
export const memberLabel = (who: string | null, family: Member[]): string =>
  namesOf(who).map((n) => { const m = family.find((x) => x.name === n); return m?.emoji ? `${m.emoji} ${m.name}` : n; }).join(", ");

/** "4:30 pm to 5:00 pm", "4:30 pm", or "All day". */
export const timeLabel = (e: Pick<Event, "start_time" | "end_time">): string =>
  e.start_time ? `${clockLabel(e.start_time)}${e.end_time ? ` to ${clockLabel(e.end_time)}` : ""}` : "All day";
/** An event over several days, on one of its days: the first day from its start ("From 1:00 pm"), a day between "All day",
 *  the last day until its end ("Until 11:00 am"). `kept` is the event as it is kept (its first day in `date`); a one-day event
 *  keeps timeLabel. */
export const dayTimeLabel = (kept: Pick<Event, "date" | "repeat" | "end_date" | "start_time" | "end_time">, day: string): string => {
  const part = spanPart(kept, day);
  if (part === "first" && kept.start_time) return `From ${clockLabel(kept.start_time)}`;
  if (part === "last" && kept.end_time) return `Until ${clockLabel(kept.end_time)}`;
  return part ? "All day" : timeLabel(kept);
};
/** "Dec 20 to Dec 23" for an event over several days; empty for one day. */
export const spanOf = (e: Pick<Event, "date" | "repeat" | "end_date">): string => { const last = lastDay(e); return last ? spanLabel(e.date, last) : ""; };
/** "Thu Oct 16" */
export const dayLabel = (date: string): string => `${weekday(date)} ${shortDate(date)}`;
/** "from Shiva's email", "from MyClassBoard and Ankita's email", or "added by Shiva"; empty when neither is known. */
export const sourceLine = (e: Pick<Event, "id" | "added_by">, extras: Extras): string => {
  const sources = extras[e.id]?.sources ?? [];
  return sources.length ? `from ${sources.join(" and ")}` : e.added_by ? `added by ${e.added_by}` : "";
};
/** "2 to-dos" for the ones still open; empty when none. */
export const todoCount = (id: string, extras: Extras): string => {
  const n = (extras[id]?.todos ?? []).filter((t) => !t.done).length;
  return n ? `${n} to-do${n === 1 ? "" : "s"}` : "";
};

/** Each event's sources and to-dos, read again whenever `key` changes (the events as loaded) and after a tick. `ids`: the
 *  events shown, which the event store (Family Calendar 4.0) is asked about; an older Flock's app answers for every event. */
export function useExtras(key: string, ids: string[] = []) {
  const [extras, setExtras] = useState<Extras>({});
  const wanted = [...new Set(ids)].slice(0, 100).join(",");
  const reload = useCallback(async () => {
    try { setExtras((await kitFetch<{ events: Extras }>(`events/extras${wanted ? `?ids=${encodeURIComponent(wanted)}` : ""}`)).events ?? {}); } catch { /* the list keeps what it had */ }
  }, [wanted]);
  useEffect(() => { void reload(); }, [key, reload]);
  return { extras, reload };
}

/** Where the family's events are: "store" (Flock's event store, Family Calendar 4.0), "tables" (an older Flock, or the first
 *  start's move into the store not done yet: the app's own table, as 3.6), or null while it is asked. While the move runs
 *  (`moving`), it is asked again when the server says the move is done, so the page switches to the store then. */
export function useMode(): "store" | "tables" | null {
  const [mode, setMode] = useState<"store" | "tables" | null>(null);
  useEffect(() => {
    let gone = false;
    const ask = () => kitFetch<{ mode: "store" | "tables" }>("events/mode").then((r) => { if (!gone) setMode(r.mode === "store" ? "store" : "tables"); },
      () => { if (!gone) setMode("tables"); });
    void ask();
    const off = subscribeEvents((e) => { if (e.table === STORE_MOVE_CHANGE) void ask(); });
    return () => { gone = true; off(); };
  }, []);
  return mode;
}
/** The viewer's role ("owner", "admin", "member"), asked once; null while it is asked or when Flock does not say. Only the buttons
 *  follow it: Flock refuses a member's change whatever the page shows. */
export function useRole(): string | null {
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => { let gone = false; kitFetch<{ role?: string | null }>("events/me").then((r) => { if (!gone) setRole(r.role ?? null); }, () => {}); return () => { gone = true; }; }, []);
  return role;
}
/** A kit table read that finds nothing: what the pages ask the old table once the events are in the store. */
export const NO_ROWS = { where: { id: "-" }, limit: 1 } as const;

/** The events touching `range` from Flock's event store, and the forms' writes through it (Family Calendar 4.0). `range` null:
 *  nothing is read (an older Flock, or while the mode is asked). Read again after each write and whenever the server says
 *  Flock saved events (any source: the Butler, mail, a trip). */
export function useStoreEvents(range: { from: string; to: string } | null) {
  const [rows, setRows] = useState<Event[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = range ? `${range.from}:${range.to}` : "";
  const refetch = useCallback(async () => {
    if (!key) { setRows([]); return; }
    const [from, to] = key.split(":");
    try { setRows((await kitFetch<{ rows: Event[] }>(`events/list?from=${from}&to=${to}`)).rows ?? []); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't load the events"); }
    finally { setLoading(false); }
  }, [key]);
  useEffect(() => {
    if (!key) return;
    setLoading(true); void refetch();
    return subscribeEvents((e) => { if (e.table === STORE_EVENTS_CHANGE) void refetch(); });
  }, [key, refetch]);
  const write = async (path: string, method: string, body?: unknown) => {
    try { return await kitFetch<{ ok: boolean; id?: string }>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    catch (e) { throw new Error((e as { body?: { reason?: string } })?.body?.reason ?? (e instanceof Error ? e.message : "Couldn't save")); }
    finally { void refetch(); }
  };
  return {
    rows, loading, error, refetch,
    create: (row: unknown) => write("events/form", "POST", row),
    update: (id: string, row: unknown) => write(`events/form/${encodeURIComponent(id)}`, "PATCH", row),
    remove: (id: string) => write(`events/form/${encodeURIComponent(id)}`, "DELETE"),
    restore: (id: string) => write(`events/form/${encodeURIComponent(id)}/restore`, "POST"),
  };
}

/** Tick (or untick) an event's to-do: settled in the app and marked done on the family's list in Flock, as the one who ticked it. */
export const setTodoDone = (eventId: string, key: string, done: boolean) =>
  kitFetch<{ ok: boolean; message?: string }>("todos/done", { method: "POST", body: JSON.stringify({ event_id: eventId, key, done }) });

/** Bring back a deleted row through the kit's change log. */
export const undo = (changeId: string, onFail: () => void) => { void kitFetch(`_data/_changes/${changeId}/undo`, { method: "POST" }).catch(onFail); };

/** The form fields for one event. `names` (the family) are suggestions for Who; any name is accepted. */
export const eventFields = (names: string[]) => [
  { type: "text", name: "title", label: "What", required: true, placeholder: "Dentist" },
  { type: "date", name: "date", label: "Date (the first day, when it repeats or spans days)", required: true },
  { type: "date", name: "end_date", label: "Until (last day), for a trip or anything over several days" },
  { type: "select", name: "repeat", label: "Repeat", options: REPEATS, optionLabels: REPEAT_LABELS },
  { type: "select", name: "monthly_by", label: "Every month, by (when it repeats monthly)", options: MONTHLY_BY, optionLabels: MONTHLY_BY_LABELS },
  { type: "text", name: "start_time", label: "Starts", placeholder: "16:30, or leave empty for all day" },
  { type: "text", name: "end_time", label: "Ends", placeholder: "17:00" },
  { type: "text", name: "who", label: "Who", options: names, placeholder: "Everyone" },
  { type: "text", name: "location", label: "Where" },
  { type: "number", name: "reminder_minutes", label: "Remind, minutes before", placeholder: "30" },
  { type: "longtext", name: "notes", label: "Notes" },
] as const;

/** An event's fields as an opened event shows them, each edited in place. Times are typed ("16:30" or "4:30 pm"). */
export const EVENT_COLUMNS: ColumnSpec<Event>[] = [
  { key: "title", label: "What" },
  { key: "date", label: "Date", kind: "date" },
  { key: "end_date", label: "Until", kind: "date" },
  { key: "start_time", label: "Starts" },
  { key: "end_time", label: "Ends" },
  { key: "repeat", label: "Repeat", kind: "select", labels: REPEAT_LABELS, options: REPEATS },
  { key: "monthly_by", label: "Every month, by", kind: "select", labels: MONTHLY_BY_LABELS, options: MONTHLY_BY },
  { key: "who", label: "Who" },
  { key: "location", label: "Where" },
  { key: "reminder_minutes", label: "Remind, minutes before", kind: "number" },
  { key: "notes", label: "Notes", wrap: true },
];
/** A family member's fields as an opened member shows them. */
export const MEMBER_COLUMNS: ColumnSpec<Member>[] = [
  { key: "name", label: "Name" },
  { key: "emoji", label: "Emoji" },
  { key: "colour", label: "Colour", kind: "select", labels: COLOUR_LABELS, options: COLOURS, tones: Object.fromEntries(COLOURS.map((c) => [c, c])) as Record<string, ToneT> },
];
defineTableFields("events", () => EVENT_COLUMNS);
defineTableFields("members", () => MEMBER_COLUMNS);

/** The form fields for one family member. */
export const memberFields = [
  { type: "text", name: "name", label: "Name", required: true },
  { type: "text", name: "emoji", label: "Emoji", placeholder: "⚽" },
  { type: "select", name: "colour", label: "Colour", options: COLOURS, optionLabels: COLOUR_LABELS },
] as const;
