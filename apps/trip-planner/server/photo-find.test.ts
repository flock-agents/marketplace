import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { agentOps } from "./agentOps";
import { routeRoutes } from "./route/routes";
import { activities } from "./search/schema";
import { findPhoto, fillPhotos, revalidatePhotos, photoFits } from "./photo-find";

// The article found is named as asked (a good match), unless a test says otherwise.
const page = (src?: string, title = "x") => new Response(JSON.stringify({ query: { pages: [src ? { title, thumbnail: { source: src } } : { title }] } }), { status: 200 });
const fake = (answers: Record<string, string | undefined | "fail">) => {
  const asked: string[] = [];
  const f = (async (url: string) => {
    const q = new URL(url).searchParams.get("gsrsearch")!;
    asked.push(q);
    const a = answers[q];
    if (a === "fail") throw new Error("offline");
    return page(a, q);
  }) as unknown as typeof fetch;
  return { f, asked };
};

describe("findPhoto", () => {
  it("returns the article's lead picture, '' when it has none, null when Wikipedia cannot be asked", async () => {
    const { f, asked } = fake({ Budapest: "https://thumb.wikimedia.org/a/budapest.jpg", Nowhere: undefined, Down: "fail" });
    expect(await findPhoto("Budapest", f)).toBe("https://thumb.wikimedia.org/a/budapest.jpg");
    expect(await findPhoto("Nowhere", f)).toBe("");
    expect(await findPhoto("Down", f)).toBeNull();
    expect(asked).toEqual(["Budapest", "Nowhere", "Down"]);
  });
  it("never returns a link that is not https", async () => {
    const { f } = fake({ X: "http://example.org/x.jpg" });
    expect(await findPhoto("X", f)).toBe("");
  });
});

describe("fillPhotos", () => {
  const boot = async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-pf-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    routeRoutes(hono, kit, {});
    await agentOps(() => hono).set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Atlantis", nights: 2, photo: "https://agent.example/atl.jpg" }], end: { place: "Home", date: "2026-06-07" } } as any, { platform: {}, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
    kit.db.delete(activities).run(); // the sample trip's things to do
    const stops = () => (kit.db.select().from(schema.route_rows).all() as any[]).filter((r) => r.type === "stop");
    return { kit, stops };
  };

  it("gives a city with no photo its Wikipedia picture, keeps the agent's, and asks for a thing to do with its city first", async () => {
    const { kit, stops } = await boot();
    const bud = stops().find((s) => s.place === "Budapest");
    kit.db.insert(activities).values({ name: "Széchenyi Baths", status: "suggested", stop_id: bud.id, updated_by: "t" } as any).run();
    kit.db.insert(activities).values({ name: "Gone", status: "rejected", stop_id: bud.id, updated_by: "t" } as any).run();
    const { f, asked } = fake({ Budapest: "https://thumb.wikimedia.org/bud.jpg", "Széchenyi Baths Budapest": "https://thumb.wikimedia.org/bath.jpg" });
    await fillPhotos(kit, f);
    expect(stops().map((s) => [s.place, s.photo])).toEqual([["Budapest", "https://thumb.wikimedia.org/bud.jpg"], ["Atlantis", "https://agent.example/atl.jpg"]]);
    const acts = kit.db.select().from(activities).all() as any[];
    expect(acts.find((a) => a.name === "Széchenyi Baths").photo).toBe("https://thumb.wikimedia.org/bath.jpg");
    expect(acts.find((a) => a.name === "Gone").photo).toBeNull();
    expect(asked.sort()).toEqual(["Budapest", "Széchenyi Baths Budapest"]);
  });

  it("falls back to the bare name, marks a miss so it is not asked again, and leaves a failed lookup for later", async () => {
    const { kit, stops } = await boot();
    const bud = stops().find((s) => s.place === "Budapest");
    kit.db.insert(activities).values({ name: "Night walk", status: "suggested", stop_id: bud.id, updated_by: "t" } as any).run();
    const first = fake({ Budapest: "fail", "Night walk Budapest": undefined, "Night walk": undefined });
    await fillPhotos(kit, first.f);
    expect(stops().find((s) => s.place === "Budapest").photo).toBeNull();
    expect((kit.db.select().from(activities).all() as any[])[0].photo).toBe("");
    expect(first.asked.sort()).toEqual(["Budapest", "Night walk", "Night walk Budapest"]);
    const again = fake({ Budapest: "https://thumb.wikimedia.org/bud.jpg" });
    await fillPhotos(kit, again.f);
    expect(again.asked).toEqual(["Budapest"]);
    expect(stops().find((s) => s.place === "Budapest").photo).toBe("https://thumb.wikimedia.org/bud.jpg");
  });
});

