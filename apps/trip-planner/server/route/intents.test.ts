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
import { routeRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { answeringFinds } from "./test-find";
import { setBrief } from "../search/brief";
import type { RouteRow } from "./types";

const EUROPE = {
  start: { place: "Home", date: "2026-10-28" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 2 }],
  end: { place: "Home", date: "2026-11-02" },
};

const boot = async (clock = { now: new Date("2026-10-01T10:00:00Z") }) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-intents-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, unknown> }[] = [];
  routeRoutes(hono, kit, { intent: async (name, payload) => { sent.push({ name, payload }); return { ok: true }; }, now: () => clock.now });
  // A job's answer comes for a find: each add_candidates for a row opens one first (spec rev 3 §5).
  const ops = answeringFinds(kit, agentOps(() => hono));
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const route = async () => (await (await send("GET", "/api/route")).json()) as { rows: RouteRow[]; options: Record<string, { id: string; stale: boolean }[]> };
  setBrief(kit, { adults: 2 }, "app");
  await ops.set_route(EUROPE as any, ctx);
  const rows = (await route()).rows;
  const legs = rows.filter((r) => r.type === "leg");
  const stop = (p: string) => rows.find((r) => r.place === p)!;
  const set = (id: string, patch: Record<string, unknown>) => kit.db.update(schema.route_rows).set(patch as any).where(eq(schema.route_rows.id, id)).run();
  const status = async (id: string) => (await route()).rows.find((r) => r.id === id)!.status;
  let n = 0;
  const booking = (kind = "stay") => (kit.db.insert(schema.bookings).values({ kind, provider: "P", ref: `R${++n}`, key: `p:r${n}`, updated_by: "app" } as any).returning().get() as { id: string }).id;
  return { kit, hono, ops, ctx, send, route, sent, legs, stop, set, status, clock, booking };
};

const train = (depart: string, arrive: string, price = 5000) => ({
  kind: "train", name: `RJ ${depart.slice(11, 13)}`,
  offer: { url: `https://www.regiojet.com/${depart}`, price_total: price, site: "regiojet" },
  trip: { number: "RJ 1", carrier: "RegioJet", from: "Budapest", to: "Prague", depart_at: depart, arrive_at: arrive, stops: 0, duration_min: 420 },
});

