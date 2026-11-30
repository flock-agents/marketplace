// One booking per provider + reference, however many times it is shared: a repeat updates the booking and its stops.
import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, status_checks, stops, BOOKING_KINDS, BOOKING_STATUSES, BOOKING_SOURCES } from "./db/schema";
import { dMon, hhmm } from "./format";
import { cityOf } from "./route/place-names";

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
  /** The arrival day when its time is not known (live 35871: a date-only arrival, never an invented 00:00). */
  arrive_on: z.string().refine(matches(DATE), "I need the arrival day as YYYY-MM-DD.").optional(),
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
  /** The source's own time for this booking (the mail's sent time, the calendar event's changed time), with its zone. */
  changed_at: z.string().refine((v) => /(Z|[+-]\d{2}:?\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)),
    "I need changed_at as a date and time with its zone, like 2026-11-20T09:30:00+05:30.").optional(),
});
export type BookingInput = z.infer<typeof BookingInput>;
type Leg = z.infer<typeof Leg>;

/** The exact shape add_booking takes, by kind: shown with any refusal for a missing or unreadable field (live run 4: eight
 *  refusals named no field and showed no shape). */
export const BOOKING_SHAPES: Record<string, string> = {
  flight: '{kind: "flight", provider: "IndiGo", ref: "CY7L7M", travellers: ["Shiva"], source: "email", legs: [{number?, from, to, depart_at: "YYYY-MM-DDTHH:MM", arrive_at?: "YYYY-MM-DDTHH:MM" | arrive_on?: "YYYY-MM-DD"}], changed_at?}',
  train: '{kind: "train", provider: "IRCTC", ref: "4560634299", travellers: ["Shiva"], source: "email", legs: [{number?, from, to, depart_at: "YYYY-MM-DDTHH:MM", arrive_at?: "YYYY-MM-DDTHH:MM" | arrive_on?: "YYYY-MM-DD"}], changed_at?}',
  stay: '{kind: "stay", provider: "PADDLE CULT", ref: "44907768926723363433", travellers: ["Shiva"], source: "email", stay: {name, address?, check_in: "YYYY-MM-DD", check_out: "YYYY-MM-DD", check_in_time?: "HH:MM"}, changed_at?}',
};
const shapeFor = (kind: unknown) => BOOKING_SHAPES[String(kind)] ?? Object.values(BOOKING_SHAPES).join(" or ");
type Problem = { say: string; fix?: string };
/** A refusal, and for the agent (never the person's page) the field it is about and the shape to send. */
const withShape = (say: string, input: unknown, field?: string): Problem =>
  ({ say, fix: `${field ? `(field: ${field}) ` : ""}Send it as ${shapeFor((input as Record<string, unknown> | null)?.kind)}.` });

/** `linked`: the route rows the booking books (the import route links them). */
export type ImportResult = { ok: true; booking_id: string; stops: number; said: string; linked: string[] } | { ok: false; say: string; fix?: string };

const refuse = (say: string): ImportResult => ({ ok: false, say });

const minutesOf = (dt: string) => Date.parse(`${dt}:00Z`) / 60000;
const FLIGHT_SLACK_MIN = 24 * 60;

/** The first thing wrong with the input, in plain words, naming the leg by its number when it has one. */
function firstProblem(input: unknown): Problem | null {
  const raw = (input ?? {}) as Record<string, unknown>;
  if (Array.isArray(raw.legs)) {
    for (const l of raw.legs as Record<string, unknown>[]) {
      const name = typeof l?.number === "string" && l.number.trim() ? ` for ${l.number.trim()}` : "";
      if (typeof l?.depart_at !== "string" || !DATE_TIME.test(l.depart_at)) return withShape(`I need the departure time${name} as YYYY-MM-DDTHH:MM.`, raw, "legs[].depart_at");
    }
  }
  const parsed = BookingInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return withShape(issue?.message ?? "I could not read that booking.", input, issue?.path.length ? issue.path.join(".") : undefined);
  }
  const b = parsed.data;
  if (b.status !== "cancelled") {
    if ((b.kind === "flight" || b.kind === "train") && !b.legs?.length) return withShape(`I need the departure time for the ${b.kind} as YYYY-MM-DDTHH:MM, with where it leaves from and goes to.`, input, "legs");
    if (b.kind === "stay" && !b.stay) return withShape("I need the stay's name and its check-in and check-out dates.", input, "stay");
  }
  if (b.stay && b.stay.check_out <= b.stay.check_in) return { say: "The check-out date must be after the check-in date." };
  for (const l of b.legs ?? []) {
    if (!l.arrive_at) continue;
    // Times are local at each end, so a flight across time zones can land at an earlier clock time than it left (Tokyo to
    // Los Angeles): a flight is refused only when it lands more than a day before it left; a train or cab never earlier.
    const early = minutesOf(l.depart_at) - minutesOf(l.arrive_at);
    if (early > (b.kind === "flight" ? FLIGHT_SLACK_MIN : 0)) return { say: `The arrival for ${l.number || `${l.from}→${l.to}`} is before its departure: I need the right arrival time.` };
  }
  return null;
}

