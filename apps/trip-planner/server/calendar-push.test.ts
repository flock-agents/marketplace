import { afterAll, describe, it, expect } from "bun:test";
import { cpSync, existsSync, mkdtempSync, rmSync } from "fs";
import { dirname, join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { daysRoutes } from "./days/routes";
import { agentOps } from "./agentOps";
import { activities, candidates } from "./search/schema";
import { calendar_pushes } from "./db/schema";
import { pushTrip, itemsForTrip, bookingRef, activityRef, type FamilyPush, type PushDeps } from "./calendar-push";
import type { RouteRow } from "./route/types";

const APP = "trip1";
const AGENT = { "x-flock-agent": "trip-agent" };
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A Family Calendar behind Flock's gate: records each call; answers every item added, or fails the whole call. */
const fakeFamily = () => {
  const calls: { source: string; label: string; items: any[] }[] = [];
  let fail: string | null = null;
  const family: FamilyPush = {
    importEvents: async (p) => {
      calls.push(JSON.parse(JSON.stringify(p)));
      if (fail) return { ok: false, reason: fail, status: 404 };
      return { ok: true, data: { answer: { results: p.items.map((i) => ({ ref: i.ref, result: "added" })) }, marked: 0 } };
    },
  };
  return { calls, family, failWith: (why: string | null) => { fail = why; } };
};

// Delhi → Budapest (30 May – 2 Jun) → Prague (2 – 5 Jun) → Vienna (5 – 7 Jun) → Delhi.
const EUROPE = {
  start: { place: "Delhi", date: "2026-05-30" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Vienna", nights: 2 }],
  end: { place: "Delhi", date: "2026-06-07" },
};

const boot = async (opts: { family?: boolean } = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: APP, dataDir: mkdtempSync(join(tmpdir(), "trip-push-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const fam = fakeFamily();
  const push: PushDeps = { appId: APP, family: opts.family === false ? undefined : fam.family };
  const intent = async () => ({ ok: true });
  mountRoutes(hono, kit, null, push);
  routeRoutes(hono, kit, { intent, push });
  daysRoutes(hono, kit, { intent, push });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json", ...AGENT }, body: body === undefined ? undefined : JSON.stringify(body) });
  await send("POST", "/api/_data/_samples/clear");
  expect(((await ops.set_route(EUROPE as any, ctx)) as any).ok).toBe(true);
  const rows = () => (kit.db.select().from(schema.route_rows).all() as RouteRow[]).sort((a, b) => a.seq - b.seq);
  const legs = () => rows().filter((r) => r.type === "leg");
  const stop = (place: string) => rows().find((r) => r.type === "stop" && r.place === place)!;
  const share = async (b: Record<string, unknown>) => (await (await send("POST", "/api/bookings/import", { status: "booked", travellers: ["Asha"], source: "chat", ...b })).json()) as any;
  const outbox = () => kit.db.select().from(calendar_pushes).all() as any[];
  return { kit, fam, push, rows, legs, stop, share, send, outbox };
};

const lh763 = (depart = "2026-05-30T09:00", arrive = "2026-05-30T15:00", status = "booked") => ({
  kind: "flight", provider: "Lufthansa", ref: "abc123", status, legs: [{ from: "DEL", to: "BUD", depart_at: depart, arrive_at: arrive, number: "LH 763" }],
});
const josef = { kind: "stay", provider: "Booking.com", ref: "BK-77 21", stay: { name: "Hotel Josef", address: "Rybná 20, 110 00 Praha 1, Prague", check_in: "2026-06-02", check_out: "2026-06-05", check_in_time: "14:00" } };
const pause = () => new Promise((r) => setTimeout(r, 5));

describe("the trip app pushes booked rows to Family Calendar", () => {
  it("a booked flight row becomes \"Flight to Budapest, LH 763\" with match [\"ABC123\",\"LH763\"] and ref trip:<app>:booking:<booking>:0", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    expect(r.ok).toBe(true);
    expect(t.fam.calls.length).toBe(1);
    const call = t.fam.calls[0];
    expect(call.source).toBe(`trip:${APP}`);
    // Task 24: the label is the trip's name ("Budapest & 2 more in May" until the countries are known), never a list of places.
    expect(call.label).not.toContain(",");
    expect(call.items.length).toBe(1);
    const item = call.items[0];
    expect(t.legs()[0].booking_id).toBe(r.booking_id);
    expect(item).toMatchObject({ ref: `trip:${APP}:booking:${r.booking_id}:0`, match: ["ABC123", "LH763"], kind: "event", title: "Flight to Budapest, LH 763",
      date: "2026-05-30", start_time: "09:00", end_time: "15:00", location: "DEL" });
    expect(item.end_date).toBeUndefined();
    expect(item.cancelled).toBeUndefined();
    expect(item.notes).toBe(`Part of ${call.label}`);
    expect(item.changed_at).toMatch(ZONED);
    expect(t.outbox()[0].sent_hash).toBeString();
    expect(t.outbox()[0].last_error).toBeNull();
  });

  it("a night flight ends on another day: end_date and end_time from its arrival", async () => {
    const t = await boot();
    await t.share(lh763("2026-05-30T23:30", "2026-05-31T06:10"));
    expect(t.fam.calls[0].items[0]).toMatchObject({ date: "2026-05-30", start_time: "23:30", end_date: "2026-05-31", end_time: "06:10" });
  });

  it("a train is \"Train to <city>, <number>\"", async () => {
    const t = await boot();
    const r = await t.share({ kind: "train", provider: "RegioJet", ref: "rj 99", legs: [{ from: "Budapest", to: "Prague", depart_at: "2026-06-02T07:40", arrive_at: "2026-06-02T14:20", number: "RJ 1041" }] });
    const item = t.fam.calls[0].items[0];
    expect(t.legs()[1].booking_id).toBe(r.booking_id);
    expect(item).toMatchObject({ ref: bookingRef(APP, r.booking_id, 0), title: "Train to Prague, RJ 1041", match: ["RJ99", "RJ1041"], location: "Budapest" });
  });

  it("a train's digits-only number still matches; a flight's digits-only number is only in the title", async () => {
    const t = await boot();
    await t.share({ kind: "train", provider: "IRCTC", ref: "4512 889 001", legs: [{ from: "Budapest", to: "Prague", depart_at: "2026-06-02T07:40", arrive_at: "2026-06-02T14:20", number: "16526" }] });
    expect(t.fam.calls[0].items[0]).toMatchObject({ title: "Train to Prague, 16526", match: ["4512889001", "16526"] });
    await t.share({ kind: "flight", provider: "Wizz Air", ref: "W6X9", legs: [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00", number: "763" }] });
    expect(t.fam.calls[1].items.find((i: any) => i.title.startsWith("Flight"))).toMatchObject({ title: "Flight to Budapest, Wizz Air 763", match: ["W6X9"] });
  });

  it("a stay has end_date = check-out", async () => {
    const t = await boot();
    const r = await t.share(josef);
    const item = t.fam.calls[0].items[0];
    expect(t.stop("Prague").booking_id).toBe(r.booking_id);
    expect(item).toMatchObject({ ref: bookingRef(APP, r.booking_id, "stay"), title: "Stay at Hotel Josef", date: "2026-06-02", end_date: "2026-06-05",
      start_time: "14:00", location: "Rybná 20, 110 00 Praha 1, Prague", match: ["BK-7721"], kind: "event" });
  });

  it("a booked activity pushes with ref trip:<app>:activity:<id>", async () => {
    const t = await boot();
    const prague = t.stop("Prague");
    const a = t.kit.db.insert(activities).values({ name: "Castle tour", status: "kept", day: "2026-06-03", start: "10:00", end: "12:00", place: "Prague Castle", source: "agent", stop_id: prague.id,
      offers: JSON.stringify([{ seller: "GetYourGuide", price: "€36" }]), booking_at: new Date().toISOString(), booking_seller: "GetYourGuide", updated_by: "agent:a" } as any).returning().get() as any;
    const b = await t.share({ kind: "other", provider: "GetYourGuide", ref: "gyg 5512" });
    // Kept on its day, it is already on the calendar unbooked (0.11.0), under the same ref.
    expect(t.fam.calls.length).toBe(1);
    expect(t.fam.calls[0].items).toEqual([expect.objectContaining({ ref: activityRef(APP, a.id), title: "Castle tour", match: [] })]);
    const res = await t.send("POST", `/api/activities/${a.id}/booked`, { booking_id: b.booking_id });
    expect(res.status).toBe(200);
    expect(t.fam.calls.length).toBe(2);
    expect(t.fam.calls[1].items).toEqual([expect.objectContaining({ ref: activityRef(APP, a.id), title: "Castle tour", date: "2026-06-03", start_time: "10:00", end_time: "12:00",
      location: "Prague Castle", match: ["GYG5512"], kind: "event" })]);
  });

  it("nothing booked → no call", async () => {
    const t = await boot();
    await t.send("POST", "/api/route/change", { op: "set_nights", stop: "Prague", nights: 2 });
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
    expect(itemsForTrip(t.kit, APP)).toEqual([]);
    expect(t.fam.calls.length).toBe(0);
  });

  it("a second push with nothing changed sends nothing", async () => {
    const t = await boot();
    await t.share(lh763());
    expect(t.fam.calls.length).toBe(1);
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
    await pause();
    await t.share(lh763()); // the same ticket shared again
    expect(t.fam.calls.length).toBe(1);
  });

  it("a booking recorded from a mail or a calendar event carries that source's own time as changed_at, never the app's", async () => {
    const t = await boot();
    const r = await t.share({ ...lh763(), source: "email", changed_at: "2026-04-02T08:15:00+05:30" });
    expect(r.ok).toBe(true);
    expect(t.fam.calls[0].items[0].changed_at).toBe("2026-04-02T02:45:00.000Z");
  });
  it("a booking the agent makes through the app keeps the app's time", async () => {
    const t = await boot();
    const before = Date.now();
    await t.share(lh763());
    expect(Date.parse(t.fam.calls[0].items[0].changed_at)).toBeGreaterThanOrEqual(before - 1000);
  });
  it("the same booking edited later in the app without a source time reads as newer", async () => {
    const t = await boot();
    await t.share({ ...lh763(), source: "email", changed_at: "2026-04-02T08:15:00+05:30" });
    await t.share(lh763("2026-05-30T11:00", "2026-05-30T17:00"));
    expect(Date.parse(t.fam.calls[1].items[0].changed_at)).toBeGreaterThan(Date.parse("2026-04-02T02:45:00Z"));
  });
  it("refuses a changed_at with no zone", async () => {
    const t = await boot();
    const r = await t.share({ ...lh763(), source: "email", changed_at: "2026-04-02T08:15" });
    expect(r.ok).toBe(false);
    expect(t.fam.calls.length).toBe(0);
  });

  it("a moved booking sends the item again with a later changed_at", async () => {
    const t = await boot();
    await t.share(lh763());
    await pause();
    await t.share(lh763("2026-05-30T11:00", "2026-05-30T17:00"));
    expect(t.fam.calls.length).toBe(2);
    const [a, b] = [t.fam.calls[0].items[0], t.fam.calls[1].items[0]];
    expect(b.ref).toBe(a.ref);
    expect(b).toMatchObject({ start_time: "11:00", end_time: "17:00" });
    expect(Date.parse(b.changed_at)).toBeGreaterThan(Date.parse(a.changed_at));
  });

  it("a cancelled booking sends cancelled: true", async () => {
    const t = await boot();
    await t.share(lh763());
    const ref = t.fam.calls[0].items[0].ref;
    await pause();
    const r = await t.share(lh763(undefined, undefined, "cancelled"));
    expect(r.ok).toBe(true);
    expect(t.fam.calls.length).toBe(2);
    const item = t.fam.calls[1].items[0];
    expect(item).toMatchObject({ ref, cancelled: true, title: "Flight to Budapest, LH 763" });
    expect(Date.parse(item.changed_at)).toBeGreaterThan(Date.parse(t.fam.calls[0].items[0].changed_at));
    // Sent once: the next push has nothing to say.
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
  });

  it("importEvents fails → booking saved, item waiting, next change sends both", async () => {
    const t = await boot();
    t.fam.failWith("platform 404: not found");
    const r = await t.share(lh763());
    expect(r.ok).toBe(true);
    expect(r.linked).toEqual([t.legs()[0].id]);
    const flightRef = bookingRef(APP, r.booking_id, 0);
    expect(t.fam.calls.length).toBe(1);
    expect(t.outbox()).toEqual([expect.objectContaining({ sent_hash: null, last_error: expect.stringContaining("404") })]);
    t.fam.failWith(null);
    const s = await t.share(josef);
    expect(t.fam.calls.length).toBe(2);
    expect(t.fam.calls[1].items.map((i: any) => i.ref).sort()).toEqual([flightRef, bookingRef(APP, s.booking_id, "stay")].sort());
    expect(t.outbox().every((o) => o.sent_hash && o.last_error === null)).toBe(true);
  });

  it("an item the calendar refuses waits with its reason; the rest are sent", async () => {
    const t = await boot();
    await t.share(lh763());
    await t.share(josef);
    const before = t.fam.calls.length;
    t.kit.db.update(calendar_pushes).set({ sent_hash: null }).run();
    const refusing: FamilyPush = { importEvents: async (p) => ({ ok: true, data: { answer: { results: p.items.map((i) => ({ ref: i.ref, result: i.title.startsWith("Stay") ? "refused" : "unchanged", reason: "bad" })) }, marked: 0 } }) };
    expect(await pushTrip(t.kit, refusing, APP)).toEqual({ sent: 1, waiting: 1 });
    expect(t.fam.calls.length).toBe(before);
    const stay = t.outbox().find((o) => o.ref.endsWith(":stay"));
    expect(stay).toMatchObject({ sent_hash: null, last_error: "bad" });
  });

  it("platform.family undefined → waiting, no throw", async () => {
    const t = await boot({ family: false });
    const r = await t.share(lh763());
    expect(r.ok).toBe(true);
    expect(r.linked.length).toBe(1);
    expect(await pushTrip(t.kit, undefined, APP)).toEqual({ sent: 0, waiting: 1 });
    expect(t.outbox()[0]).toMatchObject({ sent_hash: null });
    expect(t.outbox()[0].last_error).toBeString();
  });

  it("a throwing importEvents never throws out of pushTrip", async () => {
    const t = await boot({ family: false });
    await t.share(lh763());
    const boom: FamilyPush = { importEvents: async () => { throw new Error("socket closed"); } };
    expect(await pushTrip(t.kit, boom, APP)).toEqual({ sent: 0, waiting: 1 });
    expect(t.outbox()[0].last_error).toContain("socket closed");
  });

  it("51 items → two calls", async () => {
    const t = await boot({ family: false });
    const b = t.kit.db.insert(schema.bookings).values({ kind: "other", provider: "GYG", ref: "GYG1", key: "gyg:GYG1", updated_by: "app" } as any).returning().get() as { id: string };
    for (let i = 0; i < 51; i++) {
      t.kit.db.insert(activities).values({ name: `Tour ${i}`, status: "kept", day: "2026-06-03", start: "10:00", source: "agent", booked: "1 ticket", booking_id: b.id, updated_by: "app" } as any).run();
    }
    expect(itemsForTrip(t.kit, APP).length).toBe(51);
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 51, waiting: 0 });
    expect(t.fam.calls.map((c) => c.items.length)).toEqual([50, 1]);
  });

  it("a call stays under 32 KB", async () => {
    const t = await boot({ family: false });
    const b = t.kit.db.insert(schema.bookings).values({ kind: "other", provider: "GYG", ref: "GYG1", key: "gyg:GYG1", updated_by: "app" } as any).returning().get() as { id: string };
    for (let i = 0; i < 20; i++) {
      t.kit.db.insert(activities).values({ name: `Tour ${i} ${"x".repeat(2000)}`, status: "kept", day: "2026-06-03", source: "agent", booked: "1 ticket", booking_id: b.id, updated_by: "app" } as any).run();
    }
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 20, waiting: 0 });
    expect(t.fam.calls.length).toBeGreaterThan(1);
    for (const c of t.fam.calls) expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThanOrEqual(32 * 1024);
  });
});

describe("the trip title", () => {
  it("a first flight to an airport code names the trip by its city (no \"Trip: BUD\")", async () => {
    const t = await boot();
    await t.share(lh763());
    expect(t.kit.settings.get("destination")).toBe("Budapest");
    // The destination (Budapest) is only one of the trip's stops: the trip is named by its cities, as on the Route header (I3).
    // Task 24: the trip's name from its stops and month (the countries are not known in this test), never "BUD".
    expect(t.fam.calls[0].label).toBe("Budapest & 2 more in May");
    expect(t.fam.calls[0].items[0].notes).toBe("Part of Budapest & 2 more in May");
    expect(JSON.stringify(t.fam.calls[0])).not.toMatch(/\bBUD\b/);
  });
});

describe("only a cancelled or removed booking takes its event off", () => {
  it("a removed booking sends cancelled: true", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    expect((await t.send("DELETE", `/api/bookings/${r.booking_id}`)).status).toBe(200);
    expect(t.fam.calls.length).toBe(2);
    expect(t.fam.calls[1].items).toEqual([expect.objectContaining({ ref: bookingRef(APP, r.booking_id, 0), cancelled: true })]);
  });
  it("a row that lets go of a live booking takes its event off the calendar (0.11.0: the plan no longer has it)", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    // The route row lets go of the booking (as a route edit could); the booking itself stays booked.
    t.kit.db.update(schema.route_rows).set({ booking_id: null, status: "todo" }).run();
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 1, waiting: 0 });
    expect(t.fam.calls.length).toBe(2);
    expect(t.fam.calls[1].items).toEqual([expect.objectContaining({ ref: bookingRef(APP, r.booking_id, 0), cancelled: true })]);
    expect(r.ok).toBe(true);
  });
  it("an outbox row keyed the pre-release way (by route row) is dropped without a call", async () => {
    const t = await boot();
    t.kit.db.insert(calendar_pushes).values({ ref: `trip:${APP}:some-row-id`, item: JSON.stringify({ ref: `trip:${APP}:some-row-id`, match: ["X1"], kind: "event", title: "x", date: "2026-05-30" }), sent_hash: "h", changed_at: "2026-05-01T00:00:00Z", updated_by: "app" } as any).run();
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
    expect(t.outbox()).toEqual([]);
    expect(t.fam.calls.length).toBe(0);
  });
});

