// add_events: many events in one call, for the agent (agentOps.ts) and anyone else who has a family's week to put in at once.
// A child's classes set up one row at a time through /api/_data took 44 calls and all landed as reminders; this takes the
// week whole. Every event is checked before anything is written, and a call with one bad event writes nothing.
import { kickPhotos } from "./event-photos";
import type { Context, Hono } from "hono";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import { event_sources, events, members, todos } from "./db/schema";
import { COLOURS, KINDS, MONTHLY_BY, REPEATS } from "./db/constants";
import { addDays, isoDate, monthlyByProblem, parseClock, parseDate, toMin, weekOfMonth } from "../src/pages/dates";
import { extras, setTodoDone, syncTodos, type Cal, type TasksPlatform } from "./calendar";
import { mountWidget } from "./widget";

type Db = BunSQLiteDatabase<any>;
/** Tell live pages a row changed, and who changed it (the kit's emitChange). */
type Emit = (table: string, id: string, op: "insert" | "update" | "delete", by: string) => void;
type EventRow = typeof events.$inferSelect;

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** A weekday however it was written ("Tue", "tuesday", "TUES") as 0 (Monday) to 6, or -1. */
const weekdayIndex = (v: unknown): number => {
  const w = typeof v === "string" ? v.trim().toLowerCase() : "";
  return w.length < 3 ? -1 : DAY_NAMES.findIndex((d) => d.startsWith(w));
};
/** The first date on or after `from` that falls on the weekday (0 = Monday). */
const firstOn = (from: string, day: number): string => addDays(from, (day - ((parseDate(from).getDay() + 6) % 7) + 7) % 7);
const realDate = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && isoDate(parseDate(v)) === v ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
/** The names an event is for: `who` as a list, or as text ("Agastya, Amudha", "Agastya and Amudha", "Agastya & Amudha").
 *  Empty for everyone. Each name once, whatever its capitals. */
export const whoNames = (who: unknown): string[] => {
  const parts = Array.isArray(who) ? who.flatMap((w) => whoNames(w)) : typeof who === "string" ? who.split(/\s*(?:,|&|\+|\band\b)\s*/i) : [];
  const out: string[] = [];
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) if (!out.some((o) => same(o, p))) out.push(p);
  return out;
};
/** An event shared by several people is one row, its `who` their names joined: "Agastya, Amudha" (owner 2026-12-06: a class
 *  both kids go to is one class and one reminder, never one row each). */
export const WHO_JOIN = ", ";

/** One event's fields, exactly as add_events reads them: the guide and the manifest name the same. */
export const EVENT_FIELDS = ["title", "who", "date", "end_date", "weekdays", "repeat", "monthly_by", "start_time", "end_time", "location", "notes", "reminder", "kind", "added_by"];
/** A timed event is nudged this long before it starts unless it says otherwise (`reminder`). */
export const DEFAULT_REMINDER_MINUTES = 30;
/** Whether a new timed event gets the default nudge: a one-off (or monthly, yearly) one does; a weekly or daily routine
 *  (school, office, a class) is only on the calendar, never nudged unless the call asks (owner ruling, 2026-11-24). */
export const nudgedByDefault = (repeat: string | null | undefined): boolean => repeat !== "weekly" && repeat !== "daily";
export const MEMBER_FIELDS = ["name", "emoji", "colour"];

/** An event as sent, checked: the rows it becomes (one per weekday for a weekly one). */
type Checked = { title: string; /** the names it is for; empty for everyone */ who: string[]; dates: string[]; repeat: (typeof REPEATS)[number]; dated: boolean;
  /** a monthly event's reading: "weekday" or "last_weekday"; null by date; absent when the call left it out */ monthly_by?: "weekday" | "last_weekday" | null;
  /** the last day of an event over several days; null for one day; absent when the call left it out */ end_date?: string | null; start_time: string | null; end_time: string | null;
  location?: string | null; notes?: string | null; reminder_minutes?: number | null; kind?: (typeof KINDS)[number]; added_by?: string | null };

