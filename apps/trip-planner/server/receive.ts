// booking_changed { source, label, person, items } (Task 11; Flock's receive contract): an Email Desk copy's family push reaches
// the trip, worked out in code, with no model call and no agent woken for anything it does not take.
// - Ours: an item whose ref or any match value (PNR, confirmation number, Message-ID anchor) is one of this trip's booking refs.
//   A cancellation takes the booking off its row (the row opens again) and finds again for that row. A change (a later
//   changed_at, or none) moves the booking; the dates follow the travel; the rows whose dates moved find again. A repeat with
//   nothing new does nothing.
// - New: taken only when it fits the route: its date within the trip (± 3 days, as Family Calendar groups a trip) and its text
//   naming the one leg or stay it books, the way add_booking places a booking. It goes in through add_booking's own route.
// - Anything else is ignored, untouched.
// What changed on the trip is news for the agent (news.ts), as facts; nothing changed, no news.
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, ne } from "drizzle-orm";
import { bookings, stops, route_rows, asks } from "./db/schema";
import { routeView } from "./route/ops";
import { tripSpan, stopDates, currentDates } from "./route/nights";
import { nothingToBook } from "./route/held";
import { samePlace } from "./route/place-names";
import { linkBooking } from "./route/link";
import { finderOf } from "./route/find";
import { pushAfterChange, type PushDeps } from "./calendar-push";
import type { News, TellNews } from "./news";
import { dMon } from "./format";
import type { RouteRow } from "./route/types";

export type ReceiveDeps = { push?: PushDeps; tell?: TellNews };

/** An item as the Family Calendar's import_events gets it (the receive contract §3). */
export type ImportItem = {
  ref: string; match?: string[]; kind?: string; title?: string; date?: string; end_date?: string; start_time?: string; end_time?: string;
  who?: string; location?: string; notes?: string; cancelled?: boolean; changed_at?: string;
};

/** Family Calendar groups a trip's travel within this many days of it (its offer window). */
export const TRIP_SLACK_DAYS = 3;
/** Who these writes are: the family's email, through Flock (never the person, for changes_since). */
const BY = "agent:email";
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const minutesOf = (d: string, t: string) => Date.parse(`${d}T${t}:00Z`) / 60_000;
const fromMinutes = (m: number) => { const iso = new Date(m * 60_000).toISOString(); return { day: iso.slice(0, 10), time: iso.slice(11, 16) }; };
const up = (s: unknown) => (typeof s === "string" ? s.trim().toUpperCase() : "");

const WORD: Record<string, string> = { flight: "flight", train: "train", stay: "stay", other: "booking", transit: "journey" };

/** "train on 25 Dec (16526 Bengaluru → Varkala)", "stay at PADDLE CULT (26 Dec–29 Dec)": which booking the news is about. */
function described(b: { kind: string }, s: { kind: string; day: string; end_day: string | null; title: string } | undefined): string {
  if (!s) return WORD[b.kind] ?? "booking";
  if (s.kind === "stay") return `stay at ${s.title} (${dMon(s.day)}–${dMon(s.end_day ?? s.day)})`;
  return `${WORD[b.kind] ?? WORD[s.kind] ?? "journey"} on ${dMon(s.day)} (${s.title})`;
}

/** When a stop is, as news: a stay's nights, a journey's times. */
const datesOf = (s: { kind: string; day: string; time?: string | null; end_day?: string | null; end_time?: string | null }) =>
  s.kind === "stay" ? { check_in: s.day, check_out: s.end_day ?? null }
    : { leaves: [s.day, s.time].filter(Boolean).join(" "), ...(s.end_day && { arrives: [s.end_day, s.end_time].filter(Boolean).join(" ") }) };

/** The last day of these stops: once it has passed, news of them no longer matters (news.ts). */
const lastDayOf = (list: { day: string; end_day?: string | null }[]): { last_day?: string } => {
  const last_day = list.map((s) => s.end_day ?? s.day).sort().at(-1);
  return last_day ? { last_day } : {};
};

/** The text names the place: a run of one to three of its words is the same place (aliases and stations count, accents not). */
function names(text: string, place: string | null | undefined): boolean {
  if (!place) return false;
  const words = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= words.length; i++) if (samePlace(words.slice(i, i + n).join(" "), place)) return true;
  return false;
}

