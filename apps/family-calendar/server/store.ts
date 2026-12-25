// Family Calendar 4.0 is the Group Calendar: its events live in Flock's central event store (platform.events, SDK 0.11.0),
// not in its own tables. Flock sets the owner from the app's chat (the family group), the store merges a booking by its
// reference, and the app sees only its own group's events, from every source. Members, colours, pages and setup stay here.
//
// An older Flock gives the app no platform.events: the app then runs exactly as 3.6 did, on its own tables (storeOf null).
//
// This file holds what both sides need: finding the store, the app's own refs for what it wrote (fc_store_refs), the plan
// marks of store events (fc_store_plan), and the mapping between a store event and the row shape the app's code reads.
import type { Database } from "bun:sqlite";
import type { events } from "./db/schema";

type EventRow = typeof events.$inferSelect;

/** What a store call answers (the SDK's EventsResult). */
export type StoreResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** One prep step of a store event (contract A/E): a to-do prep or the app made for it. */
export interface StoreStep { key: string; kind: string; title: string; status: "open" | "done" | "dismissed"; due_date?: string | null; due_time?: string | null }

/** An event as platform.events.list and get answer it (the SDK's StoredEventWire), with its steps and checks (contract E). */
export interface StoreEvent {
  id: string; kind: string; title: string; notes: string | null; date: string; endDate: string | null; startTime: string | null; endTime: string | null;
  timezone?: string | null; repeat: string; monthlyBy: "date" | "weekday" | "last_weekday" | null; location: string | null; fromPlace: string | null; toPlace: string | null;
  people: string[]; details: Record<string, unknown>; refs: string[]; status: "active" | "cancelled"; statusAt: string | null; reminderMinutes: number | null;
  skipDates?: string[]; repeatUntil?: string | null;
  /** Short names Flock found to be someone it has by a longer one, by the short name in small letters (a later Flock). */
  calledAs?: Record<string, string>;
  version?: string; createdAt: number; updatedAt: number;
  steps?: StoreStep[]; checks?: Record<string, unknown>;
  sources?: { source: string; sourceRef: string; label: string | null; firstSeenAt: number; lastSeenAt: number }[];
}

/** The item the app writes (the SDK's EventPutItem). */
export interface StorePutItem {
  ref: string; kind?: string; title: string; date: string; endDate?: string | null; startTime?: string | null; endTime?: string | null;
  repeat?: string; monthlyBy?: "date" | "weekday" | "last_weekday" | null; location?: string | null; people?: string[]; details?: Record<string, unknown>;
  refs?: string[]; notes?: string | null; status?: "planned" | "booked" | "moved" | "cancelled"; reminderMinutes?: number | null; sourceAt?: string | null; label?: string | null;
}
/** A put's options (SDK 0.12.0): the person whose change it is, and the store event it changes. Only the form sends them. */
export interface StorePutOptions { byPerson?: string; eventId?: string }
export interface StorePutResult { id: string; created: boolean; merged: boolean; stale?: true; heldElsewhere?: string[] }
export type StoreCancelResult = { id: string; result: "cancelled" | "partial" | "unchanged" } | { id: null; result: "not_found" };
/** adoptSteps' step (contract E). */
export interface AdoptStep { key: string; kind: string; title: string; due_date?: string | null; due_time?: string | null; status: "open" | "done" | "dismissed"; todo?: { source_ref: string } }

/** platform.events as this app uses it. adoptSteps and prepInCore come with prep in core (contract E): feature-detected. */
export interface StoreApi {
  /** `opts` (SDK 0.12.0): an older SDK ignores them, an older Flock refuses them (putAsPerson sends again without). */
  put(item: StorePutItem, opts?: StorePutOptions): Promise<StoreResult<StorePutResult>>;
  cancel(req: { ref: string; people?: string[]; sourceAt?: string | null; /** who is deleting, as the form says (a later Flock; an older one refuses it as an unknown field) */ byPerson?: string }): Promise<StoreResult<StoreCancelResult>>;
  /** `includeCancelled` (a later SDK; an older one leaves cancelled events out whatever it is asked). */
  list(range: { from: string; to: string; includeCancelled?: boolean }): Promise<StoreResult<StoreEvent[]>>;
  get(id: string): Promise<StoreResult<StoreEvent>>;
  adoptSteps?(eventId: string, steps: AdoptStep[]): Promise<unknown>;
  prepInCore?(): Promise<unknown>;
}