/** Check one event. Every problem is said with its field, so the caller fixes the call in one go. */
function checkEvent(v: unknown, today: string, near: (given: string, names: string[]) => string | null): { ok: Checked } | { errors: string[] } {
  if (!isObject(v)) return { errors: ["must be an object: { title, who?, date? or weekdays?, end_date?, repeat?, monthly_by?, start_time?, end_time?, location?, notes?, reminder?, kind?, added_by? }"] };
  const errors: string[] = [];
  for (const k of Object.keys(v)) if (!EVENT_FIELDS.includes(k)) { const n = near(k, EVENT_FIELDS); errors.push(`${k} is not a field of an event${n ? ` (did you mean ${n}?)` : ""}; the fields: ${EVENT_FIELDS.join(", ")}`); }
  const title = text(v.title);
  if (!title) errors.push("title is required");
  if (v.who != null && typeof v.who !== "string" && !(Array.isArray(v.who) && v.who.every((w) => typeof w === "string")))
    errors.push("who must be a family member's name, or a list of names for an event several of them share (one event for them all), or left out for everyone");

  // When: one date, or every week on weekdays (from `date`, or from today), or from a date on as `repeat` says.
  const repeat = v.repeat == null ? null : (REPEATS as readonly unknown[]).includes(v.repeat) ? (v.repeat as (typeof REPEATS)[number]) : null;
  if (v.repeat != null && !repeat) errors.push(`repeat must be one of: ${REPEATS.join(", ")}`);
  const date = v.date == null ? null : realDate(v.date);
  if (v.date != null && !date) errors.push(`date must be a real date as YYYY-MM-DD (${JSON.stringify(v.date)} is not)`);
  let days: number[] = [];
  if (v.weekdays != null) {
    if (!Array.isArray(v.weekdays) || !v.weekdays.length) errors.push(`weekdays must be a list of weekdays (${WEEKDAYS.join(", ")})`);
    else {
      days = v.weekdays.map(weekdayIndex);
      const bad = v.weekdays.filter((_, i) => days[i] < 0);
      if (bad.length) errors.push(`weekdays: ${bad.map((d) => JSON.stringify(d)).join(", ")} is not a weekday (${WEEKDAYS.join(", ")})`);
      if (repeat && repeat !== "weekly") errors.push("an event with weekdays happens every week: leave repeat out, or give a date instead of weekdays");
    }
  }
  // A monthly event by weekday of the month: the first Sunday (monthly_by "weekday", from a date that is a first Sunday), the
  // last Friday ("last_weekday", from a last Friday). Left out or "date": the date's day of the month.
  let monthly_by: Checked["monthly_by"];
  if (v.monthly_by != null) {
    if (!(MONTHLY_BY as readonly unknown[]).includes(v.monthly_by)) errors.push(`monthly_by must be one of: ${MONTHLY_BY.join(", ")} (weekday: the same weekday of the month as date, like the 1st Sunday; last_weekday: the last such weekday)`);
    else if (repeat !== "monthly") errors.push('monthly_by is only for repeat "monthly": leave it out, or say repeat "monthly"');
    else if (v.monthly_by === "date") monthly_by = null;
    else if (date) { const p = monthlyByProblem(date, v.monthly_by as string); if (p) errors.push(p); else monthly_by = v.monthly_by as "weekday" | "last_weekday"; }
  }
  if (!days.length && v.date == null) errors.push(repeat && repeat !== "none" ? `a ${repeat} event needs the date of its first day${repeat === "weekly" ? ", or weekdays" : repeat === "yearly" ? " (a birthday's date, any year)" : ""}`
    : "give a date (YYYY-MM-DD) for an event on one day, or weekdays for one that happens every week");

  // The times: typed as on the page ("16:30" or "4:30 pm"); none means all day.
  const times: Record<"start_time" | "end_time", string | null> = { start_time: null, end_time: null };
  for (const k of ["start_time", "end_time"] as const) {
    if (v[k] == null || v[k] === "") continue;
    const t = parseClock(v[k]);
    if (t) times[k] = t; else errors.push(`${k} must be a time like "16:30" or "4:30 pm" (${JSON.stringify(v[k])} is not)`);
  }
  if (times.end_time && !times.start_time && v.start_time == null) errors.push("start_time is needed when there is an end_time");
  if (times.start_time && times.end_time && toMin(times.end_time) <= toMin(times.start_time)) errors.push(`end_time (${times.end_time}) must be after start_time (${times.start_time})`);
  for (const k of ["location", "notes"] as const) if (v[k] != null && typeof v[k] !== "string") errors.push(`${k} must be text`);

  // The reminder: how long before the start, kept on the event itself (reminder_minutes). There is no "evening before" any more:
  // the 9 pm brief tells the family about tomorrow.
  let reminder_minutes: number | null | undefined;
  if (v.reminder === null) reminder_minutes = null;
  else if (typeof v.reminder === "number" && Number.isInteger(v.reminder) && v.reminder >= 0) reminder_minutes = v.reminder;
  else if (typeof v.reminder === "string" && /^(the\s+)?evening[\s_-]+before$/i.test(v.reminder.trim())) errors.push(`reminder "evening before" is gone: the 9 pm brief already tells the family about tomorrow. Leave reminder out (a timed event is nudged ${DEFAULT_REMINDER_MINUTES} minutes before), or give whole minutes`);
  else if (v.reminder !== undefined) errors.push(`reminder must be whole minutes before the start, like 60, or null for none (${JSON.stringify(v.reminder)} is not)`);
  const kind = v.kind == null ? undefined : (KINDS as readonly unknown[]).includes(v.kind) ? (v.kind as (typeof KINDS)[number]) : null;
  if (kind === null) errors.push(`kind must be one of: ${KINDS.join(", ")} (a deadline is a day something is due by)`);
  if (v.added_by != null && typeof v.added_by !== "string") errors.push("added_by must be the name of the family member who asked");
  // An event over several days in a row (a trip, a stay, a holiday): `date` is the first day, `end_date` the last. Once only: a
  // repeating event, or one on weekdays, has one day each time; a deadline is the one day something is due by.
  let end_date: string | null | undefined;
  if (v.end_date === null) end_date = null;
  else if (v.end_date !== undefined) {
    const last = realDate(v.end_date);
    if (!last) errors.push(`end_date must be a real date as YYYY-MM-DD (${JSON.stringify(v.end_date)} is not)`);
    else if ((repeat && repeat !== "none") || v.weekdays != null) errors.push("end_date is for an event on several days in a row, once: leave out repeat, or end_date");
    else if (kind === "deadline") errors.push("end_date is not for a deadline (a deadline is the one day something is due by)");
    else if (date && last <= date) errors.push(`end_date (${last}) must be after date (${date}): it is the last day; leave it out for an event on one day`);
    else end_date = last;
  }

  if (errors.length) return { errors };
  const from = date ?? today;
  const uniqueDays = [...new Set(days)].sort((a, b) => a - b);
  return { ok: { title: title!, who: whoNames(v.who), repeat: uniqueDays.length ? "weekly" : repeat ?? "none", dated: date != null, ...(monthly_by !== undefined ? { monthly_by } : {}), ...(end_date !== undefined ? { end_date } : {}),
    dates: uniqueDays.length ? uniqueDays.map((d) => firstOn(from, d)) : [from], ...times,
    ...(v.location !== undefined ? { location: text(v.location) } : {}), ...(v.notes !== undefined ? { notes: text(v.notes) } : {}),
    ...(reminder_minutes !== undefined ? { reminder_minutes } : {}), ...(kind ? { kind } : {}), ...(v.added_by !== undefined ? { added_by: text(v.added_by) } : {}) } };
}

