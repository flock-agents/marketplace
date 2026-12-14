// On a Flock without the event store (platform.events), the trip's booked legs, stays and tickets go to the family's calendar
// through Flock's gate (platform.family.importEvents); with the store (events-put.ts) only what was sent before is kept in step:
// the app never calls Family Calendar itself. Since 0.11.0 so do the places and things to do the family approved on a day,
// booked or not (a suggestion stays in the planner), and every item carries its travellers. Each booked route row and each approved activity is one item, kept in the
// private outbox `calendar_pushes` by its ref. An item is sent when what it says differs from what was last sent, so a
// failed push (no family yet, an older Flock, a refusal) waits there and goes with the next change. Nothing here throws,
// and a push never stops a booking being recorded.
import { createHash } from "crypto";
import { asc, eq, inArray, isNull } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, calendar_pushes, route_rows, stops as timeline } from "./db/schema";
import { activities } from "./search/schema";
import { bookingJourneys } from "./route/link";
import { tripTitleOf } from "./trip-name";
import { putTripEvents, type TripEvents } from "./events-put";

/** One Family Calendar import_events item, as the trip app sends it (kind is always "event": plan-prep types it). */
export type ImportItem = {
  ref: string; match: string[]; kind: "event"; title: string; date: string;
  end_date?: string; start_time?: string; end_time?: string; location?: string; notes?: string; /** true: taken off; false: back after this app took it off (Family Calendar 3.6.4 reopens it) */ cancelled?: boolean; changed_at?: string;
  /** Who is going: the booking's passengers, or for a thing not booked the trip's (its tickets' names). Family Calendar 3.5+. */
  travellers?: string[];
};
export type ImportPayload = { source: string; label: string; items: ImportItem[] };
type Answer = { ok: true; data: { answer: unknown; marked?: number } } | { ok: false; reason?: string; status?: number; skipped?: boolean };
/** The part of the SDK's platform.family the push uses. */
export type FamilyPush = { importEvents(p: ImportPayload, o?: { targetAppId?: string }): Promise<Answer> };
/** What the routes are given to push after a change: the platform's family and event store (each absent on an older Flock or
 *  in a test) and this app's id. */
export type PushDeps = { family?: FamilyPush; events?: TripEvents; appId: string };

export const MAX_ITEMS = 50;
export const MAX_BYTES = 32 * 1024;
/** How long a route waits for the push before it answers anyway. */
export const PUSH_WAIT_MS = 15_000;

type Booking = typeof bookings.$inferSelect;
type Entry = typeof timeline.$inferSelect;

/** A booking reference or a flight/train number as Email Desk finds it in a confirmation: no spaces, upper case. */
const bare = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "").toUpperCase();
const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

/** An ISO time with its zone, as Family Calendar needs: a time stored without one is read as UTC; an unreadable one is left out. */
function zoned(s: string | null | undefined): string | undefined {
  if (!s) return undefined;
  const t = /(Z|[+-]\d{2}:\d{2})$/.test(s) ? s : `${s.replace(" ", "T")}Z`;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** A booking's time for the calendar: its source's own time when it came from a mail or a calendar event, else its last update. */
const bookingTime = (b: { changed_at?: string | null; updated_at?: string | null }) => zoned(b.changed_at) ?? zoned(b.updated_at);

/** The trip's name, the one rule the Route page's header uses too (trip-name.ts). */
export function tripTitle(kit: Kit, rows: { type: string; place: string | null }[]): string {
  return tripTitleOf(kit, rows);
}

/** A traveller entry that names no one: "The family", or counts sent for names ("3 adults, 1 child (6)"). */
const NO_NAME = /^(the family|\d+\s+(adult|child|children|people|person|travell?ers?)\b)/i;
/** The names a booking's travellers JSON holds, each once. */
function namesOf(json: string | null | undefined): string[] {
  let v: unknown = [];
  try { v = JSON.parse(json ?? "[]"); } catch { /* none */ }
  const out: string[] = [];
  for (const n of Array.isArray(v) ? v : []) {
    if (typeof n !== "string" || !n.trim() || NO_NAME.test(n.trim())) continue;
    if (!out.some((x) => x.toLowerCase() === n.trim().toLowerCase())) out.push(n.trim());
  }
  return out.slice(0, 20);
}
/** An activity the family approved (its must-do, or an idea kept on its day). */
const APPROVED = new Set(["approved", "kept"]);

/** Drops the fields with no value, so an item's hash and its JSON say only what it has. */
const compact = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length && v !== o.match))) as any;

