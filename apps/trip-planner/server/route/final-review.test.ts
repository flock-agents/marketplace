// The final whole-branch review's findings, each as the scenario that showed it (probes P1 to P8).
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
import { daysRoutes } from "../days/routes";
import { searchRoutes } from "../search/routes";
import { agentOps } from "../agentOps";
import { answeringFinds } from "./test-find";
import { setBrief } from "../search/brief";
import { activities } from "../search/schema";
import * as daysData from "../days/data";
import type { RouteRow } from "./types";
import { readFileSync } from "fs";

const EUROPE = {
  start: { place: "Home", date: "2026-10-28" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 2 }],
  end: { place: "Home", date: "2026-11-02" },
};

type Answer = "ok" | "refused" | "throws";
const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-final-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, unknown> }[] = [];
  const agent = { answer: "ok" as Answer };
  const clock = { now: new Date("2026-10-01T10:00:00Z") };
  // platform.agent.intent never throws: it answers {ok:false, reason} when the platform refuses.
  const intent = async (name: string, payload: Record<string, unknown>) => {
    sent.push({ name, payload });
    if (agent.answer === "throws") throw new Error("network");
    return agent.answer === "refused" ? { ok: false, reason: "not paired" } : { ok: true };
  };
  searchRoutes(hono, kit, { intent, geocode: async () => null });
  routeRoutes(hono, kit, { intent, now: () => clock.now });
  daysRoutes(hono, kit, { intent, now: () => clock.now });
  setBrief(kit, { adults: 2 }, "app");
  // A job's answer comes for a find: each add_candidates for a row opens one first (spec rev 3 §5).
  const ops = answeringFinds(kit, agentOps(() => hono));
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (method: string, path: string, body?: unknown) => (await (await send(method, path, body)).json()) as any;
  const route = async () => (await json("GET", "/api/route")) as { rows: (RouteRow & { clash_say?: string; held_dates?: string | null })[]; stops: Record<string, { from: string; to: string; nights: number }>; options: Record<string, { id: string; stale: boolean }[]> };
  expect(((await ops.set_route(EUROPE as any, ctx)) as any).ok).toBe(true);
  const rows0 = (await route()).rows;
  const legs = rows0.filter((r) => r.type === "leg");
  const stop = (p: string) => rows0.find((r) => r.place === p)!;
  const set = (id: string, patch: Record<string, unknown>) => kit.db.update(schema.route_rows).set(patch as any).where(eq(schema.route_rows.id, id)).run();
  const raw = (id: string) => kit.db.select().from(schema.route_rows).where(eq(schema.route_rows.id, id)).get() as any;
  const status = async (id: string) => (await route()).rows.find((r) => r.id === id)!.status;
  let n = 0;
  const booking = (kind = "stay") => (kit.db.insert(schema.bookings).values({ kind, provider: "P", ref: `R${++n}`, key: `p:r${n}`, updated_by: "app" } as any).returning().get() as { id: string }).id;
  const activity = (o: Record<string, unknown>) => kit.db.insert(activities).values({ name: "Castle tour", status: "kept", source: "agent", updated_by: "app", ...o } as any).returning().get() as any;
  const activityRow = (id: string) => kit.db.select().from(activities).where(eq(activities.id, id)).get() as any;
  /** Chooses the leg's only option (the leg must be in options), with confirm. */
  const chooseLeg = async (legId: string, forDates: string, depart: string, arrive: string, confirm = true) => {
    await ops.add_candidates({ row_id: legId, for_dates: forDates, items: [train(depart, arrive)] }, ctx);
    const opts = (await route()).options[legId];
    return json("POST", `/api/route/${legId}/choose`, { candidate_id: opts[opts.length - 1].id, ...(confirm && { confirm: true }) });
  };
  /** Books a stay through the buttons and the agent's row_booked: chosen, Book, booked. */
  const bookStay = async (stopId: string) => {
    const r = (await route()).stops[stopId];
    await ops.add_candidates({ row_id: stopId, for_dates: `${r.from}|${r.nights}`, items: [stay("Hotel " + stopId.slice(0, 4))] }, ctx);
    const o = (await route()).options[stopId].find((x) => !x.stale)!;
    expect((await json("POST", `/api/route/${stopId}/choose`, { candidate_id: o.id })).ok).toBe(true);
    expect((await json("POST", `/api/route/${stopId}/book`, { seller: "booking.com" })).ok).toBe(true);
    expect(((await ops.row_booked({ row_id: stopId, booking_id: booking() }, ctx)) as any).ok).toBe(true);
  };
  return { kit, ops, ctx, send, json, route, sent, agent, clock, legs, stop, set, raw, status, booking, activity, activityRow, chooseLeg, bookStay };
};