type NewStop = typeof stops.$inferInsert;

function legStop(b: BookingInput, l: Leg, bookingId: string): NewStop {
  return {
    kind: b.kind === "other" ? "transit" : b.kind, day: l.depart_at.slice(0, 10), time: hhmm(l.depart_at),
    end_day: l.arrive_at ? l.arrive_at.slice(0, 10) : l.arrive_on ?? null, end_time: l.arrive_at ? hhmm(l.arrive_at) : null,
    title: `${l.number ? l.number + " " : ""}${l.from} → ${l.to}`, place: l.from, to_place: l.to,
    number: l.number || null, seat_status: l.seat_status || null, coord: "none", booking_id: bookingId, note: b.note ?? null,
  };
}
function stayStop(b: BookingInput, s: NonNullable<BookingInput["stay"]>, bookingId: string): NewStop {
  return { kind: "stay", day: s.check_in, end_day: s.check_out, time: s.check_in_time ?? null, title: s.name, place: s.address || s.name, coord: "none", booking_id: bookingId, note: b.note ?? null };
}
const timeSig = (s: { day: string; time?: string | null; end_day?: string | null; end_time?: string | null }) => [s.day, s.time ?? "", s.end_day ?? "", s.end_time ?? ""].join("|");
type OldStop = typeof stops.$inferSelect;
/** The title the import gives a leg, from a stop's own fields: an old stop whose title still reads so was not renamed by the person. */
const legTitle = (number: string | null | undefined, from: string | null | undefined, to: string | null | undefined) => `${number ? number + " " : ""}${from} → ${to}`;

/** Pairs each fresh stop with the old stop it updates: a stay with the old stay; a leg with the old leg of the same number, from
 *  and to, else of the same number (a new route for the same flight or train), else (unnumbered legs) the next unnumbered old
 *  leg in order. Old stops left over are gone from the booking; fresh ones left over are new. */
function pair(old: OldStop[], fresh: NewStop[]): { matched: [NewStop, OldStop][]; added: NewStop[]; dropped: OldStop[] } {
  const left = [...old].sort((a, b) => timeSig(a).localeCompare(timeSig(b)) || String(a.created_at).localeCompare(String(b.created_at)));
  const take = (test: (o: OldStop) => boolean) => { const i = left.findIndex(test); return i < 0 ? undefined : left.splice(i, 1)[0]; };
  const found = new Map<NewStop, OldStop>();
  const passes: ((f: NewStop) => (o: OldStop) => boolean)[] = [
    (f) => (o) => f.kind === "stay" ? o.kind === "stay" : o.kind !== "stay" && (o.number ?? null) === (f.number ?? null) && o.place === f.place && o.to_place === (f.to_place ?? null),
    (f) => (o) => f.kind !== "stay" && !!f.number && o.kind !== "stay" && o.number === f.number,
    (f) => (o) => f.kind !== "stay" && !f.number && o.kind !== "stay" && !o.number,
  ];
  for (const pass of passes) for (const f of fresh) if (!found.has(f)) { const o = take(pass(f)); if (o) found.set(f, o); }
  return { matched: [...found], added: fresh.filter((f) => !found.has(f)), dropped: left };
}

/** The update of an old stop from its fresh form: times, seat, status and places. The person's note and pins stay; a place
 *  whose text changed loses its point (the geocoder asks again); the title changes only when the import's own title would. */
