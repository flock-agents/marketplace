// Task 24: a sensible trip name (owner 2026-11-29: "a nice name, not a formula"; never the list of places).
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
import { agentOps } from "./agentOps";
import { tripName, continentOf } from "./format";
import { tripTitleOf, setCountries } from "./trip-name";
import { createGeocoder } from "./geo";

describe("tripName: the agent's name first; else a natural fallback with the month", () => {
  const s = (place: string, country?: string) => ({ place, ...(country && { country }) });
  it("the name the agent (or the person) set is used as it is", () => {
    expect(tripName({ name: "Eurotrip in summer", stops: [s("Budapest", "HU"), s("Paris", "FR")], start: "2026-06-02" })).toBe("Eurotrip in summer");
  });
  it("one stop: the place and the month, or \"<place> trip\" with no dates", () => {
    expect(tripName({ stops: [s("Varkala", "IN")], start: "2026-12-26" })).toBe("Varkala in December");
    expect(tripName({ stops: [s("Varkala")] })).toBe("Varkala trip");
  });
  it("several stops in one country: the country", () => {
    expect(tripName({ stops: [s("Kochi", "IN"), s("Varkala", "IN"), s("Munnar", "IN")], start: "2026-12-20" })).toBe("India in December");
  });
  it("several countries on one continent: the continent", () => {
    expect(tripName({ stops: [s("Budapest", "HU"), s("Prague", "CZ"), s("Amsterdam", "NL"), s("Paris", "FR")], start: "2026-06-02" })).toBe("Europe in June");
    expect(tripName({ stops: [s("Bangkok", "TH"), s("Tokyo", "JP")] })).toBe("Asia trip");
  });
  it("otherwise (a country not known yet, or two continents): the first stop and how many more", () => {
    expect(tripName({ stops: [s("Budapest", "HU"), s("Prague")], start: "2026-06-02" })).toBe("Budapest & 1 more in June");
    expect(tripName({ stops: [s("Paris", "FR"), s("New York", "US"), s("Tokyo", "JP")] })).toBe("Paris & 2 more trip");
    expect(tripName({ stops: [] })).toBe("");
  });
  it("a destination that names the trip (not one of several stops) is the place in the name", () => {
    expect(tripName({ destination: "Europe", stops: [s("Budapest"), s("Prague")], start: "2026-06-02" })).toBe("Europe in June");
    expect(tripName({ destination: "Budapest", stops: [s("Budapest", "HU"), s("Prague", "CZ")], start: "2026-06-02" })).toBe("Europe in June");
  });
  it("continents by country code", () => {
    expect(["HU", "GB", "IN", "US", "BR", "KE", "AU", "ZZ"].map(continentOf)).toEqual(["Europe", "Europe", "Asia", "North America", "South America", "Africa", "Oceania", null]);
  });
});

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-name-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit, {});
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Paris", nights: 2 }], end: { place: "Home", date: "2026-06-10" } } as any, ctx);
  const rows = () => kit.db.select().from(schema.route_rows).all() as any[];
  return { kit, hono, ops, ctx, rows };
};

describe("the app's trip name", () => {
  it("from the stops' countries the geocoder keeps; the Route read sends it as title", async () => {
    const t = await boot();
    setCountries(t.kit, { Budapest: "HU", Prague: "CZ", Paris: "FR" });
    expect(tripTitleOf(t.kit, t.rows())).toBe("Europe in June");
    const view = (await (await t.hono.request("/api/route")).json()) as any;
    expect(view.title).toBe("Europe in June");
  });
  it("set_trip_name sets it (the person can still change it in Settings); a list of places is refused", async () => {
    const t = await boot();
    expect(await t.ops.set_trip_name({ name: "Eurotrip in summer" }, t.ctx)).toMatchObject({ ok: true, name: "Eurotrip in summer" });
    expect(tripTitleOf(t.kit, t.rows())).toBe("Eurotrip in summer");
    const bad = (await t.ops.set_trip_name({ name: "Budapest, Prague, Paris" }, t.ctx)) as any;
    expect(bad.error ?? bad.say).toMatch(/short/);
    expect(tripTitleOf(t.kit, t.rows())).toBe("Eurotrip in summer");
  });
  it("the geocoder keeps each place's country (once, also for a place it found before)", async () => {
    const t = await boot();
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify([{ lat: "47.49", lon: "19.04", address: { country_code: "hu" } }]), { status: 200 });
    }) as unknown as typeof fetch;
    const geo = createGeocoder({ fetch: fetcher, minGapMs: 0, db: t.kit.db });
    expect(await geo.lookup("Budapest")).toEqual({ lat: 47.49, lng: 19.04 });
    expect(asked[0]).toContain("addressdetails=1");
    expect(await geo.country!("Budapest")).toBe("HU");
    expect(asked).toHaveLength(1);
    // A place found before countries were kept is asked once more for its country.
    t.kit.db.update(schema.places).set({ country: null } as any).run();
    expect(await geo.country!("Budapest")).toBe("HU");
    expect(asked).toHaveLength(2);
  });
});

import { looksLikeAList } from "./trip-name";
describe("task 24 fix round 1", () => {
  const owner = (t: Awaited<ReturnType<typeof boot>>, body: unknown) => t.hono.request("/api/_app/settings", { method: "PATCH", headers: { "Content-Type": "application/json", "X-Flock-User": "owner" }, body: JSON.stringify(body) });
  it("I1: a name the person set in Settings is never overwritten by the agent (pinned or not)", async () => {
    const t = await boot();
    expect((await owner(t, { trip_name: "Our Big Europe Trip" })).status).toBe(200);
    const r = (await t.ops.set_trip_name({ name: "Eurotrip in summer" }, t.ctx)) as any;
    expect(r.ok === false || !!r.error).toBe(true);
    expect(JSON.stringify(r)).toContain("Our Big Europe Trip");
    expect(tripTitleOf(t.kit, t.rows())).toBe("Our Big Europe Trip");
  });
  it("I1: the agent may change a name it set itself", async () => {
    const t = await boot();
    expect(await t.ops.set_trip_name({ name: "Eurotrip in summer" }, t.ctx)).toMatchObject({ ok: true });
    expect(await t.ops.set_trip_name({ name: "Europe by train" }, t.ctx)).toMatchObject({ ok: true, name: "Europe by train" });
  });
  it("M5: at most 5 words and 40 characters, as the guidance says", async () => {
    const t = await boot();
    expect(((await t.ops.set_trip_name({ name: "Our big family trip to Europe" }, t.ctx)) as any).ok).not.toBe(true);
    expect(await t.ops.set_trip_name({ name: "Our big family Europe trip" }, t.ctx)).toMatchObject({ ok: true });
  });
  it("M3: a stop counts as named only as a whole word", () => {
    expect(looksLikeAList("Goan food crawl", ["Goa", "Go", "Food"])).toBe(false);
    expect(looksLikeAList("Goa, Panaji and Calangute", ["Goa", "Panaji", "Calangute"])).toBe(true);
  });
});
