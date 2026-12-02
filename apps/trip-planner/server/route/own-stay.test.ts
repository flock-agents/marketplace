// Live 35871 (Hyderabad weekend trip): the family said "Staying in my brother's house in Hyderabad. So no need for any hotel",
// and Butler skipped the setup's stay item. The setup's end still searched stays, and the stop read "stay to choose" with five
// hotel cards. A stop whose stay is skipped (staying with family or friends) gets no stay search and no stay options, and reads
// "staying with family".
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "./routes";
import { mountBriefRoutes } from "../search/routes";
import { setupRoutes } from "../setup/routes";
import { syncOwnStays } from "../setup/items";
import { agentOps } from "../agentOps";
import { finderOf } from "./find";
import { statusWord, timelineItems, firstOpen } from "../../src/pages/route-model";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "hyderabad-weekend-trip", dataDir: mkdtempSync(join(tmpdir(), "trip-own-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const searches: string[] = [];
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }), say: async () => ({ ok: true, delivered: "now" }),
    search: async (kind, body: any) => { searches.push(kind); return { ok: true, data: kind === "hotels"
      ? { options: [{ name: "NK Homes", rating_tier: "great", property_type: "hotel", offers: [{ seller: "Booking.com", total_price: 3591, url: "https://booking.example/s" }] }] }
      : { options: [] } }; } });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit, { basePath: "/a/hyderabad-weekend-trip" });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-05" }, travellers: { adults: 3, children_ages: [6] } } as any, ctx);
  // The flight there and the train back are booked.
  const legs = kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY seq").all() as { id: string }[];
  kit.sqlite.prepare("UPDATE route_rows SET booking_id = 'b-fly', status = 'done', mode = 'fly', depart_at = '2026-12-04T13:35', arrive_at = '2026-12-04T15:00' WHERE id = ?").run(legs[0].id);
  kit.sqlite.prepare("UPDATE route_rows SET booking_id = 'b-train', status = 'done', mode = 'train', depart_at = '2026-12-05T21:05', arrive_at = '2026-12-06T09:35' WHERE id = ?").run(legs[1].id);
  await ops.set_brief({ place: "Hyderabad", from_place: "Bengaluru", start_date: "2026-12-04", end_date: "2026-12-06", adults: 3, children_ages: [6] }, ctx);
  const stop = () => kit.sqlite.query("SELECT * FROM route_rows WHERE type = 'stop'").get() as any;
  const route = async () => (await (await hono.request("/api/route")).json()) as any;
  return { kit, ops, ctx, searches, stop, route, settled: () => finderOf(kit)!.settled() };
};

describe("a stop whose stay is skipped: staying with family", () => {
  it("Hyderabad: stay skipped, then the setup closes: no stay search, no options, and the trip reads all booked", async () => {
    const t = await boot();
    const answers: any[] = [];
    for (const key of ["where", "when", "who"]) answers.push(await t.ops.setup_confirm({ keys: [key] }, t.ctx));
    for (const key of ["stay", "musts", "sites"]) answers.push(await t.ops.setup_skip({ key }, t.ctx));
    await t.settled();
    expect((await t.ops.status({}, t.ctx) as any).done).toBe(true);
    const r = answers.find((a) => a?.say)!;
    expect(t.searches).not.toContain("hotels");
    expect(t.stop()).toMatchObject({ mode: "own", status: "todo", chosen_id: null });
    expect(t.kit.sqlite.query("SELECT COUNT(*) AS n FROM candidates WHERE stale = 0").get()).toEqual({ n: 0 });
    // Nothing is left to search: the closing save promises no options.
    expect(r.say).toBe("Your trip's all booked, I've put it together.");
  });

  it("the Route page reads \"staying with family\", never \"stay to choose\", and it is never the next decision", async () => {
    const t = await boot();
    await t.ops.setup_skip({ key: "stay" }, t.ctx);
    const { rows, stops } = await t.route();
    const stop = rows.find((r: any) => r.type === "stop");
    expect(stop.mode).toBe("own");
    expect(firstOpen(rows)).toBeNull();
    expect(statusWord(stop, stop.id).text).toBe("staying with family");
    const card = timelineItems(rows, stops).find((i) => i.id === stop.id)!;
    expect(card.card.status).toBe("staying with family");
    expect(card.options ?? []).toEqual([]);
  });

  it("a copy searched before (live 35871: five hotel cards) is cleared once: its options go, it reads staying with family", async () => {
    const t = await boot();
    const id = t.stop().id;
    t.kit.sqlite.prepare("UPDATE route_rows SET status = 'options' WHERE id = ?").run(id);
    t.kit.sqlite.prepare("INSERT INTO candidates (id, row_id, kind, name, state, for_dates, created_at, updated_at) VALUES ('c1', ?, 'stay', 'NK Homes', 'shown', '2026-12-04|2026-12-05', '2026-11-30', '2026-11-30')").run(id);
    t.kit.sqlite.run("INSERT INTO setup_items (id, key, state, created_at, updated_at) VALUES ('si-stay', 'stay', 'skipped', '2026-11-30', '2026-11-30')");
    syncOwnStays(t.kit);
    expect(t.stop()).toMatchObject({ mode: "own", status: "todo" });
    // Kept, set aside (review I3: nothing found is ever deleted): none shows, and none is fresh.
    expect(t.kit.sqlite.query("SELECT COUNT(*) AS n FROM candidates WHERE row_id = ? AND stale = 0").get(id)).toEqual({ n: 0 });
    expect(t.kit.sqlite.query("SELECT COUNT(*) AS n FROM candidates WHERE row_id = ?").get(id)).toEqual({ n: 1 });
  });

  it("a stay answered again after the skip (they want a hotel after all) is searched again", async () => {
    const t = await boot();
    await t.ops.setup_skip({ key: "stay" }, t.ctx);
    expect(t.stop().mode).toBe("own");
    await t.ops.set_brief({ stay_kinds: ["hotel"], stay_budget_per_night: 5000 }, t.ctx);
    expect(t.stop().mode).toBeNull();
  });

  it("a booked stay is never marked staying with family", async () => {
    const t = await boot();
    const id = t.stop().id;
    t.kit.sqlite.prepare("UPDATE route_rows SET booking_id = 'b-stay', status = 'done' WHERE id = ?").run(id);
    await t.ops.setup_skip({ key: "stay" }, t.ctx);
    expect(t.stop()).toMatchObject({ mode: null, status: "done" });
  });
});

