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
import { findPhoto, fillPhotos } from "./photo-find";

const page = (src?: string) => new Response(JSON.stringify({ query: { pages: [src ? { title: "x", thumbnail: { source: src } } : { title: "x" }] } }), { status: 200 });
const fake = (answers: Record<string, string | undefined | "fail">) => {
  const asked: string[] = [];
  const f = (async (url: string) => {
    const q = new URL(url).searchParams.get("gsrsearch")!;
    asked.push(q);
    const a = answers[q];
    if (a === "fail") throw new Error("offline");
    return page(a);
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
    await agentOps(() => hono).set_route({ start: { place: "Home", date: "2026-06-02" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Atlantis", nights: 2, photo: "https://agent.example/atl.jpg" }], end: { place: "Home", date: "2026-06-07" } } as any, { platform: {}, agentId: "a", pressToken: null } as any);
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
