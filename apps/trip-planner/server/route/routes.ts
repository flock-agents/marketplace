import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { stopDates, tripSpan, currentDates } from "./nights";
import { setRoute, changeRoute, routeView, changesSince, logChange, routeInputRefusal } from "./ops";
import { clearSamples } from "../samples";
import { nextStatus } from "./state";
import { operatorOf } from "./operator";
import { countriesSoon, tripNameRoutes, tripTitleOf } from "../trip-name";
import { logoFor, logoKeyFor, type OperatorLogos } from "../operator-logos";
import { heldSpan, heldText, settleHeld, holdsBooking, nothingToBook } from "./held";
import { consequences, optionChips, optionChipKinds, needsConfirm, type Booked, type Consequence } from "./deps";
import type { RouteMode, RouteRow, RowEvent, RowStatus } from "./types";
import { route_rows, stops as bookedStops, bookings, asks as asksTable } from "../db/schema";
import { candidates, activities } from "../search/schema";
import { SiteItem, addRowOptions } from "../search/gather";
import type { CandidateInput } from "../search/types";
import { readBrief } from "../search/brief";
import { dropAsk, pendingAsks, recordAsk } from "../asks";
import type { SearchDeps } from "../search/routes";
import { sellerSite, siteOfUrl } from "../search/sdk-adapter";
import { bookingJourneys } from "./link";
import { pushAfterChange, type PushDeps } from "../calendar-push";
import { ANSWER_DEADLINE_MIN } from "./deadline";
import { keysOf, markSaved, parseKnown } from "../setup/items";

/** What the route's row buttons are given: each optional so a test (or an older Flock) can leave it out. */
export interface RouteDeps {
  /** Fills missing city photos before a read (bounded wait); none in tests. */
  photos?: () => Promise<void>;
  /** Each stop's country from the geocoder (asked once), for the trip's fallback name (task 24); none in tests unless given. */
  country?: (place: string) => Promise<string | null>;
  /** Operator logos for the leg options (looked up once per operator, bounded wait); none in tests unless given. */
  logos?: OperatorLogos;
  /** Wakes the paired agent with a declared intent (platform.agent.intent). */
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
  /** The ranking model for options added to a row (none: ranked by code alone). */
  model?: SearchDeps["model"];
  /** The family calendar push, run after a change to a booked row. */
  push?: PushDeps;
}

/** How long the agent has to answer a Find or a Book (one constant, shared with the page). */
export { ANSWER_DEADLINE_MIN };

