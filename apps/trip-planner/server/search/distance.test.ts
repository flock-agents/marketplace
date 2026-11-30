import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { searchRoutes, type SearchDeps } from "./routes";
import { anchorsOf, distanceOf, nearQuery, pinTrip } from "./distance";
import { distanceText } from "./travel";
import { shortlistView } from "./shortlist";
import { agentOps } from "../agentOps";

// 0.01° of latitude is 1.11 km: the points below sit on one meridian so the figures are easy to check by hand.
const CENTRE = { lat: 8.73, lng: 76.7 };
const BEACH = { lat: 8.72, lng: 76.7 };

const boot = async (deps: SearchDeps = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-dist-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  searchRoutes(hono, kit, deps);
  const post = (path: string, body: unknown) => hono.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const cache = (query: string, p: { lat: number; lng: number } | null) =>
    kit.db.insert(schema.places).values({ query: query.toLowerCase(), lat: p?.lat ?? null, lng: p?.lng ?? null, found: !!p, checked_at: new Date().toISOString(), updated_by: "app" }).run();
  const activity = (name: string, p: { lat: number; lng: number } | null, status = "approved") =>
    kit.db.insert(schema.activities).values({ name, lat: p?.lat ?? null, lng: p?.lng ?? null, source: "family", status, updated_by: "user:o" }).run();
  /** A finished stay run with these options shown, ranked in order. */
  const shown = (opts: { name: string; lat?: number; lng?: number; kind?: string }[]) => {
    const run = kit.db.insert(schema.search_runs).values({ kind: opts[0]?.kind === "flight" ? "travel" : "stay", status: "done", pending_sites: "[]", missed_sites: "[]", updated_by: "app" } as any).returning().get() as { id: string };
    opts.forEach((o, i) => kit.db.insert(schema.candidates).values({
      run_id: run.id, kind: o.kind ?? "stay", key: o.name.toLowerCase(), name: o.name, lat: o.lat ?? null, lng: o.lng ?? null, state: "shown", rank: i + 1,
      offers: JSON.stringify([{ site: "booking", price_total: 20000, url: `https://b/${i}` }]), photos: "[]", recent_reviews: "[]", updated_by: "agent:a",
    } as any).run());
  };
  return { hono, kit, post, cache, activity, shown };
};
const VARKALA = { place: "Varkala", start_date: "2027-01-10", end_date: "2027-01-14", adults: 2, stay_budget_per_night: 6000, stay_sites: ["booking"] };

