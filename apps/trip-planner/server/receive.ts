// booking_changed { source, label, person, items } (Task 11; Flock's receive contract): an Email Desk copy's family push reaches
// the trip, worked out in code, with no model call and no agent woken for anything it does not take.
// - Ours: an item whose ref or any match value (PNR, confirmation number, Message-ID anchor) is one of this trip's booking refs.
//   A cancellation takes the booking off its row (the row opens again) and finds again for that row. A change (a later
//   changed_at, or none) moves the booking; the dates follow the travel; the rows whose dates moved find again. A repeat with
//   nothing new does nothing.
// - New: taken only when it fits the route: its date within the trip (± 3 days, as Family Calendar groups a trip) and its text
//   naming the one leg or stay it books, the way add_booking places a booking. It goes in through add_booking's own route.
// - Anything else is ignored, untouched.
// At most one plain line to the group per push (tell-person), only for what changed on the trip.
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, ne } from "drizzle-orm";
import { bookings, stops, route_rows } from "./db/schema";
import { routeView } from "./route/ops";
import { tripSpan, stopDates, currentDates } from "./route/nights";
import { nothingToBook } from "./route/held";
import { samePlace } from "./route/place-names";
import { linkBooking } from "./route/link";
import { finderOf } from "./route/find";
import { pushAfterChange, type PushDeps } from "./calendar-push";
import { TELL_PERSON_INTENT } from "./search/shortlist";
import { dMon } from "./format";
import type { RouteRow } from "./route/types";

export type ReceiveDeps = { intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>; push?: PushDeps };

/** An item as the Family Calendar's import_events gets it (the receive contract §3). */
export type ImportItem = {
  ref: string; match?: string[]; kind?: string; title?: string; date?: string; end_date?: string; start_time?: string; end_time?: string;
  who?: string; location?: string; notes?: string; cancelled?: boolean; changed_at?: string;
};

/** Family Calendar groups a trip's travel within this many days of it (its offer window). */
export const TRIP_SLACK_DAYS = 3;
const BY = "app";
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const minutesOf = (d: string, t: string) => Date.parse(`${d}T${t}:00Z`) / 60_000;
const fromMinutes = (m: number) => { const iso = new Date(m * 60_000).toISOString(); return { day: iso.slice(0, 10), time: iso.slice(11, 16) }; };
const up = (s: unknown) => (typeof s === "string" ? s.trim().toUpperCase() : "");

const WORD: Record<string, string> = { flight: "flight", train: "train", stay: "stay", other: "booking", transit: "journey" };

/** "The train on 25 Dec (16526 Bengaluru → Varkala)", "The stay at PADDLE CULT (26 Dec–29 Dec)": a booking as the family reads it. */
function described(b: { kind: string }, s: { kind: string; day: string; end_day: string | null; title: string } | undefined): string {
  if (!s) return `The ${WORD[b.kind] ?? "booking"}`;
  if (s.kind === "stay") return `The stay at ${s.title} (${dMon(s.day)}–${dMon(s.end_day ?? s.day)})`;
  return `The ${WORD[b.kind] ?? WORD[s.kind] ?? "journey"} on ${dMon(s.day)} (${s.title})`;
}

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
/** A booking reference from the match values: a PNR (6 letters/digits, or IRCTC's 10 digits); never a Message-ID. */
const pnrOf = (match: string[]) => match.map(up).find((m) => /^[A-Z0-9]{6}$/.test(m) && /\d/.test(m) || /^[A-Z]{6}$/.test(m) || /^\d{10}$/.test(m));

