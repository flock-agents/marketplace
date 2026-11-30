// Live 35895 (owner-approved fix): "I want to plan a trip to Europe in December", then "in February actually". The trip was
// already named "Europe in December". A name made from the trip's place and month follows a save that changes them; a name
// the family chose is never changed. The setup asks back the corrected month.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { agentOps } from "./agentOps";
import { setAppRename, renamesSettled } from "./trip-name";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "europe-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-rename-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const name = () => kit.settings.get<string>("trip_name");
  const title = async () => ((await (await hono.request("/api/route")).json()) as any).title as string;
  return { hono, kit, ops, ctx, name, title };
};

describe("a trip named from its place and month follows them", () => {
  it("Europe in December → in February actually: Europe in February, in the setting and the dashboard", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, t.ctx);
    expect((await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx) as any).ok).toBe(true);
    expect((await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, t.ctx) as any).ok).toBe(true);
    expect(t.name()).toBe("Europe in February");
    expect(await t.title()).toBe("Europe in February");
  });
  it("another place: Italy in December", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, t.ctx);
    await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx);
    await t.ops.set_brief({ place: "Italy" }, t.ctx);
    expect(t.name()).toBe("Italy in December");
  });
  it("set_route moving the trip's month renames it too", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 5 }], end: { place: "Bengaluru", date: "2026-12-16" } } as any, t.ctx);
    await t.ops.set_brief({ place: "Europe" }, t.ctx);
    await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx);
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2027-02-10" }, stops: [{ place: "Paris", nights: 5 }], end: { place: "Bengaluru", date: "2027-02-16" } } as any, t.ctx);
    expect(t.name()).toBe("Europe in February");
  });
  it("review TP-8: a name in the same form the family chose (no auto) never follows; only one the app or Butler made itself", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", start_date: "2027-05-10", end_date: "2027-05-14" }, t.ctx);
    await t.ops.set_trip_name({ name: "Goa in May" }, t.ctx);
    await t.ops.set_brief({ start_date: "2027-06-10", end_date: "2027-06-14" }, t.ctx);
    expect(t.name()).toBe("Goa in May");
    // A name made by the app's own follow stays auto-made: it follows again.
    const u = await boot();
    await u.ops.set_brief({ place: "Goa", start_date: "2027-05-10", end_date: "2027-05-14" }, u.ctx);
    await u.ops.set_trip_name({ name: "Goa in May", auto: true }, u.ctx);
    await u.ops.set_brief({ start_date: "2027-06-10", end_date: "2027-06-14" }, u.ctx);
    await u.ops.set_brief({ start_date: "2027-07-10", end_date: "2027-07-14" }, u.ctx);
    expect(u.name()).toBe("Goa in July");
    // auto: true on a name not made from the trip's place and month is not auto-made.
    const w = await boot();
    await w.ops.set_brief({ place: "Goa", start_date: "2027-05-10", end_date: "2027-05-14" }, w.ctx);
    await w.ops.set_trip_name({ name: "Goa in June", auto: true }, w.ctx);
    await w.ops.set_brief({ start_date: "2027-07-10", end_date: "2027-07-14" }, w.ctx);
    expect(w.name()).toBe("Goa in June");
  });
  it("a name that is not the place and month (\"Eurotrip in winter\"), or one the person set in Settings, never changes", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, t.ctx);
    await t.ops.set_trip_name({ name: "Eurotrip in winter" }, t.ctx);
    await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, t.ctx);
    expect(t.name()).toBe("Eurotrip in winter");
    const u = await boot();
    await u.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, u.ctx);
    const r = await u.hono.request("/api/_app/settings", { method: "PATCH", headers: { "Content-Type": "application/json", "x-flock-user": "owner" }, body: JSON.stringify({ trip_name: "Europe in December" }) });
    expect(r.status).toBe(200);
    await u.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, u.ctx);
    expect(u.name()).toBe("Europe in December");
  });
});

describe("the setup asks back the corrected month", () => {
  it("dates known as December, corrected to February: when is asked back as February", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 5 }], end: { place: "Bengaluru", date: "2026-12-16" }, known: ["start", "end", "stops"] } as any, t.ctx);
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-16", known: ["place", "start_date", "end_date"] }, t.ctx);
    await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-16" }, t.ctx);
    // Their own words confirm when, as the dates they gave: February, never the route's old December.
    expect(t.kit.sqlite.query("SELECT state, heard FROM setup_items WHERE key = 'when'").get()).toEqual({ state: "confirmed", heard: "10 Feb–16 Feb, 6 nights (5 in Paris)" });
    expect(t.kit.sqlite.query("SELECT depart_at FROM route_rows WHERE type = 'start'").get()).toEqual({ depart_at: "2027-02-10" });
    // A first brief whose dates differ from the route's (a stay's last night) never moves it: the travel's dates stand.
    const u = await boot();
    await u.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, known: ["start", "end", "stops"] } as any, u.ctx);
    await u.ops.set_brief({ place: "Varkala", start_date: "2026-12-26", end_date: "2026-12-29", known: ["place", "start_date", "end_date"] }, u.ctx);
    expect(u.kit.sqlite.query("SELECT depart_at FROM route_rows WHERE type = 'start'").get()).toEqual({ depart_at: "2026-12-25" });
  });
});