// Review I3: "staying with my brother in Hyderabad" while Goa still needs a hotel. The trip-wide skip marked every unbooked stop
// and deleted Goa's options. On a trip of several stops, a skip marks none: the stop the person named is marked with
// change_route { op: "set_stay", stop, stay: "own" }. A chosen option is never deleted.
describe("several stops: only the stop they named is staying with family", () => {
  const boot2 = async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "south-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-own2-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
    mountBriefRoutes(hono, kit);
    setupRoutes(hono, kit, { basePath: "/a/south" });
    const ops = agentOps(() => hono);
    const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
    await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 2 }, { place: "Goa", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-09" }, travellers: { adults: 2 } } as any, ctx);
    const stop = (p: string) => kit.sqlite.query("SELECT * FROM route_rows WHERE type = 'stop' AND place = ?").get(p) as any;
    // Goa was searched, and the family chose one of its stays.
    kit.sqlite.prepare("UPDATE route_rows SET status = 'book', chosen_id = 'c-goa' WHERE id = ?").run(stop("Goa").id);
    kit.sqlite.prepare("INSERT INTO candidates (id, row_id, kind, name, state, for_dates, created_at, updated_at) VALUES ('c-goa', ?, 'stay', 'Taj Fort Aguada', 'shown', '2026-12-06|2026-12-09', '2026-11-30', '2026-11-30')").run(stop("Goa").id);
    kit.sqlite.prepare("INSERT INTO candidates (id, row_id, kind, name, state, for_dates, created_at, updated_at) VALUES ('c-goa2', ?, 'stay', 'Goa Marriott', 'shown', '2026-12-06|2026-12-09', '2026-11-30', '2026-11-30')").run(stop("Goa").id);
    return { kit, ops, ctx, stop };
  };

  it("Hyderabad + Goa: the trip-wide skip marks no stop, and Goa's options and choice stay", async () => {
    const t = await boot2();
    await t.ops.setup_skip({ key: "stay" }, t.ctx);
    expect(t.stop("Hyderabad").mode).toBeNull();
    expect(t.stop("Goa")).toMatchObject({ mode: null, status: "book", chosen_id: "c-goa" });
    expect(t.kit.sqlite.query("SELECT COUNT(*) AS n FROM candidates WHERE stale = 0").get()).toEqual({ n: 2 });
  });

  it("change_route set_stay marks only Hyderabad; Goa keeps its options and its chosen stay", async () => {
    const t = await boot2();
    const r = await t.ops.change_route({ op: "set_stay", stop: "Hyderabad", stay: "own" }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(r.said).toBe("Hyderabad: staying with family, no stay to book.");
    expect(t.stop("Hyderabad")).toMatchObject({ mode: "own", status: "todo" });
    expect(t.stop("Goa")).toMatchObject({ mode: null, status: "book", chosen_id: "c-goa" });
    expect(t.kit.sqlite.query("SELECT COUNT(*) AS n FROM candidates WHERE stale = 0").get()).toEqual({ n: 2 });
    // And back: a stay to book again.
    const back = await t.ops.change_route({ op: "set_stay", stop: "Hyderabad", stay: "book" }, t.ctx) as any;
    expect(back.said).toBe("Hyderabad: a stay to book.");
    expect(t.stop("Hyderabad").mode).toBeNull();
  });

  it("a stop with a chosen stay, or a booked one, is never marked: set_stay refuses with a line", async () => {
    const t = await boot2();
    const r = await t.ops.change_route({ op: "set_stay", stop: "Goa", stay: "own" }, t.ctx) as any;
    expect(r.ok).toBeUndefined();
    expect(JSON.stringify(r)).toContain("Goa has a stay chosen or booked");
    expect(t.stop("Goa")).toMatchObject({ mode: null, chosen_id: "c-goa" });
  });

  it("one stop with a chosen stay: the trip-wide skip leaves it and its choice as they are", async () => {
    const t = await boot();
    const id = t.stop().id;
    t.kit.sqlite.prepare("UPDATE route_rows SET status = 'book', chosen_id = 'c1' WHERE id = ?").run(id);
    await t.ops.setup_skip({ key: "stay" }, t.ctx);
    expect(t.stop()).toMatchObject({ mode: null, status: "book", chosen_id: "c1" });
  });

  it("a stop set to own by name stays own when the stay item is answered for another stop", async () => {
    const t = await boot2();
    await t.ops.change_route({ op: "set_stay", stop: "Hyderabad", stay: "own" }, t.ctx);
    await t.ops.set_brief({ stay_kinds: ["hotel"], stay_budget_per_night: 8000 }, t.ctx);
    expect(t.stop("Hyderabad").mode).toBe("own");
  });
});

