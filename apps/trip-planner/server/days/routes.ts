// The days API: one stop's timeline, the person's keep / remove / move (written to change_log, no intent), and the
// agent buttons (ideas, swap, fit-in), which send the intents declared in the manifest.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities } from "../search/schema";
import { bookings } from "../db/schema";
import { readBrief } from "../search/brief";
import { ANSWER_DEADLINE_MIN } from "../route/routes";
import { pendingAsks, recordAsk } from "../asks";
import { activityClashes } from "./clash";
import { logChange } from "../route/ops";
import { who } from "../route/routes";
import { dayLines } from "./lines";
import { placements, type Part, type Placement } from "./place";
import { checkAt, ticketNote, travelMinutes } from "./move";
/** The app's own suggestion (not kept, not booked) gives way to the person's move (coordinator's ruling); the next read respaces it. */
/** The earliest a drop between cards starts (review). */
const EARLIEST = 7 * 60;
const givesWay = (x: { status?: string | null; booked?: string | null; booking_at?: string | null }) => x.status === "suggested" && !x.booked && !(x as { booking_at?: string | null }).booking_at;
import { toMin, fromMin, endMin, clockOf, runsPastMidnight, DAY_MIN } from "./time";
import { firstPlace, fitBestTimes, ideasFor, placeMustDos, placeWaiting, respaceDays, type Geocode } from "./ideas";
import { activityRows, itemsOn, otherDaysOf, stopData, stopOfDay, stopForActivity, type ActivityRow } from "./data";
import { pushAfterChange, type PushDeps } from "../calendar-push";

/** push: the family calendar push, run after a thing to do is booked. */
export interface DaysDeps { /** Fills missing photos before a read (bounded wait); none in tests. */ photos?: () => Promise<void>; now?: () => Date; intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>; geocode?: Geocode; push?: PushDeps }