describe("row buttons ask the agent", () => {
  it("find on a leg sends find-options with the leg's places, date and travellers, and the row turns searching", async () => {
    const t = await boot();
    setBrief(t.kit, { adults: 2, children_ages: [6] }, "app");
    const res = await t.send("POST", `/api/route/${t.legs[0].id}/find`);
    expect(res.status).toBe(200);
    expect(t.sent).toEqual([{ name: "find-options", payload: {
      row_id: t.legs[0].id, from: "Home", to: "Budapest", date: "2026-10-28", travellers: { adults: 2, children_ages: [6] }, keep_nights: 3, currency: "INR", for_dates: "2026-10-28", likes: { brief: {} },
    } }]);
    expect(await t.status(t.legs[0].id)).toBe("searching");
    const row = t.kit.db.select().from(schema.route_rows).where(eq(schema.route_rows.id, t.legs[0].id)).get() as any;
    expect(row.deadline_at).toBe("2026-10-01T10:10:00.000Z");
  });

  it("find on a row still searching says so, and sends nothing again", async () => {
    const t = await boot();
    expect((await t.send("POST", `/api/route/${t.legs[0].id}/find`)).status).toBe(200);
    const res = await t.send("POST", `/api/route/${t.legs[0].id}/find`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).say).toBe("Still searching. Options will show here.");
    expect(t.sent).toHaveLength(1);
    t.set(t.legs[0].id, { status: "book" }); t.set(t.legs[1].id, { status: "done" });
    const bud = t.stop("Budapest");
    expect((await t.send("POST", `/api/route/${bud.id}/find`)).status).toBe(200);
    expect(((await (await t.send("POST", `/api/route/${bud.id}/find`)).json()) as any).say).toBe("Still searching. Stays will show here.");
  });

  it("a find that found nothing reports back: add_candidates with no items and a note takes the row to todo with the note; Find again clears it", async () => {
    const t = await boot();
    const id = t.legs[0].id;
    await t.send("POST", `/api/route/${id}/find`);
    const res = await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-28", items: [], note: "No direct trains or flights on 28 Oct" }, t.ctx) as any;
    expect(res).toMatchObject({ ok: true, added: 0, status: "todo" });
    const row = (await t.route()).rows.find((r) => r.id === id) as any;
    expect(row).toMatchObject({ status: "todo", none_found: "No direct trains or flights on 28 Oct", deadline_at: null });
    expect((await t.send("POST", `/api/route/${id}/find`)).status).toBe(200);
    expect((await t.route()).rows.find((r) => r.id === id)).toMatchObject({ status: "searching", none_found: null });
  });

  it("nothing found with no note still leaves searching; an unanswered row too; options found later clear the note", async () => {
    const t = await boot();
    const id = t.legs[0].id;
    await t.send("POST", `/api/route/${id}/find`);
    t.set(id, { status: "no_answer" });
    await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-28", items: [] }, t.ctx);
    expect((await t.route()).rows.find((r) => r.id === id)).toMatchObject({ status: "todo", none_found: "" });
    await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    expect((await t.route()).rows.find((r) => r.id === id)).toMatchObject({ status: "options", none_found: null });
  });

  it("the note holds only for the dates it was found for: once the row's dates move, the row reads as never searched", async () => {
    const t = await boot();
    const id = t.legs[1].id; // Budapest → Prague, 31 Oct
    t.set(id, { status: "searching" });
    await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-31", items: [], note: "No trains on 31 Oct" }, t.ctx);
    expect((await t.route()).rows.find((r) => r.id === id)).toMatchObject({ status: "todo", none_found: "No trains on 31 Oct" });
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx)) as any).ok).toBe(true);
    const row = (await t.route()).rows.find((r) => r.id === id) as any;
    expect(row.status).toBe("todo");
    expect(row.none_found ?? null).toBeNull();
  });

  it("an empty answer for dates the row no longer has, or items that were all dropped, change nothing", async () => {
    const t = await boot();
    const id = t.legs[0].id;
    await t.send("POST", `/api/route/${id}/find`);
    await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-20", items: [], note: "old" }, t.ctx);
    expect(await t.status(id)).toBe("searching");
    await t.ops.add_candidates({ row_id: id, for_dates: "2026-10-28", items: [{ kind: "train", name: "no url" }] }, t.ctx);
    expect(await t.status(id)).toBe("searching");
  });

  it("find on a stay whose legs are chosen sends find-stays with its dates", async () => {
    const t = await boot();
    t.set(t.legs[0].id, { status: "book" }); t.set(t.legs[1].id, { status: "done" });
    const bud = t.stop("Budapest");
    expect((await t.send("POST", `/api/route/${bud.id}/find`)).status).toBe(200);
    expect(t.sent[0]).toEqual({ name: "find-stays", payload: { row_id: bud.id, place: "Budapest", check_in: "2026-10-28", check_out: "2026-10-31", currency: "INR", for_dates: "2026-10-28|3", likes: { brief: {} } } });
    expect(await t.status(bud.id)).toBe("searching");
  });

  it("task 18: a stay can be searched before its legs are chosen (nothing is blocked), and reads todo, not later", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    expect(await t.status(bud.id)).toBe("todo");
    const res = await t.send("POST", `/api/route/${bud.id}/find`);
    expect(res.status).toBe(200);
    expect(t.sent[0]).toMatchObject({ name: "find-stays", payload: { row_id: bud.id, place: "Budapest", check_in: "2026-10-28", check_out: "2026-10-31", currency: "INR" } });
    expect(await t.status(bud.id)).toBe("searching");
  });
  it("task 18: Find works on any row in any order: the last leg first, then a middle stay", async () => {
    const t = await boot();
    const last = t.legs[t.legs.length - 1];
    expect((await t.send("POST", `/api/route/${last.id}/find`)).status).toBe(200);
    expect((await t.send("POST", `/api/route/${t.stop("Prague").id}/find`)).status).toBe(200);
    expect(t.sent.map((x) => x.name)).toEqual(["find-options", "find-stays"]);
  });

  it("book sends the chosen candidate and seller; the row turns booking", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-31T09:00", "2026-10-31T16:00", 4200)] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    expect(((await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id })).json()) as any).ok).toBe(true);
    expect(await t.status(leg.id)).toBe("book");
    const res = await t.send("POST", `/api/route/${leg.id}/book`, { seller: "regiojet" });
    expect(res.status).toBe(200);
    expect(t.sent).toEqual([{ name: "book", payload: { row_id: leg.id, candidate_id: cand.id, seller: "regiojet", price: 4200, currency: "INR", date: "2026-10-31", travellers: { adults: 2, children_ages: [] } } }]);
    expect(await t.status(leg.id)).toBe("booking");
    // The agent records the booking on the row: it is done.
    expect(((await t.ops.row_booked({ row_id: leg.id, booking_id: t.booking("train") }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(leg.id)).toBe("done");
  });

  it("rev 3: add_candidates for a row with no find out is refused, whatever its dates; a find's answer is taken, a late one stale", async () => {
    const t = await boot();
    const leg = t.legs[1];
    const raw = agentOps(() => t.hono);
    for (const for_dates of ["2026-10-31", "2026-10-30"]) {
      const r = await raw.add_candidates({ row_id: leg.id, for_dates, items: [train(`${for_dates}T09:00`, `${for_dates}T16:00`)] }, t.ctx) as any;
      expect(r.code).toBe("APP_REFUSED");
      expect(r.error).toContain("call find");
    }
    expect(await t.status(leg.id)).toBe("todo");
    expect((await t.route()).options[leg.id] ?? []).toEqual([]);
    // A Find's answer for the dates it was sent with is kept, stale, once the row's dates are others.
    t.kit.sqlite.prepare("UPDATE route_rows SET status = 'searching' WHERE id = ?").run(leg.id);
    await raw.add_candidates({ row_id: leg.id, for_dates: "2026-10-30", items: [train("2026-10-30T09:00", "2026-10-30T16:00")] }, t.ctx);
    expect((await t.route()).options[leg.id].map((o) => o.stale)).toEqual([true]);
    await raw.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-31T09:00", "2026-10-31T16:00")] }, t.ctx);
    expect(await t.status(leg.id)).toBe("options");
    // Options read in the app's ranked order: the ones for the row's dates first, the stale one after (2026-11-30).
    expect((await t.route()).options[leg.id].map((o) => o.stale)).toEqual([false, true]);
  });

  it("options added for a row are deduped and ranked within that row only", async () => {
    const t = await boot();
    const leg = t.legs[1], other = t.legs[0];
    const o = (dep: string, price: number) => train(`2026-10-31T${dep}`, "2026-10-31T16:00", price);
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [o("09:00", 4200)] }, t.ctx);
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [o("09:00", 3900), o("11:00", 5000)] }, t.ctx);
    await t.ops.add_candidates({ row_id: other.id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00", 4200)] }, t.ctx);
    const opts = (await t.route()).options;
    expect(opts[leg.id].length).toBe(2);
    expect(opts[other.id].length).toBe(1);
    const rows = t.kit.db.select().from(schema.candidates).where(eq(schema.candidates.row_id, leg.id)).all() as any[];
    expect(rows.every((r) => r.state !== "new")).toBe(true);
  });

  it("adding options keeps the family's verdicts, and dropped options are not listed", async () => {
    const t = await boot();
    const leg = t.legs[1];
    const o = (dep: string, price: number) => train(`2026-10-31T${dep}`, "2026-10-31T16:00", price);
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [o("09:00", 4200), o("10:00", 4300)] }, t.ctx);
    const rows = () => t.kit.db.select().from(schema.candidates).where(eq(schema.candidates.row_id, leg.id)).orderBy(schema.candidates.created_at).all() as any[];
    const [a, b] = rows();
    t.kit.db.update(schema.candidates).set({ state: "shortlisted" }).where(eq(schema.candidates.id, a.id)).run();
    t.kit.db.update(schema.candidates).set({ state: "rejected" }).where(eq(schema.candidates.id, b.id)).run();
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [o("11:00", 4000), o("12:00", 4100)] }, t.ctx);
    const now = new Map(rows().map((r) => [r.id, r.state]));
    expect(now.get(a.id)).toBe("shortlisted");
    expect(now.get(b.id)).toBe("rejected");
    expect(now.size).toBe(4);
    const dropped = rows().find((r) => r.id !== a.id && r.id !== b.id)!;
    t.kit.db.update(schema.candidates).set({ state: "dropped" }).where(eq(schema.candidates.id, dropped.id)).run();
    const listed = (await t.route()).options[leg.id].map((x: any) => x.id);
    expect(listed).not.toContain(dropped.id);
    expect(listed).toContain(a.id);
  });

  it("a row past its deadline reads no_answer on GET /api/route", async () => {
    const t = await boot();
    await t.send("POST", `/api/route/${t.legs[0].id}/find`);
    t.clock.now = new Date("2026-10-01T10:09:00Z");
    expect(await t.status(t.legs[0].id)).toBe("searching");
    t.clock.now = new Date("2026-10-01T10:11:00Z");
    expect(await t.status(t.legs[0].id)).toBe("no_answer");
    // Asking again from no_answer searches again.
    expect((await t.send("POST", `/api/route/${t.legs[0].id}/find`)).status).toBe(200);
    expect(await t.status(t.legs[0].id)).toBe("searching");
  });

  it("on confirm, a chosen stay still to book whose nights moved turns book and is named in recheck", async () => {
    const t = await boot();
    const pra = t.stop("Prague"), leg = t.legs[1];
    t.set(pra.id, { status: "book", chosen_id: "stay-1" });
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-30T09:00", "2026-10-30T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    const ok = (await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id })).json()) as any;
    expect(ok.recheck).toEqual([pra.id]);
    expect(await t.status(pra.id)).toBe("book");
  });

  it("row_booked refuses a booking id the app does not have", async () => {
    const t = await boot();
    const leg = t.legs[0];
    t.set(leg.id, { status: "booking", chosen_id: "c1" });
    const r = (await t.ops.row_booked({ row_id: leg.id, booking_id: "nope" }, t.ctx)) as any;
    expect(r.ok).not.toBe(true);
    expect(await t.status(leg.id)).toBe("booking");
  });

  it("a done route row with no timeline entry still counts as booked for clashes", async () => {
    const t = await boot();
    const bud = t.stop("Budapest"), leg = t.legs[1];
    t.set(bud.id, { status: "done", booking_id: t.booking() });
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-30T09:00", "2026-10-30T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    const body = (await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id })).json()) as any;
    expect(body.needsConfirm).toBe(true);
    expect(body.clashes.map((c: any) => c.booked.rowId)).toEqual([bud.id]);
  });

  it("after a Book gets no answer, Book can be pressed again", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-31T09:00", "2026-10-31T16:00", 4200)] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id });
    await t.send("POST", `/api/route/${leg.id}/book`, { seller: "regiojet" });
    t.clock.now = new Date("2026-10-01T10:11:00Z");
    expect(await t.status(leg.id)).toBe("no_answer");
    expect((await t.send("POST", `/api/route/${leg.id}/book`, { seller: "regiojet" })).status).toBe(200);
    expect(t.sent.map((x) => x.name)).toEqual(["book", "book"]);
    expect(await t.status(leg.id)).toBe("booking");
    // A late answer to the first press lands too.
    t.clock.now = new Date("2026-10-01T10:30:00Z");
    expect(((await t.ops.row_booked({ row_id: leg.id, booking_id: t.booking("train") }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(leg.id)).toBe("done");
  });

  it("changing a booked Prague→Amsterdam leg that clashes with the booked Canal House asks to confirm, then marks it clash", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Home", date: "2026-10-28" }, stops: [{ place: "Prague", nights: 2 }, { place: "Amsterdam", nights: 2 }], end: { place: "Home", date: "2026-11-02" } } as any, t.ctx);
    const rows = (await t.route()).rows;
    const leg = rows.filter((r) => r.type === "leg")[1], ams = rows.find((r) => r.place === "Amsterdam")!;
    // The leg was booked a day early (29 Oct) and the Canal House from that day.
    const legBk = t.booking("train"), stayBk = t.booking();
    t.set(leg.id, { status: "done", booking_id: legBk, depart_at: "2026-10-29T09:00", arrive_at: "2026-10-29T15:00", mode: "train" });
    t.kit.db.insert(schema.stops).values({ day: "2026-10-29", end_day: "2026-11-01", kind: "stay", title: "Canal House", place: "Amsterdam", booking_id: stayBk, updated_by: "app" } as any).run();
    t.set(ams.id, { status: "done", booking_id: stayBk });

    const first = (await (await t.send("POST", `/api/route/${leg.id}/change`)).json()) as any;
    expect(first.needsConfirm).toBe(true);
    expect(first.clashes.map((c: any) => c.say)).toEqual(["Canal House is booked from Thu 29 Oct"]);
    expect(await t.status(leg.id)).toBe("done");

    expect(((await (await t.send("POST", `/api/route/${leg.id}/change`, { confirm: true })).json()) as any).ok).toBe(true);
    const after = (await t.route()).rows;
    expect(after.find((r) => r.id === leg.id)).toMatchObject({ status: "options", booking_id: legBk, depart_at: null });
    expect(after.find((r) => r.id === ams.id)!.status).toBe("clash");
  });

  it("choose with clashes returns them and needs confirm: true; on confirm, every clashing booked row turns clash and chosen-unbooked stays turn book", async () => {
    const t = await boot();
    const bud = t.stop("Budapest"), pra = t.stop("Prague"), leg = t.legs[1];
    // Budapest's stay is booked until 31 Oct; Prague's stay is chosen and being booked.
    t.kit.db.insert(schema.stops).values({ day: "2026-10-28", end_day: "2026-10-31", kind: "stay", title: "Hotel Gellert", place: "Budapest", booking_id: "bk1", updated_by: "app" } as any).run();
    t.set(bud.id, { status: "done", booking_id: "bk1" });
    t.set(pra.id, { status: "booking", chosen_id: "stay-1" });
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-30T09:00", "2026-10-30T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];

    const first = await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id });
    const body = (await first.json()) as any;
    expect(body.needsConfirm).toBe(true);
    expect(body.clashes).toHaveLength(1);
    expect(body.clashes[0]).toMatchObject({ why: "stay_dates", say: "Hotel Gellert is booked until Sat 31 Oct" });
    expect(await t.status(leg.id)).toBe("options");
    expect(await t.status(bud.id)).toBe("done");

    const ok = (await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id, confirm: true })).json()) as any;
    expect(ok.ok).toBe(true);
    expect(ok.recheck).toEqual([]);
    expect(await t.status(leg.id)).toBe("book");
    expect(await t.status(bud.id)).toBe("clash");
    expect(await t.status(pra.id)).toBe("clash");

    // fix sends fix-clash; the row leaves clash once the agent records it booked.
    expect((await t.send("POST", `/api/route/${bud.id}/fix`)).status).toBe(200);
    expect(t.sent).toEqual([{ name: "fix-clash", payload: { row_id: bud.id, place: "Budapest", booked: { check_in: "2026-10-28", check_out: "2026-10-31" }, now: { check_in: "2026-10-28", check_out: "2026-10-30", nights: 2 } } }]);
    await t.ops.row_booked({ row_id: bud.id, booking_id: t.booking() }, t.ctx);
    expect(await t.status(bud.id)).toBe("done");
    // Prague's stay was being booked when its nights moved: it is a clash, and the agent's booking still lands.
    expect(((await t.ops.row_booked({ row_id: pra.id, booking_id: t.booking() }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(pra.id)).toBe("done");
  });

  it("change on a chosen leg returns it to options and clears its times", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-31T09:00", "2026-10-31T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id });
    expect((await t.send("POST", `/api/route/${leg.id}/change`)).status).toBe(200);
    const row = (await t.route()).rows.find((r) => r.id === leg.id)!;
    expect(row).toMatchObject({ status: "options", chosen_id: null, depart_at: null, arrive_at: null });
  });
});

