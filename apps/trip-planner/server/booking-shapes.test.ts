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

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-shapes-")), apiUrl: null, token: null, agent: null } },
    { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null } as any;
  const stay = () => kit.sqlite.query("SELECT title, place, day, end_day, time FROM stops WHERE kind = 'stay'").get() as any;
  return { kit, ops, ctx, stay };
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