describe("review TP-1: the route moves with the brief only when the trip keeps its length", () => {
  const europe = async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 4 }, { place: "Rome", nights: 5 }], end: { place: "Bengaluru", date: "2026-12-20" }, known: ["start", "end", "stops"] } as any, t.ctx);
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20", known: ["place", "start_date", "end_date"] }, t.ctx);
    return t;
  };
  const spans = async (t: any) => { const r = (await (await t.hono.request("/api/route")).json()) as any; return { start: r.rows[0].depart_at, stops: r.stops }; };
  it("the same length (Feb 10–20): the whole route shifts, every stop with it", async () => {
    const t = await europe();
    await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, t.ctx);
    const r = await spans(t);
    expect(r.start).toBe("2027-02-10");
    expect(Object.values(r.stops).map((x: any) => [x.from, x.to])).toEqual([["2027-02-10", "2027-02-14"], ["2027-02-14", "2027-02-19"]]);
  });
  it("another length (Feb 10–15, Paris 4 + Rome 5): the route stays; when is asked back as the new dates; set_route's own checks decide", async () => {
    const t = await europe();
    expect((await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-15" }, t.ctx) as any).ok).toBe(true);
    expect((await spans(t)).start).toBe("2026-12-10");
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.focus).toContain("Ask back (known): when: 10 Feb–15 Feb, 5 nights");
    expect(s.focus).toContain("send set_route with these dates");
    // The family's yes: the route is set again through set_route, which refuses nights that do not fit.
    await t.ops.setup_confirm({ keys: ["when"] }, t.ctx);
    const refused = await t.ops.set_route({ start: { place: "Bengaluru", date: "2027-02-10" }, stops: [{ place: "Paris", nights: 4 }, { place: "Rome", nights: 5 }], end: { place: "Bengaluru", date: "2027-02-15" } } as any, t.ctx) as any;
    expect(refused.code).toBe("APP_REFUSED");
    expect(refused.error).toContain("The nights add up to more than the trip");
    expect(((await t.ops.set_route({ start: { place: "Bengaluru", date: "2027-02-10" }, stops: [{ place: "Paris", nights: 2 }, { place: "Rome", nights: 3 }], end: { place: "Bengaluru", date: "2027-02-15" } } as any, t.ctx)) as any).ok).toBe(true);
    const after = await t.ops.status({}, t.ctx) as any;
    expect(after.focus).not.toContain("send set_route with these dates");
    expect(t.kit.sqlite.query("SELECT heard FROM setup_items WHERE key = 'when'").get()).toEqual({ heard: "10 Feb–15 Feb, 5 nights" });
  });
});

describe("Flock's display name follows (platform.app.rename, Flock 7abcb6cc1)", () => {
  const withRename = async (answer: (name: string) => unknown) => {
    const t = await boot();
    const calls: string[] = [];
    setAppRename(t.kit, async (name) => { calls.push(name); return answer(name); });
    return { ...t, calls };
  };
  it("set_trip_name and the auto-rename both rename the app in Flock", async () => {
    const t = await withRename((name) => ({ ok: true, name }));
    await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, t.ctx);
    await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx);
    await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, t.ctx);
    await renamesSettled(t.kit);
    expect(t.calls).toEqual(["Europe in December", "Europe in February"]);
    expect(t.name()).toBe("Europe in February");
  });
  it("name_taken or an older Flock (unavailable): the app keeps its own name, the saves never fail", async () => {
    for (const code of ["name_taken", "unavailable"]) {
      const t = await withRename(() => ({ ok: false, code, message: "no" }));
      await t.ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20" }, t.ctx);
      expect((await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx) as any).ok).toBe(true);
      expect((await t.ops.set_brief({ start_date: "2027-02-10", end_date: "2027-02-20" }, t.ctx) as any).ok).toBe(true);
      await renamesSettled(t.kit);
      expect(t.calls).toEqual(["Europe in December", "Europe in February"]);
      expect(t.name()).toBe("Europe in February");
    }
  });
  it("a throwing rename is caught", async () => {
    const t = await withRename(() => { throw new Error("down"); });
    expect((await t.ops.set_trip_name({ name: "Europe in December", auto: true }, t.ctx) as any).ok).toBe(true);
    await renamesSettled(t.kit);
    expect(t.name()).toBe("Europe in December");
  });
});