describe("choices that need the person's yes beyond clashes", () => {
  it("choose that leaves a stop with no night asks to confirm, writes nothing, then goes through on confirm", async () => {
    const t = await boot();
    const leg = t.legs[1];
    // Leaving Budapest on arrival day: Budapest keeps no night.
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    const body = (await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id })).json()) as any;
    expect(body).toMatchObject({ ok: false, needsConfirm: true });
    expect(body.clashes.map((c: any) => c.kind)).toEqual(["empties_stop"]);
    expect(body.clashes[0].stopId).toBe(t.stop("Budapest").id);
    expect(await t.status(leg.id)).toBe("options");
    expect(((await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id, confirm: true })).json()) as any).ok).toBe(true);
    expect(await t.status(leg.id)).toBe("book");
  });

  it("choose that goes past the trip end asks to confirm, writes nothing, then goes through on confirm", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-11-04T09:00", "2026-11-04T16:00")] }, t.ctx);
    const cand = (await t.route()).options[leg.id][0];
    const body = (await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id })).json()) as any;
    expect(body).toMatchObject({ ok: false, needsConfirm: true });
    expect(body.clashes.map((c: any) => c.kind)).toContain("past_end");
    expect(await t.status(leg.id)).toBe("options");
    expect(((await (await t.send("POST", `/api/route/${leg.id}/choose`, { candidate_id: cand.id, confirm: true })).json()) as any).ok).toBe(true);
  });

  it("GET /api/route sends each option's chip kinds beside its chips, same order", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-31", items: [train("2026-10-31T09:00", "2026-10-31T16:00")] }, t.ctx);
    const o = (await t.route()).options[leg.id][0] as any;
    expect(o.chip_kinds).toEqual(["nights"]);
    expect(o.chip_kinds).toHaveLength(o.chips.length);
  });
});

