import { describe, it, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { parseTile, tileRoutes, TILE_USER_AGENT } from "./tiles";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const png = () => new Response(PNG, { status: 200, headers: { "Content-Type": "image/png" } });
const boot = (answer: (init?: RequestInit) => Response | Promise<Response> = png, extra: { maxCacheBytes?: number; timeoutMs?: number } = {}) => {
  const calls: { url: string; ua: string | null }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
    return answer(init);
  }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), "trip-tiles-"));
  const hono = new Hono();
  tileRoutes(hono, { dir, fetch: fetcher, ...extra });
  return { hono, calls, dir, get: (p: string) => hono.request(p) };
};

describe("parseTile", () => {
  it("takes whole numbers in range for the zoom", () => {
    expect(parseTile("0", "0", "0.png")).toEqual({ z: 0, x: 0, y: 0 });
    expect(parseTile("5", "31", "31.png")).toEqual({ z: 5, x: 31, y: 31 });
    expect(parseTile("19", "524287", "1.png")).toEqual({ z: 19, x: 524287, y: 1 });
  });
  it("refuses anything else", () => {
    for (const [z, x, f] of [["0", "1", "0.png"], ["0", "0", "1.png"], ["20", "0", "0.png"], ["-1", "0", "0.png"], ["1.5", "0", "0.png"],
      ["3", "a", "0.png"], ["3", "0", "0.jpg"], ["3", "0", "..png"], ["3", "0", "0"], ["3", "1e1", "0.png"], ["3", "0", "-1.png"]]) {
      expect(parseTile(z, x, f)).toBeNull();
    }
  });
});

describe("GET /api/tiles/:z/:x/:y.png", () => {
  it("fetches the tile from OpenStreetMap with the app's User-Agent and serves it with a long cache header", async () => {
    const t = boot();
    const res = await t.get("/api/tiles/5/17/10.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toContain("max-age=2592000");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(t.calls).toEqual([{ url: "https://tile.openstreetmap.org/5/17/10.png", ua: TILE_USER_AGENT }]);
    expect(TILE_USER_AGENT).toMatch(/^FlockTripPlanner\//);
    expect(readFileSync(join(t.dir, "5", "17", "10.png"))).toEqual(Buffer.from(PNG));
  });
  it("a cached tile is served from disk without fetching again", async () => {
    const t = boot();
    await t.get("/api/tiles/5/17/10.png");
    const again = await t.get("/api/tiles/5/17/10.png");
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(PNG);
    expect(t.calls).toHaveLength(1);
  });
  it("two asks at once share one fetch", async () => {
    const t = boot();
    const [a, b] = await Promise.all([t.get("/api/tiles/6/1/2.png"), t.get("/api/tiles/6/1/2.png")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(t.calls).toHaveLength(1);
  });
  it("an out-of-range or malformed tile is refused before any fetch", async () => {
    const t = boot();
    for (const p of ["/api/tiles/20/0/0.png", "/api/tiles/2/4/0.png", "/api/tiles/2/0/4.png", "/api/tiles/x/0/0.png", "/api/tiles/2/0/0.jpg", "/api/tiles/2/0/%2e%2e.png"]) {
      expect((await t.get(p)).status).toBe(400);
    }
    expect(t.calls).toHaveLength(0);
  });
  it("an upstream refusal is a 502 and nothing is cached", async () => {
    const t = boot(() => new Response("no", { status: 429 }));
    expect((await t.get("/api/tiles/3/1/1.png")).status).toBe(502);
    expect(existsSync(join(t.dir, "3", "1", "1.png"))).toBe(false);
    expect((await t.get("/api/tiles/3/1/1.png")).status).toBe(502);
    expect(t.calls).toHaveLength(2);
  });
  it("a 200 that is not an image (a portal page) or is too big is not served or kept", async () => {
    const html = boot(() => new Response("<html>sign in</html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    expect((await html.get("/api/tiles/3/1/1.png")).status).toBe(502);
    expect(existsSync(join(html.dir, "3", "1", "1.png"))).toBe(false);
    const big = boot(() => new Response(new Uint8Array(1_100_000), { status: 200, headers: { "Content-Type": "image/png" } }));
    expect((await big.get("/api/tiles/3/1/1.png")).status).toBe(502);
    expect(existsSync(join(big.dir, "3", "1", "1.png"))).toBe(false);
  });
  it("a hung upstream is given up after the timeout, and the tile can be asked again", async () => {
    let n = 0;
    const t = boot((init) => (++n === 1
      ? new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
      : png()), { timeoutMs: 50 });
    expect((await t.get("/api/tiles/3/1/1.png")).status).toBe(502);
    expect((await t.get("/api/tiles/3/1/1.png")).status).toBe(200);
  });
  it("past the disk cap tiles are still served but no longer kept", async () => {
    const t = boot(png, { maxCacheBytes: PNG.length * 2 });
    for (const y of [0, 1, 2]) expect((await t.get(`/api/tiles/2/0/${y}.png`)).status).toBe(200);
    expect([0, 1, 2].map((y) => existsSync(join(t.dir, "2", "0", `${y}.png`)))).toEqual([true, true, false]);
  });
  it("the cap counts tiles already on disk from before a restart", async () => {
    const t = boot(png, { maxCacheBytes: PNG.length * 2 });
    await t.get("/api/tiles/2/0/0.png"); await t.get("/api/tiles/2/0/1.png");
    const again = new Hono();
    tileRoutes(again, { dir: t.dir, fetch: (async () => png()) as unknown as typeof fetch, maxCacheBytes: PNG.length * 2 });
    expect((await again.request("/api/tiles/2/0/2.png")).status).toBe(200);
    expect(existsSync(join(t.dir, "2", "0", "2.png"))).toBe(false);
  });
  it("a network error is a 502", async () => {
    const t = boot(() => { throw new Error("offline"); });
    expect((await t.get("/api/tiles/3/1/1.png")).status).toBe(502);
  });
});
