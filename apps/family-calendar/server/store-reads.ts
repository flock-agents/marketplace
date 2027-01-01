// Family Calendar 4.0's reads from Flock's event store: the pages' events, sources and to-dos, a to-do ticked on a page, and
// the brief. The app sees only its own group's events, from every source (Flock's owner rule); each event's steps come on
// the event itself (contract E). An older Flock with no store keeps 3.6's reads (calendar.ts, getEvents.ts, widget.ts).
import type { Context, Hono } from "hono";
import { addDays, isoDate, lastDay, occurrences, pad, repeats } from "../src/pages/dates";
import { endedBefore, getMeta, setMeta, type BriefChange, type Cal, type OpError } from "./calendar";
import { defaultShowFrom } from "./db/reminder-events";
import { adoptSteps, listRows, nameKey, peopleOf, samePerson, toRow, type StoreApi, type StoreEvent, type StoreRow } from "./store";
import { followJoins } from "./store-joins";

const realDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** An event's sources, as a person reads them: each source's label, else what kind of source it is. The app's own writes
 *  with no label (the form, add_events) say nothing: the event shows who added it instead. */
const SOURCE_WORDS: Record<string, string> = { email: "email", mail: "email", trip: "the trip", google: "Google Calendar", chat: "a chat", typed: "another calendar", app: "another app" };
export function sourceLabels(e: Pick<StoreEvent, "sources">, appId: string | undefined): string[] {
  const out: string[] = [];
  for (const s of [...(e.sources ?? [])].sort((a, b) => a.firstSeenAt - b.firstSeenAt)) {
    const own = s.source === `typed:${appId ?? ""}` || (!appId && s.source.startsWith("typed:"));
    const l = s.label ?? (own ? null : SOURCE_WORDS[s.source.split(":")[0]] ?? null);
    if (l && !out.includes(l)) out.push(l);
  }
  return out;
}

/** The page's view of a step: open or done (a dismissed one is not shown, as a withdrawn to-do was not). */
const todoView = (row: { date: string }, s: StoreRow["steps"][number], today: string) => {
  const due = s.due_date ?? row.date;
  return { key: s.key, title: s.title, due, show_from: defaultShowFrom(due, today), done: s.status === "done" };
};

/** The pages' reads and the tick on a to-do, when the app has the store. */
export function mountStoreReads(hono: Hono<any>, cal: Cal, store: () => StoreApi | null) {
  const { sqlite } = cal.kit;
  // The events touching from..to (YYYY-MM-DD), repeating ones included: what the Week and Events pages list.
  hono.get("/api/events/list", async (c) => {
    const s = store();
    if (!s) return c.json({ ok: false, reason: "This calendar keeps its events itself: read /api/_data/events." }, 409);
    const from = c.req.query("from"), to = c.req.query("to");
    if (!realDate(from) || !realDate(to) || from > to) return c.json({ ok: false, reason: "from and to must be dates as YYYY-MM-DD, from on or before to" }, 400);
    // Cancelled events too: the pages show them struck through on their day, as 3.6 did.
    const r = await listRows(s, sqlite, from, to, addDays, { includeCancelled: true });
    if (!r.ok) return c.json({ ok: false, reason: `Flock's event store did not answer: ${r.message}` }, 502);
    return c.json({ ok: true, rows: r.data.map(({ steps: _s, refs: _r, ...row }) => row) });
  });
}