describe("why a row is in clash", () => {
  it("GET /api/route gives a booked onward leg that the earlier leg's arrival misses a clash_say", async () => {
    const t = await boot();
    const onward = t.legs[2];
    t.set(onward.id, { status: "clash", booking_id: t.booking("train"), depart_at: "2026-10-31T10:00", arrive_at: "2026-10-31T14:00", mode: "train" });
    t.set(t.legs[1].id, { status: "book", chosen_id: "c1", depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T16:00", mode: "train" });
    const rows = ((await (await t.send("GET", "/api/route")).json()) as any).rows;
    const row = rows.find((r: any) => r.id === onward.id);
    expect(row.status).toBe("clash");
    expect(row.clash_say).toMatch(/is booked/);
    expect(rows.find((r: any) => r.id === t.legs[1].id).clash_say).toBeUndefined();
  });
});

describe("a chosen option with no sellers (a migrated leg)", () => {
  const setup = async () => {
    const t = await boot();
    const leg = t.legs[0];
    const c = t.kit.db.insert(schema.candidates).values({ row_id: leg.id, for_dates: "2026-10-28", kind: "train", name: "Old train", offers: "[]", trip: JSON.stringify({ depart_at: "2026-10-28T20:10", arrive_at: "2026-10-29T10:37" }), state: "shown", updated_by: "app" } as any).returning().get() as { id: string };
    t.set(leg.id, { status: "book", chosen_id: c.id, mode: "train", depart_at: "2026-10-28T20:10", arrive_at: "2026-10-29T10:37" });
    return { ...t, leg, chosen: c.id };
  };
  it("find is allowed, keeps the choice, and the new options land beside it", async () => {
    const t = await setup();
    expect((await t.send("POST", `/api/route/${t.leg.id}/find`)).status).toBe(200);
    expect(t.sent[0].name).toBe("find-options");
    expect(await t.status(t.leg.id)).toBe("book");
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    const r = await t.route();
    const row = r.rows.find((x) => x.id === t.leg.id)!;
    expect(row).toMatchObject({ status: "book", chosen_id: t.chosen });
    expect(r.options[t.leg.id]).toHaveLength(2);
  });
  it("a chosen option that has sellers still refuses find", async () => {
    const t = await boot();
    await t.ops.add_candidates({ row_id: t.legs[0].id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    const opt = (await t.route()).options[t.legs[0].id][0].id;
    expect((await t.send("POST", `/api/route/${t.legs[0].id}/choose`, { candidate_id: opt })).status).toBe(200);
    expect((await t.send("POST", `/api/route/${t.legs[0].id}/find`)).status).toBe(409);
  });
});

describe("find needs to know who is travelling", () => {
  it("a leg or a stay find with no adults in the brief is refused with the say, nothing sent, the row unchanged", async () => {
    const t = await boot();
    setBrief(t.kit, { adults: null }, "app");
    for (const id of [t.legs[0].id, t.stop("Budapest").id]) {
      const res = await t.send("POST", `/api/route/${id}/find`);
      expect(res.status).toBe(409);
      expect(((await res.json()) as any).say).toBe("Who's travelling? Tell me in the chat first.");
    }
    expect(t.sent).toEqual([]);
    expect(await t.status(t.legs[0].id)).toBe("todo");
  });
});

describe("Find more keeps the options (owner 2026-11-29: 'i asked for more options and it went back to this')", () => {
  const withOptions = async () => {
    const t = await boot();
    const leg = t.legs[0];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    return { ...t, leg };
  };
  it("a find on a row with options asks the agent, and the row stays options with its options listed and choosable", async () => {
    const t = await withOptions();
    expect((await t.send("POST", `/api/route/${t.leg.id}/find`)).status).toBe(200);
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
    const r = await t.route();
    expect(r.rows.find((x) => x.id === t.leg.id)!.status).toBe("options");
    expect(r.options[t.leg.id]).toHaveLength(1);
    expect(Object.keys((r as any).asks)).toEqual([`more:${t.leg.id}`]);
    // Still choosable while more are being found.
    expect((await t.send("POST", `/api/route/${t.leg.id}/choose`, { candidate_id: r.options[t.leg.id][0].id })).status).toBe(200);
  });
  it("a second Find more while the first is pending says so and sends nothing again", async () => {
    const t = await withOptions();
    expect((await t.send("POST", `/api/route/${t.leg.id}/find`)).status).toBe(200);
    const res = await t.send("POST", `/api/route/${t.leg.id}/find`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).say).toBe("Still finding more. New options will show here.");
    expect(t.sent).toHaveLength(1);
  });
  it("more options land beside the first; the ask is answered", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T11:00", "2026-10-28T18:00")] }, t.ctx);
    const r = await t.route();
    expect(r.rows.find((x) => x.id === t.leg.id)!.status).toBe("options");
    expect(r.options[t.leg.id]).toHaveLength(2);
    expect((r as any).asks).toEqual({});
  });
  it("nothing more found keeps the options, ends the wait and says no more were found", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [], note: "Nothing else that day" }, t.ctx);
    const r = await t.route();
    expect(r.rows.find((x) => x.id === t.leg.id)!.status).toBe("options");
    expect(r.options[t.leg.id]).toHaveLength(1);
    expect(Object.keys((r as any).asks)).toEqual([`nomore:${t.leg.id}`]);
  });
  it("fix round 1 (I1): an answer that only repeats the options already shown ends the wait, with no more found", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    const r = await t.route();
    expect(r.options[t.leg.id]).toHaveLength(1);
    expect(Object.keys((r as any).asks)).toEqual([`nomore:${t.leg.id}`]);
  });
  it("fix round 1 (I1): new options end the wait with nothing to say", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T12:00", "2026-10-28T19:00")] }, t.ctx);
    expect(((await t.route()) as any).asks).toEqual({});
  });
  it("fix round 1 (I1): the deadline passing with nothing new says no more were found, for one more deadline", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    t.clock.now = new Date("2026-10-01T10:11:00Z");
    expect(Object.keys(((await t.route()) as any).asks)).toEqual([`nomore:${t.leg.id}`]);
    t.clock.now = new Date("2026-10-01T10:22:00Z");
    expect(((await t.route()) as any).asks).toEqual({});
  });
  it("fix round 1: an answer for old dates does not end the wait; a choice ends it", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-01", items: [] }, t.ctx);
    expect(Object.keys(((await t.route()) as any).asks)).toEqual([`more:${t.leg.id}`]);
    const opt = (await t.route()).options[t.leg.id].find((o) => !o.stale)!.id;
    expect((await t.send("POST", `/api/route/${t.leg.id}/choose`, { candidate_id: opt })).status).toBe(200);
    expect(((await t.route()) as any).asks).toEqual({});
  });
  it("fix round 2 (N4): an answer whose items all fail validation still ends the wait, with no more found; the options stay", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    const res = (await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [{ kind: "train", name: "No offer" }, { nonsense: true }] } as any, t.ctx)) as any;
    expect(res).toMatchObject({ added: 0, dropped: 2 });
    const r = await t.route();
    expect(r.rows.find((x) => x.id === t.leg.id)!.status).toBe("options");
    expect(r.options[t.leg.id]).toHaveLength(1);
    expect(Object.keys((r as any).asks)).toEqual([`nomore:${t.leg.id}`]);
  });
  it("fix round 1: a new Find more clears the old no-more-found", async () => {
    const t = await withOptions();
    await t.send("POST", `/api/route/${t.leg.id}/find`);
    await t.ops.add_candidates({ row_id: t.leg.id, for_dates: "2026-10-28", items: [] }, t.ctx);
    expect((await t.send("POST", `/api/route/${t.leg.id}/find`)).status).toBe(200);
    expect(Object.keys(((await t.route()) as any).asks)).toEqual([`more:${t.leg.id}`]);
  });
  it("a row whose options are all for old dates searches afresh (the first-search state)", async () => {
    const t = await boot();
    const leg = t.legs[0];
    await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-28", items: [train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    t.kit.db.update(schema.candidates).set({ for_dates: "2026-10-01" } as any).where(eq(schema.candidates.row_id, leg.id)).run();
    expect((await t.send("POST", `/api/route/${leg.id}/find`)).status).toBe(200);
    expect(await t.status(leg.id)).toBe("searching");
  });
});

