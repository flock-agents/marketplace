// Task 19: a placed thing to do moved to another time (the card's time editor, or a drag): one op with the placing checks.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "../route/routes";
import { daysRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { activities } from "../search/schema";
import { checkAt } from "./move";
import { eq } from "drizzle-orm";

const TWO = { start: { place: "Home", date: "2026-10-28" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }], end: { place: "Home", date: "2026-11-03" } };

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-move-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit, {});
  daysRoutes(hono, kit, {});
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  expect(await ops.set_route(TWO as any, ctx)).toMatchObject({ ok: true });
  kit.db.delete(activities).run();
  const send = (path: string, body?: unknown) => hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", "x-flock-user": "u1" }, body: JSON.stringify(body ?? {}) });
  const view = (await (await hono.request("/api/route")).json()) as any;
  const bud = view.rows.find((r: any) => r.place === "Budapest").id as string;
  const add = (o: Record<string, unknown>) => (kit.db.insert(activities).values({ source: "agent", status: "kept", stop_id: bud, updated_by: "t", ...o } as any).returning().get() as { id: string }).id;
  const row = (id: string) => kit.db.select().from(activities).all().find((a: any) => a.id === id) as any;
  const days = async () => (await (await hono.request(`/api/days/${bud}`)).json()) as any;
  const log = () => (kit.db.select().from(schema.change_log).all() as any[]).map((r) => JSON.parse(r.what));
  return { kit, send, add, row, days, log, bud };
};