describe("task 19: a looked-up photo must be of the thing itself", () => {
  /** A Wikipedia answer with the article's title, lead image file and short description. */
  const wiki = (hits: Record<string, { title: string; file: string; desc?: string }>) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      const u = new URL(url);
      const q = u.searchParams.get("gsrsearch")!;
      asked.push(q);
      const h = hits[q];
      if (!h) return new Response(JSON.stringify({ query: { pages: [] } }), { status: 200 });
      return new Response(JSON.stringify({ query: { pages: [{ title: h.title, pageimage: h.file, ...(h.desc && { description: h.desc }),
        thumbnail: { source: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${h.file}/960px-${h.file}` } }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    return { f, asked };
  };
  const hits = {
    "Family bike tour with Mike's Bike Tours Amsterdam": { title: "Mike Teunissen", file: "Mike_Teunissen_2019.jpg", desc: "Dutch racing cyclist (born 1992)" },
    "This Is Holland flight simulator experience Amsterdam": { title: "Turkish Airlines Flight 1951", file: "TK1951_wreck.jpg", desc: "2009 aviation accident" },
    "Széchenyi Baths Budapest": { title: "Széchenyi thermal bath", file: "Szechenyi_Baths.jpg", desc: "Thermal bath complex in Budapest" },
    Budapest: { title: "Budapest", file: "Budapest_Parliament.jpg", desc: "Capital city of Hungary" },
    "Vondelpark Amsterdam": { title: "Vondelpark", file: "Vondelpark_protest_2020.jpg", desc: "Park in Amsterdam" },
    "Anne Frank House Amsterdam": { title: "Anne Frank", file: "Anne_Frank_portrait.jpg", desc: "German-born diarist (1929–1945)" },
  };
  it("the two bad photos are refused: a cyclist for a bike tour, a crash for a flight simulator", async () => {
    const { f } = wiki(hits);
    expect(await findPhoto("Family bike tour with Mike's Bike Tours Amsterdam", f, { name: "Family bike tour with Mike's Bike Tours", city: "Amsterdam" })).toBe("");
    expect(await findPhoto("This Is Holland flight simulator experience Amsterdam", f, { name: "This Is Holland flight simulator experience", city: "Amsterdam" })).toBe("");
  });
  it("the good ones are kept: Széchenyi Baths, Budapest", async () => {
    const { f } = wiki(hits);
    expect(await findPhoto("Széchenyi Baths Budapest", f, { name: "Széchenyi Baths", city: "Budapest" })).toContain("Szechenyi_Baths.jpg");
    expect(await findPhoto("Budapest", f, { name: "Budapest" })).toContain("Budapest_Parliament.jpg");
  });
  it("a title that matches is still refused for a disaster-looking image or a person's page", async () => {
    const { f } = wiki(hits);
    expect(await findPhoto("Vondelpark Amsterdam", f, { name: "Vondelpark", city: "Amsterdam" })).toBe("");
    expect(await findPhoto("Anne Frank House Amsterdam", f, { name: "Anne Frank House", city: "Amsterdam" })).toBe("");
  });
  it("fillPhotos marks what it found as the lookup's; revalidatePhotos re-judges only those (old ones by their lookup link), never the agent's", async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-pf-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    routeRoutes(hono, kit, {});
    await agentOps(() => hono).set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Amsterdam", nights: 3, photo: "https://agent.example/ams.jpg" }], end: { place: "Home", date: "2026-06-05" } } as any, { platform: {}, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
    kit.db.delete(activities).run();
    const ams = (kit.db.select().from(schema.route_rows).all() as any[]).find((r) => r.place === "Amsterdam");
    const old = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/TK1951_wreck.jpg/960px-TK1951_wreck.jpg";
    kit.db.insert(activities).values({ name: "This Is Holland flight simulator experience", status: "suggested", stop_id: ams.id, photo: old, updated_by: "t" } as any).run();
    kit.db.insert(activities).values({ name: "Canal cruise", status: "suggested", stop_id: ams.id, photo: "https://agent.example/cruise.jpg", updated_by: "agent:a" } as any).run();
    kit.db.insert(activities).values({ name: "Széchenyi Baths", status: "suggested", stop_id: ams.id, updated_by: "t" } as any).run();
    const { f, asked } = wiki({ ...hits, "Széchenyi Baths Amsterdam": hits["Széchenyi Baths Budapest"] });
    await fillPhotos(kit, f);
    const row = (n: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === n);
    expect(row("Széchenyi Baths")).toMatchObject({ photo_by: "lookup" });
    expect(row("Széchenyi Baths").photo).toContain("Szechenyi_Baths.jpg");
    const n = await revalidatePhotos(kit, f);
    expect(n).toBe(1);
    expect(row("This Is Holland flight simulator experience")).toMatchObject({ photo: "", photo_by: "lookup" });
    expect(row("Canal cruise")).toMatchObject({ photo: "https://agent.example/cruise.jpg" });
    expect(row("Canal cruise").photo_by ?? null).toBeNull();
    expect((kit.db.select().from(schema.route_rows).all() as any[]).find((r) => r.place === "Amsterdam").photo).toBe("https://agent.example/ams.jpg");
    // Once judged, never again.
    asked.length = 0;
    expect(await revalidatePhotos(kit, f)).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe("task 21 (review I1): the photo check keeps good photos", () => {
  const fits = (subject: any, hit: any) => photoFits(subject, hit);
  it("a city keeps its article however it is titled or spelled", () => {
    expect(fits({ name: "Kochi", kind: "city" }, { title: "Kochi, Kerala", file: "Kochi_skyline.jpg", description: "City in Kerala, India" })).toBe(true);
    expect(fits({ name: "Portland", kind: "city" }, { title: "Portland, Oregon", file: "Portland_skyline.jpg" })).toBe(true);
    expect(fits({ name: "Alleppey", kind: "city" }, { title: "Alappuzha", file: "Alleppey_backwaters.jpg" })).toBe(true);
    expect(fits({ name: "Bengaluru", kind: "city" }, { title: "Bangalore", file: "Bangalore_Vidhana_Soudha.jpg" })).toBe(true);
  });
  it("a thing's title with a region after a comma still matches; specific denylist words only", () => {
    expect(fits({ name: "Old Town Square", city: "Prague" }, { title: "Old Town Square", file: "Prague_war_memorial.jpg" })).toBe(true);
    expect(fits({ name: "Charles Bridge at sunset", city: "Prague" }, { title: "Charles Bridge", file: "Charles_Bridge_fire_show.jpg" })).toBe(true);
    expect(fits({ name: "Fort Kochi beach", city: "Kochi" }, { title: "Fort Kochi, Kerala", file: "Fort_Kochi_beach.jpg" })).toBe(true);
    expect(fits({ name: "Old Town Square", city: "Prague" }, { title: "Old Town Square", file: "Square_riot_2010.jpg" })).toBe(false);
  });
  it("a person only when the description says born or gives a lifespan", () => {
    expect(fits({ name: "Kerala Blasters stadium", city: "Kochi" }, { title: "Kerala Blasters stadium", file: "Stadium.jpg", description: "Home of a football player's club" })).toBe(true);
    expect(fits({ name: "Anne Frank House", city: "Amsterdam" }, { title: "Anne Frank", file: "Anne.jpg", description: "Diarist (1929–1945)" })).toBe(false);
  });
});