describe("task 18: prices in the person's currency", () => {
  it("find-options and find-stays tell the agent the currency setting (INR unless set)", async () => {
    const t = await boot();
    await t.send("POST", `/api/route/${t.legs[0].id}/find`);
    expect(t.sent[0].payload.currency).toBe("INR");
    // As the owner's PATCH /api/_app/settings would store it (the kit keeps each value as JSON).
    t.kit.sqlite.run(`INSERT INTO _settings (id, key, value, scope, created_at, updated_at, updated_by) VALUES ('s-cur', 'currency', '"EUR"', 'owner', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z', 'test')`);
    await t.send("POST", `/api/route/${t.legs[1].id}/find`);
    expect(t.sent[1].payload.currency).toBe("EUR");
  });
  it("an offer's own currency is kept and read back with the option", async () => {
    const t = await boot();
    const item = { ...train("2026-10-28T09:00", "2026-10-28T16:00", 58), offer: { url: "https://www.regiojet.com/x", price_total: 58, site: "regiojet", currency: "eur" } };
    await t.ops.add_candidates({ row_id: t.legs[0].id, for_dates: "2026-10-28", items: [item] }, t.ctx);
    expect(((await t.route()).options[t.legs[0].id][0] as any).offers[0]).toMatchObject({ price_total: 58, currency: "EUR" });
  });
  it("a bad currency code is left off; the option stays", async () => {
    const t = await boot();
    const item = { ...train("2026-10-28T09:00", "2026-10-28T16:00", 58), offer: { url: "https://www.regiojet.com/x", price_total: 58, site: "regiojet", currency: "euros!" } };
    await t.ops.add_candidates({ row_id: t.legs[0].id, for_dates: "2026-10-28", items: [item] }, t.ctx);
    const o = ((await t.route()).options[t.legs[0].id][0] as any).offers[0];
    expect(o.currency).toBeUndefined();
  });
});