const train = (depart: string, arrive: string, price = 5000) => ({
  kind: "train", name: `RJ ${depart.slice(5, 10)} ${depart.slice(11, 13)}`,
  offer: { url: `https://www.regiojet.com/${depart}`, price_total: price, site: "regiojet" },
  trip: { number: "RJ 1", carrier: "RegioJet", from: "A", to: "B", depart_at: depart, arrive_at: arrive, stops: 0, duration_min: 420 },
});
const stay = (name: string, price = 30000) => ({ kind: "stay", name, offer: { url: `https://www.booking.com/${encodeURIComponent(name)}`, price_total: price, site: "booking.com" } });

describe("finding 1: an activity's clash never lands on its stop's stay row", () => {
  it("choosing a leg that clashes only with a booked activity leaves the stay row as it was (P1b)", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.activity({ day: "2026-11-01", start: "10:00", end: "12:00", booked: "2 tickets · €45", booking_id: t.booking("other") });
    const first = await t.chooseLeg(t.legs[1].id, "2026-10-31", "2026-11-01T08:00", "2026-11-01T15:00", false);
    expect(first.needsConfirm).toBe(true);
    expect(first.clashes.map((c: any) => c.booked.kind)).toEqual(["activity"]);
    const opts = (await t.route()).options[t.legs[1].id];
    expect((await t.json("POST", `/api/route/${t.legs[1].id}/choose`, { candidate_id: opts[0].id, confirm: true })).ok).toBe(true);
    expect(await t.status(pra.id)).not.toBe("clash");
    expect(t.raw(pra.id).status).toBe("todo");
  });
  it("a booked evening that ends past midnight clashes with a departure during it", async () => {
    const t = await boot();
    t.activity({ day: "2026-10-31", start: "22:00", end: "00:30", booked: "2 tickets · €45", booking_id: t.booking("other") });
    const during = await t.chooseLeg(t.legs[1].id, "2026-10-31", "2026-10-31T23:00", "2026-11-01T03:00", false);
    expect(during.clashes.map((c: any) => c.booked.kind)).toEqual(["activity"]);
  });
});