describe("0.11.0: the plan's approved places, travellers and photos go to the calendar; what it lets go of comes off", () => {
  const act = (t: Awaited<ReturnType<typeof boot>>, v: Record<string, unknown>) =>
    t.kit.db.insert(activities).values({ source: "family", updated_by: "agent:a", ...v } as any).returning().get() as any;

  it("an approved place on a day goes unbooked, on its day at its time, with its photo and the trip's travellers; a suggested one does not", async () => {
    const t = await boot();
    await t.share({ ...lh763(), travellers: ["Asha", "Ravi"] });
    const prague = t.stop("Prague");
    const castle = act(t, { name: "Prague Castle", status: "approved", day: "2026-06-03", start: "10:00", end: "12:00", place: "Hradčany, Prague", stop_id: prague.id, photo: "https://upload.wikimedia.org/x/960px-Castle.jpg" });
    const zoo = act(t, { name: "Prague Zoo", status: "kept", day: "2026-06-04", stop_id: prague.id });
    act(t, { name: "Beer spa", status: "suggested", day: "2026-06-04", start: "15:00", stop_id: prague.id, photo: "https://example.com/spa.jpg" });
    act(t, { name: "Vyšehrad", status: "approved", stop_id: prague.id });   // approved, but on no day yet
    const items = itemsForTrip(t.kit, APP);
    expect(items.find((i) => i.ref === activityRef(APP, castle.id))).toEqual({ ref: activityRef(APP, castle.id), match: [], kind: "event", notes: expect.stringMatching(/^Part of /),
      title: "Prague Castle", date: "2026-06-03", start_time: "10:00", end_time: "12:00", location: "Hradčany, Prague", changed_at: expect.stringMatching(ZONED),
      travellers: ["Asha", "Ravi"], photo: "https://upload.wikimedia.org/x/960px-Castle.jpg" });
    // No time: all day on its day; no photo: none sent.
    const z = items.find((i) => i.ref === activityRef(APP, zoo.id))!;
    expect(z).toMatchObject({ title: "Prague Zoo", date: "2026-06-04" });
    expect(z.start_time).toBeUndefined();
    expect(z.photo).toBeUndefined();
    expect(items.map((i) => i.title)).not.toContain("Beer spa");
    expect(items.map((i) => i.title)).not.toContain("Vyšehrad");
  });

  it("a journey carries its passengers and its destination's photo; a stay its chosen option's photo", async () => {
    const t = await boot();
    const budapest = t.stop("Budapest"), prague = t.stop("Prague");
    t.kit.db.update(schema.route_rows).set({ photo: "https://upload.wikimedia.org/x/960px-Budapest.jpg" }).where(eq(schema.route_rows.id, budapest.id)).run();
    const c = t.kit.db.insert(candidates).values({ kind: "stay", name: "Hotel Josef", photos: JSON.stringify(["http://insecure.example.com/a.jpg", "https://cf.bstatic.com/josef-1.jpg?k=abc"]), updated_by: "app" } as any).returning().get() as any;
    t.kit.db.update(schema.route_rows).set({ chosen_id: c.id, photo: "https://upload.wikimedia.org/x/960px-Prague.jpg" }).where(eq(schema.route_rows.id, prague.id)).run();
    await t.share({ ...lh763(), travellers: ["Asha", "Ravi"] });
    await t.share({ ...josef, travellers: ["Asha"] });
    const items = itemsForTrip(t.kit, APP);
    expect(items.find((i) => i.title.startsWith("Flight"))).toMatchObject({ travellers: ["Asha", "Ravi"], photo: "https://upload.wikimedia.org/x/960px-Budapest.jpg" });
    expect(items.find((i) => i.title.startsWith("Stay"))).toMatchObject({ travellers: ["Asha"], photo: "https://cf.bstatic.com/josef-1.jpg?k=abc" });
    // Sent as they are.
    expect(t.fam.calls.at(-1)!.items.some((i: any) => i.photo === "https://cf.bstatic.com/josef-1.jpg?k=abc" && i.travellers?.[0] === "Asha")).toBe(true);
  });

  it("an item the plan lets go of (a day edit, an idea no longer approved) is sent cancelled once; unchanged items are not sent again", async () => {
    const t = await boot();
    await t.share(lh763());
    const prague = t.stop("Prague");
    const castle = act(t, { name: "Prague Castle", status: "approved", day: "2026-06-03", stop_id: prague.id });
    const zoo = act(t, { name: "Prague Zoo", status: "kept", day: "2026-06-04", stop_id: prague.id });
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 2, waiting: 0 });
    const before = t.fam.calls.length;
    // Nothing changed: nothing sent.
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
    expect(t.fam.calls.length).toBe(before);
    // The zoo is taken off its day; the castle goes back to a suggestion.
    t.kit.db.update(activities).set({ day: null }).where(eq(activities.id, zoo.id)).run();
    t.kit.db.update(activities).set({ status: "suggested" }).where(eq(activities.id, castle.id)).run();
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 2, waiting: 0 });
    const last = t.fam.calls.at(-1)!.items;
    expect(last.map((i: any) => [i.ref, i.cancelled]).sort()).toEqual([[activityRef(APP, castle.id), true], [activityRef(APP, zoo.id), true]].sort());
    // Cancelled once: not again.
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
    // Approved again: sent once with cancelled: false, so the calendar brings it back; then nothing more.
    t.kit.db.update(activities).set({ status: "approved" }).where(eq(activities.id, castle.id)).run();
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 1, waiting: 0 });
    expect(t.fam.calls.at(-1)!.items).toEqual([expect.objectContaining({ ref: activityRef(APP, castle.id), cancelled: false, title: "Prague Castle" })]);
    expect(await pushTrip(t.kit, t.fam.family, APP)).toEqual({ sent: 0, waiting: 0 });
  });
});

