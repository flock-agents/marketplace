import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { stopDates, tripSpan, currentDates } from "./nights";
import { setRoute, changeRoute, routeView, tripRoute, changesSince, logChange, routeInputRefusal } from "./ops";
import { clearSamples } from "../samples";
import { nextStatus } from "./state";
import { operatorOf } from "./operator";
import { countriesSoon, tripNameRoutes, tripTitleOf, nameParts, renameForChange } from "../trip-name";
import { logoFor, logoKeyFor, type OperatorLogos } from "../operator-logos";
import { airportByName, nearestAirport } from "../search/iata";
import { heldSpan, heldText, settleHeld, holdsBooking, nothingToBook } from "./held";
import { gatherLikes, searchRow, pickOptions, findKeyOf, missesOf, missDistance, MISS, thingsToDo, setFinder, NO_SEARCH, NO_SEARCH_CODES, type Finder, type LegFind, type Likes, type LikesDeps, type RowFound, type SearchCall, type StayFind } from "./find";
import { sayLine, type ChatSay } from "../chat-say";
import { setupStatus } from "../setup/status";
import { consequences, optionChips, optionChipKinds, needsConfirm, type Booked, type Consequence } from "./deps";
import type { RouteMode, RouteRow, RowEvent, RowStatus } from "./types";
import { route_rows, stops as bookedStops, bookings, asks as asksTable } from "../db/schema";
import { candidates, activities } from "../search/schema";
import { addActivitySuggestions } from "../search/activities";
import { placeMustDos } from "../days/ideas";
import { SiteItem, addRowOptions } from "../search/gather";
import { parseAvailability, availabilityLine, availabilityTier, classWords, checkedAge, seatsOf, type ClassAvailability } from "../search/availability";
import { MUST_HAVE_WORDS, NOT_LISTED } from "../search/filters";
import type { CandidateInput } from "../search/types";
import { readBrief } from "../search/brief";
import { dropAsk, pendingAsks, recordAsk } from "../asks";
import type { SearchDeps } from "../search/routes";
import { sellerSite, siteOfUrl } from "../search/sdk-adapter";
import { bookingJourneys, linkAllBookings } from "./link";
import { pushAfterChange, type PushDeps } from "../calendar-push";
import { ANSWER_DEADLINE_MIN } from "./deadline";
import { keysOf, markSaved, parseKnown, readItems, setPendingDates, syncOwnStays, turnOf } from "../setup/items";

/** What the route's row buttons are given: each optional so a test (or an older Flock) can leave it out. */
export interface RouteDeps {
  /** Fills missing city photos before a read (bounded wait); none in tests. */
  photos?: () => Promise<void>;
  /** Each stop's country from the geocoder (asked once), for the trip's fallback name (task 24); none in tests unless given. */
  country?: (place: string) => Promise<string | null>;
  /** Operator logos for the leg options (looked up once per operator, bounded wait); none in tests unless given. */
  logos?: OperatorLogos;
  /** The app's geocoder, for placing the family's must-dos at the nearest stop; none in tests unless given. */
  geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>;
  /** Wakes the paired agent with a declared intent (platform.agent.intent). */
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
  /** The ranking model for options added to a row (none: ranked by code alone). */
  model?: SearchDeps["model"];
  /** The family calendar push, run after a change to a booked row. */
  push?: PushDeps;
  /** platform.chat.say (Flock Task 12): the app's own line in its chat; the group's lines go there. */
  say?: ChatSay;
  /** platform.search (Flock Task 8), for find's flights and stays; none on an older Flock (the agent's job looks instead). */
  search?: SearchCall;
  /** platform.household.get and platform.memory.search: what find gathers of the family's likes. */
  household?: LikesDeps["household"];
  memory?: LikesDeps["memory"];
}

/** The jobs a find wakes when the app cannot search a row itself: a train leg (find-options), a stay on a Flock with no search. */
export const FIND_OPTIONS_INTENT = "find-options";
export const FIND_STAYS_INTENT = "find-stays";

/** A row whose every option the filters dropped says so (owner ruling 2026-11-30). */
export const NOTHING_FITS = "Nothing found fits the family's budget and rating bar.";

/** How long the agent has to answer a Find or a Book (one constant, shared with the page). */
export { ANSWER_DEADLINE_MIN };

