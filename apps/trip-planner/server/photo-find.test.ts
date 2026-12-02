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
    // A thing of the stop's own city: a Budapest bath on an Amsterdam stop is refused now (the place check below).
    kit.db.insert(activities).values({ name: "Rijksmuseum", status: "suggested", stop_id: ams.id, updated_by: "t" } as any).run();
    const { f, asked } = wiki({ ...hits, "Rijksmuseum Amsterdam": { title: "Rijksmuseum", file: "Rijksmuseum.jpg", desc: "Dutch national museum in Amsterdam" } });
    await fillPhotos(kit, f);
    const row = (n: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === n);
    expect(row("Rijksmuseum")).toMatchObject({ photo_by: "lookup" });
    expect(row("Rijksmuseum").photo).toContain("Rijksmuseum.jpg");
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

describe("a looked-up photo must be of a thing in the activity's own place (live 2026-11-30, Wayanad)", () => {
  /** A Wikipedia answer with the article's title, description, extract and (when it has them) coordinates. */
  const wiki = (hits: Record<string, { title: string; desc?: string; extract?: string; at?: [number, number] }>) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      const u = new URL(url);
      const q = u.searchParams.get("gsrsearch")!;
      asked.push(q);
      expect(u.searchParams.get("prop")).toContain("coordinates"); // the same request, no second call
      const h = hits[q];
      if (!h) return new Response(JSON.stringify({ query: { pages: [] } }), { status: 200 });
      return new Response(JSON.stringify({ query: { pages: [{ title: h.title, pageimage: "Pic.jpg", ...(h.desc && { description: h.desc }), ...(h.extract && { extract: h.extract }),
        ...(h.at && { coordinates: [{ lat: h.at[0], lon: h.at[1], primary: true, globe: "earth" }] }), thumbnail: { source: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Pic.jpg/960px-${encodeURIComponent(h.title)}.jpg` } }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    return { f, asked };
  };
  const BANGKOK = { title: "Giant Swing", desc: "Religious structure in Bangkok, Thailand", extract: "The Giant Swing (Sao Chingcha) is a religious structure in Phra Nakhon, Bangkok, Thailand.", at: [13.7518, 100.5013] as [number, number] };
  const WAYANAD = { lat: 11.6854, lng: 76.132 };

  it("Bangkok's Giant Swing is refused for a Wayanad trip's \"Giant swing\": by the city's name, and by how far it is", async () => {
    const { f } = wiki({ "Giant swing": BANGKOK, "Giant swing Wayanad": BANGKOK });
    expect(await findPhoto("Giant swing", f, { name: "Giant swing", city: "Wayanad" })).toBe("");
    expect(await findPhoto("Giant swing Wayanad", f, { name: "Giant swing", city: "Wayanad" })).toBe("");
    expect(await findPhoto("Giant swing", f, { name: "Giant swing", city: "Wayanad", at: WAYANAD })).toBe("");
    // With no coordinates on the article either, the words decide.
    const { f: g } = wiki({ "Giant swing": { ...BANGKOK, at: undefined } });
    expect(await findPhoto("Giant swing", g, { name: "Giant swing", city: "Wayanad", at: WAYANAD })).toBe("");
  });
  it("an article that names the city, or sits near the activity's own pin, is kept", async () => {
    const { f } = wiki({
      "Edakkal Caves Wayanad": { title: "Edakkal Caves", desc: "Caves in Kerala, India", extract: "The Edakkal caves are two natural caves at Edakkal, 25 km from Kalpetta in the Wayanad district of Kerala." },
      "Banasura Sagar Dam": { title: "Banasura Sagar Dam", desc: "Dam in Kerala, India", extract: "An earth dam across the Karamanathodu river.", at: [11.6709, 75.9575] },
      "Chembra Peak Wayanad, Kerala": { title: "Chembra Peak", desc: "Mountain in Kerala", extract: "Chembra Peak is the highest peak in the Wayanad hills." },
    });
    expect(await findPhoto("Edakkal Caves Wayanad", f, { name: "Edakkal Caves", city: "Wayanad" })).toContain("Edakkal");
    expect(await findPhoto("Banasura Sagar Dam", f, { name: "Banasura Sagar Dam", city: "Wayanad", at: WAYANAD })).toContain("Banasura");
    // A region after the city's comma is not asked of the article.
    expect(await findPhoto("Chembra Peak Wayanad, Kerala", f, { name: "Chembra Peak", city: "Wayanad, Kerala" })).toContain("Chembra");
  });
  it("a far article is refused even when its words name the city; one with no city and no pin is judged as before", async () => {
    const { f } = wiki({
      "Old Town Square": { title: "Old Town Square", desc: "Square in Prague", extract: "A historic square in Prague.", at: [50.0875, 14.4213] },
      "Charles Bridge": { title: "Charles Bridge", desc: "Bridge" },
    });
    expect(await findPhoto("Old Town Square", f, { name: "Old Town Square", city: "Prague", at: { lat: 39.1, lng: -94.58 } })).toBe("");
    expect(await findPhoto("Charles Bridge", f, { name: "Charles Bridge" })).toContain("Charles");
  });
  it("a city's own photo is not checked this way", async () => {
    const { f } = wiki({ Kochi: { title: "Kochi", desc: "City in Kerala, India", at: [9.97, 76.28] } });
    expect(await findPhoto("Kochi", f, { name: "Kochi", kind: "city" })).toContain("Kochi");
  });
  it("fillPhotos checks a thing to do against its stop, and against its own pin when it has a place", async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-pf-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    routeRoutes(hono, kit, {});
    await agentOps(() => hono).set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Wayanad", nights: 3, photo: "https://agent.example/w.jpg" }], end: { place: "Home", date: "2026-06-05" } } as any, { platform: {}, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
    kit.db.delete(activities).run();
    const stop = (kit.db.select().from(schema.route_rows).all() as any[]).find((r) => r.place === "Wayanad");
    kit.db.insert(activities).values({ name: "Giant swing", status: "suggested", stop_id: stop.id, updated_by: "t" } as any).run();
    kit.db.insert(activities).values({ name: "Banasura Sagar Dam", place: "Padinjarathara, Kerala", lat: 11.67, lng: 75.96, status: "suggested", stop_id: stop.id, updated_by: "t" } as any).run();
    const { f } = wiki({ "Giant swing": BANGKOK, "Banasura Sagar Dam": { title: "Banasura Sagar Dam", desc: "Dam in Kerala, India", at: [11.6709, 75.9575] } });
    await fillPhotos(kit, f);
    const row = (n: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === n);
    expect(row("Giant swing")).toMatchObject({ photo: "", photo_by: "lookup" });
    expect(row("Banasura Sagar Dam").photo).toContain("Banasura");
  });
});

describe("a thing to do's photo: its own page first, then Wikipedia by name, then Wikipedia by where it is", () => {
  const boot = async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-pf-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    routeRoutes(hono, kit, {});
    await agentOps(() => hono).set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Wayanad", nights: 3, photo: "https://agent.example/w.jpg" }], end: { place: "Home", date: "2026-06-05" } } as any, { platform: {}, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
    kit.db.delete(activities).run();
    const stop = (kit.db.select().from(schema.route_rows).all() as any[]).find((r) => r.place === "Wayanad");
    const add = (v: Record<string, unknown>) => kit.db.insert(activities).values({ status: "suggested", stop_id: stop.id, updated_by: "t", ...v } as any).run();
    const row = (n: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === n);
    return { kit, add, row };
  };
  const thumb = (name: string) => `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${name}.jpg/960px-${name}.jpg`;
  /** One fetch for all three sources: a page by its link, Wikipedia's name search by its words, its geosearch by its point. */
  const world = (o: { pages?: Record<string, string | "fail">; names?: Record<string, { title: string; desc?: string } | "fail">; near?: Record<string, { title: string; at: [number, number]; desc?: string; file?: string }[] | "fail"> }) => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      const u = new URL(url);
      if (u.hostname !== "en.wikipedia.org") {
        asked.push(`page ${url}`);
        const p = o.pages?.[url];
        if (!p || p === "fail") throw new Error("offline");
        return new Response(`<html><head>${p}</head></html>`, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      const q = u.searchParams.get("gsrsearch"), c = u.searchParams.get("ggscoord");
      if (q != null) {
        asked.push(`name ${q}`);
        const h = o.names?.[q];
        if (h === "fail") throw new Error("offline");
        return new Response(JSON.stringify({ query: { pages: h ? [{ title: h.title, pageimage: `${h.title}.jpg`, description: h.desc, thumbnail: { source: thumb(encodeURIComponent(h.title)) } }] : [] } }), { status: 200 });
      }
      asked.push(`near ${c}`);
      expect(u.searchParams.get("ggsradius")).toBe("1000");
      const hits = o.near?.[c!];
      if (hits === "fail") throw new Error("offline");
      return new Response(JSON.stringify({ query: { pages: (hits ?? []).map((h) => ({ title: h.title, pageimage: h.file ?? `${h.title}.jpg`, description: h.desc, coordinates: [{ lat: h.at[0], lon: h.at[1], globe: "earth" }], thumbnail: { source: thumb(encodeURIComponent(h.title)) } })) } }), { status: 200 });
    }) as unknown as typeof fetch;
    return { f, asked, page: { resolve: async () => ["93.184.216.34"] } };
  };
  const SITE = "https://enooru.example.org/visit";

  it("takes its own page's picture, marks it the page's, and does not ask Wikipedia", async () => {
    const { kit, add, row } = await boot();
    add({ name: "En Ooru", page: SITE });
    const w = world({ pages: { [SITE]: `<meta property="og:image" content="/img/huts.jpg">` } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("En Ooru")).toMatchObject({ photo: "https://enooru.example.org/img/huts.jpg", photo_by: "page" });
    expect(w.asked).toEqual([`page ${SITE}`]);
  });
  it("a photo that came with it is never replaced, and its page is not asked", async () => {
    const { kit, add, row } = await boot();
    add({ name: "En Ooru", page: SITE, photo: "https://agent.example/e.jpg" });
    const w = world({ pages: { [SITE]: `<meta property="og:image" content="/img/huts.jpg">` } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("En Ooru")).toMatchObject({ photo: "https://agent.example/e.jpg", photo_by: null });
    expect(w.asked).toEqual([]);
  });
  it("a page with no picture (or that fails) leaves it to Wikipedia by name", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Edakkal Caves", page: SITE });
    const w = world({ pages: { [SITE]: "<title>x</title>" }, names: { "Edakkal Caves Wayanad": { title: "Edakkal Caves", desc: "Caves in Wayanad, Kerala" } } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("Edakkal Caves")).toMatchObject({ photo: thumb("Edakkal%20Caves"), photo_by: "lookup" });
    expect(w.asked).toEqual([`page ${SITE}`, "name Edakkal Caves Wayanad"]);
  });
  it("a page is asked once: not again on a later load while Wikipedia cannot be asked", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Edakkal Caves", page: SITE });
    const w = world({ pages: { [SITE]: "fail" }, names: { "Edakkal Caves Wayanad": "fail" } });
    await fillPhotos(kit, w.f, w.page);
    await fillPhotos(kit, w.f, w.page);
    expect(row("Edakkal Caves").photo).toBeNull();
    expect(w.asked.filter((a) => a.startsWith("page"))).toEqual([`page ${SITE}`]);
  });
  it("last, Wikipedia by where it is: the nearest article within 1 km that shares a word of its name (a dam under another spelling)", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Banasura Sagar Dam", place: "Padinjarathara", lat: 11.6709, lng: 75.9575, pin_by: "search" });
    const w = world({ near: { "11.6709|75.9575": [
      { title: "Padinjarathara", at: [11.6712, 75.9577] },                // nearer, but shares no word of the name
      { title: "Wayanad dam disaster", at: [11.671, 75.9576], file: "Dam_wreckage.jpg" }, // shares "dam": a disaster's picture
      { title: "Banasurasagar Dam", at: [11.6715, 75.958] },
      { title: "Dam Road", at: [11.69, 75.99] },                          // shares a word, further
    ] } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("Banasura Sagar Dam")).toMatchObject({ photo: thumb("Banasurasagar%20Dam"), photo_by: "lookup" });
    expect(w.asked).toEqual(["name Banasura Sagar Dam Wayanad", "name Banasura Sagar Dam", "near 11.6709|75.9575"]);
  });
  it("by where it is only for a point the place search gave: a pin found from a name or an address is not asked near", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Giant swing", lat: 11.6854, lng: 76.132 });
    add({ name: "Tea walk", place: "Wayanad", lat: 11.6854, lng: 76.132 });
    const w = world({ near: { "11.6854|76.132": [{ title: "Giant Swing", at: [11.6854, 76.132] }, { title: "Tea", at: [11.6854, 76.132] }] } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("Giant swing")).toMatchObject({ photo: "", photo_by: "lookup" });
    expect(row("Tea walk").photo).toBe("");
    expect(w.asked.some((a) => a.startsWith("near"))).toBe(false);
  });
  it("near: the city's own name is not a shared word, a person's page is refused, none is '' and a failed ask is left for later", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Wayanad Adventure Park", lat: 11.6, lng: 76.1, pin_by: "search" });
    add({ name: "Pazhassi tomb", lat: 11.8, lng: 76.0, pin_by: "search" });
    add({ name: "Zip line", lat: 11.5, lng: 76.2, pin_by: "search" });
    const w = world({ near: { "11.6|76.1": [{ title: "Wayanad Wildlife Sanctuary", at: [11.6, 76.1] }], "11.8|76": [{ title: "Pazhassi Raja", at: [11.8, 76.0], desc: "Indian king (1753–1805)" }], "11.5|76.2": "fail" } });
    await fillPhotos(kit, w.f, w.page);
    expect(row("Wayanad Adventure Park").photo).toBe("");
    expect(row("Pazhassi tomb").photo).toBe("");
    expect(row("Zip line").photo).toBeNull();
  });
  it("a search's own point also decides the name lookup's distance check, with no place text", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Giant swing", lat: 11.6854, lng: 76.132, pin_by: "search" });
    const f = (async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.get("ggscoord")) return new Response(JSON.stringify({ query: { pages: [] } }), { status: 200 });
      // An article that names Wayanad in its words, but sits in Bangkok: only the point can refuse it.
      return new Response(JSON.stringify({ query: { pages: [{ title: "Giant Swing", extract: "Not to be confused with the swing in Wayanad.", coordinates: [{ lat: 13.7518, lon: 100.5013, globe: "earth" }], thumbnail: { source: thumb("Giant_Swing") } }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    await fillPhotos(kit, f);
    expect(row("Giant swing").photo).toBe("");
  });
  it("revalidatePhotos clears a marked lookup photo the place check now refuses (live: Bangkok's Giant Swing on a Wayanad trip), keeps a good one, never a page's or an agent's", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Giant swing", photo: thumb("Giant_Swing"), photo_by: "lookup" });
    add({ name: "Edakkal Caves", photo: thumb("Edakkal_Caves"), photo_by: "lookup" });
    add({ name: "En Ooru", photo: "https://enooru.example.org/img/huts.jpg", photo_by: "page" });
    add({ name: "Tea walk", photo: "https://agent.example/tea.jpg" });
    const w = world({ names: { "Giant swing Wayanad": { title: "Giant Swing", desc: "Religious structure in Bangkok, Thailand" }, "Giant swing": { title: "Giant Swing", desc: "Religious structure in Bangkok, Thailand" }, "Edakkal Caves Wayanad": { title: "Edakkal Caves", desc: "Caves in Wayanad, Kerala" } } });
    expect(await revalidatePhotos(kit, w.f)).toBe(1);
    expect(row("Giant swing")).toMatchObject({ photo: "", photo_by: "lookup" });
    expect(row("Edakkal Caves")).toMatchObject({ photo: thumb("Edakkal_Caves"), photo_by: "lookup" });
    expect(row("En Ooru").photo).toBe("https://enooru.example.org/img/huts.jpg");
    expect(row("Tea walk").photo).toBe("https://agent.example/tea.jpg");
    // Once per copy of the app: not asked again on the next boot.
    w.asked.length = 0;
    expect(await revalidatePhotos(kit, w.f)).toBe(0);
    expect(w.asked).toEqual([]);
  });
  it("revalidatePhotos asks again on a later boot when Wikipedia could not be asked", async () => {
    const { kit, add, row } = await boot();
    add({ name: "Giant swing", photo: thumb("Giant_Swing"), photo_by: "lookup" });
    expect(await revalidatePhotos(kit, world({ names: { "Giant swing Wayanad": "fail" } }).f)).toBe(0);
    expect(row("Giant swing").photo).toBe(thumb("Giant_Swing"));
    expect(await revalidatePhotos(kit, world({ names: { "Giant swing": { title: "Giant Swing", desc: "Religious structure in Bangkok, Thailand" } } }).f)).toBe(1);
    expect(row("Giant swing").photo).toBe("");
  });
});
