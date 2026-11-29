// booking_changed (Task 11, receive contract): an Email Desk push reaches the trip, in code, no model call. An item whose ref
// or match is one of this trip's bookings is ours: a cancellation opens its row and finds again; a change moves the booking
// and finds again for the rows whose dates moved. A new item is taken only when it fits the route (dates and places); anything
// else is ignored with no side effects. At most one plain group line per push.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { receiveRoutes } from "./receive";
import { agentOps } from "./agentOps";
import { finderOf } from "./route/find";
import type { RouteRow } from "./route/types";

const hotels = (b: any) => ({ options: [{ name: `Sea View ${b.location}`, rating_tier: "great", offers: [{ seller: "Booking.com", total_price: 9000, url: "https://booking.example/sea" }] }] });

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-receive-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, any> }[] = [];
  const searches: { kind: string; body: any }[] = [];
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload: payload as any }); return { ok: true }; };
  mountRoutes(hono, kit);
  routeRoutes(hono, kit, { intent, search: async (kind, body) => { searches.push({ kind, body }); return { ok: true, data: kind === "hotels" ? hotels(body) : { options: [] } }; } });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  receiveRoutes(hono, kit, { intent });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: null, pressToken: null } as any;
  const butler = { ...ctx, agentId: "butler" };
  const route = async () => (await (await hono.request("/api/route")).json()) as { rows: RouteRow[]; options: Record<string, any[]> };
  const settled = () => finderOf(kit)!.settled();
  const push = async (items: unknown[]) => (await ops.booking_changed({ source: "email:desk1", label: "Ankita's email", person: "u1", items }, ctx)) as { taken: string[]; ignored: string[] };
  const told = () => sent.filter((s) => s.name === "tell-person").map((s) => s.payload.text as string);
  return { hono, kit, ops, ctx, butler, route, settled, push, sent, searches, told };
};