/** "Flight to Budapest, LH 763": the number as booked ("LH 763"); a bare number ("763") is given its carrier. */
function legTitle(b: Booking, city: string, numbers: string[]): string {
  const what = b.kind === "flight" ? "Flight" : b.kind === "train" ? "Train" : "Travel";
  const named = numbers.map((n) => (b.kind === "flight" && !/^[A-Za-z]/.test(n) ? `${b.provider} ${n}` : n)).join(", ");
  return named ? `${what} to ${city}, ${named}` : `${what} to ${city}`;
}

/** An item's ref, keyed by what was booked, never by the route row holding it: a re-link or a route edit keeps the ref, so
 *  Family Calendar keeps one event. `part` is the journey's index in its booking (0 the way out, 1 the way back) or "stay". */
export const bookingRef = (appId: string, bookingId: string, part: number | "stay") => `trip:${appId}:booking:${bookingId}:${part}`;
export const activityRef = (appId: string, activityId: string) => `trip:${appId}:activity:${activityId}`;
/** A flight or train number Email Desk would find: letters and digits ("LH763", "RJ1041"); a bare "763" never matches a mail. */
const matchable = (kind: string) => (n: string) => kind !== "flight" || /[A-Z]/.test(n);

/** What the central event store is told of an item beyond the calendar's own fields (events-put.ts): its kind, the ends of a
 *  journey and its booking's details. */
export type EventExtra = { kind: "flight" | "train" | "bus" | "stay" | "visit" | "event"; fromPlace?: string; toPlace?: string; details?: Record<string, string> };
/** One item of the trip, as Family Calendar is sent it and as the event store is: `pnr` is its booking's reference (bare), or
 *  null for a place not booked; `stopIds` the timeline stops it stands for (the Bookings page reads their live status). */
export type TripEntry = { item: ImportItem; extra: EventExtra; pnr: string | null; stopIds: string[] };

/**
 * The trip's calendar items: one per booking part a route row holds (the journey on the row's held day, or the stay) and one
 * per booked activity. A part whose booking is cancelled is an item with cancelled: true. Reads only.
 */
export function itemsForTrip(kit: Kit, appId: string): ImportItem[] {
  return tripEntries(kit, appId).map((e) => e.item);
}

/** The kind of a journey in the event store: the booking's own, or a bus by the route's mode. */
const journeyKind = (b: Booking, mode: string | null | undefined): EventExtra["kind"] =>
  b.kind === "flight" || b.kind === "train" ? b.kind : mode === "bus" ? "bus" : "event";