export function receiveRoutes(hono: Hono<any>, kit: Kit, deps: ReceiveDeps = {}) {
  const post = async (path: string, body: unknown) => {
    const r = await hono.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const liveStops = (bookingId: string) => kit.db.select().from(stops).where(and(eq(stops.booking_id, bookingId), ne(stops.status, "cancelled"))).all() as any[];

  /** This trip's booking the item is about: its ref, or any match value, is the booking's ref. */
  const ours = (it: ImportItem) => {
    const keys = new Set([up(it.ref), ...(it.match ?? []).map(up)].filter(Boolean));
    return (kit.db.select().from(bookings).all() as any[]).find((b) => keys.has(up(b.ref)));
  };

  /** A cancellation of one of ours: off its rows (open again), find again for them. Null when it was cancelled already. */
  const cancel = async (b: any): Promise<string | null> => {
    if (b.status === "cancelled") return null;
    const first = liveStops(b.id).sort((x, y) => String(x.day).localeCompare(String(y.day)))[0];
    const held = (kit.db.select({ id: route_rows.id }).from(route_rows).where(eq(route_rows.booking_id, b.id)).all() as { id: string }[]).map((r) => r.id);
    let travellers: string[] = [];
    try { travellers = JSON.parse(b.travellers ?? "[]"); } catch { /* none */ }
    const r = await post("/api/bookings/import", { kind: b.kind, provider: b.provider, ref: b.ref, status: "cancelled", travellers: travellers.length ? travellers : ["The family"], source: b.source ?? "email" });
    if (r.status !== 200) return null;
    const finder = finderOf(kit);
    for (const id of held) await finder?.find({ row_id: id }, BY);
    return `${described(b, first)} is cancelled. Other ways to go are being found and will be on the trip.`;
  };

  /** A change to one of ours: the stop it is about moves to the item's date and times. A line only when a date or time moved. */
  const change = async (b: any, it: ImportItem): Promise<string | null> => {
    if (b.status === "cancelled" || !it.date || !DATE.test(it.date)) return null;
    // A later changed_at wins for one booking; an older one is not applied.
    if (it.changed_at && b.changed_at && Date.parse(it.changed_at) <= Date.parse(b.changed_at)) return null;
    const all = liveStops(b.id);
    const refDay = /#(\d{4}-\d{2}-\d{2})$/.exec(it.ref)?.[1];
    const s = all.find((x) => x.day === refDay) ?? all.find((x) => x.day === it.date) ?? (all.length === 1 ? all[0] : undefined);
    if (!s) return null;
    const patch: Record<string, unknown> = {};
    if (s.kind === "stay") {
      const nights = s.end_day ? Math.round((Date.parse(s.end_day) - Date.parse(s.day)) / 86_400_000) : 1;
      const end = it.end_date && DATE.test(it.end_date) ? it.end_date : addDays(it.date, nights);
      if (it.date !== s.day) patch.day = it.date;
      if (end !== s.end_day) patch.end_day = end;
    } else {
      const time = it.start_time && TIME.test(it.start_time) ? it.start_time : s.time;
      if (!time) return null;
      let endDay: string | null = s.end_day, endTime: string | null = s.end_time;
      if ((it.end_date && DATE.test(it.end_date)) || (it.end_time && TIME.test(it.end_time))) {
        endDay = it.end_date && DATE.test(it.end_date) ? it.end_date : it.date;
        endTime = it.end_time && TIME.test(it.end_time) ? it.end_time : s.end_time;
      } else if (s.time && s.end_time) {
        // Only the departure given: the arrival moves with it.
        const to = fromMinutes(minutesOf(s.end_day ?? s.day, s.end_time) + minutesOf(it.date, time) - minutesOf(s.day, s.time));
        endDay = to.day; endTime = to.time;
      }
      if (it.date !== s.day) patch.day = it.date;
      if (time !== s.time) patch.time = time;
      if (endDay !== s.end_day) patch.end_day = endDay;
      if (endTime !== s.end_time) patch.end_time = endTime;
    }
    const at = new Date().toISOString();
    const changedAt = it.changed_at && !Number.isNaN(Date.parse(it.changed_at)) ? new Date(it.changed_at).toISOString() : b.changed_at ?? null;
    if (!Object.keys(patch).length) {
      if (changedAt !== b.changed_at) kit.db.update(bookings).set({ changed_at: changedAt, updated_at: at, updated_by: BY } as any).where(eq(bookings.id, b.id)).run();
      return null;
    }
    const finder = finderOf(kit);
    const before = finder?.snapshot();
    const now = { ...s, ...patch } as any;
    kit.db.update(stops).set({ ...patch, status: "changed", updated_at: at, updated_by: BY } as any).where(eq(stops.id, s.id)).run();
    kit.db.update(bookings).set({ status: "changed", changed_at: changedAt, updated_at: at, updated_by: BY } as any).where(eq(bookings.id, b.id)).run();
    kit.emitChange("stops", s.id, "update", BY);
    kit.emitChange("bookings", b.id, "update", BY);
    // Dates follow the travel: the leg that holds this journey takes its new times (as a chosen option's would), then the
    // booking is linked again, so the stops beside it move with it.
    if (s.kind !== "stay") {
      const held = (kit.db.select().from(route_rows).where(eq(route_rows.booking_id, b.id)).all() as any[]).filter((r) => r.type === "leg");
      const row = held.find((r) => String(r.depart_at ?? "").slice(0, 10) === s.day) ?? (held.length === 1 ? held[0] : undefined);
      if (row && now.time && now.end_day && now.end_time) {
        kit.db.update(route_rows).set({ depart_at: `${now.day}T${now.time}`, arrive_at: `${now.end_day}T${now.end_time}`, held_dates: `${now.day}|${now.day}`, updated_at: at, updated_by: BY } as any).where(eq(route_rows.id, row.id)).run();
        kit.emitChange("route_rows", row.id, "update", BY);
      }
    }
    linkBooking(kit, b.id, BY);
    await pushAfterChange(kit, deps.push);
    if (finder && before) await finder.refindMoved(before, BY);
    return s.kind === "stay" ? `${described(b, s)} is now ${dMon(now.day)}–${dMon(now.end_day)}.` : `${described(b, s)} now leaves ${dMon(now.day)} at ${now.time}.`;
  };

  /** A new item that fits the route: the one leg or stay it books, by its dates and the places its text names; else null. */
  const fit = (it: ImportItem): Record<string, unknown> | null => {
    if (it.kind !== "event" || it.cancelled || !it.date || !DATE.test(it.date)) return null;
    const rows = routeView(kit) as RouteRow[];
    const { from, to } = tripSpan(rows);
    if (!from || !to) return null;
    if (it.date < addDays(from.slice(0, 10), -TRIP_SLACK_DAYS) || it.date > addDays(to.slice(0, 10), TRIP_SLACK_DAYS)) return null;
    const text = [it.title, it.location, it.notes].filter(Boolean).join(" ");
    const spans = stopDates(rows, from, to);
    const match = it.match ?? [];
    const ref = pnrOf(match) ?? it.ref;
    const who = (it.who ?? "").split(/,|\band\b/).map((x) => x.trim()).filter(Boolean);
    const travellers = who.length ? who : ["The family"];
    const isStay = STAY.test(text), isTrain = TRAIN.test(text), isFlight = FLIGHT.test(text);
    const legs = rows.map((r, i) => ({ r, i })).filter(({ r, i }) => r.type === "leg" && !nothingToBook(r) && currentDates(rows, r) === it.date
      && names(text, rows[i + 1]?.place));
    const stays = rows.filter((r) => r.type === "stop" && !nothingToBook(r) && spans[r.id] && names(text, r.place) && it.date! >= spans[r.id].from && it.date! < spans[r.id].to);
    if (isStay && !isTrain && !isFlight) {
      if (stays.length !== 1 || !it.end_date || !DATE.test(it.end_date) || it.end_date <= it.date) return null;
      const stop = stays[0];
      return { kind: "stay", provider: it.title || "Stay", ref, travellers, source: "email", stay: { name: it.title || "Stay", address: `${it.location ?? it.title ?? ""}, ${stop.place}`, check_in: it.date, check_out: it.end_date }, ...(it.changed_at && { changed_at: it.changed_at }) };
    }
    if (isTrain === isFlight) return null; // neither, or both: not certain
    // A leg names where it goes; when two legs that day both fit, where it leaves from must be named too.
    let found = legs;
    if (found.length > 1) found = found.filter(({ i }) => names(text, rows[i - 1]?.place));
    if (found.length !== 1 || !it.start_time || !TIME.test(it.start_time)) return null;
    const { i } = found[0];
    const arrive = it.end_time && TIME.test(it.end_time) ? `${it.end_date && DATE.test(it.end_date) ? it.end_date : it.date}T${it.end_time}` : undefined;
    const carrier = isFlight ? CARRIERS.find((c) => new RegExp(`\\b${c}\\b`, "i").test(text)) : undefined;
    return { kind: isTrain ? "train" : "flight", provider: isTrain ? "IRCTC" : carrier ?? (it.title || "Flight"), ref, travellers, source: "email",
      legs: [{ from: rows[i - 1].place, to: rows[i + 1].place, depart_at: `${it.date}T${it.start_time}`, ...(arrive && { arrive_at: arrive }) }], ...(it.changed_at && { changed_at: it.changed_at }) };
  };

  hono.post("/api/booking-changed", async (c) => {
    let body: any = null;
    try { body = await c.req.json(); } catch { /* refused below */ }
    const items: ImportItem[] = Array.isArray(body?.items) ? body.items.filter((x: unknown) => x && typeof x === "object" && typeof (x as any).ref === "string") : [];
    const taken: string[] = [], ignored: string[] = [], lines: string[] = [];
    for (const it of items) {
      try {
        const b = ours(it);
        if (b) {
          taken.push(it.ref);
          const line = it.cancelled ? await cancel(b) : await change(b, it);
          if (line) lines.push(line);
          continue;
        }
        const booking = fit(it);
        if (!booking) { ignored.push(it.ref); continue; }
        const r = await post("/api/bookings/import", booking);
        if (r.status !== 200 || !r.json?.ok) { ignored.push(it.ref); continue; }
        if (!r.json.linked?.length) {
          // It did not book the row it was meant for: never kept on a guess.
          await hono.request(`/api/bookings/${encodeURIComponent(r.json.booking_id)}`, { method: "DELETE" });
          ignored.push(it.ref);
          continue;
        }
        taken.push(it.ref);
        const s = liveStops(r.json.booking_id)[0];
        lines.push(`${described(booking as { kind: string }, s)} is on the trip now.`);
      } catch (e) {
        console.error("[receive] an item failed:", e);
        ignored.push(it.ref);
      }
    }
    // One plain line per push, only when something on the trip changed.
    if (lines.length && deps.intent) {
      try {
        const r = (await deps.intent(TELL_PERSON_INTENT, { text: lines.join(" ") })) as any;
        if (r && r.ok === false) console.error("[receive] telling the group failed:", r.reason ?? r);
      } catch (e) { console.error("[receive] telling the group failed:", e); }
    }
    return c.json({ taken, ignored });
  });
}