type CheckedMember = { name: string; emoji?: string | null; colour?: string };
function checkMember(v: unknown, near: (given: string, names: string[]) => string | null): { ok: CheckedMember } | { errors: string[] } {
  if (!isObject(v)) return { errors: ["must be an object: { name, emoji?, colour? }"] };
  const errors: string[] = [];
  for (const k of Object.keys(v)) if (!MEMBER_FIELDS.includes(k)) { const n = near(k, MEMBER_FIELDS); errors.push(`${k} is not a field of a member${n ? ` (did you mean ${n}?)` : ""}; the fields: ${MEMBER_FIELDS.join(", ")}`); }
  const name = text(v.name);
  if (!name) errors.push("name is required");
  if (v.emoji != null && typeof v.emoji !== "string") errors.push("emoji must be one emoji");
  if (v.colour != null && !(COLOURS as readonly unknown[]).includes(v.colour)) errors.push(`colour must be one of: ${COLOURS.join(", ")}`);
  if (errors.length) return { errors };
  return { ok: { name: name!, ...(v.emoji !== undefined ? { emoji: text(v.emoji) } : {}), ...(v.colour != null ? { colour: v.colour as string } : {}) } };
}

/** Events in one call that differ only by who (the same class sent once per kid) become one event naming them all. Rows
 *  whose times, place or anything else differ stay apart: two kids at skating at different times are two events. */