describe("task 18: options carry their operator's logo", () => {
  it("a flight's from its IATA code; a train's from the operator lookup; none when unknown", async () => {
    const t = await boot();
    const hono = new Hono();
    const asked: string[] = [];
    const logos = { get: (k: string) => (k === "op:RegioJet" ? "https://upload.wikimedia.org/rj.png" : k === "iata:KL" ? "https://pics.avs.io/200/200/KL.png" : undefined),
      soon: async (keys: string[]) => { asked.push(...keys); } };
    routeRoutes(hono, t.kit, { logos, now: () => t.clock.now });
    const fly = { kind: "flight", name: "KLM KL 1401", offer: { url: "https://www.klm.com/x", price_total: 26251, site: "klm" },
      trip: { number: "KL 1401", carrier: "KLM", from: "AMS", to: "CDG", depart_at: "2026-10-28T06:55", arrive_at: "2026-10-28T08:10", stops: 0, duration_min: 75 } };
    await t.ops.add_candidates({ row_id: t.legs[0].id, for_dates: "2026-10-28", items: [fly, train("2026-10-28T09:00", "2026-10-28T16:00")] }, t.ctx);
    const opts = ((await (await hono.request("/api/route")).json()) as any).options[t.legs[0].id] as { name: string; logo: string | null }[];
    expect(opts.find((o) => o.name.startsWith("KLM"))!.logo).toBe("https://pics.avs.io/200/200/KL.png");
    expect(opts.find((o) => o.name.startsWith("RJ"))!.logo).toBe("https://upload.wikimedia.org/rj.png");
    expect(asked).toEqual(expect.arrayContaining(["iata:KL", "op:RegioJet"]));
  });
  it("fix round 1 (M4): a generic name with no carrier or service number is never looked up", async () => {
    const t = await boot();
    const hono = new Hono();
    const asked: string[] = [];
    routeRoutes(hono, t.kit, { logos: { get: () => undefined, soon: async (keys: string[]) => { asked.push(...keys); } }, now: () => t.clock.now });
    const bus = { kind: "train", name: "Night bus via Brussels 22:15", offer: { url: "https://x.example/b", price_total: 40, site: "x" } };
    await t.ops.add_candidates({ row_id: t.legs[0].id, for_dates: "2026-10-28", items: [bus] }, t.ctx);
    const opts = ((await (await hono.request("/api/route")).json()) as any).options[t.legs[0].id];
    expect(opts[0].logo).toBeNull();
    expect(asked).toEqual([]);
  });
});
