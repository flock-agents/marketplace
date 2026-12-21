// Owner 2026-11-30: train options always carry ticket availability. A find-options job's train items carry availability per
// class; the app stores it, ranks confirmed seats first and REGRET last, shows it on the card and in what the agent and the
// group read. A train with none is kept, marked not checked, never above one with known seats.
import { describe, it, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "./routes";
import { mountBriefRoutes } from "../search/routes";
import { agentOps } from "../agentOps";
import { answeringFinds } from "./test-find";
import { optionsNews } from "./routes";

const NOW = new Date("2026-12-20T12:00:00Z");
const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-avail-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }), now: () => NOW });
  mountBriefRoutes(hono, kit);
  const ops = answeringFinds(kit, agentOps(() => hono));
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2, children_ages: [6] } } as any, ctx);
  const route = async () => (await (await hono.request("/api/route")).json()) as any;
  const leg = (await route()).rows.find((r: any) => r.type === "leg");
  return { kit, ops, ctx, route, leg };
};
const train = (n: string, dep: string, availability?: unknown[]) => ({ kind: "train", name: `Express ${n}`,
  offer: { url: `https://irctc.example/${n}`, price_total: 4000, site: "irctc" },
  trip: { number: n, carrier: "IR", from: "SBC", to: "VAK", depart_at: `2026-12-25T${dep}`, arrive_at: "2026-12-26T06:00", stops: 5, duration_min: 600 },
  ...(availability && { availability }) });
const at = "2026-12-20T10:00:00Z";

