// Live 35871 (existing-trip run): add_booking for the PADDLE CULT Varkala stay was refused three times ("I need the airline,
// railway or hotel name", then "I need the stay's name and its check-in and check-out dates"). Butler sent the stay flat, the way
// the Family Calendar event reads (title "Stay at PADDLE CULT Varkala", date, end_date, start_time, location), never in `stay`.
// add_booking now takes the shapes Butler naturally sends. The train back's arrival had no time in the event (end_time null):
// a date-only arrival is the arrival day with no time, never an invented 00:00.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { agentOps } from "./agentOps";
import { routeRoutes } from "./route/routes";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-shapes-")), apiUrl: null, token: null, agent: null } },
    { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const stay = () => kit.sqlite.query("SELECT title, place, day, end_day, time FROM stops WHERE kind = 'stay'").get() as any;
  return { hono, kit, ops, ctx, stay };
};
const base = { kind: "stay", ref: "44907768926723363433", status: "booked", travellers: ["Shiva", "Ankita Mishra", "Agastya"], source: "email" };

describe("add_booking takes a stay the way Butler sends it", () => {
  const shapes: [string, Record<string, unknown>][] = [
    ["provider, place, check_in/check_out", { provider: "PADDLE CULT Varkala", place: "PADDLE CULT Varkala", check_in: "2026-12-26", check_out: "2026-12-29" }],
    ["name, place, check_in/check_out", { name: "PADDLE CULT Varkala", provider: "PADDLE CULT Varkala", place: "Varkala", check_in: "2026-12-26", check_out: "2026-12-29" }],
    ["title and legs of dates", { title: "PADDLE CULT Varkala", provider: "PADDLE CULT Varkala", place: "Varkala", legs: [{ from: "2026-12-26", to: "2026-12-29" }] }],
    ["check_in_at/check_out_at", { name: "PADDLE CULT Varkala", provider: "PADDLE CULT Varkala", place: "Varkala", check_in_at: "2026-12-26T13:00", check_out_at: "2026-12-29T11:00" }],
    ["no provider", { name: "PADDLE CULT Varkala", check_in: "2026-12-26", check_out: "2026-12-29" }],
    ["timed check_in/check_out", { provider: "PADDLE CULT Varkala", check_in: "2026-12-26T13:00", check_out: "2026-12-29T11:00" }],
    ["the Family Calendar event as it reads", { title: "Stay at PADDLE CULT Varkala", date: "2026-12-26", end_date: "2026-12-29", start_time: "13:00", location: "PADDLE CULT Varkala" }],
    ["hotel, start/end", { hotel: "Hotel: PADDLE CULT Varkala", start: "2026-12-26", end: "2026-12-29" }],
  ];
  for (const [what, shape] of shapes) {
    it(what, async () => {
      const t = await boot();
      const r = await t.ops.add_booking({ ...base, ...shape }, t.ctx) as any;
      expect(r.code).toBeUndefined();
      expect(r.ok).toBe(true);
      expect(t.stay()).toMatchObject({ title: "PADDLE CULT Varkala", day: "2026-12-26", end_day: "2026-12-29" });
    });
  }
  it("a check-in time given with the date is kept", async () => {
    const t = await boot();
    await t.ops.add_booking({ ...base, title: "Stay at PADDLE CULT Varkala", date: "2026-12-26", end_date: "2026-12-29", start_time: "13:00" }, t.ctx);
    expect(t.stay().time).toBe("13:00");
  });
});

