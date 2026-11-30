import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { mountRoutes } from "../routes";
import { routeRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { UNLINKED_SAY, alreadyBookedSay, partialSay } from "./link";
import { samePlace } from "./place-names";
import type { RouteRow } from "./types";

const AGENT = { "x-flock-agent": "trip-agent" };
const boot = async (route: unknown) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-link-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  routeRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json", ...AGENT }, body: body === undefined ? undefined : JSON.stringify(body) });
  await send("POST", "/api/_data/_samples/clear");
  if (route) expect(((await ops.set_route(route as any, ctx)) as any).ok).toBe(true);
  const rows = () => (kit.db.select().from(schema.route_rows).all() as RouteRow[]).sort((a, b) => a.seq - b.seq);
  const legs = () => rows().filter((r) => r.type === "leg");
  const stop = (place: string) => rows().find((r) => r.type === "stop" && r.place === place)!;
  const share = async (b: Record<string, unknown>) => (await (await send("POST", "/api/bookings/import", { status: "booked", travellers: ["Asha"], source: "chat", ...b })).json()) as any;
  const view = async () => ((await (await send("GET", "/api/route")).json()) as any).rows as (RouteRow & { booked?: any })[];
  return { kit, rows, legs, stop, share, send, view };
};

// Delhi → Budapest (30 May – 2 Jun) → Prague (2 – 5 Jun) → Vienna (5 – 7 Jun) → Delhi.
const EUROPE = {
  start: { place: "Delhi", date: "2026-05-30" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Vienna", nights: 2 }],
  end: { place: "Delhi", date: "2026-06-07" },
};
// Bangalore → Varkala (10 – 14 Jan) → Bangalore.
const KERALA = { start: { place: "Bangalore", date: "2027-01-10" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bangalore", date: "2027-01-14" } };
const flight = (ref: string, legs: { from: string; to: string; depart_at: string; arrive_at?: string; number?: string }[]) => ({ kind: "flight", provider: "Air India", ref, legs });
const coords = (kit: any) => {
  kit.db.insert(schema.places).values({ query: "Trivandrum", lat: 8.5241, lng: 76.9366, found: true }).run();
  kit.db.insert(schema.places).values({ query: "Varkala", lat: 8.7379, lng: 76.7163, found: true }).run();
};

describe("a booking shared in chat links to its route row", () => {
  it("a flight DEL→BUD on the leg's date books that leg", async () => {
    const t = await boot(EUROPE);
    const r = await t.share(flight("AB1234", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00", number: "AI 155" }]));
    expect(r.ok).toBe(true);
    const leg = t.legs()[0];
    expect(r.linked).toEqual([leg.id]);
    expect(leg.status).toBe("done");
    expect(leg.booking_id).toBe(r.booking_id);
    expect(leg.held_dates).toBe("2026-05-30|2026-05-30");
    expect(r.said).not.toContain(UNLINKED_SAY);
  });

  it('"Bengaluru" and "BLR" match a leg from "Bangalore"', async () => {
    expect(samePlace("Bengaluru", "Bangalore")).toBe(true);
    expect(samePlace("BLR", "Bangalore")).toBe(true);
    // Task 6 sim: the Hyderabad train home runs Kacheguda → Yelahanka, a Bengaluru station; it never matched the leg home.
    expect(samePlace("Yelahanka", "Bengaluru")).toBe(true);
    expect(samePlace("Yelahanka Junction", "Bangalore")).toBe(true);
    expect(samePlace("Kacheguda", "Hyderabad")).toBe(true);
    expect(samePlace("Secunderabad", "Hyderabad")).toBe(true);
    expect(samePlace("Kempegowda International Airport", "Bangalore")).toBe(true);
    expect(samePlace("Praha hl.n.", "Prague")).toBe(true);
    expect(samePlace("BOM", "Mumbai")).toBe(true);
    expect(samePlace("München", "Munich")).toBe(true);
    expect(samePlace("Budapest", "Prague")).toBe(false);
    for (const from of ["Bengaluru", "BLR"]) {
      const t = await boot(KERALA);
      coords(t.kit);
      const r = await t.share(flight("KL" + from.length, [{ from, to: "TRV", depart_at: "2027-01-10T06:00", arrive_at: "2027-01-10T07:30" }]));
      expect(r.linked).toEqual([t.legs()[0].id]);
    }
  });

  it("a connection DEL→FRA→BUD books the one DEL→BUD leg", async () => {
    const t = await boot(EUROPE);
    const r = await t.share(flight("LH0001", [
      { from: "DEL", to: "FRA", depart_at: "2026-05-30T02:00", arrive_at: "2026-05-30T07:00", number: "LH 761" },
      { from: "FRA", to: "BUD", depart_at: "2026-05-30T09:30", arrive_at: "2026-05-30T11:00", number: "LH 1334" },
    ]));
    const [delBud, ...others] = t.legs();
    expect(r.linked).toEqual([delBud.id]);
    expect(delBud.status).toBe("done");
    expect(others.every((l) => !l.booking_id)).toBe(true);
  });

  it("a return BLR→TRV + TRV→BLR books both legs", async () => {
    const t = await boot(KERALA);
    coords(t.kit);
    const r = await t.share(flight("RT0001", [
      { from: "BLR", to: "TRV", depart_at: "2027-01-10T06:00", arrive_at: "2027-01-10T07:30" },
      { from: "TRV", to: "BLR", depart_at: "2027-01-14T19:00", arrive_at: "2027-01-14T20:30" },
    ]));
    const [out, back] = t.legs();
    expect(r.linked.sort()).toEqual([out.id, back.id].sort());
    expect([out.status, back.status]).toEqual(["done", "done"]);
    expect(back.held_dates).toBe("2027-01-14|2027-01-14");
    expect(r.said).not.toContain(UNLINKED_SAY);
  });

  it('a stay in Prague 2–5 Jun books the Prague stop and held_dates "2026-06-02|2026-06-05"', async () => {
    const t = await boot(EUROPE);
    const r = await t.share({ kind: "stay", provider: "Booking.com", ref: "HX9", stay: { name: "Hotel Josef", address: "Rybná 20, Praha", check_in: "2026-06-02", check_out: "2026-06-05" } });
    const prague = t.stop("Prague");
    expect(r.linked).toEqual([prague.id]);
    expect(prague.status).toBe("done");
    expect(prague.held_dates).toBe("2026-06-02|2026-06-05");
  });

  it("a stay 3–5 Jun on a 2–5 Jun stop books it, keeps nights 3, and the row shows the clash", async () => {
    const t = await boot(EUROPE);
    const r = await t.share({ kind: "stay", provider: "Booking.com", ref: "HX10", stay: { name: "Hotel Josef", address: "Rybná 20, Prague", check_in: "2026-06-03", check_out: "2026-06-05" } });
    const prague = t.stop("Prague");
    expect(r.linked).toEqual([prague.id]);
    expect(prague.nights).toBe(3);
    expect(prague.booking_id).toBe(r.booking_id);
    expect(prague.held_dates).toBe("2026-06-03|2026-06-05");
    expect(prague.status).toBe("clash");
  });

  it("a train other than the chosen option books the row and keeps chosen_id", async () => {
    const t = await boot(EUROPE);
    const budPrg = t.legs()[1];
    t.kit.db.update(schema.route_rows).set({ chosen_id: "cand-regiojet", status: "book" } as any).where(eq(schema.route_rows.id, budPrg.id)).run();
    const r = await t.share({ kind: "train", provider: "ČD", ref: "CD777", legs: [{ from: "Budapest Keleti", to: "Praha hl.n.", depart_at: "2026-06-02T07:40", arrive_at: "2026-06-02T14:20", number: "EC 172" }] });
    const after = t.legs()[1];
    expect(r.linked).toEqual([budPrg.id]);
    expect(after.status).toBe("done");
    expect(after.chosen_id).toBe("cand-regiojet");
  });

  it("a flight on another date links nothing and say is the exact copy", async () => {
    const t = await boot(EUROPE);
    const before = t.rows();
    const r = await t.share(flight("AB9999", [{ from: "DEL", to: "BUD", depart_at: "2026-05-29T09:00" }]));
    expect(r.ok).toBe(true);
    expect(r.linked).toEqual([]);
    expect(r.said.endsWith(` ${UNLINKED_SAY}`)).toBe(true);
    expect(t.rows()).toEqual(before);
  });

  it("two equal legs (same places, same date) → nothing linked, the copy", async () => {
    const t = await boot({ start: { place: "Delhi", date: "2026-05-30" }, stops: [{ place: "Budapest", nights: 1 }, { place: "Delhi", nights: 1 }, { place: "Budapest", nights: 1 }], end: { place: "Delhi", date: "2026-06-02" } });
    const [a, , c] = t.legs();
    for (const id of [a.id, c.id]) t.kit.db.update(schema.route_rows).set({ depart_at: "2026-05-30T10:00" } as any).where(eq(schema.route_rows.id, id)).run();
    const before = t.rows();
    const r = await t.share(flight("TW0001", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T10:00" }]));
    expect(r.linked).toEqual([]);
    expect(r.said.endsWith(UNLINKED_SAY)).toBe(true);
    expect(t.rows()).toEqual(before);
  });

  it("re-sharing the same booking does not link twice or change anything", async () => {
    const t = await boot(EUROPE);
    const b = flight("AB1234", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00" }]);
    const first = await t.share(b);
    expect(first.linked).toHaveLength(1);
    const before = t.rows();
    const again = await t.share(b);
    expect(again.booking_id).toBe(first.booking_id);
    expect(again.linked).toEqual([]);
    expect(again.said).not.toContain(UNLINKED_SAY);
    expect(t.rows()).toEqual(before);
  });

  it("the import reply said ends with the copy when unlinked", async () => {
    const t = await boot(EUROPE);
    const r = await t.share({ kind: "stay", provider: "Booking.com", ref: "OS1", stay: { name: "Hotel Oslo", address: "Karl Johans gate 1, Oslo", check_in: "2026-06-02", check_out: "2026-06-05" } });
    expect(r.ok).toBe(true);
    expect(r.said.endsWith(` ${UNLINKED_SAY}`)).toBe(true);
    expect(UNLINKED_SAY).toBe("Saved. It doesn't match a leg on the route: add it in the chat if it belongs here.");
  });

  it("a cancelled booking opens its row again, and a new booking then links", async () => {
    const t = await boot(EUROPE);
    const b = flight("CX0001", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00" }]);
    await t.share(b);
    const c = await t.share({ ...b, status: "cancelled" });
    expect(c.said).toBe("Cancelled. Leg is open again.");
    const leg = t.legs()[0];
    expect([leg.status, leg.booking_id, leg.held_dates]).toEqual(["todo", null, null]);
    const again = await t.share(flight("CX0002", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T11:00" }]));
    expect(again.linked).toEqual([leg.id]);
    expect(t.legs()[0].status).toBe("done");
  });

  it("a cancelled stay with a chosen option goes back to book", async () => {
    const t = await boot(EUROPE);
    const b = { kind: "stay", provider: "Booking.com", ref: "HC1", stay: { name: "Hotel Josef", address: "Rybná 20, Prague", check_in: "2026-06-02", check_out: "2026-06-05" } };
    await t.share(b);
    t.kit.db.update(schema.route_rows).set({ chosen_id: "h1" } as any).where(eq(schema.route_rows.id, t.stop("Prague").id)).run();
    expect((await t.share({ ...b, status: "cancelled" })).said).toBe("Cancelled. Stay is open again.");
    expect(t.stop("Prague").status).toBe("book");
  });

  it("a stay moved from 2–5 to 3–6 Jun keeps its row, holds the new dates and shows the clash", async () => {
    const t = await boot(EUROPE);
    const b = { kind: "stay", provider: "Booking.com", ref: "HM1", stay: { name: "Hotel Josef", address: "Rybná 20, Prague", check_in: "2026-06-02", check_out: "2026-06-05" } };
    await t.share(b);
    expect(t.stop("Prague").status).toBe("done");
    const r = await t.share({ ...b, stay: { ...b.stay, check_in: "2026-06-03", check_out: "2026-06-06" } });
    const prague = t.stop("Prague");
    expect([prague.held_dates, prague.status, prague.nights]).toEqual(["2026-06-03|2026-06-06", "clash", 3]);
    expect(r.said).not.toContain("Saved.");
  });

  it("a leg moved to another day links that day's leg and opens the old one", async () => {
    const t = await boot({ start: { place: "Delhi", date: "2026-05-30" }, stops: [{ place: "Budapest", nights: 1 }, { place: "Delhi", nights: 1 }, { place: "Budapest", nights: 1 }], end: { place: "Delhi", date: "2026-06-02" } });
    const [a, , c] = t.legs();
    const b = flight("MV0001", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00" }]);
    expect((await t.share(b)).linked).toEqual([a.id]);
    const r = await t.share(flight("MV0001", [{ from: "DEL", to: "BUD", depart_at: "2026-06-01T09:00" }]));
    expect(r.linked).toEqual([c.id]);
    const [a2, , c2] = t.legs();
    expect([a2.status, a2.booking_id]).toEqual(["todo", null]);
    expect([c2.status, c2.booking_id, c2.held_dates]).toEqual(["done", r.booking_id, "2026-06-01|2026-06-01"]);
  });

  it("a leg moved to a day no leg has keeps its row, as a clash", async () => {
    const t = await boot(EUROPE);
    await t.share(flight("MV0002", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00" }]));
    await t.share(flight("MV0002", [{ from: "DEL", to: "BUD", depart_at: "2026-05-28T09:00" }]));
    const leg = t.legs()[0];
    expect([leg.status, leg.held_dates]).toEqual(["clash", "2026-05-28|2026-05-28"]);
  });

  it('a stay at "Rybná 20, 110 00 Praha 1, Czechia" books the Prague stop', async () => {
    const t = await boot(EUROPE);
    const r = await t.share({ kind: "stay", provider: "Booking.com", ref: "HA1", stay: { name: "Hotel Josef", address: "Rybná 20, 110 00 Praha 1, Czechia", check_in: "2026-06-02", check_out: "2026-06-05" } });
    expect(r.linked).toEqual([t.stop("Prague").id]);
  });

  it("a second booking for a booked stay changes nothing and says it is already booked", async () => {
    const t = await boot(EUROPE);
    await t.share({ kind: "stay", provider: "Booking.com", ref: "HX9", stay: { name: "Hotel Josef", address: "Rybná 20, Prague", check_in: "2026-06-02", check_out: "2026-06-05" } });
    const before = t.rows();
    const r = await t.share({ kind: "stay", provider: "Airbnb", ref: "ZZ1", stay: { name: "Flat", address: "Dlouhá 5, Prague", check_in: "2026-06-02", check_out: "2026-06-05" } });
    expect(r.linked).toEqual([]);
    expect(r.said.endsWith(` ${alreadyBookedSay("stay", "Booking.com", "HX9")}`)).toBe(true);
    expect(alreadyBookedSay("stay", "Booking.com", "HX9")).toBe("Saved. That stay is already booked (Booking.com HX9): tell me if this one replaces it.");
    expect(t.rows()).toEqual(before);
  });

  it("a return whose way back matches no leg links the way out and says so", async () => {
    const t = await boot(KERALA);
    coords(t.kit);
    const r = await t.share(flight("PR0001", [
      { from: "BLR", to: "TRV", depart_at: "2027-01-10T06:00", arrive_at: "2027-01-10T07:30" },
      { from: "TRV", to: "BLR", depart_at: "2027-01-20T19:00", arrive_at: "2027-01-20T20:30" },
    ]));
    expect(r.linked).toEqual([t.legs()[0].id]);
    expect(r.said.endsWith(" Saved. Linked the outbound; the other way doesn't match a leg on the route.")).toBe(true);
    expect(partialSay("return")).toBe("Saved. Linked the return; the other way doesn't match a leg on the route.");
  });

  it("with no route, the reply has no line about the route", async () => {
    const t = await boot(null);
    t.kit.db.delete(schema.route_rows).run();
    const r = await t.share(flight("NR0001", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00" }]));
    expect(r.ok).toBe(true);
    expect(r.said).not.toContain("Saved.");
  });

  it("the route read gives a booked leg the booking's own provider, number and times", async () => {
    const t = await boot(EUROPE);
    await t.share(flight("RD0001", [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00", number: "AI 155" }]));
    const leg = (await t.view()).find((x) => x.type === "leg")!;
    expect(leg.booked).toEqual({ provider: "Air India", ref: "RD0001", number: "AI 155", from: "2026-05-30T09:00", to: "2026-05-30T15:00" });
  });
});

describe("an overnight journey moves the stop to the day it arrives", () => {
  // Live (Christmas in Varkala): the 25 Dec night train arrives on the 26th, the stay is 26–29, the train back leaves the 29th.
  // A stop's nights run from the day the way in leaves to the day the way on leaves (the night on the train counts to it): 4.
  const XMAS = { start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" } };
  const train = (ref: string, from: string, to: string, depart_at: string, arrive_at: string) =>
    ({ kind: "train", provider: "Indian Railways", ref, legs: [{ from, to, depart_at, arrive_at }] });
  it("the night train out, the stay and the train back each book their row; the stop holds the stay's nights, no clash", async () => {
    const t = await boot(XMAS);
    expect((await t.share(train("4560634299", "Bengaluru", "Varkala", "2026-12-25T22:00", "2026-12-26T12:26"))).linked).toEqual([t.legs()[0].id]);
    expect(t.legs()[0]).toMatchObject({ depart_at: "2026-12-25T22:00", arrive_at: "2026-12-26T12:26" });
    const stay = await t.share({ kind: "stay", provider: "PADDLE CULT Varkala", ref: "4490776892", stay: { name: "PADDLE CULT Varkala", address: "Varkala", check_in: "2026-12-26", check_out: "2026-12-29" } });
    expect(stay.linked).toEqual([t.stop("Varkala").id]);
    expect(t.stop("Varkala").status).toBe("done");
    const back = await t.share(train("4702259554", "Varkala", "Bengaluru", "2026-12-29T15:49", "2026-12-30T08:30"));
    expect(back.linked).toEqual([t.legs()[1].id]);
    expect(t.rows().map((r) => r.status)).toEqual(["todo", "done", "done", "done", "todo"]);
  });
});
