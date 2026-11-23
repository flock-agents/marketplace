// One booking per provider + reference, however many times it is shared: a repeat updates the booking and its stops.
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, stops, BOOKING_KINDS, BOOKING_STATUSES, BOOKING_SOURCES } from "./db/schema";
import { dMon, hhmm } from "./format";

const realDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const realTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
// Real calendar dates and clock times, not just the right shape: 2026-13-45T25:99 is refused.
const DATE = { test: realDate };
export const DATE_TIME = { test: (s: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && realDate(s.slice(0, 10)) && realTime(s.slice(11)) };
const TIME = { test: realTime };
const matches = (re: { test: (s: string) => boolean }) => (s: string) => re.test(s);
const text = (what: string) => z.string({ error: `I need ${what}.` }).trim().min(1, `I need ${what}.`);

export const Leg = z.object({
  number: z.string().trim().optional(),
  from: text("where the leg starts"),
  to: text("where the leg ends"),
  depart_at: z.string().refine(matches(DATE_TIME), "I need the departure time as YYYY-MM-DDTHH:MM."),
  arrive_at: z.string().refine(matches(DATE_TIME), "I need the arrival time as YYYY-MM-DDTHH:MM.").optional(),
  seat_status: z.string().trim().optional(),
});
export const Stay = z.object({
  name: text("the name of the stay"),
  address: z.string().trim().optional(),
  check_in: z.string().refine(matches(DATE), "I need the check-in date as YYYY-MM-DD."),
  check_out: z.string().refine(matches(DATE), "I need the check-out date as YYYY-MM-DD."),
  check_in_time: z.string().refine(matches(TIME), "I need the check-in time as HH:MM.").optional(),
});
export const BookingInput = z.object({
  kind: z.enum(BOOKING_KINDS, { error: "I need to know if this is a flight, train, stay or other booking." }),
  provider: text("the airline, railway or hotel name"),
  ref: text("the booking reference (PNR)"),
  status: z.enum(BOOKING_STATUSES).default("booked"),
  travellers: z.array(text("the traveller's name"), { error: "I need the traveller names." }).min(1, "I need the traveller names."),
  source: z.enum(BOOKING_SOURCES, { error: "I need to know if this came from chat, email or a PNR lookup." }),
  legs: z.array(Leg).optional(),
  stay: Stay.optional(),
  note: z.string().optional(),
});
export type BookingInput = z.infer<typeof BookingInput>;
type Leg = z.infer<typeof Leg>;

export type ImportResult = { ok: true; booking_id: string; stops: number; said: string } | { ok: false; say: string };

const refuse = (say: string): ImportResult => ({ ok: false, say });

/** The first thing wrong with the input, in plain words, naming the leg by its number when it has one. */
function firstProblem(input: unknown): string | null {
  const raw = (input ?? {}) as Record<string, unknown>;
  if (Array.isArray(raw.legs)) {
    for (const l of raw.legs as Record<string, unknown>[]) {
      const name = typeof l?.number === "string" && l.number.trim() ? ` for ${l.number.trim()}` : "";
      if (typeof l?.depart_at !== "string" || !DATE_TIME.test(l.depart_at)) return `I need the departure time${name} as YYYY-MM-DDTHH:MM.`;
    }
  }
  const parsed = BookingInput.safeParse(input);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "I could not read that booking.";
  const b = parsed.data;
  if (b.status !== "cancelled") {
    if ((b.kind === "flight" || b.kind === "train") && !b.legs?.length) return `I need the departure time for the ${b.kind} as YYYY-MM-DDTHH:MM, with where it leaves from and goes to.`;
    if (b.kind === "stay" && !b.stay) return "I need the stay's name and its check-in and check-out dates.";
  }
  return null;
}

type NewStop = typeof stops.$inferInsert;

function legStop(b: BookingInput, l: Leg, bookingId: string): NewStop {
  return {
    kind: b.kind === "other" ? "transit" : b.kind, day: l.depart_at.slice(0, 10), time: hhmm(l.depart_at),
    end_day: l.arrive_at ? l.arrive_at.slice(0, 10) : null, end_time: l.arrive_at ? hhmm(l.arrive_at) : null,
    title: `${l.number ? l.number + " " : ""}${l.from} → ${l.to}`, place: l.from, to_place: l.to,
    number: l.number || null, seat_status: l.seat_status || null, coord: "none", booking_id: bookingId, note: b.note ?? null,
  };
}
function stayStop(b: BookingInput, s: NonNullable<BookingInput["stay"]>, bookingId: string): NewStop {
  return { kind: "stay", day: s.check_in, end_day: s.check_out, time: s.check_in_time ?? null, title: s.name, place: s.address || s.name, coord: "none", booking_id: bookingId, note: b.note ?? null };
}
const timeSig = (s: { day: string; time: string | null; end_day: string | null; end_time: string | null }) => [s.day, s.time ?? "", s.end_day ?? "", s.end_time ?? ""].join("|");

/** The words the person is sent: what was added, from the booking as given. */
function body(b: BookingInput): string {
  const ref = b.ref.toUpperCase();
  if (b.kind === "stay" && b.stay) return `${b.stay.name}, ${dMon(b.stay.check_in)}–${dMon(b.stay.check_out)} (ref ${ref})`;
  if (b.legs?.length) {
    const legs = b.legs.map((l) => `${l.number ? l.number + " " : ""}${l.from}→${l.to}, ${dMon(l.depart_at)} ${hhmm(l.depart_at)}`).join("; ");
    return `${legs} (PNR ${ref}) for ${b.travellers.join(", ")}`;
  }
  return `${b.provider} (ref ${ref})`;
}

/** The town of a stay: the text after the last comma of its address, else (for travel) where the first leg ends. */
function townOf(b: BookingInput): string | null {
  if (b.stay?.address?.includes(",")) return b.stay.address.slice(b.stay.address.lastIndexOf(",") + 1).trim() || null;
  return b.legs?.[0]?.to || null;
}

export function importBooking(kit: Kit, input: unknown, by: string): ImportResult {
  const problem = firstProblem(input);
  if (problem) return refuse(problem);
  const b = BookingInput.parse(input);
  const key = `${b.provider.toLowerCase()}:${b.ref.toUpperCase()}`;
  const ref = b.ref.toUpperCase();
  const db = kit.db;
  const known = db.select().from(bookings).where(eq(bookings.key, key)).get();
  if (!known && b.status === "cancelled") return refuse(`I have no booking ${b.provider} ${ref} to cancel.`);

  const written: { table: string; id: string; op: "insert" | "update" | "delete" }[] = [];
  let bookingId = known?.id ?? "";
  let said = "";
  let count = 0;

  kit.sqlite.transaction(() => {
    const stamp = { updated_by: by, updated_at: new Date().toISOString() };
    if (known && b.status === "cancelled") {
      db.update(bookings).set({ status: "cancelled", ...stamp }).where(eq(bookings.id, known.id)).run();
      written.push({ table: "bookings", id: known.id, op: "update" });
      const old = db.select().from(stops).where(eq(stops.booking_id, known.id)).all();
      for (const s of old) { db.update(stops).set({ status: "cancelled", ...stamp }).where(eq(stops.id, s.id)).run(); written.push({ table: "stops", id: s.id, op: "update" }); }
      count = old.length;
      said = `Marked ${b.provider} ${ref} cancelled.`;
      return;
    }
    const fresh: NewStop[] = [
      ...(b.kind === "stay" && b.stay ? [stayStop(b, b.stay, "")] : []),
      ...(b.kind !== "stay" ? (b.legs ?? []).map((l) => legStop(b, l, "")) : []),
    ];
    const fields = { kind: b.kind, provider: b.provider, ref, status: b.status, travellers: JSON.stringify(b.travellers), source: b.source, note: b.note ?? null };
    let status: (typeof stops.$inferInsert)["status"] = "planned";
    if (known) {
      bookingId = known.id;
      const old = db.select().from(stops).where(eq(stops.booking_id, known.id)).all();
      const changed = JSON.stringify(old.map(timeSig).sort()) !== JSON.stringify(fresh.map((s) => timeSig(s as any)).sort());
      if (changed) status = "changed";
      for (const f of fresh) {
        // A place already pinned keeps its pin through the update.
        const prior = old.find((o) => o.place === f.place && o.to_place === (f.to_place ?? null) && o.coord !== "none");
        if (prior) Object.assign(f, { lat: prior.lat, lng: prior.lng, to_lat: prior.to_lat, to_lng: prior.to_lng, coord: prior.coord });
      }
      for (const o of old) { db.delete(stops).where(eq(stops.id, o.id)).run(); written.push({ table: "stops", id: o.id, op: "delete" }); }
      db.update(bookings).set({ ...fields, status: b.status === "booked" && changed ? "changed" : b.status, ...stamp }).where(eq(bookings.id, known.id)).run();
      written.push({ table: "bookings", id: known.id, op: "update" });
    } else {
      const row = db.insert(bookings).values({ ...fields, key, ...stamp }).returning({ id: bookings.id }).get();
      bookingId = row.id;
      written.push({ table: "bookings", id: bookingId, op: "insert" });
    }
    for (const f of fresh) {
      const row = db.insert(stops).values({ ...f, booking_id: bookingId, status, updated_by: by }).returning({ id: stops.id }).get();
      written.push({ table: "stops", id: row.id, op: "insert" });
    }
    count = fresh.length;
    said = `${known ? "Updated" : "Added"} ${body(b)}.`;
    // The trip's town, when the person has not named one: where the first stay is, else where the first leg ends.
    if (!kit.settings.get<string>("destination")) { const town = townOf(b); if (town) kit.settings.learn("destination", town); }
  })();
  for (const w of written) kit.emitChange(w.table, w.id, w.op, by);
  return { ok: true, booking_id: bookingId, stops: count, said };
}