/** A candidate's first photo link (photos is JSON: https strings, older rows {url}). */
const firstPhoto = (raw: string | null): string | null => { const p = parse<unknown[]>(raw, [])[0]; const u = typeof p === "string" ? p : (p as { url?: string } | undefined)?.url; return typeof u === "string" && /^https?:\/\//.test(u) ? u : null; };
/** A stay's chips: each must-have its data does not show ("Pool not listed"), from its labels. */
const notListedChips = (labels: unknown): string[] => parse<unknown[]>(labels, []).map(String).filter((l) => l.startsWith(NOT_LISTED))
  .map((l) => `${MUST_HAVE_WORDS[l.slice(NOT_LISTED.length)] ?? l.slice(NOT_LISTED.length).replace(/_/g, " ")} not listed`);
/** How an option misses what the family asked, from its labels ("₹8,932 per person, over your ₹8,000"). */
const missesFrom = (labels: unknown): string[] => parse<unknown[]>(labels, []).map(String).filter((l) => l.startsWith(MISS)).map((l) => l.slice(MISS.length));
/** How many of the options that miss are shown below the picks (the nearest). */
const NEAREST_MISSES = 3;
type Option = { misses?: string[]; rating?: number | null; photo?: string | null; chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[]; id: string; kind: string; name: string | null; offers: { site: string; price_total: number; url: string }[]; trip: any; for_dates: string | null; stale: boolean; /** A stay on the stop's shortlist (the Stays page's heart). */ saved?: boolean };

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
  // In the app's ranked order (a train's tickets first), then as found.
  const all = kit.db.select().from(candidates).where(and(isNotNull(candidates.row_id), ne(candidates.state, "dropped"))).orderBy(sql`rank IS NULL`, sql`rank`, sql`rowid`).all() as any[];
  for (const c of all) {
    const misses = missesFrom(c.labels);
    const chips = [...misses, ...(c.kind === "stay" ? notListedChips(c.labels) : [])];
    (out[c.row_id] ??= []).push({ ...(misses.length && { misses }), ...(c.state === "shortlisted" && { saved: true }), id: c.id, kind: c.kind, name: c.name, offers: parse(c.offers, []), trip: parse(c.trip, null), rating: c.rating ?? null, photo: firstPhoto(c.photos), for_dates: c.for_dates, stale: !!c.stale || (dates.has(c.row_id) && c.for_dates !== dates.get(c.row_id)), ...(chips.length && { chips }) });
  }
  // The current find's options first, an older find's (for other dates: stale) after, each in its own ranked order (review TP-5).
  for (const list of Object.values(out)) list.sort((a, b) => Number(a.stale) - Number(b.stale));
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

/**
 * The group's line when the trip's options are on it (batch live 35895 d): each open row with options for its dates, its top
 * picks in the app's order with their price (a night for stays, a person for travel) and a train's best seats per class (owner
 * 2026-11-30); held to what was asked (a): when its first pick misses, it says nothing fits, then the nearest, each with how
 * it misses. Empty when nothing shows.
 */
export function optionsLine(rows: RouteRow[], options: Record<string, { kind: string; name?: string | null; stale: boolean; trip: any; offers?: { price_total: number }[]; misses?: string[] }[]>,
  ctx: { travellers: number; spans: Record<string, { from: string; to: string; nights: number }>; now: Date; modes?: string[] }): string {
  const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
  const parts: string[] = [];
  rows.forEach((r, i) => {
    if (r.type !== "leg" && r.type !== "stop") return;
    const list = (options[r.id] ?? []).filter((o) => !o.stale);
    if (!list.length) return;
    const span = ctx.spans[r.id];
    const label = r.type === "stop"
      ? `Stay in ${r.place ?? "?"}${span ? `, ${span.from.slice(0, 7) === span.to.slice(0, 7) ? dMonOf(span.from).split(" ")[0] : dMonOf(span.from)}–${dMonOf(span.to)}` : ""}`
      : `${rows[i - 1]?.place ?? "?"} → ${rows[i + 1]?.place ?? "?"}${list[0].trip?.depart_at ? `, ${dMonOf(String(list[0].trip.depart_at))}` : ""}`;
    const pick = (o: (typeof list)[number]) => {
      const dep = String(o.trip?.depart_at ?? "");
      const time = /T\d{2}:\d{2}/.test(dep) ? ` at ${dep.slice(11, 16)}` : "";
      const total = Math.min(...(o.offers ?? []).map((x) => x.price_total).filter((x) => typeof x === "number"));
      const price = o.misses?.length ? o.misses.join(", ")
        : !Number.isFinite(total) ? "" : r.type === "stop" ? `${inr(total / Math.max(1, span?.nights ?? 1))} a night` : `${inr(total / Math.max(1, ctx.travellers))} per person`;
      let seats = "";
      if (o.kind === "train") {
        const av = o.trip?.availability as ClassAvailability[] | undefined;
        const top = av?.length ? [...av].sort((a, b) => availabilityTier([a]) - availabilityTier([b]))[0] : null;
        seats = !av ? "availability not checked" : !top ? "availability could not be read" : `${classWords(top)}${checkedAge(av, ctx.now) ? ` (${checkedAge(av, ctx.now)})` : ""}`;
      }
      return [`${o.name ?? "Option"}${time}`, price, seats].filter(Boolean).join(", ");
    };
    const top = list.slice(0, 3);
    parts.push(`${label}: ${top[0].misses?.length ? "nothing fits what you asked; nearest: " : ""}${top.map(pick).join("; ")}.`);
  });
  if (!parts.length) return "";
  // (b, live 35895) the legs' top picks mix trains and flights though the family did not ask for both: say so and ask.
  const legTops = rows.map((r, i) => ({ r, i, top: (options[r.id] ?? []).find((o) => !o.stale) })).filter((x) => x.r.type === "leg" && x.top && (x.top.kind === "train" || x.top.kind === "flight"));
  const kinds = new Set(legTops.map((x) => x.top!.kind));
  const modes = ctx.modes ?? [];
  if (kinds.has("train") && kinds.has("flight") && !(modes.includes("train") && modes.includes("flight"))) {
    const waitlisted = legTops.filter((x) => x.top!.kind === "train" && availabilityTier(x.top!.trip?.availability) >= 3);
    parts.push(waitlisted.length
      ? `Trains ${waitlisted.map((x) => `${rows[x.i - 1]?.place ?? "?"} → ${rows[x.i + 1]?.place ?? "?"}`).join(" and ")} are waitlisted, so I've shown flights too. Fly both ways, or go by train both ways?`
      : "The legs mix trains and flights. Fly both ways, or go by train both ways?");
  }
  return ["Options are on the trip now.", ...parts].join(" ");
}
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dMonOf = (iso: string) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1] ?? ""}`;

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
  const ask_ = async (name: string, payload: Record<string, unknown>) => {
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
    const refusal = await ask_(name, payload);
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
    // A train's tickets per class, with how long ago they were checked: on the card, and for the agent (owner 2026-11-30).
    const fitClasses = ((readBrief(kit) as Record<string, any> | null)?.train_classes as string[] | null) ?? undefined;
    legOpts.filter((o) => o.kind === "train").forEach((o) => {
      const x = o as Option & { availability?: unknown; availability_line?: string; seats?: unknown; seats_tag?: string | null; seats_age?: string };
      x.availability = o.trip?.availability ?? null;
      x.availability_line = availabilityLine(o.trip?.availability ?? null, now());
      // The card's chips per class, the family's classes first, and its headline (owner, live 35895).
      const { seats, tag } = seatsOf(o.trip?.availability ?? null, fitClasses?.length ? fitClasses : undefined);
      x.seats = seats;
      if (tag) x.seats_tag = tag;
      const age = o.trip?.availability?.length ? checkedAge(o.trip.availability, now()) : "";
      if (age) x.seats_age = age;
    });
    if (from && to) {
      const booked = bookedItems(kit, rows);
      for (const [rowId, list] of Object.entries(options)) {
        if (rows.find((r) => r.id === rowId)?.type !== "leg") continue;
        for (const o of list) {
          try {
            const cs = consequences(rows, booked, { legId: rowId, option: legOption(rows, rowId, o) }, to);
            // How it misses what they asked comes first ("₹8,932 per person, over your ₹8,000"), then what choosing it changes.
            o.chips = [...(o.misses ?? []), ...optionChips(cs)]; o.chip_kinds = [...(o.misses ?? []).map(() => "warning" as const), ...optionChipKinds(cs)];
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

  // find { row_id?, ask? } (spec rev 3 §3): the Find button and the agent's `find` op are this one handler. With a row: that leg
  // or stay; without: every leg and stay still to book. Booked rows are never searched. A flight leg or a stay is found in the
  // app's own code (platform search, then one model call ranking with the family's likes and the ask); a train leg (or one
  // whose flights search gives nothing) goes to the find-options job, as before. Any row, in any order: a stay is never held
  // back by its legs (owner 2026-11-29); its options are for the dates it has now, and read stale if a chosen leg moves them.
  const pending = new Set<Promise<unknown>>();
  const later = (p: Promise<unknown>) => {
    const q: Promise<unknown> = p.catch((e) => console.error("[route] a find failed:", e)).finally(() => pending.delete(q));
    pending.add(q);
    return q;
  };
  const settled = async () => { while (pending.size) await Promise.all([...pending]); };
  const likesNow = () => gatherLikes(kit, { household: deps.household, memory: deps.memory });

  /** The options for one row, as add_candidates saves them: folded, filtered and ranked, the row's status and Find more's wait. */
  const answerRow = async (id: string, input: { for_dates: string; items: CandidateInput[]; sent: number; note: string }, by: string, model: SearchDeps["model"]) => {
    const { rows, row } = rowOf(id);
    if (!row) return { ok: false as const };
    const stale = input.for_dates !== currentDates(rows, row);
    const idsNow = () => (rowOptions(kit, rowsNow())[row.id] ?? []).map((o) => o.id).sort();
    const idsBefore = idsNow();
    if (input.items.length) await addRowOptions(kit, { model }, { row_id: row.id, for_dates: input.for_dates, stale, items: input.items }, by);
    // What the row shows is counted after the filters: options all dropped (over budget, under the rating bar) are none found.
    const shown = stale ? input.items.length : (rowOptions(kit, rowsNow())[row.id] ?? []).filter((o) => !o.stale).length;
    const added = shown > 0 ? input.items.length : 0;
    const allDropped = !stale && input.items.length > 0 && shown === 0;
    // An empty answer is the finder reporting that it found nothing: the row leaves searching with the note, and offers Find
    // again. Items that were all refused as malformed are not that (something was found), so they change nothing.
    const noneFound = (!input.items.length && input.sent === 0) || allDropped;
    const status = added ? step(row, rows, { kind: "options_added", forDates: input.for_dates })
      : noneFound ? step(row, rows, { kind: "none_found", forDates: input.for_dates }) : row.status;
    const note = (allDropped ? NOTHING_FITS : input.note).trim().slice(0, 300);
    if (status !== row.status) touch(row.id, { status, deadline_at: null, none_found: noneFound ? note : null, none_found_for: noneFound ? input.for_dates : null }, by);
    else if (added && row.none_found != null) touch(row.id, { none_found: null, none_found_for: null }, by);
    // Any answer for the row's dates ends a Find more's wait. One that brought nothing new says so: "No more found".
    if (!stale && dropAsk(kit, `more:${row.id}`)) {
      const ids = idsNow();
      if (JSON.stringify(ids) === JSON.stringify(idsBefore)) recordAsk(kit, `nomore:${row.id}`, ids, now(), by);
    }
    return { ok: true as const, added, stale, status };
  };

  /** The setup's own find (started when the setup closed): its one plain line to the group, once options are on the trip. */
  const SETUP_FIND = "setup-find";
  const setupFind = () => { const a = kit.db.select().from(asksTable).where(eq(asksTable.key, SETUP_FIND)).get() as any; return a ? { ...parse<Record<string, any>>(a.base, {}) } : null; };
  const tellSetupFind = async () => {
    const f = setupFind();
    if (!f || f.said || !f.code_done) return;
    const rows = rowsNow();
    // Counts what landed (d): only once no row of the trip is still being searched (the trains' job included).
    if (rows.some((r) => (r.type === "leg" || r.type === "stop") && r.status === "searching")) return;
    const b = readBrief(kit) as Record<string, any> | null;
    const travellers = Math.max(1, (b?.adults ?? 1) + (Array.isArray(b?.children_ages) ? b!.children_ages.length : 0));
    const text = optionsLine(rows, rowOptions(kit, rows), { travellers, spans: spansNow(rows), now: now(), modes: Array.isArray(b?.travel_modes) ? b!.travel_modes : [] });
    if (!text) return;
    recordAsk(kit, SETUP_FIND, { ...f, said: true }, now());
    // In the app's own chat (its group) with chat.say; the tell-person intent only when that is missing or refused (Task 13).
    await sayLine({ say: deps.say, intent: deps.intent }, text);
  };

  /** The job for a row the app cannot search itself: find-options for a leg, find-stays for a stay (no search on this Flock). */
  const jobFor = (row: RouteRow, f: LegFind | StayFind, likes: Likes, ask: string | undefined) => {
    if (f.kind === "leg") {
      const ways = jobWays(row);
      return { name: FIND_OPTIONS_INTENT, payload: { row_id: f.row_id, from: f.from, to: f.to, date: f.date, travellers: f.travellers, keep_nights: f.keep_nights, currency: f.currency, for_dates: f.for_dates, ...(ways && { ways }), likes, ...(ask && { ask }) } };
    }
    const prefs = parse<Record<string, any>>((kit.db.select({ prefs: route_rows.prefs }).from(route_rows).where(eq(route_rows.id, row.id)).get() as any)?.prefs, {});
    return { name: FIND_STAYS_INTENT, payload: { row_id: f.row_id, place: f.place, check_in: f.check_in, check_out: f.check_out, ...(f.near && { near: f.near }), ...(prefs.parking != null && { parking: prefs.parking }), currency: f.currency, for_dates: f.for_dates, likes, ...(ask && { ask }) } };
  };

  /** The app's own search for one row, then its one model call, then the options saved. Runs after the row is stamped. */
  const searchThenSave = async (row: RouteRow, f: LegFind | StayFind, likes: Likes, ask: string | undefined, by: string, jobToo = false, jobIfNothing = false) => {
    const s = await searchRow(deps.search, f);
    const nothing = !s.ok || !s.items.length;
    if (nothing) {
      const noSearch = !s.ok && NO_SEARCH_CODES.includes(s.code);
      // The trains job is out beside this search: the row waits for it, whatever the flights search found.
      if (jobToo) return;
      // No search on this Flock, or a leg of unknown mode the flights search found nothing for: the agent's job looks.
      if (noSearch || jobIfNothing) {
        const j = jobFor(row, f, likes, ask);
        const refusal = await ask_(j.name, j.payload);
        if (!refusal) { recordAsk(kit, `find:${row.id}`, [], now(), by); touch(row.id, { deadline_at: deadline() }, by); return; }
        await answerRow(row.id, { for_dates: f.for_dates, items: [], sent: 0, note: noSearch ? NO_SEARCH : "The agent didn't answer; try again." }, by, undefined);
        return;
      }
      await answerRow(row.id, { for_dates: f.for_dates, items: [], sent: 0, note: s.ok ? "The search found nothing for these dates." : s.why }, by, undefined);
      return;
    }
    // Held to what was asked (batch live 35895 a): the top picks are the options that meet the brief's budget, stay kind and
    // must-haves; the model picks among those. What misses goes below, the nearest few, each labelled with how it misses.
    const brief = readBrief(kit) as Record<string, any> | null;
    const nights = f.kind === "stay" ? Math.max(1, Math.round((Date.parse(`${f.check_out}T00:00:00Z`) - Date.parse(`${f.check_in}T00:00:00Z`)) / 86_400_000)) : 1;
    const fit = { nights, travellers: Math.max(1, f.travellers.adults + f.travellers.children_ages.length) };
    const missOf = new Map<string, string[]>();
    for (const it of s.items) { const m = missesOf(it, brief, fit); if (m.length) missOf.set(findKeyOf(it), m); }
    const fits = s.items.filter((it) => !missOf.has(findKeyOf(it)));
    const picked = fits.length ? await pickOptions(deps.model, f, ask, likes, fits) : { items: [] as CandidateInput[], why: new Map<string, string>(), ranked: false };
    const nearKeys = [...new Set(s.items.filter((it) => missOf.has(findKeyOf(it))).sort((a, b) => missDistance(a, brief, fit) - missDistance(b, brief, fit)).map(findKeyOf))].slice(0, NEAREST_MISSES);
    const near = s.items.filter((it) => nearKeys.includes(findKeyOf(it)));
    await answerRow(row.id, { for_dates: f.for_dates, items: [...picked.items, ...near], sent: picked.items.length + near.length, note: "" }, by, undefined);
    // The order (picks, then the nearest misses), the model's why for each pick (prices stay the search's), each miss's label.
    {
      const order = [...new Set(picked.items.map(findKeyOf)), ...nearKeys];
      const saved = kit.db.select().from(candidates).where(and(eq(candidates.row_id, row.id), eq(candidates.for_dates, f.for_dates))).all() as any[];
      for (const c of saved) {
        const k = findKeyOf({ kind: c.kind, name: c.name, trip: parse(c.trip, undefined), offer: { site: "", price_total: 0, url: "" } } as CandidateInput);
        const i = order.indexOf(k);
        if (i < 0) continue;
        const misses = missOf.get(k);
        if (!misses && c.state === "dropped") continue;
        const labels = parse<string[]>(c.labels, []).filter((l) => !l.startsWith(MISS));
        const patch: Record<string, unknown> = misses
          // A miss is shown below the picks whatever the filters said: the family sees how it misses.
          ? { rank: i + 1, state: "shown", reason: null, labels: JSON.stringify([...labels, ...misses.map((m) => `${MISS}${m}`)]), why: misses.join("; ") }
          : { rank: i + 1, ...(picked.why.get(k) && { why: picked.why.get(k) }) };
        kit.db.update(candidates).set(patch as any).where(eq(candidates.id, c.id)).run();
        kit.emitChange("candidates", c.id, "update", "app");
      }
      // The row reads its misses as options too (nothing fits: the nearest ones, labelled).
      if (near.length) { const r = rowsNow().find((x) => x.id === row.id); if (r && r.status === "todo") touch(row.id, { status: "options", none_found: null, none_found_for: null }, by); }
    }
  };

  /**
   * How a leg is found (Task 9 fix I1). Its own mode first: fly is the flights search, train, bus or ferry the job. With no
   * mode, the brief's ways to travel: train only (no flight) is the job; flight only the flights search; flight and train both
   * the search and the job; none said, the search, and the job when it finds nothing.
   */
  const legWays = (row: RouteRow): { flights: boolean; trains: boolean; trainsIfNoFlights: boolean } => {
    if (row.mode) return row.mode === "fly" ? { flights: true, trains: false, trainsIfNoFlights: false } : { flights: false, trains: true, trainsIfNoFlights: false };
    const modes = ((readBrief(kit) as Record<string, any> | null)?.travel_modes ?? []).filter((m: string) => m !== "drive") as string[];
    const fly = modes.includes("flight"), rail = modes.includes("train");
    if (!fly && !rail) return { flights: true, trains: false, trainsIfNoFlights: true };
    return { flights: fly, trains: rail, trainsIfNoFlights: false };
  };

  /** The ways a leg's job may bring back (Task 6b): a leg taken by train, bus or ferry, or a family that travels by train and
   *  not by air, gets only those; null when a flight is wanted too or nothing was said (every kind). */
  const jobWays = (row: RouteRow): string[] | null => {
    if (row.mode && row.mode !== "fly" && row.mode !== "drive") return [row.mode];
    return legWays(row).flights ? null : ["train"];
  };

  /** Each stop's things to do, fitting the family, placed on the stop's days as suggestions (suggest_activities' own placing). */
  const findThingsToDo = async (by?: string) => {
    const rows = tripRoute(kit);
    if (!rows.some((r) => r.type === "stop")) return;
    // The family's own must-dos first, on the nearest stop's days, before the app's suggestions take them (live 35871).
    try { await placeMustDos(kit, deps.geocode, by ?? "app"); } catch (e) { console.warn("[route] placing must-dos failed:", (e as Error).message); }
    if (!deps.search) return;
    // "No activities for now" (live run 6): the musts question skipped means no suggestions.
    if (readItems(kit).musts?.state === "skipped") return;
    const likes = await likesNow();
    const b = readBrief(kit) as Record<string, any> | null;
    const kids = Array.isArray(b?.children_ages) && b!.children_ages.length > 0;
    for (const stop of rows.filter((r) => r.type === "stop" && r.place)) {
      const items = await thingsToDo(deps.search, deps.model, { place: stop.place! }, likes, kids);
      if (items.length) await addActivitySuggestions(kit, {}, items, by ?? "app", stop.id, { search: true });
    }
  };

  /** The airport a place flies from: its name's (a code, a city the table knows), else the nearest to where the geocoder puts it. */
  const airportOf = async (place: string): Promise<string | null> => {
    const named = airportByName(place);
    if (named || !place.trim()) return named;
    let at: { lat: number; lng: number } | null = null;
    try { at = (await deps.geocode?.(place)) ?? null; } catch { at = null; }
    return at ? nearestAirport(at) : null;
  };

  /** One row's find: the button's checks, then the search (in the background) or the job. */
  const findOne = async (row: RouteRow, rows: RouteRow[], ask: string | undefined, likes: () => Promise<Likes>, by: string, track: Promise<unknown>[]): Promise<RowFound> => {
    const refuse = (say: string, code = 409): RowFound => ({ row_id: row.id, ok: false, say, code });
    if (nothingToBook(row)) return refuse(holdsBooking(row) ? "This row is booked: nothing to find." : "The family drives this leg: nothing to book.");
    // A chosen option the agent found no seller for may be searched again: the row keeps its choice, and what is found lands beside it.
    const before = rowOptions(kit, rows)[row.id] ?? [];
    const chosenNoSellers = row.status === "book" && !!row.chosen_id && before.some((o) => o.id === row.chosen_id && o.offers.length === 0);
    // Find more: a row already showing options for its dates keeps them (listed and choosable) while the app looks again;
    // the pending `more:` ask is what shows the wait. A row whose options are all for old dates searches afresh.
    const more = row.status === "options" && before.some((o) => !o.stale);
    const status = chosenNoSellers || more ? row.status : step(row, rows, { kind: "find" });
    if (row.status === "searching") return refuse(row.type === "leg" ? "Still searching. Options will show here." : "Still searching. Stays will show here.");
    if (more && pendingAsks(kit, now(), () => before.map((o) => o.id).sort(), [`more:${row.id}`])[`more:${row.id}`])
      return refuse(row.type === "leg" ? "Still finding more. New options will show here." : "Still finding more. New stays will show here.");
    if (status === row.status && !chosenNoSellers && !more) return refuse("This row already has a choice; change it first.");
    const { from, to } = tripSpan(rows);
    if (!from || !to) return refuse("The route has no dates yet.");
    const for_dates = currentDates(rows, row);
    const stamp = more ? {} : { status, deadline_at: chosenNoSellers ? null : deadline(), none_found: null, none_found_for: null };
    const moreBase = before.map((o) => o.id).sort(); // taken before the find goes
    const t = travellers() as { adults: number; children_ages: number[] };
    let f: LegFind | StayFind;
    if (row.type === "leg") {
      const i = rows.indexOf(row), prev = rows[i - 1], next = rows[i + 1];
      const keep = next?.type === "stop" ? next.nights : prev?.type === "stop" ? prev.nights : null;
      f = { kind: "leg", row_id: row.id, from: prev?.place ?? "", to: next?.place ?? "", date: for_dates, travellers: t, keep_nights: keep, currency: currency(), for_dates };
    } else {
      const d = stopDates(rows, from, to)[row.id];
      const near = (readBrief(kit) as Record<string, any> | null)?.near;
      f = { kind: "stay", row_id: row.id, place: row.place ?? "", check_in: d.from, check_out: d.to, travellers: t, ...(near && { near }), currency: currency(), for_dates };
    }
    const w = f.kind === "leg" ? legWays(row) : { flights: true, trains: false, trainsIfNoFlights: false };
    // A flight is between two airports (live Bali run: "Bengaluru to Ubud" was refused as bad_request). Each end's airport is
    // its name's, else the nearest to its point. Two stops one airport serves (Ubud, Seminyak) are a drive apart: nothing to
    // book, unless the person said how this leg goes. An end with no airport the app knows makes the leg the agent's job.
    let noAirports = false;
    if (f.kind === "leg" && w.flights && deps.search) {
      const [a, b] = await Promise.all([airportOf(f.from), airportOf(f.to)]);
      if (a && b && a === b && !row.mode && !row.chosen_id) {
        touch(row.id, { mode: "drive", none_found: null, none_found_for: null }, by);
        return refuse(`${f.from} and ${f.to} share an airport, so this leg is by road: nothing to book.`);
      }
      if (a && b && a !== b) f.airports = { from: a, to: b };
      else noAirports = true;
    }
    const l = await likes();
    // A train (or bus, or ferry) leg: no search exists for it, so the find-options job, its payload the row's and the family's
    // likes. With no search given at all (an older Flock), every row is the agent's job, as before.
    const byJob = !w.flights || !deps.search || noAirports;
    if (byJob) {
      const j = jobFor(row, f, l, ask);
      const refusal = await stampThenAsk(j.name, j.payload, row, stamp, by);
      if (refusal) return refuse(refusal.body.say, refusal.status);
      recordAsk(kit, `find:${row.id}`, [], now(), by);
    } else {
      if (Object.keys(stamp).length) touch(row.id, stamp, by);
      // Flights and trains both (the brief's ways to travel): the trains job goes beside the flights search.
      let jobToo = false;
      if (w.trains) {
        const j = jobFor(row, f, l, ask);
        jobToo = !(await ask_(j.name, j.payload));
        if (jobToo) recordAsk(kit, `find:${row.id}`, [], now(), by);
      }
      track.push(later(searchThenSave(row, f, l, ask, by, jobToo, w.trainsIfNoFlights)));
    }
    // Find more (the row already shows options): kept so the button still waits after a reload; answered when the options differ.
    if (more) { dropAsk(kit, `nomore:${row.id}`); recordAsk(kit, `more:${row.id}`, moreBase, now(), by); }
    return { row_id: row.id, ok: true, status, how: byJob ? "job" : "search", ...(!deps.search && { say: `${NO_SEARCH} Asked the agent to look instead.` }) };
  };

  const isRow = (r: RouteRow) => r.type === "leg" || r.type === "stop";
  const findRows = async (ids: string[] | null, ask: string | undefined, by: string, track: Promise<unknown>[] = []) => {
    const rows = rowsNow();
    let likes: Promise<Likes> | null = null;
    const once = () => (likes ??= likesNow());
    const samples = sampleRows();
    const list = (ids ? rows.filter((r) => ids.includes(r.id)) : rows.filter((r) => isRow(r) && !nothingToBook(r))).filter((r) => !samples.has(r.id));
    const out: RowFound[] = [];
    for (const r of list) out.push(await findOne(r, rows, ask, once, by, track));
    return out;
  };

  const find = async (input: { row_id?: string; ask?: string }, by: string, track: Promise<unknown>[] = []) => {
    const ask = typeof input.ask === "string" && input.ask.trim() ? input.ask.trim().slice(0, 300) : undefined;
    const id = typeof input.row_id === "string" && input.row_id ? input.row_id : null;
    if (id) {
      const row = rowsNow().find((r) => r.id === id);
      if (!row || !isRow(row)) return no("There is no such row on the route.", 404);
    }
    // The agent is not asked what the person has not said: with no adults in the brief nothing is sent and the rows are left as they are.
    if (!(readBrief(kit) as Record<string, any> | null)?.adults) return no("Who's travelling? Tell me in the chat first.");
    const found = await findRows(id ? [id] : null, ask, by, track);
    if (id) {
      const r = found[0];
      return r.ok ? { body: { ok: true, status: r.status, how: r.how, ...(r.say && { say: r.say }) }, status: 200 } : no(r.say, r.code as 404);
    }
    if (!found.length) return { body: { ok: true, rows: [], said: "Nothing on the trip is still to book." }, status: 200 };
    return { body: { ok: true, rows: found, said: "Looking now: the options show on the trip as they come in." }, status: 200 };
  };

  const snapshot = () => { const rows = rowsNow(); return new Map(rows.filter(isRow).map((r) => [r.id, currentDates(rows, r)])); };
  const refindMoved: Finder["refindMoved"] = (before, by) => later((async () => {
    if (!(readBrief(kit) as Record<string, any> | null)?.adults) return;
    const rows = rowsNow();
    const looked = !!setupFind();
    const moved = rows.filter((r) => isRow(r) && !nothingToBook(r) && currentDates(rows, r) && before.get(r.id) !== currentDates(rows, r))
      // Found for before (the setup's find ran, or the row had options): found again for its new dates.
      .filter((r) => looked || kit.db.select({ id: candidates.id }).from(candidates).where(eq(candidates.row_id, r.id)).get())
      // A row being searched, or with a choice, is left as it is.
      .filter((r) => r.status === "todo" || r.status === "options" || r.status === "no_answer");
    if (moved.length) await findRows(moved.map((r) => r.id), undefined, by);
  })()).then(() => undefined);
  /** The sample trip's route rows (shown until the first real route): never a row of this trip. */
  const sampleRows = () => new Set((kit.db.all(sql`SELECT row_id FROM _samples WHERE table_name = 'route_rows'`) as { row_id: string }[]).map((r) => r.row_id));
  /** A setup closed with no route of its own (the agent saved the brief but never the route, Task 6b sim): the route the brief
   *  says, home to the place and back, so the setup's find is for this trip and never the sample one. */
  const routeFromBrief = async (by?: string) => {
    const samples = sampleRows();
    if (rowsNow().some((r) => r.type === "stop" && !samples.has(r.id))) return;
    const b = readBrief(kit) as Record<string, any> | null;
    if (!b?.place || !b.start_date || !b.end_date || !b.from_place) return;
    const nights = Math.round((Date.parse(`${b.end_date}T00:00:00Z`) - Date.parse(`${b.start_date}T00:00:00Z`)) / 86_400_000);
    if (nights < 1) return;
    if (samples.size) {
      await clearSamples(hono, kit, by?.startsWith("agent:") ? by.slice(6) : undefined, by?.startsWith("user:") ? by.slice(5) : undefined);
      if (sampleRows().size) return;   // the samples could not go (no identity): leave the route as it is
    }
    const kids = Array.isArray(b.children_ages) ? b.children_ages : [];
    const r = setRoute(kit, { start: { place: b.from_place, date: b.start_date }, stops: [{ place: b.place, nights }], end: { place: b.from_place, date: b.end_date },
      ...(b.adults ? { travellers: { adults: b.adults, children_ages: kids } } : {}) }, "agent", by ?? "app");
    if (r.ok) { driveLegs(kit); linkAllBookings(kit as Kit, by ?? "app"); syncOwnStays(kit, by ?? "app"); await pushAfterChange(kit, deps.push); }
  };
  const afterSetupSave: Finder["afterSetupSave"] = (wasDone, by) => {
    if (wasDone || !setupStatus(kit).done || setupFind()) return;
    recordAsk(kit, SETUP_FIND, { said: false, code_done: false }, now(), "app");
    later((async () => {
      await routeFromBrief(by);
      const track: Promise<unknown>[] = [];
      const r = await find({}, "app", track);
      // Things to do near each stop, laid over its days as suggestions (owner, live 35895: places and days were empty).
      track.push(later(findThingsToDo(by)));
      await Promise.all(track);
      const f = setupFind();
      // A setup that left nothing to find (every leg and stay booked) has nothing to tell: its line is spent, so a later find
      // (a cancelled booking's) never says it.
      const started = ((r?.body as { rows?: { ok?: boolean }[] } | undefined)?.rows ?? []).some((x) => x.ok !== false);
      if (f) recordAsk(kit, SETUP_FIND, { ...f, code_done: true, ...(started ? {} : { said: true }) }, now(), "app");
      await tellSetupFind();
    })());
  };
  /** After a save that may close the setup or move rows: the setup's find when it closed it, else a find for the moved rows. */
  const afterSave = (wasDone: boolean, before: Map<string, string>, by: string) => { if (wasDone) void refindMoved(before, by); else afterSetupSave(false, by); };
  const finder: Finder = { find: (input, by) => find(input, by), snapshot, refindMoved, afterSetupSave, settled };
  setFinder(kit, finder);

  // The setup's find survives a restart (Task 9 fix I3): its `setup-find` row is in the db. On boot, one not done yet finds again
  // for the rows still waiting on the app's own search (no job of the agent's out, no cards), then tells the group once.
  {
    const f = setupFind();
    if (f && !f.code_done) later((async () => {
      const rows = rowsNow();
      const shown = rowOptions(kit, rows);
      const hasJob = (id: string) => !!kit.db.select({ id: asksTable.id }).from(asksTable).where(eq(asksTable.key, `find:${id}`)).get();
      const again = rows.filter((r) => isRow(r) && !nothingToBook(r) && ["todo", "searching", "no_answer"].includes(r.status) && !hasJob(r.id) && !(shown[r.id] ?? []).some((o) => !o.stale));
      for (const r of again) if (r.status !== "todo") touch(r.id, { status: "todo", deadline_at: null }, "app");
      const track: Promise<unknown>[] = [];
      if (again.length) await findRows(again.map((r) => r.id), undefined, "app", track);
      await Promise.all(track);
      const now_ = setupFind();
      if (now_) recordAsk(kit, SETUP_FIND, { ...now_, code_done: true }, now(), "app");
      await tellSetupFind();
    })());
  }

  hono.post("/api/route/find", async (c) => {
    const body = ((await readJson(c)) ?? {}) as Record<string, unknown>;
    const r = await find({ row_id: body.row_id as string | undefined, ask: body.ask as string | undefined }, who((n) => c.req.header(n)).by);
    return c.json(r.body, r.status as 200);
  });
  hono.post("/api/route/:id/find", async (c) => {
    const body = ((await readJson(c)) ?? {}) as Record<string, unknown>;
    const r = await find({ row_id: c.req.param("id"), ask: body.ask as string | undefined }, who((n) => c.req.header(n)).by);
    return c.json(r.body, r.status as 200);
  });

  // A find-options (or find-stays) job's options for one row (add_candidates with row_id). Options come only from a find: a row
  // with no find out is refused. A find's late answer, for dates the row no longer has, is kept, stale.
  hono.post("/api/route/:id/candidates", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (!body || typeof body.for_dates !== "string" || !Array.isArray(body.items)) return c.json(no("Send {row_id, for_dates, items} as JSON; for_dates exactly as the request gave it.", 400).body, 400);
    const by = who((n) => c.req.header(n)).by;
    // A find is out: the row searching (or past its deadline), a Find more's wait, or a job sent beside the app's own search.
    const asked = (k: string) => !!kit.db.select({ id: asksTable.id }).from(asksTable).where(eq(asksTable.key, k)).get();
    const findOut = row.status === "searching" || row.status === "no_answer" || asked(`more:${row.id}`) || asked(`find:${row.id}`);
    if (!findOut) return c.json(no(`Options for a row come from its find: call find { row_id: "${row.id}" } (with ask, their words), never add_candidates yourself.`).body, 409);
    const good: CandidateInput[] = [];
    for (const raw of body.items as unknown[]) {
      const p = SiteItem.safeParse(raw);
      if (!p.success) continue;
      const x = p.data;
      const kind = x.kind ?? (row.type === "stop" ? "stay" : "flight");
      if ((row.type === "stop") !== (kind === "stay")) continue;
      // A leg the family takes by train (or bus, ferry) never shows a flight a job sent back.
      if (row.type === "leg" && kind === "flight" && jobWays(row)) continue;
      const named = (raw as any)?.offer?.site;
      const { availability, ...rest } = x as typeof x & { availability?: ReturnType<typeof parseAvailability> };
      // A train's availability lives on its trip (sent beside it or inside it).
      const inTrip = rest.trip && (rest.trip as Record<string, unknown>).availability !== undefined ? parseAvailability((rest.trip as Record<string, unknown>).availability) : undefined;
      const avail = availability ?? inTrip ?? undefined;
      const trip = rest.trip ? { ...rest.trip, ...(avail != null ? { availability: avail } : {}) } : rest.trip;
      if (trip && avail == null) delete (trip as Record<string, unknown>).availability;
      const item = { ...rest, ...(trip && { trip }), kind, offer: { ...x.offer, site: typeof named === "string" && named.trim() ? sellerSite(named) : siteOfUrl(x.offer.url) } } as CandidateInput;
      for (const k of Object.keys(item) as (keyof CandidateInput)[]) if (item[k] === undefined) delete item[k];
      good.push(item);
    }
    const r = await answerRow(row.id, { for_dates: body.for_dates, items: good, sent: body.items.length, note: typeof body.note === "string" ? body.note : "" }, by, deps.model);
    if (!r.stale) dropAsk(kit, `find:${row.id}`);
    if (!r.ok) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (r.added && !r.stale) await tellSetupFind();
    return c.json({ ok: true, added: r.added, dropped: body.items.length - r.added, stale: r.stale, status: r.status });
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
    const refusal = await ask_("fix-clash", { row_id: row.id, ...dates });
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
    const wasDone = setupStatus(kit).done, before = snapshot();
    const partsBefore = nameParts(kit, readBrief(kit), tripRoute(kit));
    const res = setRoute(kit, body, w.actor, w.by);
    if (res.ok) {
      driveLegs(kit);
      linkAllBookings(kit as Kit, w.by);
      // A route laid again holds the trip's dates: no dates wait to be asked back any more (review TP-1).
      setPendingDates(kit, null);
      // The setup items this route fills: where (its stops), when (its dates), who (travellers, when sent).
      markSaved(kit, keysOf({ stops: route.stops, start: route.start, travellers: route.travellers }), known.keys, w.by, turnOf((n) => c.req.header(n), c.req.raw));
      syncOwnStays(kit, w.by);
      // A name made from the trip's old place and month follows the route's (live 35895).
      renameForChange(kit, partsBefore, nameParts(kit, readBrief(kit), tripRoute(kit)));
      await pushAfterChange(kit, deps.push);
      afterSave(wasDone, before, w.by);
    }
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/route/change", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the change as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const wasDone = setupStatus(kit).done, before = snapshot();
    const res = changeRoute(kit, body, w.actor, w.by);
    if (res.ok) linkAllBookings(kit as Kit, w.by);
    if (res.ok) { await pushAfterChange(kit, deps.push); afterSave(wasDone, before, w.by); }
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.get("/api/route/changes", (c) => c.json({ changes: changesSince(kit, c.req.query("since") ?? "") }));
}