describe("checkAt: the placing checks for one time", () => {
  const base = { days: ["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31"], firstDay: "2026-10-28", lastDay: "2026-10-31" };
  it("a place that closes after midnight is open till then, also in the small hours after; closed is still closed", () => {
    // 2026-10-29 is a Thursday.
    const bar = { id: "x", name: "Bar", opening: { thu: ["18:00", "02:00"], fri: null, sat: ["18:00", "00:00"] } } as any;
    const at = (day: string, start: string, end: string) => checkAt({ ...base, a: bar, day, start, end, items: [] });
    expect(at("2026-10-29", "20:00", "22:00")).toEqual({ ok: true });
    expect(at("2026-10-29", "17:00", "19:00")).toEqual({ ok: false, say: "Open 18:00–02:00 on Thursdays." });
    expect(at("2026-10-30", "00:30", "01:30")).toEqual({ ok: true });   // still Thursday night's opening
    expect(at("2026-10-30", "01:30", "02:30")).toEqual({ ok: false, say: "Closed on Fridays." });
    expect(at("2026-10-30", "20:00", "21:00")).toEqual({ ok: false, say: "Closed on Fridays." });
    expect(at("2026-10-31", "21:00", "23:30")).toEqual({ ok: true });   // closes at midnight
  });
  it("a place that is always open takes a plan across midnight, or for a whole day", () => {
    const daily = (h: [string, string]) => ({ id: "x", name: "Beach", opening: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, h])) }) as any;
    const at = (h: [string, string], start: string, end: string | number) => checkAt({ ...base, a: daily(h), day: "2026-10-29", start, end, items: [] });
    for (const h of [["00:00", "00:00"], ["00:00", "24:00"], ["09:00", "09:00"]] as [string, string][]) {
      expect(at(h, "03:00", "04:00")).toEqual({ ok: true });
      expect(at(h, "08:00", "10:00")).toEqual({ ok: true });
      expect(at(h, "23:00", 25 * 60)).toEqual({ ok: true });
      expect(at(h, "08:00", 32 * 60)).toEqual({ ok: true });
    }
    expect(at(["09:00", "17:00"], "16:00", 33 * 60)).toEqual({ ok: false, say: "Open 09:00–17:00 on Thursdays." });
    expect(at(["18:00", "02:00"], "23:00", 27 * 60)).toEqual({ ok: false, say: "Open 18:00–02:00 on Thursdays." });
  });
  it("the way before is measured from the thing that ended last, not the one that started last", () => {
    const items = [
      { id: "f", name: "Function", start: "12:30", end: "16:30", lat: 47.6, lng: 19.3 },
      { id: "c", name: "Check-in", start: "13:00", end: "13:15", lat: 47.5, lng: 19.05 },
    ] as any;
    const say = (checkAt({ ...base, a: { id: "x", name: "Tea", lat: 47.5, lng: 19.05 } as any, day: "2026-10-29", start: "16:30", end: "17:30", items }) as any).say;
    expect(say).toStartWith("Too soon after Function: it ends at 16:30");
  });
  it("a plan that runs past midnight holds its whole evening, and is named with its own end", () => {
    const items = [{ id: "p", name: "Party", day: "2026-10-29", start: "20:00", end: "01:00" }] as any;
    expect(checkAt({ ...base, a: { id: "x", name: "Walk" } as any, day: "2026-10-29", start: "21:00", end: "22:00", items })).toEqual({ ok: false, say: "Clashes with Party 20:00–01:00." });
    expect(checkAt({ ...base, a: { id: "x", name: "Walk" } as any, day: "2026-10-29", start: "18:00", end: "19:00", items })).toEqual({ ok: true });
  });
  const nemo = { id: "n", name: "NEMO", day: "2026-10-29", start: "12:00", end: "14:00" };
  it("fits a free time", () => {
    expect(checkAt({ ...base, a: { id: "x", name: "Vondelpark" }, day: "2026-10-29", start: "15:00", end: "16:00", items: [nemo] })).toEqual({ ok: true });
  });
  it("refuses a clash with the plain sentence", () => {
    expect(checkAt({ ...base, a: { id: "x", name: "Vondelpark" }, day: "2026-10-29", start: "13:00", end: "14:30", items: [nemo] })).toEqual({ ok: false, say: "Clashes with NEMO 12:00–14:00." });
  });
  it("refuses a day it is closed, and a time outside its hours", () => {
    const a = { id: "x", name: "Rijksmuseum", opening: { thu: null, fri: ["09:00", "17:00"] as [string, string] } };
    expect(checkAt({ ...base, a, day: "2026-10-29", start: "10:00", end: "12:00", items: [] })).toEqual({ ok: false, say: "Closed on Thursdays." });
    expect(checkAt({ ...base, a, day: "2026-10-30", start: "16:00", end: "18:00", items: [] })).toEqual({ ok: false, say: "Open 09:00–17:00 on Fridays." });
  });
  it("leaves the way from the thing before and to the thing after", () => {
    const near = { id: "x", name: "Basilica", lat: 47.5, lng: 19.05 };
    const far = { ...nemo, lat: 47.6, lng: 19.3 };
    const r = checkAt({ ...base, a: near, day: "2026-10-29", start: "14:00", end: "15:00", items: [far] });
    expect(r.ok).toBe(false);
    expect((r as any).say).toMatch(/^Too soon after NEMO: it ends at 14:00 and the way takes \d+ min\.$/);
  });
  it("keeps to the stay: after check-in on the arrival day, before check-out on the leaving day; never another stop's day", () => {
    const a = { id: "x", name: "Walk" };
    expect(checkAt({ ...base, a, day: "2026-10-28", start: "10:00", end: "11:00", items: [], arriveAt: "14:20" })).toEqual({ ok: false, say: "You arrive at 14:20 and check in at 15:20 that day." });
    expect(checkAt({ ...base, a, day: "2026-10-31", start: "11:00", end: "12:00", items: [], departAt: "12:00" })).toEqual({ ok: false, say: "Check-out is at 09:30 that day." });
    expect(checkAt({ ...base, a, day: "2026-11-02", start: "10:00", end: "11:00", items: [] })).toEqual({ ok: false, say: "That day is not in this stop." });
    expect(checkAt({ ...base, a, day: "2026-10-29", start: "11:00", end: "10:00", items: [] })).toEqual({ ok: false, say: "The end is before the start." });
  });
});