/** The event store this Flock gives the app, or null on an older Flock (the app then runs as 3.6 did). */
export function storeOf(platform: unknown): StoreApi | null {
  const ev = (platform as { events?: Partial<StoreApi> } | null | undefined)?.events;
  return ev && typeof ev.put === "function" && typeof ev.cancel === "function" && typeof ev.list === "function" && typeof ev.get === "function" ? (ev as StoreApi) : null;
}

/**
 * The form's put: a person typed this change. `byPerson` (their person id) tells the store their value wins over another
 * source's for the fields they changed; `eventId` makes an edit land on the event the page showed. Only the form sends these:
 * mail, trips and the agent's writes are not a person typing. An older Flock that knows no options (it refuses them as
 * unknown fields) gets the plain put, as before; Flock's by_person_not_allowed on a change to an existing event is final (refused); a new event by a person
 * not of the group is still kept as the app's own.
 */
export async function putAsPerson(store: StoreApi, item: StorePutItem, opts: StorePutOptions): Promise<StoreResult<StorePutResult>> {
  const o: StorePutOptions = { ...(opts.byPerson ? { byPerson: opts.byPerson } : {}), ...(opts.eventId ? { eventId: opts.eventId } : {}) };
  if (!o.byPerson && !o.eventId) return store.put(item);
  const r = await store.put(item, o);
  if (r.ok) return r;
  if (r.code === "bad_request" && /unknown field/i.test(r.message) && /byPerson|eventId/.test(r.message)) return store.put(item);
  // Adding a new event by someone Flock does not place in the group is kept as the app's own, as before. A change to an existing
  // event (eventId) refused with by_person_not_allowed is final: never kept as the app's own change.
  if (r.code === "by_person_not_allowed" && o.byPerson && !o.eventId) return store.put(item);
  return r;
}

/** Flock's refusal of a person's change (Flock 0.29: `admins_only`, a person who may not change the group's events, always final; `by_person_not_allowed`, not of the group at all): its
 *  words are the reason to show. Judged by the code alone, so rewording the message never turns a refusal into a bypass. */
export const isAdminsOnly = (r: { code: string; message: string }): boolean => r.code === "admins_only" || r.code === "by_person_not_allowed";
/** Delete as a person: `byPerson` tells Flock who, and Flock refuses one who may not. An older Flock that knows no byPerson, or a
 *  person it does not place in the group, gets the plain cancel, as before. */
export async function cancelAsPerson(store: StoreApi, req: { ref: string; sourceAt?: string | null }, byPerson: string | undefined): Promise<StoreResult<StoreCancelResult>> {
  if (!byPerson) return store.cancel(req);
  const r = await store.cancel({ ...req, byPerson });
  if (r.ok || isAdminsOnly(r)) return r;
  if (r.code === "bad_request" && /unknown field/i.test(r.message) && /byPerson/.test(r.message)) return store.cancel(req);
  return r;
}
/** Undo a delete as a person: the same put with `byPerson`, with the same fallbacks as cancelAsPerson. */
export async function restoreAsPerson(store: StoreApi, item: StorePutItem, byPerson: string | undefined): Promise<StoreResult<StorePutResult>> {
  if (!byPerson) return store.put(item);
  const r = await store.put(item, { byPerson });
  if (r.ok || isAdminsOnly(r)) return r;
  if (r.code === "bad_request" && /unknown field/i.test(r.message) && /byPerson/.test(r.message)) return store.put(item);
  return r;
}

/** Who is saving, from the proxy's X-Flock-User: "user:<id>" gives the person id; the owner comes by their sign-in name,
 *  sent as it is (Flock reads the owner's sign-in name as their person id). Anything else with a colon: null, no person. */
export const personIdOf = (user: string | null | undefined): string | null => {
  const v = (user ?? "").trim();
  const m = /^user:(.+)$/.exec(v);
  if (m) return m[1].trim() || null;
  return v && !v.includes(":") ? v : null;
};

/** True once Flock runs prep for this app's owner (contract E). A Flock without the call, or a call that fails: false, so
 *  the app's own prep routines keep running. */
export async function prepInCore(platform: unknown): Promise<boolean> {
  const ev = storeOf(platform);
  if (!ev || typeof ev.prepInCore !== "function") return false;
  try {
    const r = (await ev.prepInCore()) as unknown;
    if (typeof r === "boolean") return r;
    const res = r as { ok?: boolean; data?: unknown } | null;
    if (res?.ok === true) return res.data === true || (res.data as { core?: unknown } | null)?.core === true;
    return false;
  } catch {
    return false;
  }
}

/** The store's steps for an event, or null when this Flock cannot take them (no adoptSteps yet). */
export async function adoptSteps(store: StoreApi, eventId: string, steps: AdoptStep[]): Promise<boolean> {
  if (!steps.length) return true;
  if (typeof store.adoptSteps !== "function") return false;
  try {
    const r = (await store.adoptSteps(eventId, steps)) as { ok?: boolean } | null | undefined;
    return r?.ok !== false;
  } catch {
    return false;
  }
}