const PARTS = new Set(["morning", "afternoon", "evening"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any>> => { try { return ((await c.req.json()) as Record<string, any>) ?? {}; } catch { return {}; } };

/** Where a new or moved activity can go: choices over the stop holding `day` (other days of that stop only as offers). */
export function choicesFor(kit: Pick<Kit, "db">, a: ActivityRow, day: string, part: Part | null): Placement[] {
  const own = a.stop_id ? stopData(kit, a.stop_id) : null;
  const s = own?.days.includes(day) ? own : stopOfDay(kit, day);
  const all = activityRows(kit);
  const st = s?.stay?.lat != null && s.stay.lng != null ? { lat: s.stay.lat, lng: s.stay.lng } : null;
  return placements(a, day, part, itemsOn(all, day), st, s ? otherDaysOf(all, s.days, day) : []);
}

type Offer = { seller: string; price: string };
const offersOf = (a: { offers?: unknown }): Offer[] => {
  try { const v = a.offers ? JSON.parse(String(a.offers)) : []; return Array.isArray(v) ? v.filter((o) => o && typeof o.seller === "string" && typeof o.price === "string") : []; } catch { return []; }
};
/** Asked to be booked and not yet answered reads `booking`, and `no_answer` once the answer is late: worked out on read, no timers. */
export const bookingState = (a: { booked?: string | null; booking_at?: string | null }, now: Date): "booking" | "no_answer" | null =>
  a.booked || !a.booking_at ? null : Date.parse(a.booking_at) + ANSWER_DEADLINE_MIN * 60_000 < now.getTime() ? "no_answer" : "booking";

const heading = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function daysRoutes(hono: Hono<any>, kit: Kit, deps: DaysDeps = {}) {
  const now = () => (deps.now ?? (() => new Date()))();
  const find = (id: string) => activityRows(kit).find((a) => a.id === id);
  const no = (say: string, status: 400 | 404 | 409 | 502 | 503) => ({ body: { ok: false as const, say }, status });
  const write = (id: string, patch: Record<string, unknown>, by: string) => {
    kit.db.update(activities).set({ ...patch, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(activities.id, id)).run();
    kit.emitChange("activities", id, "update", by);
  };
  /** platform.agent.intent never throws: a refusal is {ok:false, reason}, and is no more sent than a throw. */
  const ask = async (name: string, payload: Record<string, unknown>) => {
    if (!deps.intent) return no("The agent can't be reached from here.", 503);
    try {
      const r = (await deps.intent(name, payload)) as { ok?: unknown } | null | undefined;
      return r && r.ok === false ? no("The agent didn't answer; try again.", 502) : null;
    } catch { return no("The agent didn't answer; try again.", 502); }
  };

  /** What an ask is about, as it looks now: the activity itself (for a swap) and the ideas its stop holds. An answer changes it. */
  const stopIds = (stopId: string) => activityRows(kit).filter((a) => (a.stop_id ?? (a.day ? stopOfDay(kit, a.day)?.stop.id : undefined)) === stopId).map((a) => a.id).sort();
  const lookOf = (key: string): unknown => {
    const [kind, ...rest] = key.split(":");
    if (kind === "swap") { const a = find(rest[0]) as any; return a ? [[a.name, a.day, a.start, a.end, a.place], stopIds(a.stop_id ?? (a.day ? stopOfDay(kit, a.day)?.stop.id : "") ?? "")] : null; }
    return stopIds(rest[0]);
  };
  hono.get("/api/days/:stopId", async (c) => {
    if (deps.photos) await deps.photos();
    const d = stopData(kit, c.req.param("stopId"));
    if (!d) return c.json(no("There is no such stop on the route.", 404).body, 404);
    // The family's own must-dos get a day first (live 35871), then ideas sent before they were given a stop get one, once.
    try { await placeMustDos(kit, deps.geocode); } catch (e) { console.warn("[days] placing must-dos failed:", (e as Error).message); }
    try { await placeWaiting(kit, deps.geocode); } catch (e) { console.warn("[days] placing waiting ideas failed:", (e as Error).message); }
    // Ideas the app placed at a time that does not suit them (a sunset point in the morning) move to their best time, once.
    try { for (const id of fitBestTimes(kit)) kit.emitChange("activities", id, "update", "app"); } catch (e) { console.warn("[days] fitting best times failed:", (e as Error).message); }
    // Ideas the app put back to back with a way between them are spaced out (or sent back to the list), once.
    try { for (const id of respaceDays(kit)) kit.emitChange("activities", id, "update", "app"); } catch (e) { console.warn("[days] spacing ideas failed:", (e as Error).message); }
    // The arrival's own point (the place, from the geocoder), for the line from the arrival to the stay.
    let arrival: { lat: number; lng: number } | null = null;
    try { arrival = d.stop.place && deps.geocode ? await deps.geocode(d.stop.place) : null; } catch { arrival = null; }
    const all = activityRows(kit);
    const lines: Array<Record<string, any>> = dayLines({ stopId: d.stop.id, rows: d.rows, tripStart: d.tripStart, tripEnd: d.tripEnd, stay: d.stay, activities: all as any, arrival });
    const clashes = activityClashes(kit);
    const t = now();
    const decorate = (l: Record<string, any>) => {
      const a = all.find((x) => x.id === l.id) as any;
      if (l.type !== "activity" || !a) return l;
      const offers = offersOf(a), state = bookingState(a, t), clash = clashes.get(a.id);
      // A booked thing the person moved: its card says the ticket is for the old time, never silently (task 19).
      const moved = a.booked && a.booked_for && a.booked_for !== `${a.day} ${a.start}` ? { ticket_note: ticketNote(a.booked_for) } : {};
      return { ...l, ...moved, ...(!a.booked && offers.length && { offers }), ...(state && { booking: state, ...(a.booking_seller && { booking_seller: a.booking_seller }) }), ...(a.booked && clash && { clash: true, clash_say: clash.say }) };
    };
    const out = lines.map(decorate);
    // A booked thing whose day this city lost: shown at the end of the stop it was cut from, with its old date.
    const dist = (day: string, s: { from: string; to: string }) => Math.abs(Date.parse(day) - Date.parse(day < s.from ? s.from : s.to));
    for (const [id, cl] of clashes) {
      const a = all.find((x) => x.id === id) as any;
      if (!a?.booked || !a.day || !a.start || (a.day >= d.from && a.day <= d.to) || !cl.stopIds.includes(d.stop.id)) continue;
      // One with its own stop shows at the end of that stop; one without, in the nearest of the leg's stops when no stop holds its day.
      const nearest = () => cl.stopIds.map((sid) => ({ sid, s: stopData(kit, sid) })).filter((x) => x.s).sort((x, y) => dist(a.day, x.s!) - dist(a.day, y.s!))[0]?.sid;
      const ownStop = a.stop_id && d.rows.some((r) => r.type === "stop" && r.id === a.stop_id) ? a.stop_id : null;
      const here = ownStop ? ownStop === d.stop.id : !stopOfDay(kit, a.day) && nearest() === d.stop.id;
      if (!here) continue;
      out.push({ type: "day", id: `${d.stop.id}:gone:${a.id}`, title: heading(a.day), caption: `no longer in ${d.stop.place ?? "this stop"}` });
      out.push(decorate({ type: "activity", id: a.id, time: a.start, ...(a.end && { end: a.end }), title: a.name, state: "set", booked: a.booked }));
    }
    const ideas = (await ideasFor(kit, d.stop.id, deps.geocode)).map((i) => {
      const a = all.find((x) => x.id === i.id) as any;
      const offers = a ? offersOf(a) : [];
      return { ...i, ...(offers.length && { offers }) };
    });
    const asked = pendingAsks(kit, now(), lookOf, ["ideas:", "swap:"]);
    return c.json({ asks: asked, stop: { id: d.stop.id, place: d.stop.place, from: d.from, to: d.to, photo: (d.stop as { photo?: string | null }).photo ?? null, stay: d.stay?.lat != null && d.stay.lng != null ? { name: d.stay.name, lat: d.stay.lat, lng: d.stay.lng } : null }, lines: out, ideas });
  });

  // Person writes: change_log only, nothing wakes the agent.
  hono.post("/api/activities/:id/keep", (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => { write(a.id, { status: "kept" }, w.by); logChange(kit, w.actor, { op: "keep", activity: a.id, name: a.name }, w.by); })();
    return c.json({ ok: true });
  });
  hono.post("/api/activities/:id/remove", (c) => {
    const a = activityRows(kit).find((x) => x.id === c.req.param("id")) ?? (kit.db.select().from(activities).where(eq(activities.id, c.req.param("id"))).get() as ActivityRow | undefined);
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => { write(a.id, { status: "rejected" }, w.by); logChange(kit, w.actor, { op: "remove", activity: a.id, name: a.name }, w.by); })();
    return c.json({ ok: true });
  });
  // Move to a day and part. A free fit moves it; a taken slot answers with the choices and moves nothing. With start (and
  // end, replaces) the person has picked one of those choices: it is applied, and an item it replaces goes back unplaced.
  hono.post("/api/activities/:id/move", async (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const body = await readJson(c);
    const part = typeof body.part === "string" && PARTS.has(body.part) ? (body.part as Part) : null;
    if (typeof body.day !== "string" || !DATE.test(body.day)) return c.json(no("Send {day: YYYY-MM-DD, part}.", 400).body, 400);
    const w = who((n) => c.req.header(n));
    const apply = (p: { day?: string; start: string; end: string; replaces?: string }) => kit.sqlite.transaction(() => {
      const day = p.day ?? body.day;
      // The replaced idea goes back to the list keeping a stop (its own, else the one this pick lands in), so the app sees it
      // as the person's and never places it again by itself.
      if (p.replaces) {
        const was = kit.db.select().from(activities).where(eq(activities.id, p.replaces)).get() as { stop_id?: string | null; day?: string | null; start?: string | null } | undefined;
        const keep = was?.stop_id ?? (was?.day ? stopForActivity(kit, was.day, was.start ?? null, null) : null) ?? stopForActivity(kit, day, p.start, a.stop_id ?? null) ?? a.stop_id ?? null;
        write(p.replaces, { day: null, start: null, end: null, stop_id: keep }, w.by);
      }
      write(a.id, { day, start: p.start, end: p.end, stop_id: stopForActivity(kit, day, p.start, a.stop_id ?? null) }, w.by);
      logChange(kit, w.actor, { op: "move", activity: a.id, name: a.name, day: p.day ?? body.day, start: p.start, ...(p.replaces && { replaces: p.replaces }) }, w.by);
    })();
    const choices = choicesFor(kit, a, body.day, part);
    // A pick is applied only when it is one of the choices the server works out now: never what the client says it is.
    if (typeof body.start === "string" || typeof body.end === "string" || body.replaces !== undefined) {
      const pickDay = typeof body.pick_day === "string" ? body.pick_day : body.day;
      const hit = choices.find((p) => p.start === body.start && p.end === body.end && (p.replaces ?? null) === (body.replaces ?? null) && (p.day ?? body.day) === pickDay);
      if (!hit) return c.json({ ok: false, say: "That choice is no longer there. Pick one of these.", choices });
      apply({ ...hit, day: pickDay });
      return c.json({ ok: true });
    }
    const free = choices.find((p) => !p.replaces && (p.day ?? body.day) === body.day);
    if (free) { apply(free); return c.json({ ok: true, start: free.start, end: free.end }); }
    return c.json({ ok: false, say: choices.length ? "That slot is taken. Pick one of these." : "Nothing fits there.", choices });
  });

  // Move a placed thing to another time (task 19: the card's time editor, or a drag): {day, start, end?}. The length stays unless an
  // end is sent, past midnight too. The placing checks decide; what does not fit is refused with the sentence the card shows. A booked thing may move,
  // and its card then says the ticket is for the old time. Logged as the person's edit; the free times and ways recompute on read.
  hono.post("/api/activities/:id/at", async (c) => {
    const a = find(c.req.param("id")) as (ActivityRow & { booked?: string | null; booked_for?: string | null }) | undefined;
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const body = await readJson(c);
    const byCard = typeof body.after === "string" || typeof body.before === "string";
    if (typeof body.day !== "string" || !DATE.test(body.day) || (!byCard && !TIME.test(String(body.start))) || (body.end != null && !TIME.test(String(body.end)))) return c.json(no("Send {day: YYYY-MM-DD, start: HH:MM | after | before: card id, end?: HH:MM}.", 400).body, 400);
    if (!a.day || !a.start) return c.json(no("Add it to a day first.", 409).body, 409);
    const len = Math.max(15, endMin(a) - toMin(a.start));
    // A drop between cards (task 21): after one, it starts when that ends plus the way from it; before one, it ends the way before
    // that starts. Worked out here, where the places' points are, on 5-minute marks.
    if (byCard) {
      const ref = find(String(body.after ?? body.before));
      if (!ref?.start || ref.day !== body.day) return c.json(no("That card is not on that day.", 409).body, 409);
      const refEnd = endMin(ref);
      // Never before 07:00 from a drop, unless the card it follows already starts that early (review): held at 07:00, where the
      // checks then decide.
      const early = body.after && toMin(ref.start) < EARLIEST ? 0 : EARLIEST;
      body.start = body.after
        ? fromMin(Math.max(early, Math.ceil((refEnd + travelMinutes(ref, a)) / 5) * 5))
        : fromMin(Math.max(EARLIEST, Math.floor((toMin(ref.start) - travelMinutes(a, ref) - len) / 5) * 5));
      delete body.end;
    }
    // A thing that takes a whole day keeps no end of its own: the clock time it ends at is the one it starts at.
    const end = body.end ?? (len >= DAY_MIN ? null : clockOf(toMin(body.start) + len));
    const endsAt = body.end == null ? toMin(body.start) + len : runsPastMidnight(a) ? endMin({ start: body.start, end }) : toMin(end);
    const own = a.stop_id ? stopData(kit, a.stop_id) : null;
    const d = own?.days.includes(body.day) ? own : own ?? stopOfDay(kit, body.day);
    if (!d) return c.json(no("That day is not in this stop.", 409).body, 409);
    const list = [...d.rows].sort((x, y) => x.seq - y.seq);
    const i = list.findIndex((r) => r.id === d.stop.id);
    const hhmm = (v?: string | null) => (v && v.length >= 16 ? v.slice(11, 16) : null);
    const legIn = list[i - 1]?.type === "leg" ? list[i - 1] : null, legOut = list[i + 1]?.type === "leg" ? list[i + 1] : null;
    const verdict = checkAt({ a, day: body.day, start: body.start, end: body.end == null || runsPastMidnight(a) ? endsAt : body.end, items: itemsOn(activityRows(kit), body.day).filter((x) => x.id !== a.id && (!x.stop_id || x.stop_id === d.stop.id) && !givesWay(x)),
      days: d.days, firstDay: d.from, lastDay: d.to, arriveAt: hhmm(legIn?.arrive_at), departAt: hhmm(legOut?.depart_at) });
    if (!verdict.ok) return c.json(no(verdict.say, 409).body, 409);
    const w = who((n) => c.req.header(n));
    const was = `${a.day} ${a.start}`, to = `${body.day} ${body.start}`;
    // The time a booked thing was bought for, kept the first time it moves; moving it back there clears it.
    const heldFor = a.booked ? (a.booked_for ?? was) : null;
    kit.sqlite.transaction(() => {
      write(a.id, { day: body.day, start: body.start, end, stop_id: d.stop.id, ...(a.booked && { booked_for: heldFor === to ? null : heldFor }) }, w.by);
      logChange(kit, w.actor, { op: "move_time", activity: a.id, name: a.name, day: body.day, start: body.start, end, from: was }, w.by);
      // The app's own suggestions the move now overlaps give way (review I1): each goes to the next free place in its stop that
      // passes the placing checks, else back to "Ideas not placed yet" keeping its stop. Nothing is left under the moved card.
      const s0 = toMin(body.start), e0 = endsAt;
      const all = activityRows(kit);
      for (const x of itemsOn(all, body.day)) {
        if (x.id === a.id || !givesWay(x) || (x.stop_id && x.stop_id !== d.stop.id)) continue;
        const xs = toMin(x.start!), xe = endMin(x);
        if (!(xs < e0 && xe > s0)) continue;
        const stopId = x.stop_id ?? d.stop.id;
        const at = firstPlace(kit, x, stopId, activityRows(kit).filter((y) => y.id !== x.id));
        write(x.id, at ? { ...at, stop_id: stopId } : { day: null, start: null, end: null, stop_id: stopId }, "app");
      }
    })();
    return c.json({ ok: true, ...(heldFor && heldFor !== to && { warning: ticketNote(heldFor) }) });
  });

  // Book a suggested or kept activity on one of its sellers: the agent books it in its own browser (the route's book).
  hono.post("/api/activities/:id/book", async (c) => {
    const a = find(c.req.param("id")) as any;
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const body = await readJson(c);
    const seller = typeof body.seller === "string" ? body.seller.trim() : "";
    const offer = offersOf(a).find((o) => o.seller.toLowerCase() === seller.toLowerCase());
    if (!seller || !offer) return c.json(no("Pick one of the sellers shown for it.", 400).body, 400);
    if (a.booked) return c.json(no("This is already booked.", 409).body, 409);
    if (bookingState(a, now()) === "booking") return c.json(no("Booking in progress. The agent will ask you in the chat if it needs something.", 409).body, 409);
    const b = readBrief(kit);
    const w = who((n) => c.req.header(n));
    // Stamped first, so the agent's session sees it being booked; a refusal puts it back as it was.
    const stamp = { booking_at: now().toISOString(), booking_seller: offer.seller };
    write(a.id, stamp, w.by);
    const refusal = await ask("book", { activity_id: a.id, what: a.name, day: a.day ?? null, start: a.start ?? null, seller: offer.seller, price: offer.price, travellers: { adults: b?.adults ?? null, children_ages: b?.children_ages ?? [] } });
    if (refusal) {
      const nowRow = kit.db.select().from(activities).where(eq(activities.id, a.id)).get() as any;
      if (nowRow && !nowRow.booked && nowRow.booking_at === stamp.booking_at) write(a.id, { booking_at: a.booking_at ?? null, booking_seller: a.booking_seller ?? null }, w.by);
      return c.json(refusal.body, refusal.status as 502);
    }
    return c.json({ ok: true, status: "booking" });
  });

  // The agent records the booking (activity_booked): booked, and kept.
  hono.post("/api/activities/:id/booked", async (c) => {
    const a = find(c.req.param("id")) as any;
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const body = await readJson(c);
    const bookingId = typeof body.booking_id === "string" ? body.booking_id.trim() : "";
    if (!bookingId) return c.json(no("booking_id is required: add the booking with add_booking first.", 400).body, 400);
    if (!kit.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).get()) return c.json(no("There is no booking with that id: add it with add_booking first, then use the booking_id it returns.", 404).body, 404);
    // A late answer still lands; a booked one with a clash may be booked again.
    if (!a.booking_at && !(a.booked && activityClashes(kit).has(a.id))) return c.json(no("This activity is not being booked.", 409).body, 409);
    const b = readBrief(kit);
    const people = (b?.adults ?? 0) + (b?.children_ages?.length ?? 0);
    const price = offersOf(a).find((o) => o.seller === a.booking_seller)?.price;
    const tag = [people ? `${people} ${people === 1 ? "ticket" : "tickets"}` : "Booked", price].filter(Boolean).join(" · ");
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => { write(a.id, { status: "kept", booked: tag, booking_id: bookingId, booking_at: null }, w.by); logChange(kit, w.actor, { op: "booked", activity: a.id, name: a.name, booking_id: bookingId }, w.by); })();
    await pushAfterChange(kit, deps.push);
    return c.json({ ok: true });
  });

  // A booked activity that no longer fits: the agent works out what to change; nothing booked is changed here.
  hono.post("/api/activities/:id/fix", async (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    if (!activityClashes(kit).has(a.id)) return c.json(no("This has no clash to fix.", 409).body, 409);
    const refusal = await ask("fix-clash", { activity_id: a.id });
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    return c.json({ ok: true });
  });

  // Agent buttons.
  hono.post("/api/days/:stopId/ideas", async (c) => {
    const body = await readJson(c);
    const d = stopData(kit, c.req.param("stopId"));
    if (!d) return c.json(no("There is no such stop on the route.", 404).body, 404);
    if (typeof body.day !== "string" || !d.days.includes(body.day) || !TIME.test(String(body.start)) || !TIME.test(String(body.end))) return c.json(no("Send {day, start, end} for a free slot in this stop.", 400).body, 400);
    const base = stopIds(d.stop.id);
    const r = await ask("ideas", { stop_id: d.stop.id, day: body.day, start: body.start, end: body.end });
    if (!r) recordAsk(kit, `ideas:${d.stop.id}:${body.day}:${body.start}:${body.end}`, base, now());
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
  hono.post("/api/activities/:id/swap", async (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const stopId = a.stop_id ?? (a.day ? stopOfDay(kit, a.day)?.stop.id : undefined);
    const base = lookOf(`swap:${a.id}`);
    const r = await ask("swap", { activity_id: a.id, ...(stopId && { stop_id: stopId }) });
    if (!r) recordAsk(kit, `swap:${a.id}`, base, now());
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
  hono.post("/api/activities/:id/fit-in", async (c) => {
    const a = find(c.req.param("id"));
    const body = await readJson(c);
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    if (typeof body.day !== "string" || !DATE.test(body.day)) return c.json(no("Send {day: YYYY-MM-DD}.", 400).body, 400);
    const r = await ask("fit-in", { activity_id: a.id, day: body.day });
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
}