describe("train options carry their ticket availability", () => {
  it("stored per class and shown on the option: \"3A: Available 42 · 2A: WL 12 · checked 2h ago\"; none: not checked", async () => {
    const t = await boot();
    const r = await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [
      train("16526", "22:00", [{ class: "3A", status: "AVAILABLE-42", fare: 1850, checked_at: at }, { class: "2A", status: "GNWL 12", fare: 2600, checked_at: at }]),
      train("16315", "20:00"),
    ] }, t.ctx) as any;
    expect(r.added).toBe(2);
    const opts = (await t.route()).options[t.leg.id];
    const by = (n: string) => opts.find((o: any) => o.trip.number === n);
    expect(by("16526").availability).toEqual([
      { class: "3A", status: "AVAILABLE-42", kind: "available", count: 42, fare: 1850, checked_at: "2026-12-20T10:00:00.000Z" },
      { class: "2A", status: "GNWL 12", kind: "wl", count: 12, fare: 2600, checked_at: "2026-12-20T10:00:00.000Z" }]);
    expect(by("16526").availability_line).toBe("3A: Available 42 · 2A: WL 12 · checked 2h ago");
    expect(by("16315").availability_line).toBe("Availability not checked");
  });

  it("ranking: confirmed seats first, then RAC, not checked, waitlisted; REGRET last, with the reason; the why says it", async () => {
    const t = await boot();
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [
      train("1", "06:00", [{ class: "3A", status: "WL 20", checked_at: at }]),
      train("2", "07:00", [{ class: "3A", status: "REGRET", checked_at: at }, { class: "2A", status: "REGRET", checked_at: at }]),
      train("3", "08:00"),
      train("4", "09:00", [{ class: "3A", status: "AVAILABLE-5", checked_at: at }]),
      train("5", "10:00", [{ class: "2A", status: "RAC 3", checked_at: at }]),
    ] }, t.ctx);
    const opts = (await t.route()).options[t.leg.id];
    expect(opts.map((o: any) => o.trip.number)).toEqual(["4", "5", "3", "1", "2"]);
    const cand = (n: string) => t.kit.sqlite.query("SELECT why, labels FROM candidates WHERE name = ?").get(`Express ${n}`) as any;
    expect(cand("4").why).toContain("3A Available 5");
    expect(JSON.parse(cand("3").labels)).toContain("availability_not_checked");
    expect(JSON.parse(cand("2").labels)).toContain("not_bookable");
    expect(cand("2").why).toContain("Not bookable: 3A Regret, 2A Regret");
  });

  it("a newer answer for the same train replaces its availability", async () => {
    const t = await boot();
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [train("16526", "22:00", [{ class: "3A", status: "AVAILABLE-42", checked_at: at }])] }, t.ctx);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [train("16526", "22:00", [{ class: "3A", status: "WL 4", checked_at: "2026-12-20T11:00:00Z" }])] }, t.ctx);
    const o = (await t.route()).options[t.leg.id][0];
    expect(o.availability_line).toBe("3A: WL 4 · checked 1h ago");
  });

  it("the find-options job is told to check availability per class for the travel date, and to say when it could not", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "flock.app.json"), "utf8"));
    const job = app.agentInterface.intents.find((i: any) => i.name === "find-options").instructions as string;
    for (const w of ["availability", "class", "AVAILABLE-n", "RAC", "WL", "REGRET", "fare", "checked_at", "classes that fit this family", "could not be read"]) expect(job).toContain(w);
    expect(app.agentInterface.instructions).toContain("availability");
  });

  it("the options news names each train leg's best availability, not just the times", async () => {
    const t = await boot();
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [
      train("16526", "22:00", [{ class: "3A", status: "AVAILABLE-42", checked_at: at }, { class: "2A", status: "GNWL 12", checked_at: at }]),
      train("1", "06:00", [{ class: "3A", status: "WL 20", checked_at: at }]),
    ] }, t.ctx);
    const r = await t.route();
    expect((optionsNews(r.rows, r.options, { travellers: 3, spans: r.stops, now: NOW })!.for_each_part as any[])[0].options).toEqual([
      { name: "Express 16526", leaves: "2026-12-25 22:00", price: "₹1,333 per person", seats: "3A Available 42 (checked 2h ago)" },
      { name: "Express 1", leaves: "2026-12-25 06:00", price: "₹1,333 per person", seats: "3A WL 20 (checked 2h ago)" },
    ]);
  });

  it("review TP-5: within a row, the current find's options come before an older find's (stale) ones", async () => {
    const t = await boot();
    const legBack = (await t.route()).rows.filter((r: any) => r.type === "leg")[1];
    const back = (n: string, d: string) => ({ ...train(n, "15:00", [{ class: "3A", status: "AVAILABLE-9", checked_at: at }]), trip: { ...train(n, "15:00").trip, from: "VAK", to: "SBC", depart_at: `${d}T15:00`, arrive_at: `${d}T23:00` } });
    await t.ops.add_candidates({ row_id: legBack.id, for_dates: "2026-12-29", items: [back("A1", "2026-12-29"), back("A2", "2026-12-29")] }, t.ctx);
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Varkala", nights: 3 }, t.ctx)) as any).ok).toBe(true);
    await t.ops.add_candidates({ row_id: legBack.id, for_dates: "2026-12-28", items: [back("B1", "2026-12-28"), back("B2", "2026-12-28")] }, t.ctx);
    const opts = (await t.route()).options[legBack.id];
    expect(opts.map((o: any) => [o.trip.number, o.stale])).toEqual([["B1", false], ["B2", false], ["A1", true], ["A2", true]]);
  });

  it("live 35895 card: one chip per class, the family's classes first, coloured by status, fare when known; a headline when no fitting class has seats", async () => {
    const t = await boot();
    expect(((await t.ops.set_brief({ train_classes: ["3A", "2A"] }, t.ctx)) as any).ok).toBe(true);
    const now = "2026-12-20T12:00:00Z";
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [
      { ...train("06555", "22:00", [{ class: "SL", status: "WL 74", fare: 1695, checked_at: now }, { class: "3A", status: "WL 58", fare: 4485, checked_at: now }, { class: "2A", status: "WL 41", fare: 6400, checked_at: now }, { class: "1A", status: "AVAILABLE-2", checked_at: now }]), name: "SMVB TVCN Special (06555)" },
    ] }, t.ctx);
    const o = (await t.route()).options[t.leg.id][0];
    expect(o.seats).toEqual([
      { class: "3A", label: "3A · WL 58", tone: "wl", fare: "₹4,485" },
      { class: "2A", label: "2A · WL 41", tone: "wl", fare: "₹6,400" },
      { class: "SL", label: "SL · WL 74", tone: "wl", fare: "₹1,695" },
      { class: "1A", label: "1A · Avl 2", tone: "ok" },
    ]);
    expect(o.seats_tag).toBe("Waitlisted");
    expect(o.seats_age).toBe("checked just now");
  });
  it("the tag reads No seats when every fitting class is closed; none when one has seats", async () => {
    const t = await boot();
    const now = "2026-12-20T12:00:00Z";
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-12-25", items: [
      train("1", "06:00", [{ class: "3A", status: "REGRET", checked_at: now }, { class: "2A", status: "NOT AVAILABLE", checked_at: now }]),
      train("2", "07:00", [{ class: "3A", status: "RAC 4", checked_at: now }]),
    ] }, t.ctx);
    const opts = (await t.route()).options[t.leg.id];
    const by = (n: string) => opts.find((x: any) => x.trip.number === n);
    expect(by("1").seats_tag).toBe("No seats");
    expect(by("1").seats.map((x: any) => [x.label, x.tone])).toEqual([["3A · Regret", "closed"], ["2A · No seats", "closed"]]);
    expect(by("2").seats_tag ?? null).toBeNull();
    expect(by("2").seats[0]).toEqual({ class: "3A", label: "3A · RAC 4", tone: "rac" });
  });
});
