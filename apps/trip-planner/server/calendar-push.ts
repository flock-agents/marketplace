// The trip's booked legs, stays and tickets go to the family's calendar, through Flock's gate (platform.family.importEvents):
// the app never calls Family Calendar itself. Each booked route row and each booked activity is one item, kept in the
// private outbox `calendar_pushes` by its ref. An item is sent when what it says differs from what was last sent, so a
// failed push (no family yet, an older Flock, a refusal) waits there and goes with the next change. Nothing here throws,
// and a push never stops a booking being recorded.
import { createHash } from "crypto";
import { asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, calendar_pushes, route_rows, stops as timeline } from "./db/schema";
import { activities } from "./search/schema";
import { bookingJourneys } from "./route/link";

/** One Family Calendar import_events item, as the trip app sends it (kind is always "event": plan-prep types it). */
export type ImportItem = {
  ref: string; match: string[]; kind: "event"; title: string; date: string;
  end_date?: string; start_time?: string; end_time?: string; location?: string; notes?: string; cancelled?: true; changed_at?: string;
};
export type ImportPayload = { source: string; label: string; items: ImportItem[] };
type Answer = { ok: true; data: { answer: unknown; marked?: number } } | { ok: false; reason?: string; status?: number; skipped?: boolean };
/** The part of the SDK's platform.family the push uses. */
export type FamilyPush = { importEvents(p: ImportPayload, o?: { targetAppId?: string }): Promise<Answer> };
/** What the routes are given to push after a change: the platform's family (absent on an older Flock or in a test) and this app's id. */
export type PushDeps = { family?: FamilyPush; appId: string };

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

/** The trip's name, as the Route page titles it: the destination when set, else its cities ("Budapest, Prague and Vienna"). */
export function tripTitle(kit: Kit, rows: { type: string; place: string | null }[]): string {
  const dest = (kit.settings.get<string>("destination") ?? "").trim();
  if (dest) return dest;
  const cities = rows.filter((r) => r.type === "stop" && r.place).map((r) => r.place!);
  return cities.length <= 1 ? cities[0] ?? "" : `${cities.slice(0, -1).join(", ")} and ${cities[cities.length - 1]}`;
}

/** Drops the fields with no value, so an item's hash and its JSON say only what it has. */
const compact = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as any;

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

/**
 * The trip's calendar items: one per booking part a route row holds (the journey on the row's held day, or the stay) and one
 * per booked activity. A part whose booking is cancelled is an item with cancelled: true. Reads only.
 */
export function itemsForTrip(kit: Kit, appId: string): ImportItem[] {
  const rows = kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[];
  const notes = `Part of the ${tripTitle(kit, rows)} trip`;
  const held = rows.filter((r) => r.booking_id && (r.type === "leg" || r.type === "stop"));
  const acts = kit.db.select().from(activities).where(isNotNull(activities.booking_id)).all() as any[];
  const ids = uniq([...held.map((r) => r.booking_id), ...acts.map((a) => a.booking_id)]);
  if (!ids.length) return [];
  const byId = new Map((kit.db.select().from(bookings).where(inArray(bookings.id, ids)).all() as Booking[]).map((b) => [b.id, b]));
  const entriesOf = (b: Booking): Entry[] => {
    const all = kit.db.select().from(timeline).where(eq(timeline.booking_id, b.id)).all() as Entry[];
    // A cancelled booking's entries are all cancelled: the item still says what it was.
    return b.status === "cancelled" ? all : all.filter((e) => e.status !== "cancelled");
  };
  const head = (b: Booking) => ({ kind: "event" as const, notes, ...(b.status === "cancelled" && { cancelled: true as const }), changed_at: bookingTime(b) });

  const out: ImportItem[] = [];
  for (const r of held) {
    const b = byId.get(r.booking_id);
    if (!b) continue;
    const entries = entriesOf(b);
    if (r.type === "stop") {
      const e = entries.find((x) => x.kind === "stay");
      if (!e) continue;
      out.push(compact({ ref: bookingRef(appId, b.id, "stay"), match: uniq([bare(b.ref)]), ...head(b), title: `Stay at ${e.title}`, date: e.day, end_date: e.end_day,
        start_time: e.time, location: e.place }));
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
    out.push(compact({ ref: bookingRef(appId, b.id, all.indexOf(j)), match: uniq([bare(b.ref), ...numbers.map(bare).filter(matchable(b.kind))]), ...head(b), title: legTitle(b, city, numbers), date: first.day,
      start_time: first.time, ...(other && { end_date: endDay }), ...(last.end_time && (other || last.end_time !== first.time) && { end_time: last.end_time }),
      location: first.place }));
  }
  for (const a of acts) {
    const b = byId.get(a.booking_id);
    if (!b || !a.day || !a.booked || a.status === "rejected") continue;
    // Its time changes with the activity too: the later of the booking's and the activity's own update.
    const changed = [bookingTime(b), zoned(a.updated_at)].filter((x): x is string => !!x).sort().pop();
    out.push(compact({ ref: activityRef(appId, a.id), match: uniq([bare(b.ref)]), ...head(b), title: a.name, date: a.day,
      start_time: a.start, end_time: a.end, location: a.place, changed_at: changed }));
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
 * Brings the outbox up to date with the trip and sends what changed. An item no longer on the trip goes as cancelled only when
 * its booking is cancelled or removed (and it had been sent); otherwise (a route edit let go of it) its outbox row is dropped
 * and the event stays on the calendar. Outbox rows keyed the pre-release way (by route row) are dropped too. Never throws.
 */
export async function pushTrip(kit: Kit, family: FamilyPush | undefined, appId: string): Promise<{ sent: number; waiting: number }> {
  try {
    const items = itemsForTrip(kit, appId);
    const known = new Map((kit.db.select().from(calendar_pushes).all() as (typeof calendar_pushes.$inferSelect)[]).map((o) => [o.ref, o]));
    const now = new Date().toISOString();
    const stamp = { updated_at: now, updated_by: "app" };
    const keep = (it: ImportItem) => {
      const o = known.get(it.ref), json = JSON.stringify(it);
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
        const b = bookingOf(o.ref, was);
        // Its booking still holds: nothing to take off the calendar.
        if (!o.sent_hash || (b && b.status !== "cancelled")) { drop(o.ref); continue; }
        keep({ ...was, cancelled: true, changed_at: (b && bookingTime(b)) ?? now });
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

    const head = { source: `trip:${appId}`, label: `Trip: ${tripTitle(kit, kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[])}` };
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

/** A route's push after its change: waited for at most PUSH_WAIT_MS, never throws; nothing when the route has no push wired. */
export async function pushAfterChange(kit: Kit, push: PushDeps | undefined): Promise<void> {
  if (!push) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([pushTrip(kit, push.family, push.appId), new Promise<void>((r) => { timer = setTimeout(r, PUSH_WAIT_MS); })]).catch(() => {});
  clearTimeout(timer);
}