function updateOf(o: OldStop, f: NewStop): Partial<NewStop> {
  const patch: Partial<NewStop> = { day: f.day, time: f.time ?? null, end_day: f.end_day ?? null, end_time: f.end_time ?? null,
    status: timeSig(o) !== timeSig(f) ? "changed" : "planned", seat_status: f.seat_status ?? null, number: f.number ?? null, kind: f.kind,
    place: f.place ?? null, to_place: f.to_place ?? null };
  const fromMoved = (o.place ?? null) !== (f.place ?? null), toMoved = (o.to_place ?? null) !== (f.to_place ?? null);
  // A new start loses the whole pin (coord none: both ends asked again). A new destination alone loses only that end: the
  // start pin, which the person may have dragged, keeps its point and its coord, and the geocoder asks for the destination.
  if (fromMoved) Object.assign(patch, { lat: null, lng: null, coord: "none" });
  if (toMoved) Object.assign(patch, { to_lat: null, to_lng: null });
  // A leg's title is derived from its number and route; a stay's from its name, read here as unchanged while its place is.
  const derivedBefore = f.kind === "stay" ? (fromMoved ? null : f.title) : legTitle(o.number, o.place, o.to_place);
  if (derivedBefore !== f.title) patch.title = f.title;
  return patch;
}
const differs = (o: OldStop, patch: Partial<NewStop>) => Object.entries(patch).some(([k, v]) => (o as Record<string, unknown>)[k] !== v);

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

/** The town of a stay: the text after the last comma of its address, else (for travel) where the first leg ends (its city when
 *  that is a code the place table knows: "BUD" is Budapest). */
