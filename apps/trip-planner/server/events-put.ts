// The trip's bookings and kept places go into Flock's central event store (platform.events, Flock 0.27.0), where every
// calendar reads from and where Flock will run their prep. The store sets the owner from the chat the app sits in (a trip
// in the Personal Assistant chat is the person's, one in the Family group the family's) and the source (trip:<app id>), so
// neither is sent. Since 0.12.0, beside the Family Calendar push (calendar-push.ts), which goes on until the calendars read
// the store. Each item is one row of the private outbox `event_puts`, keyed by the item's own ref: it is written again only
// when what it says changes, so a refused write waits there and goes with the next change. An older Flock has no
// platform.events: then nothing here runs and the app does what it did before. Nothing here throws.
import { createHash } from "crypto";
import { asc, eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { event_puts, route_rows } from "./db/schema";
import { tripEntries, tripTitle, type TripEntry } from "./calendar-push";

/** One event as the trip writes it: the SDK's EventPutItem (platform.events.put), the fields the trip uses. */
export type TripEventItem = {
  ref: string; kind: string; title: string; date: string; endDate?: string; startTime?: string; endTime?: string;
  location?: string; fromPlace?: string; toPlace?: string; people?: string[]; details?: Record<string, string>; refs?: string[];
  notes?: string; status: "planned" | "booked"; sourceAt?: string; label?: string;
};
type Refused = { ok: false; code?: string; message?: string };
/** The part of the SDK's platform.events the trip uses. `get` and `prepInCore` may be missing (an older SDK). */
export type TripEvents = {
  put(item: TripEventItem): Promise<{ ok: true; data: { id: string } } | Refused>;
  cancel(req: { ref: string; sourceAt?: string | null }): Promise<{ ok: true; data: unknown } | Refused>;
  get?(id: string): Promise<{ ok: true; data: Record<string, unknown> } | Refused>;
  prepInCore?(): Promise<unknown>;
};

/** What the outbox row asks for: the event put by `ref`, or cancelled. */
type Ask = { op: "put"; ref: string; event: TripEventItem } | { op: "cancel"; ref: string; sourceAt?: string };
type Row = typeof event_puts.$inferSelect;

/** A refusal that every other write would get too: stop for now, the next change tries again. */
const STOPS_ALL = new Set(["not_declared", "no_owner", "rate_limited", "unavailable"]);
/** How long the Bookings page waits for the store's checks before it shows the trip as it is. */
const CHECKS_WAIT_MS = 3_000;

const parse = <T>(s: string | null | undefined): T | null => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
/** What an ask says, apart from when the trip learnt it: an ask is sent again only when this differs. */
const hashOf = (a: Ask) => {
  const { sourceAt: _s, ...rest } = a.op === "put" ? a.event : a;
  return createHash("sha1").update(JSON.stringify({ op: a.op, ref: a.ref, rest })).digest("hex");
};
const errorOf = (r: Refused) => `${r.code ? `${r.code}: ` : ""}${r.message ?? "failed"}`;

/** The store's event for one trip item. `ref` is what the store knows it by; `refs` its booking reference, when it is the ref. */
function eventOf(e: TripEntry, ref: string, label: string): TripEventItem {
  const it = e.item;
  const ev: TripEventItem = {
    ref, kind: e.extra.kind, title: it.title, date: it.date, endDate: it.end_date, startTime: it.start_time, endTime: it.end_time,
    location: it.location, fromPlace: e.extra.fromPlace, toPlace: e.extra.toPlace, people: it.travellers,
    details: e.extra.details && Object.keys(e.extra.details).length ? e.extra.details : undefined,
    refs: e.pnr && ref === e.pnr ? [e.pnr] : undefined, notes: it.notes, status: e.pnr ? "booked" : "planned", sourceAt: it.changed_at, label,
  };
  return Object.fromEntries(Object.entries(ev).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && !v.length))) as TripEventItem;
}

/**
 * The ref each item is written by: once written, the one it was written by. Else its booking's PNR when no other item of the
 * trip holds that PNR (a return flight on the same PNR as the way out would otherwise join it in the store), else the item's
 * own id.
 */