describe("finding 2: an intent the platform refuses is not treated as sent", () => {
  it("find with {ok:false} answers 502 with the say line and leaves the row as it was (P4)", async () => {
    const t = await boot();
    t.agent.answer = "refused";
    const res = await t.send("POST", `/api/route/${t.legs[0].id}/find`);
    expect(res.status).toBe(502);
    expect(((await res.json()) as any).say).toBe("The agent didn't answer; try again.");
    expect(t.raw(t.legs[0].id)).toMatchObject({ status: "todo", deadline_at: null });
  });

  it("book with {ok:false} or a throw leaves the row to book, with no deadline", async () => {
    const t = await boot();
    const leg = t.legs[1];
    expect((await t.chooseLeg(leg.id, "2026-10-31", "2026-10-31T09:00", "2026-10-31T16:00")).ok).toBe(true);
    for (const answer of ["refused", "throws"] as const) {
      t.agent.answer = answer;
      const res = await t.send("POST", `/api/route/${leg.id}/book`, { seller: "regiojet" });
      expect(res.status).toBe(502);
      expect(t.raw(leg.id)).toMatchObject({ status: "book", deadline_at: null });
    }
  });

  it("the row is stamped before the intent is sent, so the agent sees it searching", async () => {
    const t = await boot();
    let seen: string | undefined;
    const hono = new Hono();
    const kit = t.kit;
    routeRoutes(hono, kit, { intent: async () => { seen = (kit.db.select().from(schema.route_rows).where(eq(schema.route_rows.id, t.legs[0].id)).get() as any).status; return { ok: true }; } });
    expect((await hono.request(`/api/route/${t.legs[0].id}/find`, { method: "POST" })).status).toBe(200);
    expect(seen).toBe("searching");
  });

  it("an activity's book refused by the platform leaves it unbooked, with no booking_at", async () => {
    const t = await boot();
    const a = t.activity({ status: "suggested", day: "2026-10-29", start: "10:00", end: "12:00", offers: JSON.stringify([{ seller: "GetYourGuide", price: "€36" }]) });
    t.agent.answer = "refused";
    const res = await t.send("POST", `/api/activities/${a.id}/book`, { seller: "GetYourGuide" });
    expect(res.status).toBe(502);
    expect(t.activityRow(a.id)).toMatchObject({ booking_at: null, booking_seller: null });
  });
});

describe("task 18 (was finding 3): a stay never waits on its legs", () => {
  it("a fresh route's stays read todo, before any leg is chosen", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    expect(await t.status(bud.id)).toBe("todo");
    expect(t.raw(bud.id).status).toBe("todo");
  });
});

describe("finding 4: options for dates the row no longer has are stale on read", () => {
  it("stays found for 3 nights read stale once a leg makes it 2, and cannot be chosen (P3)", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    t.set(t.legs[0].id, { status: "book", mode: "train", depart_at: "2026-10-28T06:00", arrive_at: "2026-10-28T12:00" });
    t.set(t.legs[1].id, { status: "book", mode: "train", depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T16:00" });
    await t.ops.add_candidates({ row_id: bud.id, for_dates: "2026-10-28|3", items: [stay("Gellert")] }, t.ctx);
    expect(await t.status(bud.id)).toBe("options");
    expect((await t.route()).options[bud.id].map((o) => o.stale)).toEqual([false]);
    t.set(t.legs[0].id, { depart_at: "2026-10-29T06:00", arrive_at: "2026-10-29T12:00" });
    const o = (await t.route()).options[bud.id][0];
    expect(o.stale).toBe(true);
    const res = await t.send("POST", `/api/route/${bud.id}/choose`, { candidate_id: o.id });
    expect(res.status).toBe(409);
    expect(t.raw(bud.id).chosen_id).toBeNull();
  });

  it("task 18: a stay can be chosen while a leg beside it is still to choose", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    await t.ops.add_candidates({ row_id: bud.id, for_dates: "2026-10-28|3", items: [stay("Gellert")] }, t.ctx);
    const o = (await t.route()).options[bud.id][0];
    expect((await t.send("POST", `/api/route/${bud.id}/choose`, { candidate_id: o.id })).status).toBe(200);
    expect(await t.status(bud.id)).toBe("book");
  });

});