function townOf(b: BookingInput): string | null {
  if (b.stay?.address?.includes(",")) return b.stay.address.slice(b.stay.address.lastIndexOf(",") + 1).trim() || null;
  return b.legs?.[0]?.to || null;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const DAY_START = /^\d{4}-\d{2}-\d{2}/;
/** Booking sites a train may be bought on: named, they are the provider; else a train is IRCTC's. */
const BOOKING_SITES = /\b(irctc|makemytrip|cleartrip|ixigo|confirmtkt|goibibo|paytm|easemytrip|redbus|trainline|omio)\b/i;
const SITE_NAMES: Record<string, string> = { irctc: "IRCTC", makemytrip: "MakeMyTrip", cleartrip: "Cleartrip", ixigo: "ixigo", confirmtkt: "ConfirmTkt",
  goibibo: "Goibibo", paytm: "Paytm", easemytrip: "EaseMyTrip", redbus: "redBus", trainline: "Trainline", omio: "Omio" };
/** Travellers sent as counts, in words: {adults: 2, children_ages: [6]} → "2 adults, 1 child (6)". */
function countsWord(t: Record<string, unknown>): string {
  const a = typeof t.adults === "number" ? t.adults : 0;
  const kids = Array.isArray(t.children_ages) ? t.children_ages.filter((x) => typeof x === "number") as number[] : [];
  const parts = [a ? `${a} adult${a === 1 ? "" : "s"}` : "", kids.length ? `${kids.length} ${kids.length === 1 ? "child" : "children"} (${kids.join(", ")})` : ""].filter(Boolean);
  return parts.join(", ") || "The family";
}

/** A carrier and its service number from how a booking names it: "IndiGo 6E 6404" → IndiGo, 6E 6404; "Flight to Hyderabad,
 *  IndiGo 6E 6404" → the same; "Train to Bengaluru" → none (a journey, not a carrier). */
export function carrierOf(s: string): { provider: string | null; number: string | null } {
  let t = s.trim().replace(/^(flight|train|bus|ferry)\s+(to|from)\s+[^,]*,?\s*/i, "").trim();
  if (!t) return { provider: null, number: null };
  const m = /^(.*?)[\s,]+((?:[A-Z0-9]{2}|[A-Z]{3})\s?-?\d{1,5}[A-Z]?|\d{4,5})$/i.exec(t);
  const provider = (m ? m[1] : t).replace(/[,\s]+$/, "").trim();
  return { provider: provider || null, number: m ? m[2].trim() : null };
}

/** "Stay at PADDLE CULT Varkala", "Hotel: X" → the stay's own name. */
const stayNameOf = (s: string) => s.replace(/^\s*(stay at|stay|hotel|resort|homestay)\s*[:\-–]?\s+/i, "").replace(/^\s*(hotel|stay)\s*:\s*/i, "").trim();

/**
 * A booking as Butler naturally sends it (live 35871: the PADDLE CULT stay refused three times): a stay given flat, the way
 * the Family Calendar event reads it (title "Stay at PADDLE CULT Varkala", date, end_date, start_time, location), or with
 * name, hotel, property, check_in(_at)/check_out(_at), start/end, or a "leg" of two dates, becomes `stay`; a stay with no
 * provider is its own. A journey's date-only arrival is its day with no time. Anything else is passed on as it is.
 */
export function normalizeBooking(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const b = { ...(input as Record<string, any>) };
  if (b.kind === "stay" && !(b.stay && typeof b.stay === "object")) {
    const nameRaw = [b.name, b.title, b.hotel, b.property, b.provider].find(nonEmpty);
    const leg0 = Array.isArray(b.legs) && b.legs[0] && typeof b.legs[0] === "object" ? b.legs[0] : null;
    const dayOf = (xs: unknown[]) => xs.find((x): x is string => typeof x === "string" && DAY_START.test(x));
    const inRaw = dayOf([b.check_in, b.check_in_at, b.start, b.start_date, b.date, leg0?.from, leg0?.depart_at]);
    const outRaw = dayOf([b.check_out, b.check_out_at, b.end, b.end_date, leg0?.to, leg0?.arrive_at]);
    if (nameRaw && inRaw && outRaw) {
      const name = stayNameOf(nameRaw);
      const time = /T(\d{2}:\d{2})/.exec(inRaw)?.[1] ?? (typeof b.start_time === "string" && /^\d{2}:\d{2}$/.test(b.start_time) ? b.start_time : undefined);
      const where = [b.address, b.place, b.location].find(nonEmpty);
      b.stay = { name, ...(where && stayNameOf(where).toLowerCase() !== name.toLowerCase() && { address: where.trim() }), check_in: inRaw.slice(0, 10), check_out: outRaw.slice(0, 10), ...(time && { check_in_time: time }) };
      if (leg0 && DAY_START.test(String(leg0.from ?? "")) && !leg0.depart_at) delete b.legs;
    }
    if (!nonEmpty(b.provider) && nameRaw) b.provider = stayNameOf(nameRaw);
  }
  if (b.kind === "flight" || b.kind === "train" || b.kind === "other") {
    // Live run 4: the leg sent flat (from, to, depart_at at the top) is the booking's one leg.
    if (!Array.isArray(b.legs) && nonEmpty(b.from) && nonEmpty(b.to) && nonEmpty(b.depart_at)) {
      b.legs = [{ ...(nonEmpty(b.number) && { number: b.number.trim() }), from: b.from, to: b.to, depart_at: b.depart_at,
        ...(nonEmpty(b.arrive_at) && { arrive_at: b.arrive_at }), ...(nonEmpty(b.arrive_on) && { arrive_on: b.arrive_on }), ...(nonEmpty(b.seat_status) && { seat_status: b.seat_status }) }];
    }
    // The provider as Butler names it: operator, airline, carrier, or a name or title ("IndiGo 6E 6404", "Flight to Hyderabad,
    // IndiGo 6E 6404": IndiGo, number 6E 6404). A train is the railway's (IRCTC, the mail import's key, so the same PNR is one
    // booking) unless a booking site is named; its own name and number go on the leg ("Kerala Express 12625"). An "other"
    // booking's title names the trip, never its provider (final review F5).
    if (!nonEmpty(b.provider)) {
      const said = [b.operator, b.airline, b.carrier, b.name, ...(b.kind === "other" ? [] : [b.title])].find(nonEmpty);
      const oneLeg = Array.isArray(b.legs) && b.legs.length === 1 && b.legs[0] && !nonEmpty(b.legs[0].number);
      if (b.kind === "train") {
        const site = said ? BOOKING_SITES.exec(said)?.[0] : undefined;
        b.provider = site ? SITE_NAMES[site.toLowerCase()] ?? site : "IRCTC";
        const named = said ? said.trim().replace(/^(train)\s+(to|from)\s+[^,]*,?\s*/i, "").replace(BOOKING_SITES, "").trim() : "";
        if (named && oneLeg) b.legs[0] = { ...b.legs[0], number: named };
      } else {
        const parsed = said ? carrierOf(said) : null;
        if (parsed?.provider) b.provider = parsed.provider;
        if (parsed?.number && oneLeg) b.legs[0] = { ...b.legs[0], number: parsed.number };
      }
    }
  }
  // Travellers given as counts ({adults, children_ages}) name no one: the counts are kept, "2 adults, 1 child (6)" (F5).
  if (b.travellers && typeof b.travellers === "object" && !Array.isArray(b.travellers)) b.travellers = [countsWord(b.travellers)];
  if (Array.isArray(b.legs)) {
    b.legs = b.legs.map((l: any) => (l && typeof l === "object" && typeof l.arrive_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(l.arrive_at.trim())
      ? (({ arrive_at, ...rest }) => ({ ...rest, arrive_on: arrive_at.trim() }))(l) : l));
  }
  return b;
}

export function importBooking(kit: Kit, rawInput: unknown, by: string): ImportResult {
  const input = normalizeBooking(rawInput);
  const problem = firstProblem(input);
  if (problem) return { ok: false, say: problem.say, ...(problem.fix && { fix: problem.fix }) };
  const b = BookingInput.parse(input);
  const key = `${b.provider.toLowerCase()}:${b.ref.toUpperCase()}`;
  const ref = b.ref.toUpperCase();
  const db = kit.db;
  const known = db.select().from(bookings).where(eq(bookings.key, key)).get();
  if (!known && b.status === "cancelled") return refuse(`I have no booking ${b.provider} ${ref} to cancel.`);
  // A cancellation is final: sharing the old ticket again (or a "changed" email for it) never reopens the booking or its stops.
  if (known?.status === "cancelled" && b.status !== "cancelled") {
    const count = kit.db.select().from(stops).where(eq(stops.booking_id, known.id)).all().length;
    return { ok: true, booking_id: known.id, stops: count, said: `${known.provider} ${ref} was cancelled; nothing changed.`, linked: [] };
  }

  const written: { table: string; id: string; op: "insert" | "update" | "delete" }[] = [];
  let bookingId = known?.id ?? "";
  let said = "";
  let count = 0;

  kit.sqlite.transaction(() => {
    const stamp = { updated_by: by, updated_at: new Date().toISOString() };
    // A booking recorded from a mail or a calendar event keeps that source's time, so its calendar push is never newer than the
    // source; one made in the app has none, and its own update time stands.
    const changed_at = b.changed_at ? new Date(b.changed_at).toISOString() : null;
    if (known && b.status === "cancelled") {
      db.update(bookings).set({ status: "cancelled", changed_at, ...stamp }).where(eq(bookings.id, known.id)).run();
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
    const fields = { kind: b.kind, provider: b.provider, ref, status: b.status, travellers: JSON.stringify(b.travellers), source: b.source, note: b.note ?? null, changed_at };
    // A new booking's stops are planned; stops added to a known booking by a later email are a change to it.
    let addedStatus: (typeof stops.$inferInsert)["status"] = "planned";
    let toAdd = fresh;
    if (known) {
      // Updated in place, so each stop keeps its id: the person's note, pins and status checks stay with it.
      bookingId = known.id;
      const all = db.select().from(stops).where(eq(stops.booking_id, known.id)).all();
      // A cancelled leg is final too: it is paired (so its fresh copy is not added again) but never updated or removed.
      const { matched: pairs, added, dropped: gone } = pair(all, fresh);
      const matched = pairs.filter(([, o]) => o.status !== "cancelled");
      const dropped = gone.filter((o) => o.status !== "cancelled");
      let changed = added.length > 0 || dropped.length > 0;
      for (const [f, o] of matched) {
        const patch = updateOf(o, f);
        if (patch.status === "changed") changed = true;
        if (!differs(o, patch)) continue;
        db.update(stops).set({ ...patch, ...stamp }).where(eq(stops.id, o.id)).run();
        written.push({ table: "stops", id: o.id, op: "update" });
      }
      if (dropped.length) {
        const ids = dropped.map((o) => o.id);
        db.delete(status_checks).where(inArray(status_checks.stop_id, ids)).run();
        db.delete(stops).where(inArray(stops.id, ids)).run();
        for (const id of ids) written.push({ table: "stops", id, op: "delete" });
      }
      addedStatus = "changed";
      toAdd = added;
      db.update(bookings).set({ ...fields, status: b.status === "booked" && changed ? "changed" : b.status, ...stamp }).where(eq(bookings.id, known.id)).run();
      written.push({ table: "bookings", id: known.id, op: "update" });
    } else {
      const row = db.insert(bookings).values({ ...fields, key, ...stamp }).returning({ id: bookings.id }).get();
      bookingId = row.id;
      written.push({ table: "bookings", id: bookingId, op: "insert" });
    }
    for (const f of toAdd) {
      const row = db.insert(stops).values({ ...f, booking_id: bookingId, status: addedStatus, updated_by: by }).returning({ id: stops.id }).get();
      written.push({ table: "stops", id: row.id, op: "insert" });
    }
    count = fresh.length;
    said = `${known ? "Updated" : "Added"} ${body(b)}.`;
    // The trip's town, when the person has not named one: where the first stay is, else where the first leg ends.
    if (!kit.settings.get<string>("destination")) { const town = townOf(b); if (town) kit.settings.learn("destination", cityOf(town)); }
  })();
  for (const w of written) kit.emitChange(w.table, w.id, w.op, by);
  return { ok: true, booking_id: bookingId, stops: count, said, linked: [] };
}