// Family Calendar 3.2.0's own import (apps/family-calendar), run on its own database: what the family really ends up seeing.
// Its server is copied next to this copy's node_modules so it loads the same kit; skipped where the repo is not around it.
const fcSource = (() => { for (let d = import.meta.dir; d !== dirname(d); d = dirname(d)) { const p = join(d, "apps", "family-calendar", "server"); if (existsSync(join(p, "calendar.ts"))) return p; } return null; })();
describe.skipIf(!fcSource)("through Family Calendar's real merge", () => {
  const bootFc = async () => {
    // Its server and the page helpers it shares (src), as they sit in the app.
    const at = join(import.meta.dir, "..", "node_modules", `.fc-${process.pid}`);
    rmSync(at, { recursive: true, force: true });
    for (const dir of ["server", "src"]) cpSync(join(fcSource!, "..", dir), join(at, dir), { recursive: true, filter: (f) => !/\.test\.tsx?$/.test(f) });
    afterAll(() => rmSync(at, { recursive: true, force: true }));
    const { boot: fcBoot } = await import(join(at, "server", "testkit.ts"));
    const k = await fcBoot({ now: () => new Date(2026, 3, 1, 10, 0) });
    const family: FamilyPush = { importEvents: async (p) => ({ ok: true, data: { answer: await k.op("import_events", p), marked: 0 } }) };
    const live = () => (k.rows("events") as any[]).filter((e) => e.status === "active");
    return { k, family, live };
  };
  const bootBoth = async () => {
    const fc = await bootFc();
    const t = await boot({ family: false });
    t.push.family = fc.family;
    return { t, fc };
  };

  it("a booking re-linked to another row keeps one live event, at its new time", async () => {
    const { t, fc } = await bootBoth();
    const r = await t.share(lh763());
    expect(t.legs()[0].booking_id).toBe(r.booking_id);
    expect(fc.live().length).toBe(1);
    // The same ticket now flies Budapest → Prague on 2 Jun: it links the second leg and the first opens again.
    await pause();
    await t.share({ ...lh763(), legs: [{ from: "BUD", to: "PRG", depart_at: "2026-06-02T08:00", arrive_at: "2026-06-02T09:10", number: "LH 763" }] });
    expect(t.legs()[1].booking_id).toBe(r.booking_id);
    expect(t.legs()[0].booking_id).toBeNull();
    const events = fc.k.rows("events") as any[];
    expect(events.length).toBe(1);
    expect(events[0]).toMatchObject({ status: "active", date: "2026-06-02", start_time: "08:00", title: "Flight to Prague, LH 763" });
  });

  it("a cancelled booking cancels its event", async () => {
    const { t, fc } = await bootBoth();
    await t.share(lh763());
    await pause();
    await t.share(lh763(undefined, undefined, "cancelled"));
    const events = fc.k.rows("events") as any[];
    expect(events.length).toBe(1);
    expect(events[0].status).toBe("cancelled");
  });

  it("an approved place goes on the calendar with its photo and travellers; let go of, it is cancelled there (0.11.0)", async () => {
    const { t, fc } = await bootBoth();
    await t.share({ ...lh763(), travellers: ["Asha", "Ravi"] });
    const a = t.kit.db.insert(activities).values({ name: "Prague Castle", status: "approved", day: "2026-06-03", start: "10:00", stop_id: t.stop("Prague").id, source: "family",
      photo: "https://upload.wikimedia.org/x/960px-Castle.jpg", updated_by: "agent:a" } as any).returning().get() as any;
    await pushTrip(t.kit, t.push.family, APP);
    const castle = () => (fc.k.rows("events") as any[]).find((e) => e.title === "Prague Castle");
    expect(castle()).toMatchObject({ status: "active", date: "2026-06-03", start_time: "10:00", photo_url: "https://upload.wikimedia.org/x/960px-Castle.jpg", photo_by: "source", travellers: JSON.stringify(["Asha", "Ravi"]) });
    t.kit.db.update(activities).set({ status: "suggested" }).where(eq(activities.id, a.id)).run();
    await pushTrip(t.kit, t.push.family, APP);
    expect(castle().status).toBe("cancelled");
    // Approved again: back on the calendar, the same event.
    t.kit.db.update(activities).set({ status: "approved" }).where(eq(activities.id, a.id)).run();
    await pushTrip(t.kit, t.push.family, APP);
    expect(castle().status).toBe("active");
    expect((fc.k.rows("events") as any[]).filter((e) => e.title === "Prague Castle").length).toBe(1);
  });

  it("a route edit keeps the booked events as they are", async () => {
    const { t, fc } = await bootBoth();
    await t.share(lh763());
    await t.share(josef);
    expect(fc.live().length).toBe(2);
    // Vienna gives a night to a new stop after it: new rows go in, the booked ones keep their booking.
    const said = async (body: object) => { const r = await t.send("POST", "/api/route/change", body); return [r.status, ((await r.json()) as any).say ?? null]; };
    expect(await said({ op: "set_nights", stop: "Vienna", nights: 1 })).toEqual([200, null]);
    expect(await said({ op: "add_stop", place: "Brno", nights: 1, after: "Vienna" })).toEqual([200, null]);
    const events = fc.k.rows("events") as any[];
    expect(events.length).toBe(2);
    expect(events.every((e) => e.status === "active")).toBe(true);
    expect(events.map((e) => e.title).sort()).toEqual(["Flight to Budapest, LH 763", "Stay at Hotel Josef"]);
  });
});