// ---- The app's own tables beside the store -----------------------------------------------------------------------------------

/** fc_store_refs: each ref this app writes under (its `typed:<appId>` source), the store event it names and where it came from
 *  (form, add, import, migrated, migrated-import). A row with alias_of is another name for a ref (a moved event's second source):
 *  a write under it goes under the ref it names. fc_store_plan: when a store event was last planned by plan-prep, and for what
 *  date and time (the 3.6 events' planned_at and plan_basis). fc_store_live: the store events the app has seen live (not
 *  cancelled), from any source, so the routines' start rule (starts.ts), which app-kit calls synchronously, can read the store's
 *  side from here. */
export const STORE_TABLES = ["fc_store_refs", "fc_store_plan", "fc_store_live"];
export function ensureStoreTables(sqlite: Database) {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS fc_store_refs (ref TEXT PRIMARY KEY, event_id TEXT, origin TEXT NOT NULL, alias_of TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS fc_store_refs_event ON fc_store_refs(event_id);
    CREATE TABLE IF NOT EXISTS fc_store_plan (event_id TEXT PRIMARY KEY, planned_at INTEGER NOT NULL, plan_basis TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fc_store_live (event_id TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
}

// ---- The store events seen live (fc_store_live) ------------------------------------------------------------------------------
// Kept up to date wherever the app reads the store (listRows) or writes a person's event to it (keepRef, form and add): a live
// event is noted, one the store answers cancelled is dropped. An event outside every range the app has read stays as last seen.

let firstLive: (() => void) | null = null;
/** Told when the app first sees a live store event (the table goes from empty to not): index.ts makes app-kit check `starts`. */
export function onFirstLiveStoreEvent(fn: (() => void) | null) { firstLive = fn; }

/** True once the app has seen a live event in the store. False before the table exists (app-kit checks before the app's boot). */
export function hasLiveStoreEvent(sqlite: Database): boolean {
  try { return !!sqlite.query("SELECT 1 FROM fc_store_live LIMIT 1").get(); } catch { return false; }
}

/** Note what the store answered: each live event kept, each cancelled one dropped. Tells onFirstLiveStoreEvent's listener when
 *  the first live one lands. Never throws: a read never fails for this. */
export function noteStoreEvents(sqlite: Database, events: { id: string; status: string }[]) {
  if (!events.length) return;
  try {
    const before = hasLiveStoreEvent(sqlite);
    const at = Date.now();
    sqlite.transaction(() => {
      for (const e of events) {
        if (e.status === "cancelled") sqlite.run("DELETE FROM fc_store_live WHERE event_id = ?", [e.id]);
        else sqlite.run("INSERT OR IGNORE INTO fc_store_live (event_id, at) VALUES (?, ?)", [e.id, at]);
      }
    })();
    if (!before && hasLiveStoreEvent(sqlite) && firstLive) {
      try { firstLive(); } catch (err) { console.warn(`[family-calendar] first store event listener failed: ${(err as Error)?.message ?? err}`); }
    }
  } catch (err) {
    console.warn(`[family-calendar] could not note the store's events: ${(err as Error)?.message ?? err}`);
  }
}

export type Origin = "form" | "add" | "import" | "migrated" | "migrated-import";
/** Origins of events a person typed in (the form, add_events): never planned, as 3.6 never planned them. */
const TYPED_ORIGINS = new Set<Origin>(["form", "add", "migrated"]);

/** Remember that `ref` names store event `eventId`. */
export function keepRef(sqlite: Database, ref: string, eventId: string, origin: Origin) {
  sqlite.run(`INSERT INTO fc_store_refs (ref, event_id, origin, alias_of, at) VALUES (?, ?, ?, NULL, ?)
    ON CONFLICT(ref) DO UPDATE SET event_id = excluded.event_id`, [ref, eventId, origin, Date.now()]);
  // A person's own event (the form, add_events) is live as written; an import or a move may be a cancelled one, so those
  // wait for a read of the store to say.
  if (origin === "form" || origin === "add") noteStoreEvents(sqlite, [{ id: eventId, status: "active" }]);
}
/** `alias` is written under `primary` from now on. */
export function keepAlias(sqlite: Database, alias: string, primary: string) {
  if (alias === primary) return;
  sqlite.run(`INSERT INTO fc_store_refs (ref, event_id, origin, alias_of, at) VALUES (?, NULL, 'import', ?, ?) ON CONFLICT(ref) DO UPDATE SET alias_of = excluded.alias_of`,
    [alias, primary, Date.now()]);
}
/** The ref a write goes under: the alias's primary, else the ref itself. */
export function primaryRef(sqlite: Database, ref: string): string {
  const r = sqlite.query("SELECT alias_of FROM fc_store_refs WHERE ref = ?").get(ref) as { alias_of: string | null } | null;
  return r?.alias_of ?? ref;
}
/** This app's own ref for a store event (the first it wrote it under), or null: the app did not write it. */
export function refOf(sqlite: Database, eventId: string): string | null {
  const r = sqlite.query("SELECT ref FROM fc_store_refs WHERE event_id = ? AND alias_of IS NULL ORDER BY at, rowid LIMIT 1").get(eventId) as { ref: string } | null;
  return r?.ref ?? null;
}
/** This app's own ref as the store event itself has it (its `typed:<appId>` source), kept from then on; null: the app did not
 *  write it. After a join the kept event has the gone one's sources, so a person's own event stays theirs to change. */
export function refFrom(sqlite: Database, e: StoreEvent, appId: string | undefined): string | null {
  const own = [...(e.sources ?? [])].sort((a, b) => a.firstSeenAt - b.firstSeenAt).find((s) => s.source === `typed:${appId ?? ""}`);
  if (own) keepRef(sqlite, own.sourceRef, e.id, "import");
  return refOf(sqlite, e.id);
}
/** How each store event this app wrote came in. */
export function originsOf(sqlite: Database): Map<string, Origin> {
  const out = new Map<string, Origin>();
  for (const r of sqlite.query("SELECT event_id, origin FROM fc_store_refs WHERE event_id IS NOT NULL AND alias_of IS NULL ORDER BY at, rowid").all() as { event_id: string; origin: Origin }[])
    if (!out.has(r.event_id)) out.set(r.event_id, r.origin);
  return out;
}

export function planMarks(sqlite: Database): Map<string, { planned_at: number; plan_basis: string }> {
  return new Map((sqlite.query("SELECT * FROM fc_store_plan").all() as { event_id: string; planned_at: number; plan_basis: string }[]).map((r) => [r.event_id, r]));
}
export function markPlanned(sqlite: Database, eventId: string, at: number, basis: string) {
  sqlite.run("INSERT INTO fc_store_plan (event_id, planned_at, plan_basis) VALUES (?, ?, ?) ON CONFLICT(event_id) DO UPDATE SET planned_at = excluded.planned_at, plan_basis = excluded.plan_basis", [eventId, at, basis]);
}

// ---- Between a store event and the app's row --------------------------------------------------------------------------------

/** A store event as the app's code reads an event row, plus its steps (contract E). `who` is its people, joined as the app
 *  joins them; `kind` is the app's (deadline or event; `store_kind` keeps the store's own); `imported` is 1 unless a person
 *  typed it into this app. */
export type StoreRow = EventRow & { skipDates?: string[]; repeatUntil?: string | null; calledAs?: Record<string, string>; store_kind: string; steps: StoreStep[]; refs: string[]; version: string | null };
export function toRow(e: StoreEvent, origins?: Map<string, Origin>): StoreRow {
  const origin = origins?.get(e.id);
  const travellers = Array.isArray(e.details?.travellers) ? (e.details.travellers as unknown[]).filter((x) => typeof x === "string") : [];
  const place = e.location ?? (e.fromPlace && e.toPlace ? `${e.fromPlace} to ${e.toPlace}` : (e.toPlace ?? e.fromPlace ?? null));
  return {
    id: e.id, created_at: new Date(e.createdAt).toISOString(), updated_at: new Date(e.updatedAt).toISOString(), updated_by: null,
    title: e.title, date: e.date, repeat: e.repeat ?? "none", start_time: e.startTime ?? null, end_time: e.endTime ?? null,
    who: e.people?.length ? e.people.join(", ") : null, location: place, notes: e.notes ?? null, reminder_minutes: e.reminderMinutes ?? null,
    kind: e.kind === "deadline" ? "deadline" : "event", status: e.status === "cancelled" ? "cancelled" : "active",
    added_by: typeof e.details?.added_by === "string" ? (e.details.added_by as string) : null,
    planned_at: null, plan_basis: null, imported: origin && TYPED_ORIGINS.has(origin) ? 0 : 1,
    monthly_by: e.monthlyBy ?? null, end_date: e.endDate ?? null, changed_at: e.statusAt ? Date.parse(e.statusAt) || null : null,
    travellers: travellers.length ? JSON.stringify(travellers) : null,
    ...(e.skipDates?.length ? { skipDates: e.skipDates } : {}), ...(e.repeatUntil ? { repeatUntil: e.repeatUntil } : {}), ...(e.calledAs ? { calledAs: e.calledAs } : {}),
    store_kind: e.kind, steps: Array.isArray(e.steps) ? e.steps : [], refs: Array.isArray(e.refs) ? e.refs : [], version: e.version ?? null,
  };
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
/** Booking references as the store takes them: trimmed, each once, at most 80 characters, at most 10. */
export const refsFor = (ids: (string | null | undefined)[]): string[] =>
  [...new Set(ids.map((x) => (x ?? "").trim()).filter((x) => x && x.length <= 80))].slice(0, 10);
/** A ref the store takes (at most 200 characters): a longer one is cut and given a short hash of the whole. */
export function storeRef(ref: string): string {
  if (ref.length <= 200) return ref;
  let h = 0;
  for (let i = 0; i < ref.length; i++) h = (Math.imul(31, h) + ref.charCodeAt(i)) | 0;
  return `${ref.slice(0, 185)}#${(h >>> 0).toString(36)}`;
}

/** The names in a `who`, as the app joins them ("Agastya, Amudha"). */
export const peopleOf = (who: string | null | undefined): string[] => (who ?? "").split(",").map((n) => n.trim()).filter(Boolean);
export const nameKey = (n: string): string => n.trim().replace(/\s+/g, " ").toLowerCase();
/** Whether two names may be one person under two spellings: the same name, or one is the
 *  other and a further word ("Imran", "Imran Khan"). */
export function samePerson(a: string, b: string): boolean {
  const x = nameKey(a), y = nameKey(b);
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}

/** An app row's fields as a store item (the form, add_events and the move from 3.6). Text is cut to the store's limits. */
export function itemOf(ref: string, r: { title: string; date: string; end_date?: string | null; repeat?: string | null; monthly_by?: string | null; start_time?: string | null; end_time?: string | null;
  who?: string | null; location?: string | null; notes?: string | null; reminder_minutes?: number | null; kind?: string | null; added_by?: string | null; travellers?: string | null }, opts: { reminder?: "keep" | "omit" } = {}): StorePutItem {
  let travellers: string[] = [];
  try { const t = r.travellers ? JSON.parse(r.travellers) : []; if (Array.isArray(t)) travellers = t.filter((x): x is string => typeof x === "string"); } catch { /* none */ }
  const details: Record<string, unknown> = {};
  if (r.added_by) details.added_by = r.added_by;
  if (travellers.length) details.travellers = travellers;
  const repeat = r.repeat && r.repeat !== "none" ? r.repeat : "none";
  return {
    ref: storeRef(ref), kind: r.kind === "deadline" ? "deadline" : "event", title: clip(r.title, 200), date: r.date,
    endDate: repeat === "none" && r.end_date && r.end_date > r.date ? r.end_date : null,
    startTime: r.start_time ?? null, endTime: r.start_time ? (r.end_time ?? null) : null, repeat,
    monthlyBy: repeat === "monthly" ? ((r.monthly_by as StorePutItem["monthlyBy"]) ?? null) : null,
    location: r.location ? clip(r.location, 200) : null, people: peopleOf(r.who).map((n) => clip(n, 100)).slice(0, 30), notes: r.notes ? clip(r.notes, 2000) : null,
    ...(Object.keys(details).length ? { details } : {}),
    ...(opts.reminder === "omit" ? {} : { reminderMinutes: r.reminder_minutes ?? null }),
  };
}

/** The store's events touching `from`..`to`, as rows. The store reads at most 366 days at a time: a wider range is read in parts.
 *  `includeCancelled`: cancelled events too, where 3.6 showed them (the pages, the brief); a Flock that does not know the flag
 *  answers live events only, and nothing else changes. */
export async function listRows(store: StoreApi, sqlite: Database, from: string, to: string, addDays: (s: string, n: number) => string, opts: { includeCancelled?: boolean } = {}): Promise<StoreResult<StoreRow[]>> {
  const origins = originsOf(sqlite);
  const seen = new Map<string, StoreRow>();
  for (let start = from; start <= to; start = addDays(start, 366)) {
    const end = addDays(start, 365) < to ? addDays(start, 365) : to;
    const r = await store.list({ from: start, to: end, ...(opts.includeCancelled ? { includeCancelled: true } : {}) });
    if (!r.ok) return r;
    for (const e of r.data) if (!seen.has(e.id)) seen.set(e.id, toRow(e, origins));
  }
  noteStoreEvents(sqlite, [...seen.values()]);
  return { ok: true, data: [...seen.values()] };
}