describe("finding 5: route ops that move a booked or mid-booking stay mark it clash, against what was booked", () => {
  it("set_route moving the start a day earlier marks the booked Prague stay clash (P7)", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(pra.id, { status: "done", booking_id: t.booking() });
    expect(((await t.ops.set_route({ ...EUROPE, start: { place: "Home", date: "2026-10-27" } } as any, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(pra.id)).toBe("clash");
  });

  it("set_nights on an earlier stop marks a later booked stay clash, and setting it back clears it (no false clash)", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    // Prague's legs are chosen, so its stay can be booked; Budapest's nights still move Prague's start through the plan.
    t.set(t.legs[2].id, { status: "book", mode: "train", depart_at: "2026-11-02T10:00", arrive_at: "2026-11-02T16:00" });
    t.set(t.legs[1].id, { status: "book" });
    await t.bookStay(pra.id);
    expect(t.raw(pra.id).held_dates).toBe("2026-10-31|2026-11-02");
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(pra.id)).toBe("clash");
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 3 }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(pra.id)).toBe("done");
  });

  it("set_nights on a stop whose legs are both chosen is refused, saying why (P6)", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    t.set(t.legs[0].id, { status: "book", mode: "train", depart_at: "2026-10-28T06:00", arrive_at: "2026-10-28T12:00" });
    t.set(t.legs[1].id, { status: "book", mode: "train", depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T16:00" });
    const r = (await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx)) as any;
    expect(r.ok).not.toBe(true);
    expect(r.error).toBe("Budapest's nights come from its chosen legs; change a leg to change them.");
    expect(t.raw(bud.id).nights).toBe(3);
  });

  it("set_route giving a booked stay back the nights it already had is no clash (P6, second half)", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    t.set(t.legs[0].id, { status: "book", mode: "train", depart_at: "2026-10-28T06:00", arrive_at: "2026-10-28T12:00" });
    t.set(t.legs[1].id, { status: "book", mode: "train", depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T16:00" });
    await t.bookStay(bud.id);
    expect(((await t.ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 2 }, { place: "Prague", nights: 2 }] } as any, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(bud.id)).toBe("done");
    expect(((await t.ops.set_route(EUROPE as any, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(bud.id)).toBe("done");
  });

  it("a stay being booked whose nights change through set_route becomes a clash, so the agent does not buy the old nights", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(t.legs[1].id, { status: "book" }); t.set(t.legs[2].id, { status: "book" });
    await t.ops.add_candidates({ row_id: pra.id, for_dates: "2026-10-31|2", items: [stay("Golden Well")] }, t.ctx);
    const o = (await t.route()).options[pra.id][0];
    await t.json("POST", `/api/route/${pra.id}/choose`, { candidate_id: o.id });
    expect((await t.json("POST", `/api/route/${pra.id}/book`, { seller: "booking.com" })).ok).toBe(true);
    expect(((await t.ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 2 }, { place: "Prague", nights: 2 }] } as any, t.ctx)) as any).ok).toBe(true);
    expect(t.raw(pra.id).status).toBe("clash");
  });

  it("add_stop and remove_stop earlier on the route mark a later booked stay clash", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(pra.id, { status: "done", booking_id: t.booking() });
    expect(((await t.ops.change_route({ op: "remove_stop", stop: "Budapest" }, t.ctx)) as any).ok).toBe(true);
    expect(await t.status(pra.id)).toBe("clash");
  });

  it("a booked activity whose day leaves its city through set_nights shows its clash on the days tab", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    const a = t.activity({ day: "2026-11-02", start: "10:00", end: "11:00", booked: "2 tickets · €45", booking_id: t.booking("other"), stop_id: pra.id });
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx)) as any).ok).toBe(true);
    const lines = (await t.json("GET", `/api/days/${pra.id}`)).lines as any[];
    expect(lines.find((l) => l.id === a.id)).toMatchObject({ clash: true });
  });
});