describe("POST /api/activities/:id/at", () => {
  it("moves a placed thing to a new day and time, keeping its length unless an end is sent; logs it as the person's", async () => {
    const t = await boot();
    const id = t.add({ name: "Vondelpark", day: "2026-10-29", start: "17:00", end: "18:00" });
    const r = (await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-30", start: "10:00" })).json()) as any;
    expect(r).toEqual({ ok: true });
    expect(t.row(id)).toMatchObject({ day: "2026-10-30", start: "10:00", end: "11:00" });
    expect(t.log().at(-1)).toMatchObject({ op: "move_time", activity: id, day: "2026-10-30", start: "10:00", end: "11:00" });
    await t.send(`/api/activities/${id}/at`, { day: "2026-10-30", start: "10:00", end: "12:30" });
    expect(t.row(id)).toMatchObject({ start: "10:00", end: "12:30" });
  });
  it("refuses what does not fit with the card's sentence, and moves nothing", async () => {
    const t = await boot();
    t.add({ name: "NEMO", day: "2026-10-29", start: "12:00", end: "14:00" });
    const id = t.add({ name: "Vondelpark", day: "2026-10-29", start: "17:00", end: "18:00" });
    const res = await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "13:00" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).say).toBe("Clashes with NEMO 12:00–14:00.");
    expect(t.row(id)).toMatchObject({ start: "17:00" });
  });
  it("a booked thing may move, but its card says the ticket is for the old time (until it is back)", async () => {
    const t = await boot();
    const id = t.add({ name: "Parliament tour", day: "2026-10-29", start: "10:00", end: "11:00", booked: "2 tickets · €24" });
    const r = (await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-30", start: "15:00" })).json()) as any;
    expect(r).toEqual({ ok: true, warning: "Your ticket is for Thu 29 Oct 10:00." });
    const line = (await t.days()).lines.find((l: any) => l.id === id);
    expect(line.ticket_note).toBe("Your ticket is for Thu 29 Oct 10:00.");
    await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "10:00" });
    expect((await t.days()).lines.find((l: any) => l.id === id).ticket_note).toBeUndefined();
  });
  it("a move never changes how long a thing is: one that runs past midnight keeps its whole length, and one may now end past it", async () => {
    const t = await boot();
    const at = async (id: string, v: object) => (await (await t.send(`/api/activities/${id}/at`, v)).json()) as any;
    const party = t.add({ name: "Party", day: "2026-10-29", start: "20:00", end: "01:00" });
    expect(await at(party, { day: "2026-10-30", start: "18:00" })).toEqual({ ok: true });
    expect(t.row(party)).toMatchObject({ day: "2026-10-30", start: "18:00", end: "23:00" });
    await at(party, { day: "2026-10-29", start: "21:00" });
    expect(t.row(party)).toMatchObject({ day: "2026-10-29", start: "21:00", end: "02:00" });
    await at(party, { day: "2026-10-29", start: "19:00" });
    expect(t.row(party)).toMatchObject({ start: "19:00", end: "00:00" });
    const dinner = t.add({ name: "Dinner", day: "2026-10-30", start: "19:00", end: "21:00" });
    await at(dinner, { day: "2026-10-30", start: "23:00" });
    expect(t.row(dinner)).toMatchObject({ start: "23:00", end: "01:00" });
    await at(dinner, { day: "2026-10-30", start: "19:00" });
    expect(t.row(dinner)).toMatchObject({ start: "19:00", end: "21:00" });
    const show = t.add({ name: "Show", day: "2026-10-30", start: "21:30", end: null, duration_min: 240 });
    await at(show, { day: "2026-10-30", start: "22:00" });
    expect(t.row(show)).toMatchObject({ start: "22:00", end: "02:00" });
  });
  it("a late place keeps its evening through a move, up to its closing time; a thing that takes a whole day can move too", async () => {
    const t = await boot();
    const at = async (id: string, v: object) => (await (await t.send(`/api/activities/${id}/at`, v)).json()) as any;
    const club = t.add({ name: "Club", day: "2026-10-29", start: "20:00", end: "23:00", opening: JSON.stringify({ thu: ["18:00", "02:00"], fri: ["18:00", "02:00"] }) });
    expect(await at(club, { day: "2026-10-30", start: "22:30" })).toEqual({ ok: true });
    expect(t.row(club)).toMatchObject({ day: "2026-10-30", start: "22:30", end: "01:30" });
    expect(await at(club, { day: "2026-10-30", start: "23:30" })).toMatchObject({ say: "Open 18:00–02:00 on Fridays." });
    const trek = t.add({ name: "Trek", day: "2026-10-29", start: "06:00", end: null, duration_min: 1440 });
    expect(await at(trek, { day: "2026-10-29", start: "08:00" })).toEqual({ ok: true });
    expect(t.row(trek)).toMatchObject({ start: "08:00", end: null, duration_min: 1440 });
  });
  it("a typed end: past midnight only for a thing that already runs past it; an end before the start is still refused", async () => {
    const t = await boot();
    const at = async (id: string, v: object) => (await (await t.send(`/api/activities/${id}/at`, v)).json()) as any;
    const party = t.add({ name: "Party", day: "2026-10-29", start: "20:00", end: "01:00" });
    expect(await at(party, { day: "2026-10-29", start: "20:00", end: "02:00" })).toEqual({ ok: true });
    expect(t.row(party)).toMatchObject({ start: "20:00", end: "02:00" });
    const walk = t.add({ name: "Walk", day: "2026-10-30", start: "10:00", end: "11:00" });
    expect(await at(walk, { day: "2026-10-30", start: "11:00", end: "10:00" })).toMatchObject({ say: "The end is before the start." });
    expect(t.row(walk)).toMatchObject({ start: "10:00", end: "11:00" });
    for (const start of ["24:00", "25:00", "10:75"]) expect((await t.send(`/api/activities/${walk}/at`, { day: "2026-10-30", start })).status).toBe(400);
    expect(t.row(walk)).toMatchObject({ start: "10:00", end: "11:00" });
  });
  it("moved over an evening, a late thing clashes with what is kept there and moves the app's own suggestions out of its way", async () => {
    const t = await boot();
    const party = t.add({ name: "Party", day: "2026-10-29", start: "20:00", end: "01:00" });
    const idea = t.add({ name: "Night walk", status: "suggested", day: "2026-10-30", start: "22:00", end: "23:00" });
    await t.send(`/api/activities/${party}/at`, { day: "2026-10-30", start: "20:30" });
    expect(t.row(party)).toMatchObject({ day: "2026-10-30", start: "20:30", end: "01:30" });
    expect(t.row(idea).start === "22:00" && t.row(idea).day === "2026-10-30").toBe(false);
    t.add({ name: "Opera", day: "2026-10-31", start: "22:00", end: "23:00" });
    const res = await t.send(`/api/activities/${party}/at`, { day: "2026-10-31", start: "20:30" });
    expect(((await res.json()) as any).say).toBe("Clashes with Opera 22:00–23:00.");
  });
  it("refuses an idea that is not placed (it is added to a day with Add to a day)", async () => {
    const t = await boot();
    const id = t.add({ name: "Loose idea", status: "suggested" });
    expect((await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "10:00" })).status).toBe(409);
  });
});