function refsFor(entries: TripEntry[], known: Map<string, Row>): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const e of entries) { const r = known.get(e.item.ref)?.sent_ref; if (r) { out.set(e.item.ref, r); taken.add(r); } }
  const count = new Map<string, number>();
  for (const e of entries) if (e.pnr) count.set(e.pnr, (count.get(e.pnr) ?? 0) + 1);
  for (const e of entries) {
    if (out.has(e.item.ref)) continue;
    const pnr = e.pnr && count.get(e.pnr) === 1 && !taken.has(e.pnr) ? e.pnr : null;
    if (pnr) taken.add(pnr);
    out.set(e.item.ref, pnr ?? e.item.ref);
  }
  return out;
}

/**
 * Brings the outbox up to date with the trip and writes what changed to the store, one call per item. A cancelled booking's
 * items are cancelled; an item no longer on the trip is cancelled when it had been written (never written: just dropped).
 * `events` undefined (an older Flock): nothing is done. Never throws.
 */
export async function putTripEvents(kit: Kit, events: TripEvents | undefined, appId: string): Promise<{ sent: number; waiting: number }> {
  if (typeof events?.put !== "function" || typeof events.cancel !== "function") return { sent: 0, waiting: 0 };
  try {
    const entries = tripEntries(kit, appId);
    const label = tripTitle(kit, kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]);
    const known = new Map((kit.db.select().from(event_puts).all() as Row[]).map((r) => [r.key, r]));
    const refs = refsFor(entries, known);
    const now = new Date().toISOString();
    const stamp = { updated_at: now, updated_by: "app" };
    kit.sqlite.transaction(() => {
      const keep = (key: string, ask: Ask, stopIds: string[] | null) => {
        const item = JSON.stringify(ask);
        const stops = stopIds ? JSON.stringify(stopIds) : null;
        const o = known.get(key);
        if (!o) kit.db.insert(event_puts).values({ key, item, stop_ids: stops, ...stamp } as any).run();
        else if (o.item !== item || (stopIds && o.stop_ids !== stops)) kit.db.update(event_puts).set({ item, ...(stopIds && { stop_ids: stops }), ...stamp }).where(eq(event_puts.key, key)).run();
      };
      const live = new Set<string>();
      for (const e of entries) {
        const key = e.item.ref;
        const ref = refs.get(key)!;
        live.add(key);
        keep(key, e.item.cancelled ? { op: "cancel", ref, sourceAt: e.item.changed_at } : { op: "put", ref, event: eventOf(e, ref, label) }, e.stopIds);
      }
      for (const o of known.values()) {
        if (live.has(o.key)) continue;
        const was = parse<Ask>(o.item);
        if (was?.op === "cancel") continue;
        // Never written: nothing in the store to take off.
        if (!o.sent_ref) { kit.db.delete(event_puts).where(eq(event_puts.key, o.key)).run(); continue; }
        keep(o.key, { op: "cancel", ref: o.sent_ref, sourceAt: now }, null);
      }
    })();

    const due = (kit.db.select().from(event_puts).orderBy(asc(event_puts.key)).all() as Row[])
      .map((o) => ({ o, ask: parse<Ask>(o.item) })).filter((x): x is { o: Row; ask: Ask } => !!x.ask && hashOf(x.ask) !== x.o.sent_hash);
    if (!due.length) return { sent: 0, waiting: 0 };
    const mark = (key: string, patch: Partial<Row>) => kit.db.update(event_puts).set({ ...patch, ...stamp }).where(eq(event_puts.key, key)).run();
    let sent = 0;
    for (const { o, ask } of due) {
      let r: { ok: true; data: any } | Refused;
      try {
        r = ask.op === "put" ? await events.put(ask.event) : await events.cancel({ ref: ask.ref, ...(ask.sourceAt && { sourceAt: ask.sourceAt }) });
      } catch (e) { r = { ok: false, message: (e as Error)?.message ?? String(e) }; }
      if (!r.ok) {
        mark(o.key, { last_error: errorOf(r) });
        if (!r.code || STOPS_ALL.has(r.code)) break; // the next change tries again
        continue;
      }
      const id = ask.op === "put" ? String(r.data?.id ?? "") || null : o.event_id;
      // Written under a new ref (never, once written; kept for safety): the old one comes off, unless the store joined them.
      if (ask.op === "put" && o.sent_ref && o.sent_ref !== ask.ref && o.event_id && o.event_id !== id) {
        await events.cancel({ ref: o.sent_ref }).catch(() => null);
      }
      mark(o.key, { sent_hash: hashOf(ask), sent_ref: ask.ref, event_id: id, last_error: null });
      sent++;
    }
    return { sent, waiting: due.length - sent };
  } catch (e) {
    console.warn("[trip-planner] event store write failed:", (e as Error)?.message);
    return { sent: 0, waiting: 0 };
  }
}