const TRAIN = /\b(train|rail|railway|express|irctc|superfast|sleeper)\b/i;
const FLIGHT = /\b(flight|flights|fly|flying|airline|airways|indigo|air india|akasa|vistara|spicejet|air asia)\b/i;
const STAY = /\b(stay|hotel|resort|homestay|villa|inn|airbnb|check-?in|lodge|guest ?house)\b/i;
const CARRIERS = ["IndiGo", "Air India", "Akasa", "Vistara", "SpiceJet", "Air Asia"];
/** A booking reference from the match values: IRCTC's 10-digit PNR first, else a 6-character code with a letter that is not a
 *  flight or service number ("6E6012"); never a Message-ID. */
const pnrOf = (match: string[]) => {
  const m = match.map(up);
  return m.find((x) => /^\d{10}$/.test(x)) ?? m.find((x) => /^[A-Z0-9]{6}$/.test(x) && /[A-Z]/.test(x) && !/^[A-Z0-9]{2}\d{3,4}$/.test(x));
};
/** The date a ref was sent under: "<anchor>#YYYY-MM-DD", with Email Desk's "~N" for a second item of one mail and date. */
const refDayOf = (ref: string) => /#(\d{4}-\d{2}-\d{2})(?:~\d+)?$/.exec(ref)?.[1];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** A stay name from its item's title: the stay words taken off ("PADDLE CULT stay" → "PADDLE CULT"). */
const stayName = (title: string | undefined) => (title ?? "").replace(new RegExp(STAY.source, "gi"), " ").replace(/\s+/g, " ").trim() || title || "Stay";
/** The asks key that marks a new stay's check-out as the plan's, until an item of the booking gives its own. */
const PROVISIONAL = (bookingId: string) => `checkout:${bookingId}`;