describe("task 21: drops resolved by the server, and the app's own suggestions give way", () => {
  it("after a card: starts when it ends plus the way from it to the moved thing (to 5 min)", async () => {
    const t = await boot();
    const nemo = t.add({ name: "NEMO", day: "2026-10-29", start: "12:00", end: "14:00", lat: 47.5, lng: 19.05 });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "09:00", end: "10:00", lat: 47.6, lng: 19.3 });
    const r = (await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", after: nemo })).json()) as any;
    expect(r.ok).toBe(true);
    const s = t.row(id).start as string;
    expect(s > "14:00").toBe(true);
    expect(Number(s.slice(3)) % 5).toBe(0);
    expect(t.row(id)).toMatchObject({ day: "2026-10-29", end: `${String(Number(s.slice(0, 2)) + 1).padStart(2, "0")}:${s.slice(3)}` });
  });
  it("before a day's first card: ends the way before it starts", async () => {
    const t = await boot();
    const nemo = t.add({ name: "NEMO", day: "2026-10-29", start: "12:00", end: "14:00" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "09:00", end: "10:00" });
    expect(((await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", before: nemo })).json()) as any).ok).toBe(true);
    expect(t.row(id)).toMatchObject({ day: "2026-10-29", start: "11:00", end: "12:00" });
  });
  it("the app's own suggestion (not kept, not booked) is no clash for the person's move; a kept thing still is", async () => {
    const t = await boot();
    t.add({ name: "Zoo", status: "suggested", day: "2026-10-29", start: "10:00", end: "11:30" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "09:00", end: "10:00" });
    expect(((await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "10:30" })).json()) as any).ok).toBe(true);
    t.add({ name: "Bath", status: "kept", day: "2026-10-31", start: "09:00", end: "11:00" });
    const res = await t.send(`/api/activities/${id}/at`, { day: "2026-10-31", start: "10:00" });
    expect(((await res.json()) as any).say).toBe("Clashes with Bath 09:00–11:00.");
  });
});