function sharedOnce(checked: Checked[]): Checked[] {
  const out: Checked[] = [], keys: string[] = [];
  for (const e of checked) {
    const { who, added_by, ...rest } = e;
    const key = JSON.stringify({ ...rest, title: rest.title.toLowerCase() }, Object.keys({ ...rest }).sort());
    const i = who.length ? keys.indexOf(key) : -1;
    if (i >= 0 && out[i].who.length) { for (const n of who) if (!out[i].who.some((m) => same(m, n))) out[i].who.push(n); continue; }
    out.push({ ...e, who: [...who] }); keys.push(who.length ? key : "");
  }
  return out;
}

/** Who is writing: the agent Flock relayed, the person on the page, or the app itself. */
const writer = (c: Context): string => {
  const agent = c.req.header("x-flock-agent")?.trim(); if (agent) return `agent:${agent}`;
  const user = c.req.header("x-flock-user")?.trim(); return user ? `user:${user}` : "app";
};

/** `now`: the app's clock, for tests. `near`: the closest of a list of names to a mistyped one (agentOps.ts closest).
 *  `platform`: Flock's to-do list (the SDK's PlatformContext), for a to-do ticked on the page. */
export function mountEventRoutes(hono: Hono<any>, kit: { db: Db; sqlite: any; emitChange: Emit }, deps: { now?: () => Date; near?: (given: string, names: string[]) => string | null; platform?: () => TasksPlatform | null; appId?: string } = {}) {
  const { db } = kit;
  const near = deps.near ?? (() => null);
  const cal: Cal = { kit, now: deps.now ?? (() => new Date()), platform: deps.platform ?? (() => null), ...(deps.appId ? { appId: deps.appId } : {}) };

  // "Your Schedule" in Flock reads the family's days here (flock.app.json widgets).
  mountWidget(hono, db, cal.now);

  // Each event's source labels and to-dos, for the pages (the two tables are the app's own: not on /api/_data).
  hono.get("/api/events/extras", (c) => c.json({ events: extras(db) }));

  // A to-do ticked (or unticked) on the page: { event_id, key, done }. Settled here, and taken off Flock's list.
  hono.post("/api/todos/done", async (c) => {
    const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b || typeof b.event_id !== "string" || typeof b.key !== "string" || typeof b.done !== "boolean") return c.json({ ok: false, reason: "send { event_id, key, done }" }, 400);
    const by = writer(c);
    // Who ticked it, as Flock knows them: "owner" for the owner, else the proxy's X-Flock-User ("user:<id>").
    const user = c.req.header("x-flock-user")?.trim() || null;
    const person = c.req.header("x-flock-role")?.trim() === "owner" ? "owner" : user;
    const t = setTodoDone(cal, b.event_id, b.key, b.done, by, person);
    if (!t) return c.json({ ok: false, reason: "no such to-do" }, 404);
    kit.emitChange("events", b.event_id, "update", by);
    await syncTodos(cal);
    // Someone else had settled it on Flock's list first: say so ("Already done by Ravi.").
    const now = cal.kit.db.select().from(todos).where(eq(todos.id, t.id)).get();
    return c.json({ ok: true, todo: { key: t.key, title: t.title, due: t.due, done: t.status === "done" }, ...(now?.done_note ? { message: now.done_note } : {}) });
  });

  // add_events { events: [...], members?: [...] } → POST /api/events/add. All or nothing: a refusal (400) names each bad event
  // and field, and nothing is written. An event sent again (the same title, person, start time and day) changes the one there,
  // so a call repeated after a timeout does not double the calendar.
  hono.post("/api/events/add", async (c) => {
    let b: unknown = null;
    try { b = await c.req.json(); } catch { /* no JSON: refused below */ }
    const refuse = (reason: string) => c.json({ ok: false, reason }, 400);
    if (!isObject(b) || !Array.isArray(b.events) || !b.events.length) return refuse("events must be a list with at least one event: { title, who?, date? or weekdays?, end_date?, repeat?, monthly_by?, start_time?, end_time?, location?, notes?, reminder?, kind?, added_by? }");
    if (b.members != null && !Array.isArray(b.members)) return refuse("members must be a list of { name, emoji?, colour? }");
    if (b.added_by != null && typeof b.added_by !== "string") return refuse("added_by must be the name of the family member who asked");
    const addedBy = text(b.added_by);
    const today = isoDate((deps.now ?? (() => new Date()))());
    const problems: string[] = [], checked: Checked[] = [], people: CheckedMember[] = [];
    (b.events as unknown[]).forEach((e, i) => {
      const r = checkEvent(e, today, near);
      const label = `events[${i}]${isObject(e) && text(e.title) ? ` (${text(e.title)})` : ""}`;
      if ("errors" in r) problems.push(...r.errors.map((m) => `${label}: ${m}`)); else checked.push(r.ok);
    });
    ((b.members as unknown[] | undefined) ?? []).forEach((m, i) => {
      const r = checkMember(m, near);
      if ("errors" in r) problems.push(...r.errors.map((x) => `members[${i}]: ${x}`)); else people.push(r.ok);
    });
    if (problems.length) return refuse(`Nothing was added. ${problems.join(". ")}. Fix these and send the whole call again.`);
    const shared = sharedOnce(checked);

    const by = writer(c);
    // The sample family and its week give way to the real one: cleared through the kit's own route (one change the owner can
    // undo), and only now that the call is known to be good. Rows the owner edited are theirs and stay.
    let samples_cleared = 0;
    if (by !== "app") {
      const headers: Record<string, string> = {};
      for (const h of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(h); if (v) headers[h] = v; }
      const res = await hono.request("/api/_data/_samples/clear", { method: "POST", headers });
      if (res.ok) samples_cleared = Number(((await res.json().catch(() => null)) as any)?.cleared ?? 0);
    }

    const changes: [string, string, "insert" | "update" | "delete"][] = [];
    const out = db.transaction((tx) => {
      const family = tx.select().from(members).all();
      const added: string[] = [];
      /** The member of that name, whatever its capitals; made when there is none, with the next colour so each has their own. */
      const member = (m: CheckedMember) => {
        const had = family.find((f) => same(f.name, m.name));
        if (had) {
          if (m.emoji === undefined && m.colour === undefined) return had;
          const row = tx.update(members).set({ ...(m.emoji !== undefined ? { emoji: m.emoji } : {}), ...(m.colour ? { colour: m.colour } : {}), updated_at: new Date().toISOString(), updated_by: by })
            .where(eq(members.id, had.id)).returning().get();
          family[family.indexOf(had)] = row; changes.push(["members", row.id, "update"]);
          return row;
        }
        const row = tx.insert(members).values({ name: m.name, colour: m.colour ?? COLOURS[family.length % COLOURS.length], emoji: m.emoji ?? null, updated_by: by }).returning().get();
        family.push(row); added.push(row.name); changes.push(["members", row.id, "insert"]);
        return row;
      };
      for (const m of people) member(m);

      const existing = tx.select().from(events).all();
      const rows: EventRow[] = [];
      let made = 0, updated = 0;
      /** Rows with to-dos or sources stay their own: folding them would cut those links. */
      const linked = (id: string) => !!tx.select().from(todos).where(eq(todos.event_id, id)).get() || !!tx.select().from(event_sources).where(eq(event_sources.event_id, id)).get();
      for (const e of shared) {
        // Each name is written exactly as the member is named: the week view matches on it.
        const names = e.who.map((n) => member({ name: n }).name);
        for (const date of e.dates) {
          // The same event: on the same day for a one-off, the same weekday for a weekly one, the same day of the month for a
          // monthly one (or the same weekday of the month, read as this call says: so a meeting first kept by date and sent again
          // with monthly_by is changed, not doubled); a daily one has no day to differ by.
          const day = (d: string, x?: EventRow) => {
            const reading = e.monthly_by !== undefined ? e.monthly_by : (x?.monthly_by ?? null);
            return e.repeat === "weekly" ? parseDate(d).getDay() : e.repeat === "monthly" ? (reading === "weekday" ? `${weekOfMonth(d)}:${parseDate(d).getDay()}` : reading === "last_weekday" ? `last:${parseDate(d).getDay()}` : parseDate(d).getDate())
              : e.repeat === "yearly" ? d.slice(5) : e.repeat === "daily" ? 0 : d;
          };
          // The same event for anyone it names: a row for one kid, sent again for both kids, is that row, now for both; the
          // rows a re-run finds one per kid (identical but for who) fold into one, so the class is on the calendar once.
          const sameSlot = (x: EventRow) => same(x.title, e.title) && x.repeat === e.repeat && (x.start_time ?? null) === e.start_time && day(x.date, x) === day(date, x);
          const forThem = (x: EventRow) => { const xs = whoNames(x.who); return names.length ? xs.some((n) => names.some((m) => same(n, m))) : !xs.length; };
          const hits = existing.filter((x) => x.status !== "cancelled" && sameSlot(x) && forThem(x));
          const had = hits[0] ?? existing.find((x) => sameSlot(x) && forThem(x));
          const folded = hits.slice(1).filter((x) => !linked(x.id));
          // The names the row had first, then the call's, then the folded rows'.
          const all: string[] = [];
          for (const n of [...whoNames(had?.who), ...names, ...folded.flatMap((x) => whoNames(x.who))]) if (!all.some((m) => same(m, n))) all.push(n);
          const who = all.length ? all.join(WHO_JOIN) : null;
          const set = { end_time: e.end_time, ...(e.monthly_by !== undefined ? { monthly_by: e.monthly_by } : {}), ...(e.end_date !== undefined ? { end_date: e.end_date } : {}), ...(e.location !== undefined ? { location: e.location } : {}), ...(e.notes !== undefined ? { notes: e.notes } : {}),
            ...(e.reminder_minutes !== undefined ? { reminder_minutes: e.reminder_minutes } : {}), ...(e.kind ? { kind: e.kind } : {}) };
          let row: EventRow;
          if (had) {
            // A repeating event already there keeps the day it began, unless this call says the date.
            row = tx.update(events).set({ ...set, ...(e.repeat !== "none" && !e.dated ? {} : { date }), ...(who !== had.who ? { who } : {}), updated_at: new Date().toISOString(), updated_by: by }).where(eq(events.id, had.id)).returning().get();
            existing[existing.indexOf(had)] = row; updated++; changes.push(["events", row.id, "update"]);
            for (const x of folded) { tx.delete(events).where(eq(events.id, x.id)).run(); existing.splice(existing.indexOf(x), 1); changes.push(["events", x.id, "delete"]); }
          } else {
            // A new timed event is nudged before it starts unless the call said otherwise, a weekly or daily routine never;
            // who asked is kept as added_by.
            const added_by = e.added_by !== undefined ? e.added_by : addedBy;
            row = tx.insert(events).values({ title: e.title, date, repeat: e.repeat, start_time: e.start_time, who, added_by,
              ...(e.start_time && e.reminder_minutes === undefined && nudgedByDefault(e.repeat) ? { reminder_minutes: DEFAULT_REMINDER_MINUTES } : {}), ...set, updated_by: by }).returning().get();
            existing.push(row); made++; changes.push(["events", row.id, "insert"]);
          }
          rows.push(row);
        }
      }
      return { added: made, updated, members_added: added, events: rows };
    });
    for (const [table, id, op] of changes) kit.emitChange(table, id, op, by);
    void kickPhotos();   // an outing or a trip typed in gets its photo in the background
    return c.json({ ...out, samples_cleared,
      // monthly_by: how a monthly event comes round ("date" when by its day of the month); null for any other.
      // end_date: the last day of an event over several days; null for one day.
      events: out.events.map((r) => ({ id: r.id, title: r.title, who: r.who, date: r.date, end_date: r.end_date ?? null, repeat: r.repeat, monthly_by: r.repeat === "monthly" ? r.monthly_by ?? "date" : null, start_time: r.start_time, end_time: r.end_time, reminder_minutes: r.reminder_minutes, kind: r.kind, added_by: r.added_by })) });
  });
}