describe("finding 7: change_route never resets or deletes a row being booked", () => {
  it("remove_stop is refused while the leg into it or its stay is being booked (P8)", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(t.legs[1].id, { status: "booking", chosen_id: "c1" });
    expect(((await t.ops.change_route({ op: "remove_stop", stop: "Prague" }, t.ctx)) as any).ok).not.toBe(true);
    expect(t.raw(pra.id)).toBeTruthy();
    t.set(t.legs[1].id, { status: "todo", chosen_id: null });
    t.set(pra.id, { status: "booking", chosen_id: "s1" });
    expect(((await t.ops.change_route({ op: "remove_stop", stop: "Prague" }, t.ctx)) as any).ok).not.toBe(true);
    expect(t.raw(pra.id)).toBeTruthy();
  });

  it("add_stop after Prague resets the leg home, and its old options are stale", async () => {
    const t = await boot();
    const home = t.legs[2];
    // A night of slack at the end, so the new stop fits and the leg's travel day stays 2 Nov.
    expect(((await t.ops.set_route({ ...EUROPE, end: { place: "Home", date: "2026-11-03" } } as any, t.ctx)) as any).ok).toBe(true);
    await t.ops.add_candidates({ row_id: home.id, for_dates: "2026-11-02", items: [train("2026-11-02T09:00", "2026-11-02T16:00")] }, t.ctx);
    expect((await t.route()).options[home.id].map((o) => o.stale)).toEqual([false]);
    expect(((await t.ops.change_route({ op: "add_stop", place: "Vienna", nights: 1, after: "Prague" }, t.ctx)) as any).ok).toBe(true);
    expect((await t.route()).options[home.id].map((o) => o.stale)).toEqual([true]);
  });
});

describe("finding 8: an activity belongs to one stop", () => {
  it("a castle booked in Prague on the arrival day clashes with a later train, and shows only in Prague (P1)", async () => {
    const t = await boot();
    const bud = t.stop("Budapest"), pra = t.stop("Prague");
    const a = t.activity({ day: "2026-10-31", start: "15:00", end: "17:00", booked: "2 tickets · €45", booking_id: t.booking("other"), stop_id: pra.id });
    const first = await t.chooseLeg(t.legs[1].id, "2026-10-31", "2026-11-01T08:00", "2026-11-01T14:00", false);
    expect(first.needsConfirm).toBe(true);
    expect(first.clashes.map((c: any) => c.booked.id)).toEqual([a.id]);
    expect(((await t.json("GET", `/api/days/${bud.id}`)).lines as any[]).some((l) => l.id === a.id)).toBe(false);
    expect(((await t.json("GET", `/api/days/${pra.id}`)).lines as any[]).some((l) => l.id === a.id)).toBe(true);
  });

  it("suggestions for a stop keep its id", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(t.legs[1].id, { status: "book" });
    const r = await t.json("POST", "/api/activities/suggestions", { stop_id: pra.id, items: [{ name: "Old Town walk", why: "x", duration_min: 90 }] });
    expect(r.added).toBe(1);
    const a = (t.kit.db.select().from(activities).all() as any[]).find((x) => x.name === "Old Town walk");
    expect(a.stop_id).toBe(pra.id);
  });

  it("the backfill gives an old activity its stop by day where only one stop holds that day", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    const inside = t.activity({ name: "Baths", day: "2026-10-29", start: "10:00" });
    const boundary = t.activity({ name: "Market", day: "2026-10-31", start: "10:00" });
    (daysData as any).backfillActivityStops(t.kit as any);
    expect(t.activityRow(inside.id).stop_id).toBe(bud.id);
    expect(t.activityRow(boundary.id).stop_id).toBeNull();
  });
});