describe("the app's own distances", () => {
  it("straight-line km to the nearest anchor, to 0.1 km, said with where from", () => {
    const d = distanceOf({ lat: 8.73, lng: 76.7 }, [{ ...BEACH, label: "Varkala Beach" }, { lat: 8.75, lng: 76.7, label: "Cliff" }]);
    expect(d).toEqual({ distance_km: 1.1, from: "Varkala Beach" });
    expect(distanceText(d!)).toBe("1.1 km from Varkala Beach (straight line)");
    expect(distanceText({ distance_km: 12.4, from: "the centre of Varkala" })).toBe("12 km from the centre of Varkala (straight line)");
    // No coordinates on the option, or no anchor: no distance.
    expect(distanceOf({ lat: null, lng: null }, [{ ...BEACH, label: "Varkala Beach" }])).toBeNull();
    expect(distanceOf({ lat: 8.73, lng: 76.7 }, [])).toBeNull();
  });
  it("near is asked with the place unless it already names it", () => {
    expect(nearQuery({ place: "Varkala", near: "Varkala Beach" })).toBe("Varkala Beach");
    expect(nearQuery({ place: "Varkala, Kerala", near: "the beach" })).toBe("the beach, Varkala, Kerala");
    expect(nearQuery({ place: "Varkala" })).toBeNull();
  });
  it("the anchor: what to stay near, else the approved things to do, else the place's centre; samples never", async () => {
    const { kit, post, cache, activity } = await boot();
    await post("/api/brief", VARKALA);
    const b = () => kit.db.select().from(schema.brief).get() as any;
    // Nothing geocoded yet: no anchor. The seeded sample Tea Museum (approved, pinned in Munnar) is not this family's.
    expect(anchorsOf(kit, b())).toEqual([]);
    cache("Varkala", CENTRE);
    expect(anchorsOf(kit, b())).toEqual([{ ...CENTRE, label: "the centre of Varkala" }]);
    activity("Cliff walk", { lat: 8.735, lng: 76.7 });
    activity("Not yet decided", { lat: 8.731, lng: 76.7 }, "suggested");
    expect(anchorsOf(kit, b()).map((a) => a.label)).toEqual(["Cliff walk"]);
    await post("/api/brief", { near: "Varkala Beach" });
    cache("Varkala Beach", BEACH);
    expect(anchorsOf(kit, b())).toEqual([{ ...BEACH, label: "Varkala Beach" }]);
  });
  it("a geocoded point far from the trip's centre is taken as a wrong match", async () => {
    const { kit, post, cache, activity } = await boot();
    await post("/api/brief", { ...VARKALA, near: "the beach" });
    cache("Varkala", CENTRE);
    cache("the beach, Varkala", { lat: 15.5, lng: 73.8 }); // a beach in Goa
    activity("Kochi fort", { lat: 9.96, lng: 76.24 });     // 140 km away
    expect(anchorsOf(kit, kit.db.select().from(schema.brief).get() as any)).toEqual([{ ...CENTRE, label: "the centre of Varkala" }]);
  });
  it("shown stays carry the distance on the Options page and in the options operation; others none", async () => {
    const { hono, kit, post, cache, shown } = await boot();
    await post("/api/brief", { ...VARKALA, near: "Varkala Beach" });
    cache("Varkala", CENTRE);
    cache("Varkala Beach", BEACH);
    shown([{ name: "Cliff Inn", ...CENTRE }, { name: "No Pin Homestay" }]);
    const cards = shortlistView(kit).stay.cards as any[];
    expect(cards.find((c) => c.name === "Cliff Inn")).toMatchObject({ distance_km: 1.1, distance_from: "Varkala Beach" });
    expect(cards.find((c) => c.name === "No Pin Homestay").distance_km).toBeUndefined();
    const out = await agentOps(() => hono).options({}, { platform: {} as any, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any) as any;
    expect(out.stay.options[0]).toMatchObject({ name: "Cliff Inn", rank: 1, price_total: 20000, price_per_night: 5000, site: "Booking", url: "https://b/0", distance_km: 1.1, from: "Varkala Beach", distance: "1.1 km from Varkala Beach (straight line)" });
    expect(out.stay.options[1]).not.toHaveProperty("distance");
    expect(out.note).toContain("straight line");
  });
  it("the brief's save pins the place, what to stay near and the must-dos", async () => {
    const asked: string[] = [];
    const answers: Record<string, { lat: number; lng: number }> = { "varkala": CENTRE, "varkala beach": BEACH, "cliff walk, varkala": { lat: 8.735, lng: 76.7 }, "kathakali show, varkala": { lat: 15.5, lng: 73.8 } };
    const geocode = async (q: string) => { asked.push(q); return answers[q.toLowerCase()] ?? null; };
    const { kit } = await boot({ geocode });
    await pinTrip(kit, geocode, { place: "Varkala" }); // nothing to pin beyond the place
    asked.length = 0;
    kit.db.insert(schema.activities).values([
      { name: "Cliff walk", source: "family", status: "approved", updated_by: "user:o" },
      { name: "Kathakali show", source: "family", status: "approved", updated_by: "user:o" },
    ]).run();
    await pinTrip(kit, geocode, { place: "Varkala", near: "Varkala Beach" });
    expect(asked).toEqual(["Varkala", "Varkala Beach", "Cliff walk, Varkala", "Kathakali show, Varkala"]);
    const acts = kit.db.select().from(schema.activities).all() as any[];
    expect(acts.find((a) => a.name === "Cliff walk")).toMatchObject({ lat: 8.735, lng: 76.7 });
    // An answer 800 km away is not this trip's Kathakali show.
    expect(acts.find((a) => a.name === "Kathakali show").lat).toBeNull();
  });
});