export function receiveRoutes(hono: Hono<any>, kit: Kit, deps: ReceiveDeps = {}) {
  // Writes through the app's own routes are stamped as this call's (never the person's): changes_since reads them so.
  const post = async (path: string, body: unknown) => {
    const r = await hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", "x-flock-agent": "email" }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const liveStops = (bookingId: string) => kit.db.select().from(stops).where(and(eq(stops.booking_id, bookingId), ne(stops.status, "cancelled"))).all() as any[];
  const asked = (key: string) => !!kit.db.select({ id: asks.id }).from(asks).where(eq(asks.key, key)).get();
  const touchRow = (id: string, patch: Record<string, unknown>) => {
    kit.db.update(route_rows).set({ ...patch, updated_at: new Date().toISOString(), updated_by: BY } as any).where(eq(route_rows.id, id)).run();
    kit.emitChange("route_rows", id, "update", BY);
  };

  /** This trip's booking the item is about: its ref, or any match value, is the booking's ref. */
  const ours = (it: ImportItem) => {
    const keys = new Set([up(it.ref), ...(it.match ?? []).map(up)].filter(Boolean));
    return (kit.db.select().from(bookings).all() as any[]).find((b) => keys.has(up(b.ref)));
  };

  /**
   * A booked stay's dates follow its booking (fix I2): the plan's nights move with the check-in and check-out, so the stop's
   * dates are the booking's and no clash is left. A later check-in takes the nights from the stop before (or moves the trip's
   * start, for the first stop) when the leg before it holds no times; a later check-out adds nights; the trip's end follows.
   */
  const followStay = (bookingId: string) => {
    const s = liveStops(bookingId).find((x) => x.kind === "stay");
    if (!s?.end_day) return;
    const rows = routeView(kit) as RouteRow[];
    const i = rows.findIndex((r) => r.type === "stop" && r.booking_id === bookingId);
    if (i < 0) return;
    const { from, to } = tripSpan(rows);
    if (!from || !to) return;
    const span = stopDates(rows, from, to)[rows[i].id];
    if (!span) return;
    const dIn = daysBetween(span.from, s.day), dOut = daysBetween(span.to, s.end_day);
    if (!dIn && !dOut) return;
    const prev = rows[i - 1], before = rows[i - 2];
    let movedIn = 0;
    if (dIn && prev?.type === "leg" && !prev.depart_at && !prev.arrive_at) {
      if (before?.type === "stop" && (before.nights ?? 0) + dIn >= 1) { touchRow(before.id, { nights: (before.nights ?? 0) + dIn }); movedIn = dIn; }
      else if (before?.type === "start" && before.depart_at) { touchRow(before.id, { depart_at: addDays(before.depart_at.slice(0, 10), dIn) }); movedIn = dIn; }
    }
    const nights = (rows[i].nights ?? 0) + dOut - movedIn;
    if (nights >= 1 && nights !== rows[i].nights) touchRow(rows[i].id, { nights });
    // The trip's end follows a stay that now ends after it.
    const after = routeView(kit) as RouteRow[];
    const end = after.find((r) => r.type === "end");
    const span2 = tripSpan(after);
    if (end?.arrive_at && span2.from && span2.to) {
      const last = Object.values(stopDates(after, span2.from, span2.to)).map((x) => x.to).sort().at(-1);
      if (last && last > end.arrive_at.slice(0, 10)) touchRow(end.id, { arrive_at: last });
    }
  };

  /** A cancellation of one of ours: off its rows (open again), find again for them. Null when it was cancelled already. */
  const cancel = async (b: any): Promise<News | null> => {
    if (b.status === "cancelled") return null;
    const live = liveStops(b.id).sort((x, y) => String(x.day).localeCompare(String(y.day))), first = live[0];
    const rows = routeView(kit) as RouteRow[];
    const held = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.booking_id === b.id);
    let travellers: string[] = [];
    try { travellers = JSON.parse(b.travellers ?? "[]"); } catch { /* none */ }
    const r = await post("/api/bookings/import", { kind: b.kind, provider: b.provider, ref: b.ref, status: "cancelled", travellers: travellers.length ? travellers : ["The family"], source: b.source ?? "email" });
    if (r.status !== 200) return null;
    const finder = finderOf(kit);
    let started: { r: RouteRow; i: number } | null = null;
    for (const h of held) {
      const res = await finder?.find({ row_id: h.r.id }, BY);
      if (res && res.status === 200 && res.body.ok) started ??= h;
    }
    const cancelled: News = { kind: "booking", what: "cancelled", booking: described(b, first), ...lastDayOf(live) };
    // Others are being found only when a find started for its row (fix I4).
    if (!started) return cancelled;
    const finding = started.r.type === "stop" ? `places to stay in ${started.r.place}` : `ways to get to ${rows[started.i + 1]?.place ?? "there"}`;
    return { ...cancelled, being_found_for_the_trip: finding };
  };

  /**
   * A change to one of ours (fix C1, I3). The item is placed on the booking's own days: its ref's date or its date is a stop's
   * start (a stay's check-in, a journey's departure) or end (check-out, arrival). An item on the start moves the start; one on
   * the end under that end's own ref moves the end. Another item of the same booking on its other day (a hotel mail's check-out
   * item, a night train's arrival item) only fills what the booking lacks, never moves it. A round trip's return under a new ref
   * is the one leg no other item of the push is about. On no day of the booking: `applied` false (ignored, logged).
   */
  const change = async (b: any, it: ImportItem, others: ImportItem[], seenAt: string | null, found: any[]): Promise<{ applied: boolean; news: News | null }> => {
    // A cancelled booking takes no change (fix round 2, N3).
    if (b.status === "cancelled") return { applied: false, news: null };
    if (!it.date || !DATE.test(it.date)) return { applied: false, news: null };
    // Placed against the booking's stops as the push first found them (N1): an earlier item of the push that moved it never
    // makes a later item's old date land on the new day. What is written is worked out against the stop as it is now.
    const all = found;
    const refDay = refDayOf(it.ref), date = it.date;
    const time = it.start_time && TIME.test(it.start_time) ? it.start_time : null;
    // An end counts for an arrival item only when the item's time is the arrival's (or none): a departure that moved to the
    // old arrival day is not an arrival.
    const endOn = (d: string | undefined) => d ? all.find((x) => x.end_day === d && (x.kind === "stay" || !time || !x.end_time || x.end_time === time)) : undefined;
    const startOn = (d: string | undefined) => d ? all.find((x) => x.day === d) : undefined;
    let s: any, role: "start" | "end" | "fill-end" | "inside" | null = null;
    if ((s = startOn(refDay))) role = "start";
    else if ((s = endOn(refDay))) role = date === refDay ? "fill-end" : "end";
    else if ((s = startOn(date))) role = "start";
    else if ((s = endOn(date))) role = "fill-end";
    else if ((s = all.find((x) => x.kind === "stay" && asked(PROVISIONAL(b.id)) && date > x.day))) role = "fill-end";
    else if ((s = all.find((x) => x.kind !== "stay" && !x.end_day && time && (date === addDays(x.day, 1))))) role = "fill-end";
    else if ((s = all.find((x) => x.kind === "stay" && x.end_day && date > x.day && date < x.end_day))) role = "inside";
    else {
      // A round trip's return moved under a new ref: the one leg of the booking no other item of this push is about.
      const legs = all.filter((x) => x.kind !== "stay");
      const covered = new Set(others.filter((o) => o !== it && ours(o)?.id === b.id).flatMap((o) => [refDayOf(o.ref), o.date]).filter(Boolean));
      const free = legs.filter((x) => !covered.has(x.day));
      if (legs.length >= 2 && free.length === 1 && legs.some((x) => covered.has(x.day)) && time) { s = free[0]; role = "start"; }
    }
    if (!s || !role) { console.warn(`[receive] ${b.provider} ${b.ref}: item ${it.ref} on ${date} is on no day of the booking; ignored`); return { applied: false, news: null }; }
    if (role === "inside") return { applied: true, news: null };
    const placed = s;
    s = liveStops(b.id).find((x) => x.id === placed.id);
    if (!s) return { applied: false, news: null };
    const at = new Date().toISOString();
    const changedAt = it.changed_at && !Number.isNaN(Date.parse(it.changed_at)) ? new Date(it.changed_at).toISOString() : b.changed_at ?? null;
    const patch: Record<string, unknown> = {};
    if (role === "fill-end") {
      // Fills what the booking lacks: a provisional check-out, an arrival never given. Never moves it.
      if (s.kind === "stay") {
        if (asked(PROVISIONAL(b.id))) { if (date > s.day && date !== s.end_day) patch.end_day = date; kit.db.delete(asks).where(eq(asks.key, PROVISIONAL(b.id))).run(); }
      } else if (!s.end_day || !s.end_time) {
        if (!s.end_day) patch.end_day = date;
        if (!s.end_time && time) patch.end_time = time;
      }
    } else {
      // A move: a later changed_at wins for one booking; an older one is not applied.
      // Against the booking as this push found it: two items of one push (a round trip's legs) are one change.
      if (it.changed_at && seenAt && Date.parse(it.changed_at) <= Date.parse(seenAt)) return { applied: true, news: null };
      if (s.kind === "stay") {
        if (role === "start" && date !== s.day) {
          const nights = s.end_day ? daysBetween(s.day, s.end_day) : 1;
          patch.day = date; patch.end_day = addDays(date, nights);
        }
        if (role === "end" && date !== s.end_day && date > s.day) patch.end_day = date;
      } else if (role === "start") {
        const t = time ?? s.time;
        if (!t) return { applied: true, news: null };
        if (date !== s.day) patch.day = date;
        if (t !== s.time) patch.time = t;
        if (s.time && s.end_time && (patch.day || patch.time)) {
          // Only the departure given: the arrival moves with it.
          const to = fromMinutes(minutesOf(s.end_day ?? s.day, s.end_time) + minutesOf(date, t) - minutesOf(s.day, s.time));
          patch.end_day = to.day; patch.end_time = to.time;
        }
      } else {
        if (date !== s.end_day) patch.end_day = date;
        if (time && time !== s.end_time) patch.end_time = time;
      }
    }
    if (!Object.keys(patch).length) {
      if (role !== "fill-end" && changedAt !== b.changed_at) kit.db.update(bookings).set({ changed_at: changedAt, updated_at: at, updated_by: BY } as any).where(eq(bookings.id, b.id)).run();
      return { applied: true, news: null };
    }
    const finder = finderOf(kit);
    const before = finder?.snapshot();
    const now = { ...s, ...patch } as any;
    const moved = role !== "fill-end";
    kit.db.update(stops).set({ ...patch, ...(moved && { status: "changed" }), updated_at: at, updated_by: BY } as any).where(eq(stops.id, s.id)).run();
    if (moved) kit.db.update(bookings).set({ status: "changed", changed_at: changedAt, updated_at: at, updated_by: BY } as any).where(eq(bookings.id, b.id)).run();
    kit.emitChange("stops", s.id, "update", BY);
    kit.emitChange("bookings", b.id, "update", BY);
    // Dates follow the travel: the leg that holds this journey takes its new times (as a chosen option's would); a stay's plan
    // nights follow its booking. Then the booking is linked again.
    if (s.kind !== "stay") {
      const held = (kit.db.select().from(route_rows).where(eq(route_rows.booking_id, b.id)).all() as any[]).filter((r) => r.type === "leg");
      const row = held.find((r) => String(r.depart_at ?? "").slice(0, 10) === s.day) ?? (held.length === 1 ? held[0] : undefined);
      if (row && now.time && now.end_day && now.end_time) touchRow(row.id, { depart_at: `${now.day}T${now.time}`, arrive_at: `${now.end_day}T${now.end_time}` });
    } else followStay(b.id);
    linkBooking(kit, b.id, BY);
    await pushAfterChange(kit, deps.push);
    if (finder && before) await finder.refindMoved(before, BY);
    if (!moved) return { applied: true, news: null };
    const row = (kit.db.select().from(route_rows).where(eq(route_rows.booking_id, b.id)).all() as any[])[0];
    return { applied: true, news: { kind: "booking", what: "moved", booking: described(b, s), was: datesOf(s), now: datesOf(now), ...lastDayOf([now]), ...(row?.status === "clash" && { no_longer_fits_the_route: true }) } };
  };

  /** A new item that fits the route: the one leg or stay it books, by its dates and the places its text names; else null.
   *  Decided before anything is written (fix M1). */
  const fit = (it: ImportItem): { booking: Record<string, unknown>; provisional: boolean } | null => {
    if (it.kind !== "event" || it.cancelled || !it.date || !DATE.test(it.date)) return null;
    const rows = routeView(kit) as RouteRow[];
    const { from, to } = tripSpan(rows);
    if (!from || !to) return null;
    if (it.date < addDays(from.slice(0, 10), -TRIP_SLACK_DAYS) || it.date > addDays(to.slice(0, 10), TRIP_SLACK_DAYS)) return null;
    const text = [it.title, it.location, it.notes].filter(Boolean).join(" ");
    const spans = stopDates(rows, from, to);
    const ref = pnrOf(it.match ?? []) ?? it.ref;
    const who = (it.who ?? "").split(/,|\band\b/).map((x) => x.trim()).filter(Boolean);
    const travellers = who.length ? who : ["The family"];
    const changed = it.changed_at ? { changed_at: it.changed_at } : {};
    const isStay = STAY.test(text), isTrain = TRAIN.test(text), isFlight = FLIGHT.test(text);
    if (isStay && !isTrain && !isFlight) {
      // A new stay from its check-in day's item (fix I1): the stop whose place it names and whose nights hold its date. Its
      // check-out is the plan's until an item of the booking gives its own.
      const found = rows.filter((r) => r.type === "stop" && !nothingToBook(r) && spans[r.id] && names(text, r.place) && it.date! >= spans[r.id].from && it.date! < spans[r.id].to);
      if (found.length !== 1) return null;
      const stop = found[0];
      const name = stayName(it.title);
      return { provisional: true, booking: { kind: "stay", provider: name, ref, travellers, source: "email", stay: { name, address: `${it.location && !samePlace(it.location, stop.place) ? `${it.location}, ` : ""}${stop.place}`, check_in: it.date, check_out: spans[stop.id].to }, ...changed } };
    }
    if (isTrain === isFlight) return null; // neither, or both: not certain
    if (!it.start_time || !TIME.test(it.start_time)) return null;
    // A journey is the leg on its travel day whose origin AND destination it names (fix I5): never a guess at either end.
    const found = rows.map((r, i) => ({ r, i })).filter(({ r, i }) => r.type === "leg" && !nothingToBook(r) && currentDates(rows, r) === it.date
      && names(text, rows[i - 1]?.place) && names(text, rows[i + 1]?.place));
    if (found.length !== 1) return null;
    const { i } = found[0];
    const arrive = it.end_time && TIME.test(it.end_time) ? `${it.end_date && DATE.test(it.end_date) ? it.end_date : it.date}T${it.end_time}` : undefined;
    const carrier = isFlight ? CARRIERS.find((c) => new RegExp(`\\b${c}\\b`, "i").test(text)) : undefined;
    return { provisional: false, booking: { kind: isTrain ? "train" : "flight", provider: isTrain ? "IRCTC" : carrier ?? (it.title || "Flight"), ref, travellers, source: "email",
      legs: [{ from: rows[i - 1].place, to: rows[i + 1].place, depart_at: `${it.date}T${it.start_time}`, ...(arrive && { arrive_at: arrive }) }], ...changed } };
  };

  hono.post("/api/booking-changed", async (c) => {
    let body: any = null;
    try { body = await c.req.json(); } catch { /* refused below */ }
    const items: ImportItem[] = Array.isArray(body?.items) ? body.items.filter((x: unknown) => x && typeof x === "object" && typeof (x as any).ref === "string") : [];
    const taken: string[] = [], ignored: string[] = [], news: News[] = [];
    const seenAt = new Map<string, string | null>();
    const foundStops = new Map<string, any[]>();
    for (const it of items) {
      try {
        const b = ours(it);
        if (b) {
          if (it.cancelled) { taken.push(it.ref); const n = await cancel(b); if (n) news.push(n); continue; }
          if (!seenAt.has(b.id)) { seenAt.set(b.id, b.changed_at ?? null); foundStops.set(b.id, liveStops(b.id)); }
          const r = await change(b, it, items, seenAt.get(b.id) ?? null, foundStops.get(b.id)!);
          (r.applied ? taken : ignored).push(it.ref);
          if (r.news) news.push(r.news);
          continue;
        }
        const f = fit(it);
        if (!f) { ignored.push(it.ref); continue; }
        const r = await post("/api/bookings/import", f.booking);
        if (r.status !== 200 || !r.json?.ok) { ignored.push(it.ref); continue; }
        // It books no row: not on the trip, so ignored (N2); the booking stays on Bookings.
        if (!r.json.linked?.length) { console.error(`[receive] ${it.ref} fitted a row but did not book it; it stays on Bookings`); ignored.push(it.ref); continue; }
        // A journey's departure lands on its leg as a booked leg's times do (sims s7c): its arrival when known (linkBooking
        // gives both), else the departure alone, so the stop before ends that day; an arrival-day item fills the rest.
        const legs = f.booking.legs as { depart_at: string; arrive_at?: string }[] | undefined;
        if (legs?.length === 1 && !legs[0].arrive_at) {
          const row = kit.db.select().from(route_rows).where(eq(route_rows.booking_id, r.json.booking_id)).get() as any;
          // Times the leg held belong to no live booking (a cancelled train's, kept beside a booked stay; a chosen option's):
          // the new booking's departure replaces them, and its arrival waits for the arrival-day item (fix round 4).
          if (row?.type === "leg" && row.depart_at !== legs[0].depart_at) touchRow(row.id, { depart_at: legs[0].depart_at, arrive_at: null });
        }
        if (f.provisional) {
          kit.db.insert(asks).values({ key: PROVISIONAL(r.json.booking_id), asked_at: new Date().toISOString(), base: "[]", updated_by: BY } as any).run();
          followStay(r.json.booking_id);
          linkBooking(kit, r.json.booking_id, BY);
        }
        taken.push(it.ref);
        const added = liveStops(r.json.booking_id), s = added[0];
        news.push({ kind: "booking", what: "added", booking: described(f.booking as { kind: string }, s), now: datesOf(s), ...lastDayOf(added) });
      } catch (e) {
        console.error("[receive] an item failed:", e);
        ignored.push(it.ref);
      }
    }
    if (news.length) await deps.tell?.(...news);
    return c.json({ taken, ignored });
  });
}