/** Each event's source labels and to-dos, for the pages: `ids` are the events the page shows (at most 100). */
export async function storeExtras(c: Context, cal: Cal, s: StoreApi) {
  const ids = [...new Set((c.req.query("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 100);
  const today = isoDate(cal.now());
  const out: Record<string, { sources: string[]; todos: ReturnType<typeof todoView>[] }> = {};
  await Promise.all(ids.map(async (id) => {
    const r = await s.get(id);
    if (!r.ok) return;
    const steps = (r.data.steps ?? []).filter((x) => x.status !== "dismissed");
    out[id] = { sources: sourceLabels(r.data, cal.appId), todos: steps.map((x) => todoView(r.data, x, today)).sort((a, b) => a.due.localeCompare(b.due)) };
  }));
  return c.json({ events: out });
}

/** A to-do ticked (or unticked) on the page: its step closed (or opened) on the store event; Flock closes its Home to-do. */
export async function storeTodoDone(c: Context, s: StoreApi, b: { event_id: string; key: string; done: boolean }) {
  const r = await s.get(b.event_id);
  if (!r.ok) return c.json({ ok: false, reason: r.code === "not_found" ? "no such to-do" : r.message }, r.code === "not_found" ? 404 : 502);
  const step = (r.data.steps ?? []).find((x) => x.key === b.key);
  if (!step || step.status === "dismissed") return c.json({ ok: false, reason: "no such to-do" }, 404);
  const status = b.done ? "done" : "open";
  if (step.status !== status && !(await adoptSteps(s, b.event_id, [{ key: step.key, kind: step.kind, title: step.title, due_date: step.due_date ?? null, ...(step.due_time ? { due_time: step.due_time } : {}), status }])))
    return c.json({ ok: false, reason: "This Flock cannot keep to-dos on events yet" }, 502);
  return c.json({ ok: true, todo: { key: step.key, title: step.title, due: step.due_date ?? r.data.date, done: b.done } });
}

/** An event as a brief last saw it (fc_meta brief_seen): what the next brief compares it with. One kept by a version before
 *  4.4.6 is its day alone, so only a move of its first day is told from it. `skip` and `until` (its last day, null when it
 *  has none) are a repeating event's only. */
type Seen = { date: string; end_date?: string | null; start_time?: string | null; end_time?: string | null; who?: string[]; skip?: string[]; until?: string | null };
const seenOf = (e: StoreRow) => ({ date: e.date, end_date: lastDay(e), start_time: e.start_time, end_time: e.end_time, who: peopleOf(e.who),
  skip: repeats(e) ? e.skipDates ?? [] : undefined, until: repeats(e) ? e.repeatUntil ?? null : undefined });
const readSeen = (v: Seen | string): Seen => (typeof v === "string" ? { date: v } : v);

/** The answer of an operation that needed Flock's events and did not get them. */
export const unanswered = (message: string): OpError => ({ error: `Flock's event store did not answer: ${message}. Ask again in a minute.`, code: "APP_UNAVAILABLE", status: 503 });

/** What changed on an event since a brief last saw it: other days, another time, people taken off (an event left for everyone
 *  has nobody off), days of a repeating event called off from today on, and one that now ends sooner. A last day, a time or an
 *  end time filled in for the first time is not a change, nor is a time no longer known. */
export function changesSince(seen: Seen, e: StoreRow, today: string): Pick<BriefChange, "moved" | "new_time" | "people_off" | "days_off" | "ends_on"> {
  const now = seenOf(e);
  const out: ReturnType<typeof changesSince> = {};
  if (seen.date !== now.date || (seen.end_date && seen.end_date !== now.end_date))
    out.moved = { was: { date: seen.date, end_date: seen.end_date ?? null }, now: { date: now.date, end_date: now.end_date } };
  if (seen.start_time && now.start_time && (seen.start_time !== now.start_time || (seen.end_time && seen.end_time !== now.end_time)))
    out.new_time = { was: { start_time: seen.start_time, end_time: seen.end_time ?? null }, now: { start_time: now.start_time, end_time: now.end_time } };
  // Another spelling of a name is that person still. One that was there beside them already is someone else, unless Flock has
  // found since that the two are one person (calledAs).
  const before = seen.who ?? [];
  const isOne = (n: string, m: string): boolean => m === n || nameKey(e.calledAs?.[nameKey(n)] ?? n) === nameKey(m) || (samePerson(n, m) && !before.includes(m));
  const off = now.who.length ? before.filter((n) => !now.who.some((m) => isOne(n, m))) : [];
  if (off.length) out.people_off = off;
  const days = seen.skip ? (now.skip ?? []).filter((d) => d >= today && !seen.skip!.includes(d)) : [];
  if (days.length) out.days_off = days;
  if (seen.until !== undefined && now.until && (seen.until === null || now.until < seen.until)) out.ends_on = now.until;
  return out;
}

/** The brief (calendar.ts brief) read from the store: the day's events with their open to-dos, the to-dos already showing in
 *  the morning, what came in since the last brief, and what changed since the brief last saw it, whoever changed it and
 *  whatever day it is on: cancelled, on other days, at another time, people taken off, a day of a repeating event called off, a
 *  repeating event ended sooner, or going on after a brief said it ends.
 *  A cancelled event is told that once, in `changed` only (owner 2026-12-21); one no brief ever saw is not told at all, and
 *  one told so that is on again is said once too. An event Flock joined into another is that other from then on: what the
 *  family was told of it is what the kept one is compared with, so the join itself is silent (followJoins). An event the store
 *  no longer has left the group: nothing is said of it.
 *  `peek`: nothing is marked as told, so the next brief still says it all. */
export async function storeBrief(cal: Cal, s: StoreApi, kind: "morning" | "evening", peek = false): Promise<Record<string, unknown> | OpError> {
  const { sqlite } = cal.kit;
  const now = cal.now(), today = isoDate(now);
  const day = kind === "morning" ? today : addDays(today, 1);
  const listed = await listRows(s, sqlite, today, addDays(today, 365), addDays);
  // Nothing is marked as told when Flock did not answer: the next brief says it all.
  if (!listed.ok) return unanswered(listed.message);
  const live = listed.data.filter((e) => e.status !== "cancelled");
  const labels = new Map<string, string[]>();
  const labelsOf = async (ids: string[]) => {
    await Promise.all(ids.filter((id) => !labels.has(id)).map(async (id) => { const r = await s.get(id); labels.set(id, r.ok ? sourceLabels(r.data, cal.appId) : []); }));
  };
  const open = (e: StoreRow) => e.steps.filter((x) => x.status === "open").sort((a, b) => (a.due_date ?? e.date).localeCompare(b.due_date ?? e.date));
  const today_ = live.filter((e) => occurrences(e, day, day).length).sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.title.localeCompare(b.title));
  const mark = getMeta<number>(sqlite, "brief_mark") ?? 0;
  const nowLocal = `${today}T${hhmm(now)}`;
  const liveIds = new Set(live.map((e) => e.id));
  // What the brief last saw of its events (the store keeps no earlier day or time, nor when an event was cancelled), and the
  // ones told as cancelled, each with its last day: kept until that is over (a year for a series with no end). Read again once
  // the ones no longer live were asked for: one joined into another is there by that one's id. `toldEnds`: the repeating events
  // told as ending sooner, with the last day told, kept a year past it.
  const readKept = () => ({
    seen: Object.fromEntries(Object.entries(getMeta<Record<string, Seen | string>>(sqlite, "brief_seen") ?? {}).map(([id, v]) => [id, readSeen(v)])),
    toldOff: getMeta<Record<string, string>>(sqlite, "brief_cancelled") ?? {},
    toldEnds: getMeta<Record<string, string>>(sqlite, "brief_ended") ?? {},
  });
  const before = readKept();
  const joins = await followJoins(sqlite, s, [...new Set([...Object.keys(before.seen), ...Object.keys(before.toldOff), ...Object.keys(before.toldEnds)])].filter((id) => !liveIds.has(id)));
  if (!joins.ok) return unanswered(joins.message);
  const { seen, toldOff, toldEnds } = readKept();
  const changed: BriefChange[] = [];
  // Cancelled: an event the brief saw that is no longer on.
  const off = Object.fromEntries(Object.entries(toldOff).filter(([id, last]) => !liveIds.has(id) && last >= today));
  for (const id of Object.keys(seen).filter((id) => !liveIds.has(id) && !toldOff[id])) {
    const e = joins.data.get(id);
    if (!e) continue;
    if (e.status !== "cancelled") {
      // A series whose new last day is already past is no longer live: its end is still told.
      const { ends_on } = changesSince(seen[id]!, toRow(e), today);
      if (ends_on) changed.push({ id, title: e.title, date: e.date, status: "changed", ends_on });
      continue;
    }
    changed.push({ id, title: e.title, date: e.date, status: "cancelled" });
    off[id] = e.repeat === "none" ? e.endDate ?? e.date : e.repeatUntil ?? addDays(today, 365);
  }
  // New: one no brief told, added since the last brief, or older but only now the group's: a private booking that the group's
  // new event was joined into has that event's source, first seen after the last brief.
  const keptBefore = getMeta(sqlite, "brief_seen") !== null;   // none: no brief kept what it saw yet, so an old event is not news
  const untold = live.filter((e) => !seen[e.id] && !toldOff[e.id] && !endedBefore(e, nowLocal));
  const isNew = (e: StoreRow): boolean => Date.parse(e.created_at) > mark;
  const older = await followJoins(sqlite, s, keptBefore ? untold.filter((e) => !isNew(e)).map((e) => e.id) : []);
  if (!older.ok) return unanswered(older.message);
  const fresh = untold.filter((e) => isNew(e) || older.data.get(e.id)?.sources?.some((x) => x.firstSeenAt > mark));
  await labelsOf([...today_, ...fresh].map((e) => e.id));
  const events = today_.map((e) => {
    const mine = open(e);
    return { id: e.id, title: e.title, ...(lastDay(e) ? { date: e.date } : {}), end_date: lastDay(e), start_time: e.start_time, end_time: e.end_time, who: e.who, location: e.location, notes: e.notes, kind: e.kind, status: e.status,
      sources: labels.get(e.id) ?? [], added_by: e.added_by, todos: { open: mine.length, titles: mine.map((t) => t.title) } };
  });
  const news = fresh.map((e) => ({ id: e.id, title: e.title, date: e.date, sources: labels.get(e.id) ?? [] }));
  for (const e of live) {
    // On again: one a brief told as cancelled, said once.
    if (toldOff[e.id]) { changed.push({ id: e.id, title: e.title, date: e.date, status: "on_again" }); continue; }
    const was = seen[e.id];
    const what: Partial<BriefChange> = was ? changesSince(was, e, today) : {};
    if (toldEnds[e.id] && (!e.repeatUntil || e.repeatUntil > toldEnds[e.id]!)) { what.goes_on = { until: e.repeatUntil ?? null }; delete what.ends_on; }
    if (Object.keys(what).length) changed.push({ id: e.id, title: e.title, date: e.date, status: "changed", ...what });
  }
  const due = kind === "morning"
    ? live.flatMap((e) => open(e).map((t) => ({ t, e, due: t.due_date ?? e.date }))).filter(({ due }) => defaultShowFrom(due, today) <= today)
      .sort((a, b) => a.due.localeCompare(b.due) || a.t.title.localeCompare(b.t.title)).map(({ t, e, due }) => ({ title: t.title, due, event: e.title }))
    : [];
  const ends = Object.fromEntries(Object.entries(toldEnds).filter(([id, last]) => last >= addDays(today, -365) && !changed.some((c) => c.id === id && (c.goes_on || c.status !== "changed"))));
  for (const c of changed) if (c.ends_on) ends[c.id] = c.ends_on;
  if (!peek) {
    setMeta(sqlite, "brief_ended", ends);
    setMeta(sqlite, "brief_mark", now.getTime());
    setMeta(sqlite, "brief_cancelled", off);
    setMeta(sqlite, "brief_seen", Object.fromEntries(live.map((e) => [e.id, seenOf(e)])));
  }
  return { day, timezone: timezone(), events, changed, new: news, todos_due: due };
}