/** A candidate's first photo link (photos is JSON: https strings, older rows {url}). */
const firstPhoto = (raw: string | null): string | null => { const p = parse<unknown[]>(raw, [])[0]; const u = typeof p === "string" ? p : (p as { url?: string } | undefined)?.url; return typeof u === "string" && /^https?:\/\//.test(u) ? u : null; };
type Option = { rating?: number | null; photo?: string | null; chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[]; id: string; kind: string; name: string | null; offers: { site: string; price_total: number; url: string }[]; trip: any; for_dates: string | null; stale: boolean };

/** Who wrote: an agent op carries x-flock-agent (agentOps.ts); anything else is the person. */
export const who = (get: (n: string) => string | undefined): { actor: "person" | "agent"; by: string } => {
  const a = get("x-flock-agent")?.trim(); if (a) return { actor: "agent", by: `agent:${a}` };
  const u = get("x-flock-user")?.trim();
  return { actor: "person", by: u ? `user:${u}` : "app" };
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<unknown> => { try { return await c.req.json(); } catch { return null; } };

/** Searching or booking past the deadline reads no_answer; worked out on read, no timers. */
const effective = (r: RouteRow, now: Date): RouteRow =>
  (r.status === "searching" || r.status === "booking") && r.deadline_at && Date.parse(r.deadline_at) < now.getTime() ? { ...r, status: nextStatus(r, { kind: "timeout" }, { currentDates: "" }) } : r;

/** What a booked row holds, from its booking: provider, reference, the leg's numbers and times (the journey on the row's
 *  held day) or the stay's name and dates. */
export function bookedDetails(kit: Kit, row: RouteRow): BookedDetails | null {
  const b = kit.db.select().from(bookings).where(eq(bookings.id, row.booking_id!)).get();
  if (!b) return null;
  const entries = kit.db.select().from(bookedStops).where(and(eq(bookedStops.booking_id, b.id), ne(bookedStops.status, "cancelled"))).all() as any[];
  const at = (d: string, t: string | null) => (t ? `${d}T${t}` : d);
  if (row.type === "stop") {
    const e = entries.find((x) => x.kind === "stay");
    return e ? { provider: b.provider, ref: b.ref, name: e.title, from: e.day, to: e.end_day ?? e.day } : { provider: b.provider, ref: b.ref };
  }
  const day = row.held_dates?.slice(0, 10);
  const j = bookingJourneys(entries).find((x) => x[0].day === day) ?? bookingJourneys(entries)[0];
  if (!j) return { provider: b.provider, ref: b.ref };
  const last = j[j.length - 1];
  const number = j.map((e) => e.number).filter(Boolean).join(", ");
  return { provider: b.provider, ref: b.ref, ...(number && { number }), from: at(j[0].day, j[0].time), to: at(last.end_day ?? last.day, last.end_time) };
}
export type BookedDetails = { provider: string; ref: string; number?: string; name?: string; from?: string; to?: string };

/** Everything booked on the trip, from the bookings' timeline entries; each linked to the route row holding its booking. */
export function bookedItems(kit: Kit, rows: RouteRow[]): Booked[] {
  const entries = kit.db.select().from(bookedStops).where(and(isNotNull(bookedStops.booking_id), ne(bookedStops.status, "cancelled"))).all() as any[];
  const fromTimeline = entries.flatMap((e): Booked[] => {
    const kind = e.kind === "stay" ? "stay" : e.kind === "activity" ? "activity" : e.kind === "flight" || e.kind === "train" || e.kind === "transit" ? "leg" : null;
    if (!kind) return [];
    const at = (d: string, t: string | null) => (t ? `${d}T${t}` : d);
    const row = rows.find((r) => r.booking_id && r.booking_id === e.booking_id);
    const mode: RouteMode | undefined = e.kind === "flight" ? "fly" : e.kind === "train" ? "train" : undefined;
    return [{ id: e.id, kind, rowId: row?.id ?? null, from: at(e.day, e.time), to: at(e.end_day ?? e.day, e.end_time ?? (e.end_day ? null : e.time)), place: e.place ?? "", label: e.title, ...(mode && { mode }) }];
  });
  // A row booked on the route with no timeline entry for its booking still counts, at the row's own dates (once per booking).
  const seen = new Set(entries.map((e) => e.booking_id));
  const { from, to } = tripSpan(rows);
  const spans = from && to ? stopDates(rows, from, to) : {};
  const fromRows = rows.flatMap((r, i): Booked[] => {
    if (r.status !== "done" || !r.booking_id || seen.has(r.booking_id)) return [];
    seen.add(r.booking_id);
    if (r.type === "leg" && r.depart_at && r.arrive_at) {
      return [{ id: r.id, kind: "leg", rowId: r.id, from: r.depart_at, to: r.arrive_at, place: rows[i + 1]?.place ?? "", label: `${rows[i - 1]?.place ?? ""} → ${rows[i + 1]?.place ?? ""}`, ...(r.mode && { mode: r.mode }) }];
    }
    // A stay counts at the dates it was booked for when they are known, else at the row's dates now.
    const d = r.type === "stop" ? heldSpan(kit, { held_dates: r.held_dates, booking_id: null }) ?? spans[r.id] : undefined;
    return r.type === "stop" && d ? [{ id: r.id, kind: "stay", rowId: r.id, from: d.from, to: d.to, place: r.place ?? "", label: `The stay in ${r.place}` }] : [];
  });
  // An activity with a booked value counts at its own day and times, tied to its own stop (else the stop whose days hold it).
  const fromActivities = (kit.db.select().from(activities).where(isNotNull(activities.booked)).all() as any[]).flatMap((a): Booked[] => {
    if (!a.day || a.status === "rejected") return [];
    const stop = (a.stop_id && rows.find((r) => r.id === a.stop_id && r.type === "stop")) || rows.find((r) => r.type === "stop" && spans[r.id] && a.day >= spans[r.id].from && a.day <= spans[r.id].to);
    return [{ id: a.id, kind: "activity", rowId: stop?.id ?? null, from: a.start ? `${a.day}T${a.start}` : a.day, to: a.end ? `${a.day}T${a.end}` : a.start ? `${a.day}T${a.start}` : a.day, place: stop?.place ?? a.place ?? "", label: a.name }];
  });
  return [...fromTimeline, ...fromRows, ...fromActivities];
}

const parse = <T>(s: unknown, fallback: T): T => { try { return s == null ? fallback : JSON.parse(String(s)); } catch { return fallback; } };

/** Each row's options. Stale is worked out on read: found for other dates than the row has now (or marked so when a leg was reset). */
function rowOptions(kit: Kit, rows: RouteRow[]): Record<string, Option[]> {
  const out: Record<string, Option[]> = {};
  const dates = new Map(rows.map((r) => [r.id, currentDates(rows, r)]));
  const all = kit.db.select().from(candidates).where(and(isNotNull(candidates.row_id), ne(candidates.state, "dropped"))).orderBy(sql`rowid`).all() as any[];
  for (const c of all) (out[c.row_id] ??= []).push({ id: c.id, kind: c.kind, name: c.name, offers: parse(c.offers, []), trip: parse(c.trip, null), rating: c.rating ?? null, photo: firstPhoto(c.photos), for_dates: c.for_dates, stale: !!c.stale || (dates.has(c.row_id) && c.for_dates !== dates.get(c.row_id)) });
  return out;
}

const legOption = (rows: RouteRow[], legId: string, o: Option) => {
  const i = rows.findIndex((r) => r.id === legId);
  const mode: RouteMode = o.kind === "flight" ? "fly" : o.kind === "train" ? "train" : "bus";
  return { depart_at: String(o.trip?.depart_at ?? ""), arrive_at: String(o.trip?.arrive_at ?? ""), from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode };
};

/** The family drives (the brief's ways to travel are drive only): every leg with nothing chosen or booked is a drive, with
 *  nothing to book. Run after the brief or the route is saved; never touches a leg that holds a booking or a choice. */
export function driveLegs(kit: Pick<Kit, "db" | "sqlite">): void {
  const modes = (readBrief(kit as Kit) as { travel_modes?: string[] | null } | null)?.travel_modes ?? [];
  if (!modes.length || modes.some((m) => m !== "drive")) return;
  kit.sqlite.run("UPDATE route_rows SET mode = 'drive' WHERE type = 'leg' AND booking_id IS NULL AND chosen_id IS NULL AND status IN ('todo', 'later') AND (mode IS NULL OR mode != 'drive')");
}

/** One route row still to book, with the dates its options must be for (row_dates): Butler sends these as they are. */
export type RowDates =
  | { row_id: string; kind: "leg"; from: string | null; to: string | null; date: string; for_dates: string }
  | { row_id: string; kind: "stay"; place: string | null; check_in: string; check_out: string; for_dates: string };

/** Each leg and stay that holds no booking, with its dates now; a row with no dates yet (no route dates) is left out. */
export function rowDates(rows: RouteRow[]): RowDates[] {
  const { from, to } = tripSpan(rows);
  if (!from || !to) return [];
  const spans = stopDates(rows, from, to);
  const out: RowDates[] = [];
  rows.forEach((r, i) => {
    if ((r.type !== "leg" && r.type !== "stop") || nothingToBook(r)) return;
    const for_dates = currentDates(rows, r);
    if (!for_dates) return;
    if (r.type === "leg") out.push({ row_id: r.id, kind: "leg", from: rows[i - 1]?.place ?? null, to: rows[i + 1]?.place ?? null, date: for_dates, for_dates });
    else { const d = spans[r.id]; if (d) out.push({ row_id: r.id, kind: "stay", place: r.place, check_in: d.from, check_out: d.to, for_dates }); }
  });
  return out;
}

/** The refusal for options sent for other dates than the row's own: it names the row's dates and the for_dates to send. */
function otherDatesSay(rows: RouteRow[], row: RouteRow): string {
  const d = rowDates(rows.map((r) => (r.id === row.id ? { ...r, booking_id: null, status: "todo" as const } : r))).find((x) => x.row_id === row.id);
  if (!d) return "This row has no dates yet: set the route's dates first.";
  if (d.kind === "leg") return `This leg (${d.from ?? "?"} to ${d.to ?? "?"}) is on ${d.date}: send for_dates "${d.for_dates}" with options for that day (row_dates gives each row's dates).`;
  return `This stay (${d.place ?? "?"}) is from ${d.check_in} to ${d.check_out}: send for_dates "${d.for_dates}" with options for those nights (row_dates gives each row's dates).`;
}

export function routeRoutes(hono: Hono<any>, kit: Kit, deps: RouteDeps = {}) {
  const now = () => (deps.now ?? (() => new Date()))();
  const rowsNow = () => routeView(kit).map((r) => effective(r, now()));
  const touch = (id: string, patch: Record<string, unknown>, by: string) => {
    kit.db.update(route_rows).set({ ...patch, updated_at: now().toISOString(), updated_by: by } as any).where(eq(route_rows.id, id)).run();
    kit.emitChange("route_rows", id, "update", by);
  };
  const no = (say: string, status: 400 | 404 | 409 | 502 | 503 = 409) => ({ body: { ok: false as const, say }, status });
  /** The row and the route, or a refusal. */
  const rowOf = (id: string) => {
    const rows = rowsNow();
    const row = rows.find((r) => r.id === id);
    return { rows, row };
  };
  /** Sends an intent. platform.agent.intent never throws: a refusal is {ok:false, reason}, and is no more sent than a throw. */
  const ask = async (name: string, payload: Record<string, unknown>) => {
    if (!deps.intent) return no("The agent can't be reached from here.", 503);
    try {
      const r = (await deps.intent(name, payload)) as { ok?: unknown } | null | undefined;
      return r && r.ok === false ? no("The agent didn't answer; try again.", 502) : null;
    } catch { return no("The agent didn't answer; try again.", 502); }
  };
  /**
   * Stamps the row first (so the agent's session sees it searching or booking), then sends; a refusal puts the row back as it
   * was, unless something else has written it since.
   */
  const stampThenAsk = async (name: string, payload: Record<string, unknown>, row: RouteRow, patch: Record<string, unknown>, by: string) => {
    const was = kit.db.select().from(route_rows).where(eq(route_rows.id, row.id)).get() as any;
    const undo = Object.fromEntries(Object.keys(patch).map((k) => [k, was?.[k] ?? null]));
    if (Object.keys(patch).length) touch(row.id, patch, by);
    const refusal = await ask(name, payload);
    if (refusal && Object.keys(patch).length) {
      const nowRow = kit.db.select().from(route_rows).where(eq(route_rows.id, row.id)).get() as any;
      if (nowRow && Object.keys(patch).every((k) => (nowRow[k] ?? null) === (patch[k] ?? null))) touch(row.id, undo, by);
    }
    return refusal;
  };
  /** The person's currency (setting, INR unless set): what the agent is asked to price options in. */
  const currency = () => (kit.settings.get<string>("currency") || "INR").trim().toUpperCase();
  const travellers = () => { const b = readBrief(kit) as Record<string, any> | null; return { adults: b?.adults ?? null, children_ages: b?.children_ages ?? [] }; };
  const deadline = () => new Date(now().getTime() + ANSWER_DEADLINE_MIN * 60_000).toISOString();
  /** A Book that got no answer can be retried or changed: it still holds its choice. */
  const retryable = (row: RouteRow): RouteRow => (row.status === "no_answer" && row.chosen_id ? { ...row, status: "book" } : row);
  const step = (row: RouteRow, rows: RouteRow[], event: RowEvent): RowStatus => nextStatus(row, event, { currentDates: currentDates(rows, row) });
  const spansNow = (rows: RouteRow[]) => { const { from, to } = tripSpan(rows); return from && to ? stopDates(rows, from, to) : {}; };

  tripNameRoutes(hono, kit, () => rowsNow(), deps.push ? () => void pushAfterChange(kit, deps.push) : undefined);

  hono.get("/api/route", async (c) => {
    // The city photos and the operator logos are waited for together (each bounded), not one after the other.
    {
      const pre = rowsNow();
      const legs = Object.entries(rowOptions(kit, pre)).filter(([id]) => pre.find((r) => r.id === id)?.type === "leg").flatMap(([, list]) => list);
      const keys = legs.map((o) => logoKeyFor(o, operatorOf(o.name, o.trip))).filter((k): k is string => !!k);
      await Promise.all([deps.photos?.(), keys.length ? deps.logos?.soon(keys) : undefined, countriesSoon(pre, deps.country)]);
    }
    const rows = rowsNow();
    const { from, to } = tripSpan(rows);
    const options = rowOptions(kit, rows);
    // Each leg option's operator logo, as checked above: an airline's from its code, a train's or bus's from its operator's name.
    const legOpts = Object.entries(options).filter(([id]) => rows.find((r) => r.id === id)?.type === "leg").flatMap(([, list]) => list);
    legOpts.forEach((o) => { (o as Option & { logo?: string | null }).logo = logoFor(o, operatorOf(o.name, o.trip), deps.logos); });
    if (from && to) {
      const booked = bookedItems(kit, rows);
      for (const [rowId, list] of Object.entries(options)) {
        if (rows.find((r) => r.id === rowId)?.type !== "leg") continue;
        for (const o of list) {
          try {
            const cs = consequences(rows, booked, { legId: rowId, option: legOption(rows, rowId, o) }, to);
            o.chips = optionChips(cs); o.chip_kinds = optionChipKinds(cs);
          } catch { /* an option without times has no chips */ }
        }
      }
    }
    // Why a row is in clash: the say of the clash a chosen leg's times make with it (a clash row still holds its booking).
    let out: (RouteRow & { clash_say?: string; booked?: BookedDetails })[] = rows;
    if (from && to && rows.some((r) => r.status === "clash")) {
      const booked = bookedItems(kit, rows.map((r) => (r.status === "clash" ? { ...r, status: "done" as const } : r)));
      const says: Record<string, string> = {};
      rows.forEach((l, i) => {
        if (l.type !== "leg" || !l.depart_at || !l.arrive_at || !l.mode || !["book", "booking", "done", "no_answer"].includes(l.status)) return;
        const option = { depart_at: l.depart_at, arrive_at: l.arrive_at, from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode: l.mode };
        for (const x of consequences(rows, booked, { legId: l.id, option }, to)) {
          // Only a booked leg's or stay's own clash names its row: an activity's clash is the days tab's.
          if (x.kind === "clash" && x.booked.kind !== "activity" && x.booked.rowId && x.booked.rowId !== l.id) says[x.booked.rowId] ??= x.say;
        }
      });
      out = rows.map((r) => (r.status === "clash" && says[r.id] ? { ...r, clash_say: says[r.id] } : r));
    }
    // A stay still to choose while a leg beside it is not chosen waits: it reads later (worked out on read, nothing stored).
    // "Nothing found" holds only for the dates it was found for: once the row's dates move (a leg beside it chosen, nights
    // set, the route changed) the row reads as never searched. Worked out here, the one read, so no write has to clear it.
    out = out.map((r) => (r.none_found != null && r.none_found_for !== currentDates(rows, r) ? { ...r, none_found: null } : r));
    // A booked row reads as what was bought (provider, number, times), not as the option once chosen.
    out = out.map((r) => (r.booking_id && (r.status === "done" || r.status === "clash") ? { ...r, booked: bookedDetails(kit, r) ?? undefined } : r));
    // Find more's wait (more:<row>), and its "No more found" (nomore:<row>): both last until the row's options change or their
    // deadline. A wait that reaches its deadline with nothing new becomes a "No more found".
    const idsOf = (key: string) => (options[key.slice(key.indexOf(":") + 1)] ?? []).map((o) => o.id).sort();
    const unanswered: string[] = [];
    let asks = pendingAsks(kit, now(), idsOf, ["more:", "nomore:"], (key) => { if (key.startsWith("more:")) unanswered.push(key.slice("more:".length)); });
    if (unanswered.length) {
      for (const id of unanswered) recordAsk(kit, `nomore:${id}`, idsOf(`nomore:${id}`), now());
      asks = pendingAsks(kit, now(), idsOf, ["more:", "nomore:"]);
    }
    return c.json({ rows: out, stops: from && to ? stopDates(rows, from, to) : {}, options, asks, title: tripTitleOf(kit, rows) });
  });

  // Find: a leg asks for ways to travel, a stay for places to stay. Any row, in any order: a stay is never held back by its legs
  // (owner 2026-11-29); its options are for the dates it has now, and read stale if a chosen leg moves them.
  hono.post("/api/route/:id/find", async (c) => {
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row || (row.type !== "leg" && row.type !== "stop")) return c.json(no("There is no such row on the route.", 404).body, 404);
    // The agent is not asked what the person has not said: with no adults in the brief nothing is sent and the row is left as it is.
    if (!(readBrief(kit) as Record<string, any> | null)?.adults) return c.json(no("Who's travelling? Tell me in the chat first.").body, 409);
    // A chosen option the agent found no seller for may be searched again: the row keeps its choice, and what is found lands beside it.
    const chosenNoSellers = row.status === "book" && !!row.chosen_id && (rowOptions(kit, rows)[row.id] ?? []).some((o) => o.id === row.chosen_id && o.offers.length === 0);
    // Find more: a row already showing options for its dates keeps them (listed and choosable) while the agent looks again;
    // the pending `more:` ask is what shows the wait. A row whose options are all for old dates searches afresh.
    const before = rowOptions(kit, rows)[row.id] ?? [];
    const more = row.status === "options" && before.some((o) => !o.stale);
    const status = chosenNoSellers || more ? row.status : step(row, rows, { kind: "find" });
    // A find already running says so; only a row that has a choice is told to change it first.
    if (row.status === "searching") return c.json(no(row.type === "leg" ? "Still searching. Options will show here." : "Still searching. Stays will show here.").body, 409);
    if (more && pendingAsks(kit, now(), () => before.map((o) => o.id).sort(), [`more:${row.id}`])[`more:${row.id}`])
      return c.json(no(row.type === "leg" ? "Still finding more. New options will show here." : "Still finding more. New stays will show here.").body, 409);
    if (status === row.status && !chosenNoSellers && !more) return c.json(no("This row already has a choice; change it first.").body, 409);
    const { from, to } = tripSpan(rows);
    if (!from || !to) return c.json(no("The route has no dates yet.").body, 409);
    const for_dates = currentDates(rows, row);
    const stamp = more ? {} : { status, deadline_at: chosenNoSellers ? null : deadline(), none_found: null, none_found_for: null }, by = who((n) => c.req.header(n)).by;
    const moreBase = before.map((o) => o.id).sort(); // taken before the ask goes
    let refusal;
    if (row.type === "leg") {
      const i = rows.indexOf(row), prev = rows[i - 1], next = rows[i + 1];
      const keep = next?.type === "stop" ? next.nights : prev?.type === "stop" ? prev.nights : null;
      refusal = await stampThenAsk("find-options", { row_id: row.id, from: prev?.place, to: next?.place, date: for_dates, travellers: travellers(), keep_nights: keep, currency: currency(), for_dates }, row, stamp, by);
    } else {
      const d = stopDates(rows, from, to)[row.id];
      const near = (readBrief(kit) as Record<string, any> | null)?.near;
      const prefs = parse<Record<string, any>>((kit.db.select({ prefs: route_rows.prefs }).from(route_rows).where(eq(route_rows.id, row.id)).get() as any)?.prefs, {});
      refusal = await stampThenAsk("find-stays", { row_id: row.id, place: row.place, check_in: d.from, check_out: d.to, ...(near && { near }), ...(prefs.parking != null && { parking: prefs.parking }), currency: currency(), for_dates }, row, stamp, by);
    }
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    // Find more (the row already shows options): kept so the button still waits after a reload; answered when the options differ.
    if (more) { dropAsk(kit, `nomore:${row.id}`); recordAsk(kit, `more:${row.id}`, moreBase, now(), by); }
    return c.json({ ok: true, status });
  });

  // The agent's options for one row (add_candidates with row_id). Options for dates the row no longer has are kept, stale.
  hono.post("/api/route/:id/candidates", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (!body || typeof body.for_dates !== "string" || !Array.isArray(body.items)) return c.json(no("Send {row_id, for_dates, items} as JSON; for_dates exactly as the request gave it.", 400).body, 400);
    const by = who((n) => c.req.header(n)).by;
    const stale = body.for_dates !== currentDates(rows, row);
    // Options with no Find out for the row (Butler filling the route itself) must be for the row's own dates. A Find's late
    // answer, after the route moved, is kept as before: stale.
    const findOut = row.status === "searching" || row.status === "no_answer" || !!kit.db.select({ id: asksTable.id }).from(asksTable).where(eq(asksTable.key, `more:${row.id}`)).get();
    if (stale && !findOut) return c.json(no(otherDatesSay(rows, row)).body, 409);
    const good: CandidateInput[] = [];
    for (const raw of body.items as unknown[]) {
      const p = SiteItem.safeParse(raw);
      if (!p.success) continue;
      const x = p.data;
      const kind = x.kind ?? (row.type === "stop" ? "stay" : "flight");
      if ((row.type === "stop") !== (kind === "stay")) continue;
      const named = (raw as any)?.offer?.site;
      const item = { ...x, kind, offer: { ...x.offer, site: typeof named === "string" && named.trim() ? sellerSite(named) : siteOfUrl(x.offer.url) } } as CandidateInput;
      for (const k of Object.keys(item) as (keyof CandidateInput)[]) if (item[k] === undefined) delete item[k];
      good.push(item);
    }
    const added = good.length;
    const idsNow = () => (rowOptions(kit, rowsNow())[row.id] ?? []).map((o) => o.id).sort();
    const idsBefore = idsNow();
    if (added) await addRowOptions(kit, { model: deps.model }, { row_id: row.id, for_dates: body.for_dates, stale, items: good }, by);
    // An empty answer is the agent reporting that it found nothing: the row leaves searching with the agent's note, and offers
    // Find again. Items that were all dropped are not that (the agent did find something), so they change nothing.
    const noneFound = !added && body.items.length === 0;
    const status = added ? step(row, rows, { kind: "options_added", forDates: body.for_dates })
      : noneFound ? step(row, rows, { kind: "none_found", forDates: body.for_dates }) : row.status;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
    if (status !== row.status) touch(row.id, { status, deadline_at: null, none_found: noneFound ? note : null, none_found_for: noneFound ? body.for_dates : null }, by);
    else if (added && row.none_found != null) touch(row.id, { none_found: null, none_found_for: null }, by);
    // Any answer for the row's dates ends a Find more's wait, now rather than at the deadline. An answer that brought nothing new
    // (empty, or only the options already shown, merged into them) says so: "No more found".
    if (!stale && dropAsk(kit, `more:${row.id}`)) {
      const ids = idsNow();
      if (JSON.stringify(ids) === JSON.stringify(idsBefore)) recordAsk(kit, `nomore:${row.id}`, ids, now(), by);
    }
    return c.json({ ok: true, added, dropped: body.items.length - added, stale, status });
  });

  // row_dates { row_id? }: each row still to book with its dates, so Butler sends add_candidates for exactly those.
  hono.get("/api/route/dates", (c) => {
    const id = c.req.query("row_id");
    const list = rowDates(rowsNow());
    return c.json({ rows: id ? list.filter((r) => r.row_id === id) : list });
  });

  // Choose one option. Clashes with something booked need the person's confirm; warnings never do.
  hono.post("/api/route/:id/choose", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (row.status !== "options" && row.status !== "book") return c.json(no("This row has no options to choose from yet.").body, 409);
    const option = (rowOptions(kit, rows)[row.id] ?? []).find((o) => o.id === body?.candidate_id);
    if (!option) return c.json(no("That option isn't one of this row's.", 404).body, 404);
    if (option.stale) return c.json(no("That option is for other dates; find options again.").body, 409);
    const w = who((n) => c.req.header(n));
    // A choice ends any Find more for the row (its wait, or its "No more found").
    const endMore = () => { dropAsk(kit, `more:${row.id}`); dropAsk(kit, `nomore:${row.id}`); };
    if (row.type === "stop") {
      endMore();
      kit.sqlite.transaction(() => {
        touch(row.id, { status: "book", chosen_id: option.id }, w.by);
        logChange(kit, w.actor, { op: "choose", row: row.id, place: row.place, option: option.name }, w.by);
      })();
      return c.json({ ok: true, status: "book", recheck: [] });
    }
    const { to } = tripSpan(rows);
    const opt = legOption(rows, row.id, option);
    if (!to || !opt.depart_at || !opt.arrive_at) return c.json(no("That option has no times.", 400).body, 400);
    const cs = consequences(rows, bookedItems(kit, rows), { legId: row.id, option: opt }, to);
    const clashes = cs.filter((x): x is Extract<Consequence, { kind: "clash" }> => x.kind === "clash");
    // Clashes, a stop left with no night, and a trip end passed all need the person's yes; the trip end never moves unasked.
    const ask = needsConfirm(cs);
    if (ask.length && body?.confirm !== true) return c.json({ ok: false, needsConfirm: true, clashes: ask, chips: optionChips(cs) });
    // A chosen stay whose nights moved: still to book goes back to book (its price was for the old nights). A booked stay, or
    // one being booked, is checked against what it was booked for by the one pass every route write runs (settleHeld).
    const moved = cs.flatMap((x) => (x.kind === "stay_to_recheck" ? [rows.find((r) => r.id === x.stopId)!] : []));
    const recheck = moved.filter((r) => r.status === "book" || r.status === "options").map((r) => r.id);
    const stored = routeView(kit);
    endMore();
    kit.sqlite.transaction(() => {
      touch(row.id, { status: "book", chosen_id: option.id, depart_at: opt.depart_at, arrive_at: opt.arrive_at, mode: opt.mode, deadline_at: null }, w.by);
      // A booked leg this one misses is marked here; stays through settleHeld; an activity's clash stays on the days tab.
      const hit = new Set(clashes.filter((x) => x.booked.kind === "leg").map((x) => x.booked.rowId).filter((id): id is string => !!id && id !== row.id));
      for (const id of hit) touch(id, { status: "clash" }, w.by);
      for (const id of recheck) touch(id, { status: "book", deadline_at: null }, w.by);
      for (const id of settleHeld(kit, stored, w.by)) hit.add(id);
      logChange(kit, w.actor, { op: "choose", row: row.id, option: option.name, depart_at: opt.depart_at, arrive_at: opt.arrive_at, clashes: [...hit], stay_to_recheck: recheck }, w.by);
    })();
    return c.json({ ok: true, status: "book", recheck, warnings: cs.flatMap((x) => (x.kind === "warning" ? [x.say] : [])) });
  });

  // Book the chosen option on one seller: the agent books it in its own browser.
  hono.post("/api/route/:id/book", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const seller = typeof body?.seller === "string" ? body.seller.trim() : "";
    if (!seller) return c.json(no("Say which seller to book on.", 400).body, 400);
    const status = step(retryable(row), rows, { kind: "book" });
    const option = (rowOptions(kit, rows)[row.id] ?? []).find((o) => o.id === row.chosen_id);
    if (status === row.status || !option) return c.json(no("Choose an option before booking.").body, 409);
    const offer = option.offers.find((o) => sellerSite(o.site) === sellerSite(seller)) ?? option.offers[0];
    // The dates the row has now: a stay's nights may have moved since its option was found, and the agent re-checks the price.
    const span = row.type === "stop" ? spansNow(rows)[row.id] : undefined;
    const dates = span ? { check_in: span.from, check_out: span.to, nights: span.nights } : { date: String(option.trip?.depart_at ?? "").slice(0, 10) || currentDates(rows, row) };
    const stamp = { status, deadline_at: deadline(), ...(span && { held_dates: heldText(span) }) };
    const refusal = await stampThenAsk("book", { row_id: row.id, candidate_id: option.id, seller, price: offer?.price_total ?? null, currency: (offer as { currency?: string } | undefined)?.currency ?? currency(), ...dates, travellers: travellers() }, row, stamp, who((n) => c.req.header(n)).by);
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    return c.json({ ok: true, status });
  });

  // The agent records the booking on the row (row_booked): booking or clash → done.
  hono.post("/api/route/:id/booked", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const bookingId = typeof body?.booking_id === "string" ? body.booking_id.trim() : "";
    if (!bookingId) return c.json(no("booking_id is required: add the booking with add_booking first.", 400).body, 400);
    if (!kit.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).get()) return c.json(no("There is no booking with that id: add it with add_booking first, then use the booking_id it returns.", 404).body, 404);
    // no_answer is only how a late booking reads: the agent's late answer still lands.
    const status = step(row.status === "no_answer" ? { ...row, status: "booking" } : row, rows, { kind: "booked", bookingId });
    if (status !== "done") return c.json(no("This row is not being booked.").body, 409);
    const w = who((n) => c.req.header(n));
    // A stay holds the dates it was bought for: its booking's timeline entry when there is one; else, on a first booking, the
    // dates it was sent to book for (stamped at Book, never the dates now: they may have moved while the agent was buying);
    // else (a rebooking after fix-clash, sent the dates now) the dates it has now.
    const stamped = !row.booking_id ? heldSpan(kit, { held_dates: row.held_dates, booking_id: null }) : null;
    const span = row.type === "stop" ? heldSpan(kit, { held_dates: null, booking_id: bookingId }) ?? stamped ?? spansNow(rows)[row.id] : undefined;
    const stored = routeView(kit);
    let final: RowStatus = status;
    kit.sqlite.transaction(() => {
      touch(row.id, { status, booking_id: bookingId, deadline_at: null, ...(span && { held_dates: heldText(span) }) }, w.by);
      // What was bought against the dates now: the same pass every route write runs (done, or clash when they differ).
      settleHeld(kit, stored, w.by);
      final = (kit.db.select({ status: route_rows.status }).from(route_rows).where(eq(route_rows.id, row.id)).get() as { status: RowStatus }).status;
      logChange(kit, w.actor, { op: "booked", row: row.id, place: row.place, booking_id: bookingId, ...(final !== status && { clash: true }) }, w.by);
    })();
    await pushAfterChange(kit, deps.push);
    return c.json({ ok: true, status: final });
  });

  // Fix a clash: the agent works out what to change. The row leaves clash when it is booked again or changed.
  hono.post("/api/route/:id/fix", async (c) => {
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (row.status !== "clash") return c.json(no("This row has no clash to fix.").body, 409);
    // What was booked and what the trip has now, so the agent's new session starts from the dates.
    let dates: Record<string, unknown>;
    if (row.type === "stop") {
      const held = heldSpan(kit, row), at = spansNow(rows)[row.id];
      dates = { place: row.place, ...(held && { booked: { check_in: held.from, check_out: held.to } }), ...(at && { now: { check_in: at.from, check_out: at.to, nights: at.nights } }) };
    } else {
      const i = rows.indexOf(row);
      dates = { from: rows[i - 1]?.place ?? null, to: rows[i + 1]?.place ?? null, booked: { depart_at: row.depart_at, arrive_at: row.arrive_at }, date: currentDates(rows, row) };
    }
    const refusal = await ask("fix-clash", { row_id: row.id, ...dates });
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    return c.json({ ok: true, status: row.status });
  });

  // Change: back to the row's options; a leg lets go of its times, so its stops return to the plan's dates.
  // A leg's stops go back to their planned dates: anything booked that no longer fits needs the person's confirm first.
  // Nothing is cancelled: a booked leg keeps its booking_id and the agent rebooks.
  hono.post("/api/route/:id/change", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const status = step(retryable(row), rows, { kind: "change" });
    if (status === row.status) return c.json(no("There is no choice on this row to change.").body, 409);
    const w = who((n) => c.req.header(n));
    let hit: string[] = [];
    const { to } = tripSpan(rows);
    if (row.type === "leg" && row.depart_at && row.arrive_at && to) {
      const planned = currentDates(rows, row);
      const i = rows.indexOf(row);
      const back = { depart_at: planned, arrive_at: planned, from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode: row.mode ?? "train" };
      // The leg's own booking is not a clash with clearing it.
      const all = consequences(rows, bookedItems(kit, rows), { legId: row.id, option: back }, to);
      const ask = needsConfirm(all).filter((x) => x.kind !== "clash" || x.booked.rowId !== row.id);
      const clashes = ask.filter((x): x is Extract<Consequence, { kind: "clash" }> => x.kind === "clash");
      if (ask.length && body?.confirm !== true) return c.json({ ok: false, needsConfirm: true, clashes: ask });
      // A booked leg is marked here; stays through settleHeld; an activity's clash stays on the days tab.
      hit = [...new Set(clashes.filter((x) => x.booked.kind === "leg").map((x) => x.booked.rowId).filter((id): id is string => !!id))];
    }
    const stored = routeView(kit);
    kit.sqlite.transaction(() => {
      touch(row.id, { status, chosen_id: null, deadline_at: null, ...(row.type === "leg" && { depart_at: null, arrive_at: null, mode: null }) }, w.by);
      for (const id of hit) touch(id, { status: "clash" }, w.by);
      hit.push(...settleHeld(kit, stored, w.by));
      logChange(kit, w.actor, { op: "change", row: row.id, place: row.place, clashes: hit }, w.by);
    })();
    if (row.booking_id) await pushAfterChange(kit, deps.push);
    return c.json({ ok: true, status });
  });
  hono.post("/api/route", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the route as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const route = body as Record<string, unknown>;
    const known = parseKnown(route.known);
    if (!known.ok) return c.json(known, 400);
    // A route set for a real trip ends the sample trip first: a sample stop must never be kept as one of its rows. A route
    // refused for its input alone leaves the samples as they are.
    if (!routeInputRefusal(body)) await clearSamples(hono, kit, c.req.header("x-flock-agent"), c.req.header("x-flock-user"));
    const res = setRoute(kit, body, w.actor, w.by);
    if (res.ok) {
      driveLegs(kit);
      // The setup items this route fills: where (its stops), when (its dates), who (travellers, when sent).
      markSaved(kit, keysOf({ stops: route.stops, start: route.start, travellers: route.travellers }), known.keys, w.by);
      await pushAfterChange(kit, deps.push);
    }
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/route/change", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the change as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const res = changeRoute(kit, body, w.actor, w.by);
    if (res.ok) await pushAfterChange(kit, deps.push);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.get("/api/route/changes", (c) => c.json({ changes: changesSince(kit, c.req.query("since") ?? "") }));
}