describe("task 21 review I1: a suggestion that gives way never stays under the moved card", () => {
  const overlaps = (rows: any[], day: string) => {
    const on = rows.filter((a) => a.day === day && a.start && a.status !== "rejected").map((a) => [a.start, a.end] as [string, string]).sort();
    return on.some((x, i) => i > 0 && on[i - 1][1] > x[0]);
  };
  it("the Zoo 10:00–11:30 suggestion moves to a free slot (or the list) when Basilica moves to 10:30", async () => {
    const t = await boot();
    const zoo = t.add({ name: "Zoo", status: "suggested", day: "2026-10-29", start: "10:00", end: "11:30" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "09:00", end: "10:00" });
    expect(((await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "10:30" })).json()) as any).ok).toBe(true);
    const z = t.row(zoo);
    expect(z.day === null || !(z.day === "2026-10-29" && z.start < "11:30" && z.end > "10:30")).toBe(true);
    expect(overlaps(t.kit.db.select().from(activities).all() as any[], "2026-10-29")).toBe(false);
    if (z.day) expect(z.stop_id).toBe(t.bud);
  });
  it("a suggestion the person moved earlier gives way too", async () => {
    const t = await boot();
    const zoo = t.add({ name: "Zoo", status: "suggested", day: "2026-10-30", start: "14:00", end: "15:30" });
    await t.send(`/api/activities/${zoo}/at`, { day: "2026-10-29", start: "10:00" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "09:00", end: "10:00" });
    expect(((await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", start: "10:00" })).json()) as any).ok).toBe(true);
    expect(overlaps(t.kit.db.select().from(activities).all() as any[], "2026-10-29")).toBe(false);
  });
  it("with no free slot left in the stop it goes back to Ideas not placed yet, keeping its stop", async () => {
    const t = await boot();
    for (const d of ["2026-10-29", "2026-10-30"]) t.add({ name: `Fill ${d}`, day: d, start: "07:00", end: "23:00" });
    const zoo = t.add({ name: "Zoo", status: "suggested", day: "2026-10-29", start: "07:00", end: "08:00" });
    // The fill blocks everything; Basilica sits on the arrival day and moves over the Zoo's time on a day it can be placed nowhere else.
    t.kit.db.update(activities).set({ day: "2026-10-31", start: "07:00", end: "08:00" } as any).where(eq(activities.id, zoo)).run();
    const id = t.add({ name: "Basilica", day: "2026-10-28", start: "20:00", end: "21:00" });
    const r = (await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-31", start: "07:00" })).json()) as any;
    expect(r.ok).toBe(true);
    expect(t.row(zoo)).toMatchObject({ day: null, start: null, stop_id: t.bud });
  });
});

describe("task 21 review: drops never start before 07:00 unless the card above already does", () => {
  it("before an 07:30 card, a one-hour thing would start 06:30: it is held at 07:00, which clashes, so it is refused", async () => {
    const t = await boot();
    const nemo = t.add({ name: "NEMO", day: "2026-10-29", start: "07:30", end: "09:00" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "10:00", end: "11:00" });
    const res = await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", before: nemo });
    expect(res.status).toBe(409);
    expect(t.row(id)).toMatchObject({ day: "2026-10-30", start: "10:00" });
  });
  it("after a card that itself starts before 07:00, the early start stands", async () => {
    const t = await boot();
    const early = t.add({ name: "Sunrise walk", day: "2026-10-29", start: "05:30", end: "06:00" });
    const id = t.add({ name: "Basilica", day: "2026-10-30", start: "10:00", end: "11:00" });
    expect(((await (await t.send(`/api/activities/${id}/at`, { day: "2026-10-29", after: early })).json()) as any).ok).toBe(true);
    expect(t.row(id).start).toBe("06:00");
  });
});
