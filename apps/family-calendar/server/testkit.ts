// Shared setup for the server tests of the agent's operations: the real kit on a real database in memory,
// with the app's routes, the agent's operations as Flock relays them, an HTTP caller that is the owner, a raw read, and a
// stand-in for Flock's to-do list (the SDK's tasks.publish / withdraw / list) that records every call.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed as sampleSeed } from "./db/seed";
import { agentOps, closest } from "./agentOps";
import { guardEventTable, mountEventRoutes } from "./events";
import { type Cal, ensureInternalTables, INTERNAL_TABLES, markTripOfferHanded, planPrep, PRIVATE_TABLES, tripOffersDue, type Wake } from "./calendar";
import { ensureMigrated, migrateToStore } from "./store-migrate";
import { storePlanPrep, storeTravel } from "./store-prep";
import { type AdoptStep, type StoreEvent, storeOf, type StorePutItem, type StorePutOptions } from "./store";

export type TaskRow = { sourceRef: string; status: "open" | "done" | "dismissed"; withdrawn?: true; title: string; due: number | null; dueTimed: boolean; showFrom: number | null; updatedAt: number };

/** Flock's side of the app's to-dos: what was published (each call, in order), withdrawn, and the rows as Flock holds them. */
export function fakePlatform() {
  const published: any[] = [], withdrawn: string[] = [], completed: { ref: string; by?: string }[] = [];
  /** How Flock answers tasks.complete: "ok", "settled" (409, done by someone else), "gone" (404: no open task, or an older
   *  Flock), "forbidden" (403: `by` is not someone the task is for) or "absent" (an SDK with no complete at all). */
  let completeMode: "ok" | "settled" | "gone" | "forbidden" | "absent" = "ok";
  /** sourceRefs Flock answers `covered` for (an existing TODO of the owner's does that work). */
  const covers = new Set<string>();
  const rows = new Map<string, TaskRow>();
  let down = false;
  /** The household facts Flock answers (platform.household.get); null: an older Flock with no household. */
  let household: Record<string, unknown> | null = null;
  /** Flock's event store, when this Flock has one (fakeStore().events). */
  let events: unknown = undefined;
  const ok = <T,>(data: T) => ({ ok: true as const, data });
  const fail = () => ({ ok: false as const, reason: "Flock is not reachable" });
  const dayMs = (s?: string) => (s ? new Date(`${s}T00:00:00`).getTime() : null);
  const platform = {
    appId: "t-copy",
    get household() { return household ? { get: async () => ok({ household }) } : undefined; },
    get events() { return events; },
    tasks: {
      publish: async (t: any) => {
        if (down) return fail();
        published.push(t);
        if (covers.delete(t.sourceRef)) return ok({ covered: { todoId: "todo-existing" } });
        const had = rows.get(t.sourceRef);
        rows.set(t.sourceRef, { sourceRef: t.sourceRef, status: had && had.status !== "dismissed" ? had.status : "open", title: t.title, due: t.due ?? null, dueTimed: !!t.dueTimed, showFrom: dayMs(t.showFrom), updatedAt: Date.now() });
        return ok({});
      },
      withdraw: async (ref: string) => {
        if (down) return fail();
        withdrawn.push(ref);
        const r = rows.get(ref);
        if (r) { r.status = "dismissed"; r.withdrawn = true; }
        return ok({});
      },
      complete: async (ref: string, opts?: { by?: string }) => {
        if (down) return fail();
        if (completeMode === "settled") return { ok: false as const, status: 409, reason: "platform 409: Already done by Ravi." };
        if (completeMode === "gone") return { ok: false as const, status: 404, reason: "platform 404: Task not found" };
        if (completeMode === "forbidden" && opts?.by) return { ok: false as const, status: 403, reason: "platform 403: That person is not someone this task is for." };
        completed.push({ ref, ...(opts?.by ? { by: opts.by } : {}) });
        const r = rows.get(ref);
        if (r) r.status = "done";
        return ok({});
      },
      list: async (o: { prefix?: string } = {}) => (down ? fail() : ok({ tasks: [...rows.values()].filter((r) => r.sourceRef.startsWith(o.prefix ?? "")).map((r) => ({ ...r })) })),
      snooze: async () => ok({}),
      tie: async () => ok({ tied: 0 }),
    },
  };
  return {
    get platform() { if (completeMode === "absent") { const { complete: _gone, ...older } = platform.tasks; return { tasks: older } as any; } return platform as any; },
    published, withdrawn, completed, rows,
    completeAs: (m: typeof completeMode) => { completeMode = m; },
    coverNext: (ref: string) => { covers.add(ref); },
    /** The owner ticks or dismisses the to-do on their Home. */
    close: (ref: string, status: "done" | "dismissed") => { const r = rows.get(ref); if (r) r.status = status; },
    down: (v: boolean) => { down = v; },
    setHousehold: (h: Record<string, unknown> | null) => { household = h; },
    useStore: (e: unknown) => { events = e; },
  };
}