describe("a journey's arrival: its day alone when the time is not known", () => {
  it("arrive_at as a date: the arrival day, no time invented", async () => {
    const t = await boot();
    const r = await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4702259554", travellers: ["Shiva"], source: "email",
      legs: [{ number: "06524", from: "Varkala", to: "Bengaluru", depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30" }] }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(t.kit.sqlite.query("SELECT day, time, end_day, end_time FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-29", time: "15:49", end_day: "2026-12-30", end_time: null });
  });
});

// Live run 3 on 35871 (0.8.5): Butler sent each train with its departure time and a date-only arrival (`arrive_on`), as the
// event has no arrival time. The link set a leg's times only when both were known, so both Varkala legs kept no times; with no
// arrival on the way out, Varkala's days ran from the route's planned 25 Dec (4 nights: the night train's night), and the
// PADDLE CULT stay booked 26–29 Dec read as a clash.
describe("a booked train keeps its departure time; its arrival is the day when no time is known", () => {
  const train = (ref: string, from: string, to: string, depart_at: string, arrive_on: string, number?: string) =>
    ({ kind: "train", provider: "IRCTC", ref, travellers: ["Shiva Shankar", "Ankita Mishra", "Agastya"], source: "email", legs: [{ ...(number && { number }), from, to, depart_at, arrive_on }] });
  const varkala = async (stayFirst = false) => {
    const t = await boot();
    routeRoutes(t.hono, t.kit);
    expect(await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" } } as any, t.ctx)).toMatchObject({ ok: true });
    const stay = () => t.ops.add_booking({ kind: "stay", provider: "PADDLE CULT", ref: "44907768926723363433", travellers: ["Shiva Shankar"], source: "email",
      stay: { name: "PADDLE CULT Varkala", check_in: "2026-12-26", check_out: "2026-12-29", check_in_time: "13:00" } }, t.ctx);
    if (stayFirst) await stay();
    await t.ops.add_booking(train("4560634299", "Bengaluru", "Varkala", "2026-12-25T22:00", "2026-12-26"), t.ctx);
    if (!stayFirst) await stay();
    await t.ops.add_booking(train("4702259554", "Varkala", "Bengaluru", "2026-12-29T15:49", "2026-12-30", "06524"), t.ctx);
    const rows = t.kit.sqlite.query("SELECT type, status, depart_at, arrive_at FROM route_rows ORDER BY seq").all() as any[];
    return { t, rows };
  };
  it("both Varkala trains keep their departure times and arrival days", async () => {
    const { rows } = await varkala();
    const legs = rows.filter((r) => r.type === "leg");
    expect(legs.map((l) => [l.status, l.depart_at, l.arrive_at])).toEqual([["done", "2026-12-25T22:00", "2026-12-26"], ["done", "2026-12-29T15:49", "2026-12-30"]]);
  });
  it("the PADDLE CULT stay, booked 26–29 Dec between the trains, is booked, not a clash", async () => {
    const { rows } = await varkala();
    expect(rows.find((r) => r.type === "stop").status).toBe("done");
  });
  it("the stay booked first (a clash until the trains come) is booked once the trains fit it", async () => {
    const { rows } = await varkala(true);
    expect(rows.find((r) => r.type === "stop").status).toBe("done");
  });
});

// Live run 4 on 35871 (TP 0.8.8): Butler sent the Hyderabad flight eight ways, every one refused "I need the airline, railway or
// hotel name": flat (from/to/depart_at at the top), the provider as name, operator, airline or title, travellers as counts.
describe("run 4: add_booking takes a flat leg, and names what is missing with the shape it takes", () => {
  const base = { source: "email", ref: "CY7L7M", changed_at: "2026-11-30T07:33:56.599Z", kind: "flight", from: "Bengaluru", to: "Hyderabad",
    depart_at: "2026-12-04T13:35", arrive_at: "2026-12-04T15:00", travellers: { adults: 3, children_ages: [6] } };
  const hyderabad = async () => {
    const t = await boot();
    routeRoutes(t.hono, t.kit);
    expect(await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" } } as any, t.ctx)).toMatchObject({ ok: true });
    const legs = () => t.kit.sqlite.query("SELECT status, depart_at, arrive_at FROM route_rows WHERE type = 'leg' ORDER BY seq").all() as any[];
    const booking = (ref: string) => t.kit.sqlite.query("SELECT provider, travellers FROM bookings WHERE ref = ?").get(ref) as any;
    const number = () => (t.kit.sqlite.query("SELECT number FROM stops WHERE kind = 'flight'").get() as any)?.number;
    return { t, legs, booking, number };
  };
  it("flat, with no provider: refused, naming provider and showing the exact shape", async () => {
    const { t } = await hyderabad();
    const r = await t.ops.add_booking(base, t.ctx) as any;
    const say = JSON.stringify(r);
    expect(say).toContain("provider");
    expect(say).toContain('legs: [{number?, from, to, depart_at: \\"YYYY-MM-DDTHH:MM\\", arrive_at?: \\"YYYY-MM-DDTHH:MM\\" | arrive_on?: \\"YYYY-MM-DD\\"}]');
  });
  for (const [what, extra] of [["name", { name: "IndiGo 6E 6404" }], ["title", { title: "IndiGo 6E 6404", row_id: "x" }], ["operator", { operator: "IndiGo", number: "6E 6404" }], ["airline", { airline: "IndiGo", number: "6E 6404" }]] as const) {
    it(`flat, the provider as ${what}: IndiGo, flight 6E 6404, the leg booked with its times`, async () => {
      const { t, legs, booking, number } = await hyderabad();
      const r = await t.ops.add_booking({ ...base, ...extra }, t.ctx) as any;
      expect(r.ok).toBe(true);
      expect(booking("CY7L7M").provider).toBe("IndiGo");
      expect(number()).toBe("6E 6404");
      expect(legs()[0]).toEqual({ status: "done", depart_at: "2026-12-04T13:35", arrive_at: "2026-12-04T15:00" });
      // Travellers sent as counts keep the counts (final review F5).
      expect(JSON.parse(booking("CY7L7M").travellers)).toEqual(["3 adults, 1 child (6)"]);
    });
  }
  it("the train back, flat with a date-only arrival and no provider: the railway, booked with its departure and arrival day", async () => {
    const { t, legs, booking } = await hyderabad();
    const r = await t.ops.add_booking({ source: "email", ref: "7003100014", changed_at: "2026-11-30T07:33:58.224Z", kind: "train", name: "Train to Bengaluru",
      from: "Hyderabad (Kacheguda)", to: "Bengaluru", depart_at: "2026-12-05T21:05", arrive_on: "2026-12-06", travellers: { adults: 3, children_ages: [6] } }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(booking("7003100014").provider).toBe("IRCTC");
    expect(legs()[1]).toEqual({ status: "done", depart_at: "2026-12-05T21:05", arrive_at: "2026-12-06" });
  });
  it("\"Flight to Hyderabad, IndiGo 6E 6404\" (the calendar's own title) reads as IndiGo 6E 6404", async () => {
    const { t, booking, number } = await hyderabad();
    expect((await t.ops.add_booking({ ...base, title: "Flight to Hyderabad, IndiGo 6E 6404" }, t.ctx) as any).ok).toBe(true);
    expect(booking("CY7L7M").provider).toBe("IndiGo");
    expect(number()).toBe("6E 6404");
  });
});

// Final review F5: a named train is IRCTC's (the mail path's key), with its name and number on the leg; flight numbers in any
// case; an "other" booking's title is never its provider.
describe("F5: add_booking provider parsing", () => {
  const leg = { from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00", arrive_on: "2026-12-26" };
  const make = async () => { const t = await boot(); return t; };
  const row = (t: any, ref: string) => t.kit.sqlite.query("SELECT b.provider, s.number FROM bookings b LEFT JOIN stops s ON s.booking_id = b.id WHERE b.ref = ?").get(ref) as any;
  it("\"Kerala Express 12625\": IRCTC, the leg's number Kerala Express 12625; the same PNR by mail is the same booking", async () => {
    const t = await make();
    expect((await t.ops.add_booking({ kind: "train", name: "Kerala Express 12625", ref: "4560634299", source: "email", travellers: ["Shiva"], ...leg }, t.ctx) as any).ok).toBe(true);
    expect(row(t, "4560634299")).toEqual({ provider: "IRCTC", number: "Kerala Express 12625" });
    await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4560634299", source: "email", travellers: ["Shiva"], legs: [{ ...leg }] }, t.ctx);
    expect((t.kit.sqlite.query("SELECT COUNT(*) AS n FROM bookings").get() as any).n).toBe(1);
  });
  it("a train named with its booking site keeps that site as the provider", async () => {
    const t = await make();
    await t.ops.add_booking({ kind: "train", title: "MakeMyTrip 12625", ref: "M1", source: "email", travellers: ["Shiva"], ...leg }, t.ctx);
    expect(row(t, "M1").provider).toBe("MakeMyTrip");
  });
  it("\"IndiGo 6e 6404\" splits in any case", async () => {
    const t = await make();
    await t.ops.add_booking({ kind: "flight", name: "IndiGo 6e 6404", ref: "CY7L7M", source: "email", travellers: ["Shiva"], from: "Bengaluru", to: "Hyderabad", depart_at: "2026-12-04T13:35" }, t.ctx);
    expect(row(t, "CY7L7M")).toEqual({ provider: "IndiGo", number: "6e 6404" });
  });
  it("an other booking's title is not its provider: refused, naming provider", async () => {
    const t = await make();
    const r = await t.ops.add_booking({ kind: "other", title: "Varkala trip", ref: "X1", source: "email", travellers: ["Shiva"] }, t.ctx) as any;
    expect(JSON.stringify(r)).toContain("provider");
    expect((t.kit.sqlite.query("SELECT COUNT(*) AS n FROM bookings").get() as any).n).toBe(0);
  });
});