describe("finding 9: book and fix-clash carry the row's dates, and the agent can read the route", () => {
  it("a stay's book sends its check-in, check-out, nights and travellers", async () => {
    const t = await boot();
    setBrief(t.kit, { adults: 2, children_ages: [6] }, "app");
    const pra = t.stop("Prague");
    t.set(t.legs[1].id, { status: "book" }); t.set(t.legs[2].id, { status: "book" });
    await t.ops.add_candidates({ row_id: pra.id, for_dates: "2026-10-31|2", items: [stay("Golden Well", 30000)] }, t.ctx);
    const o = (await t.route()).options[pra.id][0];
    await t.json("POST", `/api/route/${pra.id}/choose`, { candidate_id: o.id });
    await t.json("POST", `/api/route/${pra.id}/book`, { seller: "booking.com" });
    expect(t.sent.at(-1)).toEqual({ name: "book", payload: { row_id: pra.id, candidate_id: o.id, seller: "booking.com", price: 30000, currency: "INR", check_in: "2026-10-31", check_out: "2026-11-02", nights: 2, travellers: { adults: 2, children_ages: [6] } } });
  });

  it("a leg's book sends its travel day and travellers", async () => {
    const t = await boot();
    const leg = t.legs[1];
    await t.chooseLeg(leg.id, "2026-10-31", "2026-10-31T09:00", "2026-10-31T16:00");
    await t.json("POST", `/api/route/${leg.id}/book`, { seller: "regiojet" });
    expect(t.sent.at(-1)!.payload).toMatchObject({ row_id: leg.id, date: "2026-10-31", travellers: { adults: 2, children_ages: [] } });
  });

  it("fix-clash on a stay sends what was booked and what the trip has now", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(pra.id, { status: "done", booking_id: t.booking(), held_dates: "2026-10-31|2026-11-02" });
    await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx);
    expect(await t.status(pra.id)).toBe("clash");
    await t.json("POST", `/api/route/${pra.id}/fix`);
    expect(t.sent.at(-1)).toEqual({ name: "fix-clash", payload: { row_id: pra.id, place: "Prague", booked: { check_in: "2026-10-31", check_out: "2026-11-02" }, now: { check_in: "2026-10-30", check_out: "2026-11-01", nights: 2 } } });
  });

  it("get_route reads the route for the agent", async () => {
    const t = await boot();
    const r = (await t.ops.get_route({}, t.ctx)) as any;
    expect(r.rows.map((x: any) => x.type)).toEqual(["start", "leg", "stop", "leg", "stop", "leg", "end"]);
    expect(r.stops[t.stop("Prague").id]).toEqual({ from: "2026-10-31", to: "2026-11-02", nights: 2 });
  });
});

describe("minor 14: the book intent's payment line reads plainly", () => {
  it("book says to stop and ask when the price differs; fix-clash names get_route", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8"));
    const intent = (n: string) => app.agentInterface.intents.find((i: any) => i.name === n).instructions as string;
    expect(intent("book")).not.toContain("not about price");
    expect(intent("book")).toContain("If the seller's price differs from the payload's price, stop and ask the person before going on.");
    expect(intent("fix-clash")).toContain("get_route");
    expect(intent("fix-clash")).not.toContain("GET route");
  });
});

describe("B1: row_booked on a stay checks what was bought against the dates now", () => {
  /** Prague's legs chosen, its stay chosen and sent to book for 31 Oct – 2 Nov. */
  const sentToBook = async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    t.set(t.legs[1].id, { status: "book" }); t.set(t.legs[2].id, { status: "book" });
    await t.ops.add_candidates({ row_id: pra.id, for_dates: "2026-10-31|2", items: [stay("Golden Well")] }, t.ctx);
    const o = (await t.route()).options[pra.id][0];
    await t.json("POST", `/api/route/${pra.id}/choose`, { candidate_id: o.id });
    expect((await t.json("POST", `/api/route/${pra.id}/book`, { seller: "booking.com" })).ok).toBe(true);
    expect(t.raw(pra.id).held_dates).toBe("2026-10-31|2026-11-02");
    return { t, pra };
  };

  it("dates moved while booking, then row_booked: clash, and held_dates stays what was sent to book (Q1)", async () => {
    const { t, pra } = await sentToBook();
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx)) as any).ok).toBe(true);
    expect(t.raw(pra.id).status).toBe("clash");
    const r = (await t.ops.row_booked({ row_id: pra.id, booking_id: t.booking() }, t.ctx)) as any;
    expect(r.ok).toBe(true);
    expect(r.status).toBe("clash");
    expect(t.raw(pra.id)).toMatchObject({ status: "clash", held_dates: "2026-10-31|2026-11-02" });
    const row = (await t.route()).rows.find((x) => x.id === pra.id)!;
    expect(row.held_dates).toBe("2026-10-31|2026-11-02");
  });

  it("with a timeline entry for the old dates: clash, and still clash after an unrelated route write (Q1)", async () => {
    const { t, pra } = await sentToBook();
    await t.ops.change_route({ op: "set_nights", stop: "Budapest", nights: 2 }, t.ctx);
    const bk = t.booking();
    t.kit.db.insert(schema.stops).values({ day: "2026-10-31", end_day: "2026-11-02", kind: "stay", title: "Golden Well", place: "Prague", booking_id: bk, updated_by: "app" } as any).run();
    expect(((await t.ops.row_booked({ row_id: pra.id, booking_id: bk }, t.ctx)) as any).status).toBe("clash");
    // An unrelated write: a night of slack at the end, Budapest's 2 nights kept.
    expect(((await t.ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 2 }, { place: "Prague", nights: 2 }], end: { place: "Home", date: "2026-11-03" } } as any, t.ctx)) as any).ok).toBe(true);
    expect(t.raw(pra.id).status).toBe("clash");
  });

  it("nothing moved: row_booked gives done, held at the booked dates", async () => {
    const { t, pra } = await sentToBook();
    const r = (await t.ops.row_booked({ row_id: pra.id, booking_id: t.booking() }, t.ctx)) as any;
    expect(r.status).toBe("done");
    expect(t.raw(pra.id)).toMatchObject({ status: "done", held_dates: "2026-10-31|2026-11-02" });
  });
});