/** True once Flock runs this trip's prep itself (platform.events.prepInCore, contract E): the trip's own watch routines then
 *  stand down. False when the method is missing, the call fails, or the answer is anything but yes. */
export async function prepInCore(events: TripEvents | undefined): Promise<boolean> {
  if (typeof events?.prepInCore !== "function") return false;
  try {
    const r = (await events.prepInCore()) as any;
    return r === true || (!!r && r.ok === true && (r.data === true || r.data?.core === true));
  } catch {
    return false;
  }
}

/** A stop's live status from the store's latest checks (Flock's prep: live-status, seat-status). */
export type Live = { state?: string; departs_at?: string; arrives_at?: string; gate?: string; terminal?: string; platform?: string; seat?: string; at?: string };
type CheckStatus = { state?: string; departs_at?: string; arrives_at?: string; gate?: string; terminal?: string; platform?: string; coach?: string; seat?: string; berth?: string };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function liveOf(checks: unknown): Live | null {
  if (!checks || typeof checks !== "object") return null;
  const c = checks as Record<string, { status?: CheckStatus; at?: string } | undefined>;
  const ls = c["live-status"]?.status, ss = c["seat-status"]?.status;
  if (!ls && !ss) return null;
  const place = (s?: CheckStatus) => [str(s?.coach), str(s?.seat) ?? str(s?.berth)].filter(Boolean).join(" ");
  const seat = ss ? [str(ss.state), place(ss)].filter(Boolean).join(" ") : place(ls);
  const at = [c["live-status"]?.at, c["seat-status"]?.at].filter((x): x is string => typeof x === "string").sort().pop();
  const live: Live = { state: str(ls?.state), departs_at: str(ls?.departs_at), arrives_at: str(ls?.arrives_at), gate: str(ls?.gate),
    terminal: str(ls?.terminal), platform: str(ls?.platform), seat: seat || undefined, at };
  return Object.fromEntries(Object.entries(live).filter(([, v]) => v !== undefined)) as Live;
}

/**
 * The live status of the trip's stops, by stop id, from the store's checks on the trip's own events (read back by the ids the
 * store gave them). Empty when the store has no checks yet (before Flock's prep), on an older Flock, or when it does not answer
 * within a moment: the page then shows the stops as the trip's own status checks left them. Never throws.
 */
export async function liveByStop(kit: Kit, events: TripEvents | undefined): Promise<Map<string, Live>> {
  const out = new Map<string, Live>();
  if (typeof events?.get !== "function") return out;
  try {
    const rows = (kit.db.select().from(event_puts).all() as Row[]).filter((r) => r.event_id && parse<string[]>(r.stop_ids)?.length);
    if (!rows.length) return out;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reads = Promise.all(rows.map(async (r) => {
      const got = await events.get!(r.event_id!).catch(() => null);
      const live = got?.ok ? liveOf(got.data?.checks) : null;
      if (live) for (const id of parse<string[]>(r.stop_ids) ?? []) out.set(id, live);
    }));
    await Promise.race([reads, new Promise<void>((res) => { timer = setTimeout(res, CHECKS_WAIT_MS); })]);
    clearTimeout(timer);
  } catch { /* the page shows the trip as it is */ }
  return out;
}