/** Christmas in Varkala: Bengaluru → Varkala (night train out 25 Dec, stay 26–29) → Bengaluru (train back 29 Dec). */
const varkala = async (opts: { trainBack?: boolean } = {}) => {
  const t = await boot();
  await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2, children_ages: [6] } } as any, t.butler);
  await t.ops.set_brief({ travel_modes: ["train"] }, t.butler);
  await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4523011111", travellers: ["Shiva", "Ankita"], source: "email",
    legs: [{ number: "16526", from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00", arrive_at: "2026-12-26T06:00" }], changed_at: "2026-11-20T09:00:00+05:30" }, t.butler);
  if (opts.trainBack) await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "8123456789", travellers: ["Shiva", "Ankita"], source: "email",
    legs: [{ number: "16348", from: "Varkala", to: "Bengaluru", depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30T05:00" }] }, t.butler);
  await t.settled();
  const rows = (await t.route()).rows;
  return { ...t, legOut: rows.find((r) => r.type === "leg")!, stay: rows.find((r) => r.type === "stop")!, legBack: rows.filter((r) => r.type === "leg")[1] };
};

const cancelOut = { ref: "<m1@irctc>#2026-12-25", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-25", start_time: "22:00", cancelled: true, changed_at: "2026-11-28T10:00:00+05:30" };

describe("booking_changed: a booking of this trip", () => {
  it("a cancellation by PNR: the booking off its row, the row open again, find runs for it, one plain line", async () => {
    const t = await varkala();
    expect(t.legOut.status).toBe("done");
    const r = await t.push([cancelOut]);
    await t.settled();
    expect(r).toEqual({ taken: [cancelOut.ref], ignored: [] });
    const leg = (await t.route()).rows.find((x) => x.id === t.legOut.id)!;
    expect(leg.booking_id).toBeNull();
    expect(leg.status).toBe("searching");
    expect(t.sent.filter((s) => s.name === "find-options").map((s) => s.payload.row_id)).toEqual([t.legOut.id]);
    const lines = t.told();
    expect(lines).toEqual(["The train on 25 Dec (16526 Bengaluru → Varkala) is cancelled. Other ways to go are being found and will be on the trip."]);
    expect(lines[0]).not.toMatch(/https?:|open the app/i);
  });

  it("the same cancellation again is a no-op", async () => {
    const t = await varkala();
    await t.push([cancelOut]);
    await t.settled();
    const before = t.sent.length;
    const r = await t.push([cancelOut]);
    await t.settled();
    expect(r.taken).toEqual([cancelOut.ref]);
    expect(t.sent.length).toBe(before);
  });

  it("a moved time under the same ref: the booking moves, the dates follow it, only the rows whose dates moved find again; one line", async () => {
    const t = await varkala({ trainBack: true });
    // The stay has options for its dates (26–29 Dec).
    await t.ops.find({ row_id: t.stay.id }, t.butler);
    await t.settled();
    t.searches.length = 0;
    const moved = { ref: "<m1@irctc>#2026-12-25", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-26", start_time: "22:00", end_date: "2026-12-27", end_time: "06:00", changed_at: "2026-11-28T10:00:00+05:30" };
    const r = await t.push([moved]);
    await t.settled();
    expect(r.taken).toEqual([moved.ref]);
    const { rows } = await t.route();
    const leg = rows.find((x) => x.id === t.legOut.id)!;
    expect(leg).toMatchObject({ status: "done", depart_at: "2026-12-26T22:00", arrive_at: "2026-12-27T06:00" });
    // Only the stay moved (it now starts the 27th): found again; the booked train back is kept and not searched.
    expect(t.searches.map((s) => [s.kind, s.body.check_in_date])).toEqual([["hotels", "2026-12-27"]]);
    expect(rows.find((x) => x.id === t.legBack.id)!.status).toBe("done");
    expect(t.told()).toEqual(["The train on 25 Dec (16526 Bengaluru → Varkala) now leaves 26 Dec at 22:00."]);
    // The same change again: nothing.
    const n = t.sent.length;
    await t.push([moved]);
    await t.settled();
    expect(t.sent.length).toBe(n);
    expect(t.searches).toHaveLength(1);
  });

  it("an older changed_at than the booking's is not applied", async () => {
    const t = await varkala();
    const old = { ref: "x#2026-12-25", match: ["4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-24", start_time: "22:00", changed_at: "2026-11-01T10:00:00+05:30" };
    const r = await t.push([old]);
    expect(r.taken).toEqual(["x#2026-12-25"]);
    expect((await t.route()).rows.find((x) => x.id === t.legOut.id)!.depart_at).toBe("2026-12-25T22:00");
    expect(t.told()).toEqual([]);
  });
});

describe("booking_changed: a new booking", () => {
  it("a new train to the trip's stop on its dates is taken and fills the leg", async () => {
    const t = await varkala();
    const item = { ref: "<m2@irctc>#2026-12-29", match: ["<m2@irctc>", "8123456789"], kind: "event", title: "Train to Bengaluru", location: "Varkala",
      notes: "Train 16348 from Varkala to Bengaluru, PNR 8123456789", date: "2026-12-29", start_time: "15:49", end_date: "2026-12-30", end_time: "05:00" };
    const r = await t.push([item]);
    await t.settled();
    expect(r).toEqual({ taken: [item.ref], ignored: [] });
    const leg = (await t.route()).rows.find((x) => x.id === t.legBack.id)!;
    expect(leg.status).toBe("done");
    expect(leg.booking_id).toBeTruthy();
    const b = t.kit.sqlite.query("SELECT kind, ref, source FROM bookings WHERE id = ?").get(leg.booking_id) as any;
    expect(b).toEqual({ kind: "train", ref: "8123456789", source: "email" });
    expect(t.told()).toEqual(["The train on 29 Dec (Varkala → Bengaluru) is on the trip now."]);
    // The same item again: still ours, nothing new.
    const n = t.sent.length;
    expect((await t.push([item])).taken).toEqual([item.ref]);
    expect(t.sent.length).toBe(n);
  });

  it("an event elsewhere, on other dates, a school play or a deadline is ignored, with no side effects", async () => {
    const t = await varkala();
    const before = JSON.stringify((await t.route()).rows);
    const items = [
      { ref: "a#2026-12-27", match: ["<a@x>"], kind: "event", title: "Flight to Mumbai", location: "Mumbai", date: "2026-12-27", start_time: "08:00" },
      { ref: "b#2027-02-10", match: ["<b@x>"], kind: "event", title: "Train to Varkala", location: "Bengaluru", date: "2027-02-10", start_time: "22:00" },
      { ref: "c#2026-12-27", match: ["<c@x>"], kind: "event", title: "Annual Day", location: "School", date: "2026-12-27" },
      { ref: "d#2026-12-27", match: ["<d@x>"], kind: "deadline", title: "Varkala hotel balance due", date: "2026-12-27" },
    ];
    const r = await t.push(items);
    await t.settled();
    expect(r).toEqual({ taken: [], ignored: items.map((i) => i.ref) });
    expect(JSON.stringify((await t.route()).rows)).toBe(before);
    expect(t.sent).toEqual([]);
    expect(t.kit.sqlite.query("SELECT count(*) AS n FROM bookings").get()).toEqual({ n: 1 });
  });
});

describe("booking_changed: two trips in one group", () => {
  it("a Hyderabad cancellation is taken by Hyderabad only", async () => {
    const v = await varkala();
    const h = await boot();
    await h.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" }, travellers: { adults: 3, children_ages: [6] } } as any, h.butler);
    await h.ops.add_booking({ kind: "flight", provider: "IndiGo", ref: "HYD111", travellers: ["Shiva"], source: "email",
      legs: [{ number: "6E 6012", from: "BLR", to: "HYD", depart_at: "2026-12-04T09:00", arrive_at: "2026-12-04T10:20" }] }, h.butler);
    await h.settled();
    const item = { ref: "<h@6e>#2026-12-04", match: ["<h@6e>", "HYD111", "6E 6012"], kind: "event", title: "Flight to Hyderabad", date: "2026-12-04", start_time: "09:00", cancelled: true };
    expect(await v.push([item])).toEqual({ taken: [], ignored: [item.ref] });
    expect(await h.push([item])).toEqual({ taken: [item.ref], ignored: [] });
    await h.settled(); await v.settled();
    expect(v.told()).toEqual([]);
    expect(h.told()).toHaveLength(1);
    expect((h.kit.sqlite.query("SELECT status FROM bookings WHERE ref = 'HYD111'").get() as any).status).toBe("cancelled");
  });
});

describe("the manifest takes Flock's receive call", () => {
  it("declares receives { op: booking_changed, kinds: [event] }, and the op is declared and answered", async () => {
    const { readFileSync } = await import("fs");
    const app = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    expect(app.receives).toEqual({ op: "booking_changed", kinds: ["event"] });
    expect(app.agentInterface.operations.map((o: { name: string }) => o.name)).toContain("booking_changed");
    const { OPERATION_NAMES } = await import("./agentOps");
    expect(OPERATION_NAMES).toContain("booking_changed");
  });
});