/**
 * A stand-in for Flock's central event store (platform.events, SDK 0.11.0, with contract E's adoptSteps and prepInCore), as
 * the app sees it: one owner (the app's group), the app writing as `typed:t`. It keeps the store's rules the app relies on:
 * an item is found by its own ref, else merged by a booking ref the owner holds (on the event or as another source's ref)
 * into the one non-repeating event on the same day that holds it;
 * only the fields an item gives change; left out, the reminder is 30 minutes for a timed one-off, monthly or yearly event; a
 * cancel marks the event cancelled and list leaves cancelled events out, unless asked with `includeCancelled: true`. Other
 * sources (mail, a trip) write with `as`.
 * `adoptSteps: false` / `prepInCore: false` give a Flock without contract E's calls; `core(true)` turns prep in core on.
 * `join` makes two events one as Flock's join does. The gone id is answered with the kept event, with no sources (Flock reads
 * them by the id it was asked for).
 * `includeCancelled: false` gives a Flock whose list never answers cancelled events, whatever it is asked.
 */
export function fakeStore(opts: { adoptSteps?: boolean; prepInCore?: boolean; includeCancelled?: boolean; /** false: an older Flock that refuses put's options as unknown fields */ putOptions?: boolean;
  /** The people Flock places in the app's group (byPerson); any other is refused as by_person_not_allowed. */ people?: string[];
  /** Set: only these people (a subset of `people`) may change or delete an event; another named by byPerson is refused with Flock's admins-only words. */ admins?: string[]; /** Flock's words for the admins-only refusal, if reworded */ adminsMessage?: string } = {}) {
  const byId = new Map<string, StoreEvent>();
  /** Each id joined into another, and the event it is now. */
  const joinedInto = new Map<string, string>();
  const eventAt = (id: string) => byId.get(id) ?? byId.get(joinedInto.get(id) ?? "");
  const sources: { eventId: string; source: string; sourceRef: string; label: string | null; firstSeenAt: number; lastSeenAt: number }[] = [];
  const puts: { source: string; item: StorePutItem; opts?: StorePutOptions }[] = [], cancels: { ref: string; people?: string[]; sourceAt?: string | null; byPerson?: string }[] = [];
  const adminsOnly = { ok: false as const, code: "admins_only", message: opts.adminsMessage ?? "Only an admin of the group can change or delete its events." };
  const adopted: { eventId: string; steps: AdoptStep[] }[] = [];
  const lists: { from: string; to: string; includeCancelled?: boolean }[] = [];
  let core = false, down = false, n = 0, refuseAdd = false;
  const ok = <T,>(data: T) => ({ ok: true as const, data });
  const unavailable = () => ({ ok: false as const, code: "unavailable", message: "Flock is not reachable" });
  const reminderDefault = (it: StorePutItem) => (it.startTime && (!it.repeat || it.repeat === "none" || it.repeat === "monthly" || it.repeat === "yearly") ? 30 : null);
  const FIELDS: [keyof StorePutItem, keyof StoreEvent][] = [["kind", "kind"], ["title", "title"], ["date", "date"], ["endDate", "endDate"], ["startTime", "startTime"], ["endTime", "endTime"],
    ["repeat", "repeat"], ["monthlyBy", "monthlyBy"], ["location", "location"], ["people", "people"], ["notes", "notes"], ["reminderMinutes", "reminderMinutes"]];
  function put(source: string, it: StorePutItem, o?: StorePutOptions) {
    puts.push({ source, item: structuredClone(it), ...(o ? { opts: structuredClone(o) } : {}) });
    if (down) return unavailable();
    const named = Object.keys(o ?? {}).filter((k) => (o as any)[k] !== undefined);
    if (named.length && opts.putOptions === false) return { ok: false as const, code: "bad_request", message: `Unknown field${named.length > 1 ? "s" : ""}: ${named.join(", ")}` };
    if (o?.byPerson !== undefined && !(opts.people ?? []).includes(o.byPerson)) return { ok: false as const, code: "by_person_not_allowed", message: "Only the Group Calendar's form writes a person's change, and only for a person of its group" };
    if (!it.ref || !it.title || !/^\d{4}-\d{2}-\d{2}$/.test(it.date)) return { ok: false as const, code: "bad_request", message: "ref, title and date are required" };
    const now = Date.now();
    const mine = sources.find((s) => s.source === source && s.sourceRef === it.ref);
    let e = mine ? byId.get(mine.eventId) : o?.eventId ? eventAt(o.eventId) : undefined, merged = false;
    const refs = it.refs ?? [];
    if (!e && refs.length) {
      // Only into one non-repeating event on the same day, and only when exactly one matches.
      const hits = [...byId.values()].filter((x) => x.repeat === "none" && x.date === it.date
        && [...x.refs, ...sources.filter((s) => s.eventId === x.id).map((s) => s.sourceRef)].some((r) => refs.includes(r)));
      e = hits.length === 1 ? hits[0] : undefined;
      merged = !!e;
    }
    if (!e && refuseAdd && o?.byPerson !== undefined) { refuseAdd = false; return adminsOnly; }
    if (e && o?.byPerson !== undefined && opts.admins && !opts.admins.includes(o.byPerson)) return adminsOnly;
    const created = !e;
    if (!e) {
      e = { id: `evx_${++n}`, kind: "event", title: it.title, notes: null, date: it.date, endDate: null, startTime: null, endTime: null, repeat: "none", monthlyBy: null, location: null,
        fromPlace: null, toPlace: null, people: [], details: {}, refs: [], status: "active", statusAt: null, reminderMinutes: null, version: "v0", createdAt: now, updatedAt: now, steps: [], checks: {} };
      byId.set(e.id, e);
      if (!("reminderMinutes" in it)) e.reminderMinutes = reminderDefault(it);
    }
    for (const [k, f] of FIELDS) if (k in it && it[k] !== undefined) (e as any)[f] = it[k] ?? (f === "people" ? [] : f === "repeat" ? "none" : f === "kind" ? "event" : null);
    for (const [k, v] of Object.entries(it.details ?? {})) if (v == null) delete e.details[k]; else e.details[k] = v;
    e.refs = [...new Set([...e.refs, ...refs])];
    if (it.status === "cancelled") { e.status = "cancelled"; e.statusAt = it.sourceAt ?? null; }
    else if (it.status) { e.status = "active"; if (it.sourceAt) e.statusAt = it.sourceAt; }
    e.updatedAt = now; e.version = `v${now}-${puts.length}`;
    if (mine) mine.lastSeenAt = now; else sources.push({ eventId: e.id, source, sourceRef: it.ref, label: it.label ?? null, firstSeenAt: now, lastSeenAt: now });
    return ok({ id: e.id, created, merged });
  }
  /** Flock's word that short names on an event are someone it has by a longer one: that one stays, and the event says so. */
  function settleNames(id: string, names: Record<string, string>): void {
    const e = byId.get(id)!;
    e.calledAs = { ...e.calledAs, ...Object.fromEntries(Object.entries(names).map(([short, full]) => [short.toLowerCase(), full])) };
    e.people = [...new Set(e.people.map((n) => names[n] ?? n))];
  }
  /** Flock's join: `kept` takes the other's sources, refs, people and steps and fills its own empty fields; the other's row
   *  goes. Flock refuses a repeating event with a one-off, and one cancelled with one that is on: so does this. */
  function join(kept: string, gone: string): void {
    const k = byId.get(kept)!, g = byId.get(gone)!;
    if ((k.repeat === "none") !== (g.repeat === "none") || k.status !== g.status) throw new Error("Flock never joins these two events");
    for (const s of sources) if (s.eventId === gone) s.eventId = kept;
    k.refs = [...new Set([...k.refs, ...g.refs])];
    k.people = [...new Set([...k.people, ...g.people])];   // two spellings stay two until Flock has asked who they are
    k.steps = [...k.steps!, ...g.steps!.filter((x) => !k.steps!.some((y) => y.key === x.key))];
    for (const f of ["endDate", "startTime", "endTime", "location", "notes"] as const) k[f] ??= g[f];
    byId.delete(gone);
    for (const [id, now] of joinedInto) if (now === gone) joinedInto.set(id, kept);
    joinedInto.set(gone, kept);
  }
  const view = (e: StoreEvent): StoreEvent => structuredClone(e);
  const events = {
    put: async (it: StorePutItem, o?: StorePutOptions) => put("typed:t", it, o),
    cancel: async (req: { ref: string; people?: string[]; sourceAt?: string | null; byPerson?: string }) => {
      cancels.push(structuredClone(req));
      if (down) return unavailable();
      if (req.byPerson !== undefined && opts.putOptions === false) return { ok: false as const, code: "bad_request", message: "Unknown field: byPerson" };
      if (req.byPerson !== undefined && !(opts.people ?? []).includes(req.byPerson)) return { ok: false as const, code: "by_person_not_allowed", message: "Only the Group Calendar's form writes a person's change, and only for a person of its group" };
      if (req.byPerson !== undefined && opts.admins && !opts.admins.includes(req.byPerson)) return adminsOnly;
      const s = sources.find((x) => x.source === "typed:t" && x.sourceRef === req.ref);
      const e = s ? byId.get(s.eventId) : undefined;
      if (!e) return ok({ id: null, result: "not_found" as const });
      if (e.status === "cancelled") return ok({ id: e.id, result: "unchanged" as const });
      if (req.people?.length && e.people.some((p) => !req.people!.includes(p))) { e.people = e.people.filter((p) => !req.people!.includes(p)); return ok({ id: e.id, result: "partial" as const }); }
      e.status = "cancelled"; e.statusAt = req.sourceAt ?? null; e.updatedAt = Date.now();
      return ok({ id: e.id, result: "cancelled" as const });
    },
    list: async (r: { from: string; to: string; includeCancelled?: boolean }) => {
      lists.push(r);
      if (down) return unavailable();
      const withCancelled = r.includeCancelled === true && opts.includeCancelled !== false;
      return ok([...byId.values()].filter((e) => (withCancelled || e.status !== "cancelled") && e.date <= r.to && (e.repeat !== "none" || (e.endDate ?? e.date) >= r.from))
        .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? "").localeCompare(b.startTime ?? "")).map(view));
    },
    get: async (id: string) => {
      if (down) return unavailable();
      const e = eventAt(id);
      return e ? ok({ ...view(e), sources: sources.filter((s) => s.eventId === id).map((s) => ({ ...s })) }) : { ok: false as const, code: "not_found", message: "No such event" };
    },
    ...(opts.adoptSteps === false ? {} : {
      adoptSteps: async (eventId: string, steps: AdoptStep[]) => {
        adopted.push({ eventId, steps: structuredClone(steps) });
        if (down) return unavailable();
        const e = eventAt(eventId);
        if (!e) return { ok: false as const, code: "not_found", message: "No such event" };
        for (const s of steps) {
          const had = e.steps!.find((x) => x.key === s.key);
          const { todo: _t, ...step } = s;
          if (!had) e.steps!.push(step);
          else if (had.status === "open") Object.assign(had, step);   // a closed step stays closed
        }
        return ok({ adopted: steps.length });
      },
    }),
    ...(opts.prepInCore === false ? {} : { prepInCore: async () => core }),
  };
  return {
    /** The next add by a person is refused as Flock does a merge into a group event by a non-admin: admins_only. */
    set refuseNextAdd(v: boolean) { refuseAdd = v; },
    events, byId, sources, puts, cancels, adopted, lists,
    /** Another source writes (mail, a trip): `typed:t` is the app itself. */
    as: (source: string, it: StorePutItem) => put(source, it),
    join, settleNames,
    core: (v: boolean) => { core = v; },
    down: (v: boolean) => { down = v; },
    /** The live events, as list would answer them over every day. */
    live: () => [...byId.values()].filter((e) => e.status !== "cancelled"),
  };
}