describe("B2: a stop holding a booked activity", () => {
  it("remove_stop refuses, writing nothing", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    t.activity({ name: "Gellert Baths", day: "2026-10-29", start: "10:00", booked: "2 tickets", booking_id: t.booking("other"), stop_id: bud.id });
    const r = (await t.ops.change_route({ op: "remove_stop", stop: "Budapest" }, t.ctx)) as any;
    expect(r.error).toBe("Gellert Baths is booked; ask the person before removing Budapest.");
    expect(t.raw(bud.id)).toBeTruthy();
  });

  it("set_route dropping it refuses, writing nothing", async () => {
    const t = await boot();
    const bud = t.stop("Budapest");
    t.activity({ name: "Gellert Baths", day: "2026-10-29", start: "10:00", booked: "2 tickets", booking_id: t.booking("other"), stop_id: bud.id });
    const before = (await t.route()).rows;
    const r = (await t.ops.set_route({ ...EUROPE, stops: [{ place: "Prague", nights: 2 }] } as any, t.ctx)) as any;
    expect(r.error).toBe("Gellert Baths is booked; ask the person before removing Budapest.");
    expect((await t.route()).rows).toEqual(before);
  });

  it("an unbooked activity does not stop the removal", async () => {
    const t = await boot();
    t.activity({ name: "Market", status: "suggested", day: "2026-10-29", start: "10:00", stop_id: t.stop("Budapest").id });
    expect(((await t.ops.change_route({ op: "remove_stop", stop: "Budapest" }, t.ctx)) as any).ok).toBe(true);
  });

  it("safety net: a booked activity whose stop is gone shows by its day, flagged as a clash (Q3)", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    // Its stop_id points at a row no longer on the route (as if removed some other way).
    const a = t.activity({ name: "Gellert Baths", day: "2026-10-31", start: "15:00", end: "16:00", booked: "2 tickets", booking_id: t.booking("other"), stop_id: "gone-stop" });
    const line = ((await t.json("GET", `/api/days/${pra.id}`)).lines as any[]).find((l) => l.id === a.id);
    expect(line).toMatchObject({ clash: true, clash_say: "Its city is no longer on the route." });
  });

  it("safety net: one whose day no stop holds shows in the nearest stop's gone block", async () => {
    const t = await boot();
    const pra = t.stop("Prague");
    const a = t.activity({ name: "Late show", day: "2026-11-05", start: "20:00", booked: "2 tickets", booking_id: t.booking("other"), stop_id: "gone-stop" });
    const line = ((await t.json("GET", `/api/days/${pra.id}`)).lines as any[]).find((l) => l.id === a.id);
    expect(line).toMatchObject({ clash: true, clash_say: "Its city is no longer on the route." });
  });
});