/** itemsForTrip's items, each with what the event store needs too. Reads only. */
export function tripEntries(kit: Kit, appId: string): TripEntry[] {
  const rows = kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[];
  const name = tripTitle(kit, rows);
  // "Part of Christmas in Varkala"; a name that ends in "trip" reads "Part of the Varkala trip" (review M1).
  const notes = /\btrip$/i.test(name) ? `Part of the ${name}` : `Part of ${name}`;
  const held = rows.filter((r) => r.booking_id && (r.type === "leg" || r.type === "stop"));
  const allActs = kit.db.select().from(activities).all() as any[];
  const acts = allActs.filter((a) => a.booking_id);
  // The things to do the family approved on a day and not booked: each goes on its day, at its time when it has one.
  const planned = allActs.filter((a) => !a.booking_id && a.day && APPROVED.has(a.status) && a.name?.trim());
  const ids = uniq([...held.map((r) => r.booking_id), ...acts.map((a) => a.booking_id)]);
  if (!ids.length && !planned.length) return [] as TripEntry[];
  const byId = new Map((ids.length ? kit.db.select().from(bookings).where(inArray(bookings.id, ids)).all() as Booking[] : []).map((b) => [b.id, b]));
  // The trip's travellers, for what no ticket names: every live booking's passengers, each once.
  const tripNames = namesOf(JSON.stringify((kit.db.select().from(bookings).all() as Booking[]).filter((b) => b.status !== "cancelled").flatMap((b) => namesOf(b.travellers))));
  const whoOf = (b?: Booking) => { const n = b ? namesOf(b.travellers) : []; return n.length ? n : tripNames; };
  const entriesOf = (b: Booking): Entry[] => {
    const all = kit.db.select().from(timeline).where(eq(timeline.booking_id, b.id)).all() as Entry[];
    // A cancelled booking's entries are all cancelled: the item still says what it was.
    return b.status === "cancelled" ? all : all.filter((e) => e.status !== "cancelled");
  };
  const head = (b: Booking) => ({ kind: "event" as const, notes, ...(b.status === "cancelled" && { cancelled: true as const }), changed_at: bookingTime(b) });

  const out: TripEntry[] = [];
  for (const r of held) {
    const b = byId.get(r.booking_id);
    if (!b) continue;
    const entries = entriesOf(b);
    if (r.type === "stop") {
      const e = entries.find((x) => x.kind === "stay");
      if (!e) continue;
      out.push({ item: compact({ ref: bookingRef(appId, b.id, "stay"), match: uniq([bare(b.ref)]), ...head(b), title: `Stay at ${e.title}`, date: e.day, end_date: e.end_day,
        start_time: e.time, location: e.place, travellers: whoOf(b) }), extra: { kind: "stay", details: compact({ provider: b.provider }) }, pnr: bare(b.ref) || null, stopIds: [e.id] });
      continue;
    }
    const all = bookingJourneys(entries.map((e) => ({ ...e, status: "planned" })));
    const day = r.held_dates?.slice(0, 10);
    const j = all.find((x) => x[0].day === day) ?? all[0];
    if (!j) continue;
    const first = j[0], last = j[j.length - 1];
    const i = rows.findIndex((x) => x.id === r.id);
    const city = rows[i + 1]?.place ?? last.to_place ?? "";
    const numbers = j.map((e) => e.number).filter((n): n is string => !!n);
    const endDay = last.end_day ?? last.day;
    const other = endDay !== first.day;
    const seat = j.map((e) => e.seat_status).find((x) => !!x?.trim());
    out.push({ item: compact({ ref: bookingRef(appId, b.id, all.indexOf(j)), match: uniq([bare(b.ref), ...numbers.map(bare).filter(matchable(b.kind))]), ...head(b), title: legTitle(b, city, numbers), date: first.day,
      start_time: first.time, ...(other && { end_date: endDay }), ...(last.end_time && (other || last.end_time !== first.time) && { end_time: last.end_time }),
      location: first.place, travellers: whoOf(b) }),
      extra: compact({ kind: journeyKind(b, r.mode), fromPlace: first.place, toPlace: last.to_place ?? city, details: compact({ carrier: b.provider, number: numbers.join(", "), seat }) }),
      pnr: bare(b.ref) || null, stopIds: j.map((e) => e.id) });
  }
  for (const a of acts) {
    const b = byId.get(a.booking_id);
    if (!b || !a.day || !a.booked || a.status === "rejected") continue;
    // Its time changes with the activity too: the later of the booking's and the activity's own update.
    const changed = [bookingTime(b), zoned(a.updated_at)].filter((x): x is string => !!x).sort().pop();
    out.push({ item: compact({ ref: activityRef(appId, a.id), match: uniq([bare(b.ref)]), ...head(b), title: a.name, date: a.day,
      start_time: a.start, end_time: a.end, location: a.place, changed_at: changed, travellers: whoOf(b) }),
      extra: { kind: "visit", details: compact({ provider: b.provider, booked: a.booked }) }, pnr: bare(b.ref) || null, stopIds: [] });
  }
  for (const a of planned) {
    out.push({ item: compact({ ref: activityRef(appId, a.id), match: [], kind: "event", notes, title: a.name.trim(), date: a.day, start_time: a.start, end_time: a.start ? a.end : undefined,
      location: a.place, changed_at: zoned(a.updated_at), travellers: tripNames }), extra: { kind: "visit" }, pnr: null, stopIds: [] });
  }
  return out;
}

/** What an item says, apart from when it changed: an item is sent again only when this differs. */
const hashOf = (it: ImportItem) => { const { changed_at: _c, ...rest } = it; return createHash("sha1").update(JSON.stringify(rest)).digest("hex"); };
const parse = (s: string): ImportItem | null => { try { return JSON.parse(s); } catch { return null; } };
const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;