/** `seed`: start with the sample family, as a new install does. `now`: the app's clock. `store`: Flock gives the app its event
 *  store (Family Calendar 4.0); without it the app runs as 3.6 did. `migrated: false`: the first start's move has not run. */
export async function boot(opts: { seed?: boolean; now?: () => Date; store?: ReturnType<typeof fakeStore>; migrated?: boolean } = {}) {
  const hono = new Hono();
  // Removed when the test file is done: nothing piles up in the system's temp folder.
  const dataDir = mkdtempSync(join(tmpdir(), "family-calendar-test-"));
  afterAll(() => rmSync(dataDir, { recursive: true, force: true }));
  const tasks = fakePlatform();
  if (opts.store) tasks.useStore(opts.store.events);
  guardEventTable(hono, () => tasks.platform);
  const kit = await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null } },
    { schema, ...(opts.seed ? { seed: sampleSeed } : {}), dbFile: ":memory:", appName: "T", keepTables: INTERNAL_TABLES, privateTables: PRIVATE_TABLES });
  ensureInternalTables(kit.sqlite);
  let clock = opts.now ?? (() => new Date());
  const now = () => clock();
  const cal = { kit, now, platform: () => tasks.platform, appId: "t" };
  mountEventRoutes(hono, kit, { now, near: closest, platform: () => tasks.platform, appId: "t" });
  // With the store, the first start's move runs as index.ts runs it (nothing to move on a new install), unless `migrated: false`.
  if (opts.store && opts.migrated !== false) await migrateToStore(cal);
  /** A request as the owner, with the app level Flock's proxy gives them (the kit refuses a row write from a viewer without "data"). */
  const owner = async (method: string, path: string, body?: unknown) => {
    const r = await hono.request(path, { method, headers: { "Content-Type": "application/json", "X-Flock-User": "tester", "X-Flock-App-Level": "customise" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  /** A request from a viewer as Flock's proxy sends it: X-Flock-User (the owner's username, or "user:<id>" for someone the
   *  owner shared with), X-Flock-Role, and the app level "data" (rows may change; the family role still decides). */
  const viewer = async (user: string, role: string, method: string, path: string, body?: unknown) => {
    const r = await hono.request(path, { method, headers: { "Content-Type": "application/json", "X-Flock-User": user, "X-Flock-Role": role, "X-Flock-App-Level": "data" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  /** One of the agent's operations, called as Flock relays it. */
  const op = (name: string, payload: object = {}, ctx: object = {}): Promise<any> =>
    Promise.resolve(agentOps(() => hono, () => cal)[name](payload as Record<string, unknown>, { agentId: "butler", platform: tasks.platform, pressToken: null, ...ctx } as any));
  /** Every row of a table, straight from the database. */
  const rows = (table: string): any[] => kit.sqlite.query(`SELECT * FROM "${table}" ORDER BY rowid`).all() as any[];
  /** Move the app's clock. */
  const setNow = (d: Date) => { clock = () => d; };
  return { kit, hono, owner, viewer, op, rows, tasks, now, setNow, cal, store: opts.store ?? null };
}

/** A plan and a handing over of trip offers as an older version's routines made them: plan_done and the trip offer operations
 *  still answer what was open when the app was updated. */
type OldRun = { kit: any; platform?: any; wakeAgent: Wake };
const calFor = (ctx: OldRun, now: Date): Cal => ({ kit: ctx.kit, now: () => now, platform: () => ctx.platform ?? null, ...(ctx.platform?.appId ? { appId: ctx.platform.appId } : {}) }) as Cal;
export async function oldPlanRun(ctx: OldRun, now: Date = new Date()): Promise<void> {
  const cal = calFor(ctx, now), store = storeOf(ctx.platform);
  if (store) await ensureMigrated(cal);
  await (store ? storePlanPrep(cal, store, ctx.wakeAgent) : planPrep(cal, ctx.wakeAgent));
}
export async function oldOfferRun(ctx: OldRun, now: Date = new Date()): Promise<void> {
  const cal = calFor(ctx, now), store = storeOf(ctx.platform);
  const snap = store ? await storeTravel(cal, store) : undefined;
  if (snap === null) return;   // Flock did not answer: the offers wait
  const due = tripOffersDue(cal, snap);
  if (!due.length) return;
  const r = await ctx.wakeAgent("trip offers", { offers: due });
  if (!r.ok) throw new Error(`the agent was not woken: ${r.reason}`);
  markTripOfferHanded(ctx.kit.sqlite, due.map((o) => o.offer_id), now.getTime());
}