import { tripName } from "./format";
import { tripTitle } from "./calendar-push";
import { tripTitle as pageTripTitle } from "../src/pages/route-model";
describe("fix round 1 (I3): one trip name for the Route header and the calendar push", () => {
  it("a destination that is only one of several stops gives way to the fallback; a name of its own is kept (task 24 wording)", () => {
    const st = (...p: string[]) => p.map((place) => ({ place }));
    expect(tripName({ destination: "Budapest", stops: st("Budapest", "Prague", "Paris") })).toBe("Budapest & 2 more trip");
    expect(tripName({ destination: "Europe", stops: st("Budapest", "Prague") })).toBe("Europe trip");
    expect(tripName({ destination: "Budapest", stops: st("Budapest") })).toBe("Budapest trip");
    expect(tripName({ name: "Eurotrip in summer", stops: st("Budapest", "Prague") })).toBe("Eurotrip in summer");
    expect(tripName({ stops: [] })).toBe("");
  });
  it("the server's trip title and the page's are the same function's answer", () => {
    const rows = ["Budapest", "Prague", "Amsterdam"].map((place, i) => ({ id: `s${i}`, seq: i, type: "stop" as const, place, nights: 2, depart_at: null, arrive_at: null, mode: null, status: "later" as const, chosen_id: null, booking_id: null }));
    const kit = { settings: { get: (k: string) => (k === "destination" ? "Budapest" : "") }, db: { select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) } } as any;
    expect(tripTitle(kit, rows)).toBe("Budapest & 2 more trip");
    expect(pageTripTitle(rows, "Budapest")).toBe(tripTitle(kit, rows));
  });
});