/** Batches of at most MAX_ITEMS items and MAX_BYTES each (with the payload's head). */
function batches(head: Omit<ImportPayload, "items">, items: ImportItem[]): ImportItem[][] {
  const out: ImportItem[][] = [];
  let cur: ImportItem[] = [];
  for (const it of items) {
    if (cur.length && (cur.length >= MAX_ITEMS || bytes({ ...head, items: [...cur, it] }) > MAX_BYTES)) { out.push(cur); cur = []; }
    cur.push(it);
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Brings the outbox up to date with the trip and sends what changed. `onlySent` (a Flock with the event store, 0.13.0): the
 * calendar reads the trip from the store, so nothing new is sent here; an item sent before keeps being updated, and comes
 * off when the trip lets go of it, so no copy the calendar already holds goes stale. An item no longer on the trip goes as cancelled when it
 * had been sent (0.11.0: also when a route or day edit let go of it, or an idea is no longer approved); one never sent is just
 * dropped. Outbox rows keyed the pre-release way (by route row) are dropped too. Never throws.
 */
export async function pushTrip(kit: Kit, family: FamilyPush | undefined, appId: string, opts: { onlySent?: boolean } = {}): Promise<{ sent: number; waiting: number }> {
  try {
    // Never sent, so nothing on the calendar: with the store, it never will be.
    if (opts.onlySent) kit.db.delete(calendar_pushes).where(isNull(calendar_pushes.sent_hash)).run();
    const items = itemsForTrip(kit, appId);
    const known = new Map((kit.db.select().from(calendar_pushes).all() as (typeof calendar_pushes.$inferSelect)[]).map((o) => [o.ref, o]));
    const now = new Date().toISOString();
    const stamp = { updated_at: now, updated_by: "app" };
    const keep = (given: ImportItem) => {
      const o = known.get(given.ref);
      // Back in the plan after it was sent cancelled (approved again, re-added to the route): it says so, so the calendar
      // brings its event back.
      const wasOff = o ? typeof parse(o.item)?.cancelled === "boolean" : false;   // false stays, so the item's hash is steady
      const it = !given.cancelled && wasOff ? { ...given, cancelled: false } : given;
      const json = JSON.stringify(it);
      if (!o && opts.onlySent) return;
      if (!o) kit.db.insert(calendar_pushes).values({ ref: it.ref, item: json, changed_at: it.changed_at ?? now, ...stamp } as any).run();
      else if (o.item !== json) kit.db.update(calendar_pushes).set({ item: json, changed_at: it.changed_at ?? now, ...stamp }).where(eq(calendar_pushes.ref, it.ref)).run();
    };
    kit.sqlite.transaction(() => {
      const live = new Set(items.map((i) => i.ref));
      for (const it of items) keep(it);
      const drop = (ref: string) => kit.db.delete(calendar_pushes).where(eq(calendar_pushes.ref, ref)).run();
      const allBookings = kit.db.select().from(bookings).all() as Booking[];
      const bookingOf = (ref: string, was: ImportItem): Booking | undefined => {
        const id = ref.slice(`trip:${appId}:booking:`.length).replace(/:[^:]*$/, "");
        if (ref.startsWith(`trip:${appId}:booking:`)) return allBookings.find((b) => b.id === id);
        const act = kit.db.select().from(activities).where(eq(activities.id, ref.slice(`trip:${appId}:activity:`.length))).get() as any;
        return allBookings.find((b) => (act?.booking_id ? b.id === act.booking_id : bare(b.ref) === was.match[0]));
      };
      for (const o of known.values()) {
        if (live.has(o.ref)) continue;
        if (!o.ref.startsWith(`trip:${appId}:booking:`) && !o.ref.startsWith(`trip:${appId}:activity:`)) { drop(o.ref); continue; }
        const was = parse(o.item);
        if (!was || was.cancelled) continue;
        // Never sent: nothing on the calendar to take off.
        if (!o.sent_hash) { drop(o.ref); continue; }
        // Sent before and no longer in the plan (its booking cancelled, a route or day edit let go of it, an idea no longer
        // approved): it comes off the calendar.
        const b = bookingOf(o.ref, was);
        keep({ ...was, cancelled: true, changed_at: (b && b.status === "cancelled" && bookingTime(b)) || now });
      }
    })();

    const due = (kit.db.select().from(calendar_pushes).orderBy(asc(calendar_pushes.changed_at), asc(calendar_pushes.ref)).all() as (typeof calendar_pushes.$inferSelect)[])
      .map((o) => ({ o, it: parse(o.item) })).filter((x): x is { o: typeof x.o; it: ImportItem } => !!x.it && hashOf(x.it) !== x.o.sent_hash);
    if (!due.length) return { sent: 0, waiting: 0 };
    const mark = (ref: string, patch: { sent_hash?: string | null; last_error: string | null }) =>
      kit.db.update(calendar_pushes).set({ ...patch, ...stamp }).where(eq(calendar_pushes.ref, ref)).run();
    if (!family?.importEvents) {
      for (const { o } of due) mark(o.ref, { last_error: "This Flock has no family push yet." });
      return { sent: 0, waiting: due.length };
    }

    const head = { source: `trip:${appId}`, label: tripTitle(kit, kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]) };
    let sent = 0;
    for (const batch of batches(head, due.map((d) => d.it))) {
      let r: Answer;
      try { r = await family.importEvents({ ...head, items: batch }); } catch (e) { r = { ok: false, reason: (e as Error)?.message ?? String(e) }; }
      const results = r.ok ? (r.data?.answer as { results?: unknown } | null)?.results : undefined;
      if (!r.ok || !Array.isArray(results)) {
        const why = r.ok ? "Family Calendar's answer had no results." : r.skipped ? "Flock is not reachable from this app." : `${r.status ? `${r.status} ` : ""}${r.reason ?? "failed"}`;
        for (const it of batch) mark(it.ref, { last_error: why });
        break; // the next change tries again
      }
      const said = new Map((results as { ref?: unknown; result?: unknown; reason?: unknown }[]).map((x) => [String(x.ref), x]));
      for (const it of batch) {
        const a = said.get(it.ref);
        if (a?.result === "refused") mark(it.ref, { last_error: String(a.reason ?? "refused") });
        else { mark(it.ref, { sent_hash: hashOf(it), last_error: null }); sent++; }
      }
    }
    return { sent, waiting: due.length - sent };
  } catch (e) {
    console.warn("[trip-planner] calendar push failed:", (e as Error)?.message);
    return { sent: 0, waiting: 0 };
  }
}

/** Whether this Flock has the event store, which Family Calendar reads the trip from (4.0.0 on). */
export const hasStore = (events: TripEvents | undefined): boolean => typeof events?.put === "function" && typeof events.cancel === "function";

/** Both pushes, in order. With the store, the Family Calendar push only keeps what it sent before in step (owner, 14 Dec:
 *  one write per booking, to the store; a second copy through the calendar made two rows of a place with no booking ref). */
async function pushBoth(kit: Kit, push: PushDeps): Promise<number> {
  const a = await pushTrip(kit, push.family, push.appId, { onlySent: hasStore(push.events) });
  const b = await putTripEvents(kit, push.events, push.appId);
  return a.waiting + b.waiting;
}

/** A route's push after its change: the event store's, and the Family Calendar's only on a Flock without the store (or for
 *  what it sent before). Waited for at most PUSH_WAIT_MS, never throws; nothing when the route has no push wired. */
export async function pushAfterChange(kit: Kit, push: PushDeps | undefined): Promise<void> {
  if (!push) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const both = pushBoth(kit, push);
  await Promise.race([both, new Promise<void>((r) => { timer = setTimeout(r, PUSH_WAIT_MS); })]).catch(() => {});
  clearTimeout(timer);
}

/** How long the boot push waits before each further try while anything is still waiting: 30 s, 2 min, 10 min. */
export const BOOT_RETRY_MS = [30_000, 120_000, 600_000];

/**
 * The push once on boot, then again while anything waits (a new version's first call can come before Flock knows its
 * token, which refuses it). Each try is pushAfterChange's two pushes; stops at the first try with nothing waiting. Never throws.
 */
export async function pushOnBoot(kit: Kit, push: PushDeps | undefined, delays: number[] = BOOT_RETRY_MS,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  if (!push) return;
  const once = async () => {
    try { return await pushBoth(kit, push); } catch { return 0; }
  };
  let waiting = await once();
  for (const ms of delays) {
    if (!waiting) return;
    await wait(ms);
    waiting = await once();
  }
}