describe("task 24: the calendar says the trip's name", () => {
  it("label and note use the one trip name", async () => {
    const t = await boot();
    await t.share(lh763());
    const call = t.fam.calls[0];
    expect(call.items[0].notes).toBe(`Part of ${call.label}`);
    expect(call.label).not.toContain(",");
  });
});

describe("task 24 fix round 1 (I2, M1): a rename reaches the calendar once", () => {
  it("set_trip_name and a Settings rename each send every item once more, same refs, new notes; no duplicates", async () => {
    const t = await boot();
    await t.share(lh763());
    await t.share(josef);
    await pause();
    const before = t.fam.calls.length;
    const refs = (c: any) => c.items.map((i: any) => i.ref).sort();
    const sentRefs = [...new Set(t.fam.calls.flatMap((c: any) => c.items.map((i: any) => i.ref)))].sort();
    expect((await t.send("POST", "/api/trip-name", { name: "Eurotrip in summer" })).status).toBe(200);
    await pause(); await pause();
    expect(t.fam.calls.length).toBe(before + 1);
    const renamed = t.fam.calls.at(-1)!;
    expect(refs(renamed)).toEqual(sentRefs);
    expect(renamed.label).toBe("Eurotrip in summer");
    for (const it of renamed.items) expect(it.notes).toBe("Part of Eurotrip in summer");
    // A rename in Settings (the settings route; this test's caller is the agent, the push is the same for the person's).
    await t.send("PATCH", "/api/_app/settings", { trip_name: "Christmas in Varkala" });
    await pause(); await pause();
    expect(t.fam.calls.length).toBe(before + 2);
    expect(t.fam.calls.at(-1)!.items.every((i: any) => i.notes === "Part of Christmas in Varkala")).toBe(true);
    expect(new Set(t.fam.calls.at(-1)!.items.map((i: any) => i.ref)).size).toBe(t.fam.calls.at(-1)!.items.length);
    // Nothing changed: no call.
    await t.send("POST", "/api/trip-name", { name: "Christmas in Varkala" });
    await pause();
    expect(t.fam.calls.length).toBe(before + 2);
  });
  it("M1: a name ending in \"trip\" reads \"Part of the … trip\"", async () => {
    const t = await boot();
    await t.share(lh763());
    await t.send("POST", "/api/trip-name", { name: "Varkala trip" });
    await pause(); await pause();
    expect(t.fam.calls.at(-1)!.items[0].notes).toBe("Part of the Varkala trip");
  });
});
