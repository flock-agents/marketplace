import { describe, it, expect } from "bun:test";
import { mkdtempSync, readdirSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { photoRoutes, photoKey, isPrivateAddress, MAX_PHOTO_BYTES } from "./photos";

const JPG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const jpg = () => new Response(JPG, { status: 200, headers: { "Content-Type": "image/jpeg" } });
const boot = (answer: (init?: RequestInit) => Response | Promise<Response> = jpg, extra: { maxCacheBytes?: number; timeoutMs?: number } = {}, dns: Record<string, string[]> = {}) => {
  const calls: { url: string; ua: string | null }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
    return answer(init);
  }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), "trip-photos-"));
  const hono = new Hono();
  photoRoutes(hono, { dir, fetch: fetcher, resolve: async (h) => dns[h] ?? ["93.184.216.34"], ...extra });
  const get = (u: string) => hono.request(`/api/photo?u=${encodeURIComponent(u)}`);
  return { calls, dir, get };
};
const U = "https://upload.example.org/goa.jpg";

describe("GET /api/photo", () => {
  it("serves an image once and from cache after", async () => {
    const t = boot();
    const a = await t.get(U), b = await t.get(U);
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(JPG);
    expect(new Uint8Array(await b.arrayBuffer())).toEqual(JPG);
    expect(b.headers.get("content-type")).toBe("image/jpeg");
    expect(t.calls.length).toBe(1);
    expect(t.calls[0].ua).toContain("FlockTripPlanner/0.4");
  });
  it("asks Wikimedia Commons for a 960px copy of a file, never the original (live Bali run: all 8 originals were 5 to 7 MB)", async () => {
    const t = boot();
    expect((await t.get("https://commons.wikimedia.org/wiki/Special:FilePath/Monkey_Forest.jpg")).status).toBe(200);
    expect((await t.get("https://commons.wikimedia.org/wiki/File:Tanah_Lot,_Bali.jpg")).status).toBe(200);
    expect((await t.get("https://commons.wikimedia.org/wiki/Special:FilePath/Sized.jpg?width=400")).status).toBe(200);
    expect((await t.get("https://en.wikipedia.org/wiki/Special:Redirect/file/Ubud.jpg")).status).toBe(200);
    expect(t.calls.map((c) => c.url)).toEqual([
      "https://commons.wikimedia.org/wiki/Special:FilePath/Monkey_Forest.jpg?width=960",
      "https://commons.wikimedia.org/wiki/Special:FilePath/Tanah_Lot,_Bali.jpg?width=960",
      "https://commons.wikimedia.org/wiki/Special:FilePath/Sized.jpg?width=400",
      "https://en.wikipedia.org/wiki/Special:FilePath/Ubud.jpg?width=960",
    ]);
  });
  it("leaves every other link as it is", async () => {
    const t = boot();
    await t.get("https://upload.wikimedia.org/wikipedia/commons/4/46/Monkey_Forest.jpg");
    await t.get("https://example.org/wiki/File:X.jpg");
    expect(t.calls.map((c) => c.url)).toEqual(["https://upload.wikimedia.org/wikipedia/commons/4/46/Monkey_Forest.jpg", "https://example.org/wiki/File:X.jpg"]);
  });
  it("refuses a 200 text/html answer", async () => {
    const t = boot(() => new Response("<html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    expect((await t.get(U)).status).toBe(404);
    expect(readdirSync(t.dir).filter((n) => !n.endsWith(".fail")).length).toBe(0);
  });
  it("refuses over 3 MB by content-length and by body", async () => {
    const byHeader = boot(() => new Response(JPG, { status: 200, headers: { "Content-Type": "image/png", "Content-Length": String(MAX_PHOTO_BYTES + 1) } }));
    expect((await byHeader.get(U)).status).toBe(404);
    const byBody = boot(() => new Response(new Uint8Array(MAX_PHOTO_BYTES + 1), { status: 200, headers: { "Content-Type": "image/png" } }));
    expect((await byBody.get(U)).status).toBe(404);
    expect(readdirSync(byBody.dir).filter((n) => !n.endsWith(".fail")).length).toBe(0);
  });
  it("times out", async () => {
    const t = boot((init) => new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted")))), { timeoutMs: 50 });
    expect((await t.get(U)).status).toBe(404);
  });
  it("a failed url is not fetched again within 24 h", async () => {
    const t = boot(() => new Response("nope", { status: 404 }));
    expect((await t.get(U)).status).toBe(404);
    expect((await t.get(U)).status).toBe(404);
    expect(t.calls.length).toBe(1);
  });
  it("refuses non-http(s) and private hosts", async () => {
    const t = boot();
    for (const u of ["file:///etc/passwd", "http://127.0.0.1/a.jpg", "http://10.0.0.1/a.jpg", "http://localhost/a.jpg", "http://192.168.1.2/a.jpg", "not a url", ""]) {
      expect((await t.get(u)).status).toBe(400);
    }
    expect(t.calls.length).toBe(0);
  });
  it("keys a url by its sha256", () => {
    expect(photoKey(U)).toMatch(/^[0-9a-f]{64}$/);
    expect(photoKey(U)).toBe(photoKey(U));
    expect(photoKey(U)).not.toBe(photoKey(`${U}?x`));
  });
  it("refuses a host that resolves to a private address", async () => {
    const t = boot(jpg, {}, { "evil.example.org": ["93.184.216.34", "127.0.0.1"], "v6.example.org": ["fd00::1"], "m.example.org": ["::ffff:10.0.0.1"] });
    for (const h of ["evil.example.org", "v6.example.org", "m.example.org"]) expect((await t.get(`https://${h}/a.jpg`)).status).toBe(400);
    expect(t.calls.length).toBe(0);
  });
  it("refuses a redirect to a private address and does not follow it", async () => {
    const t = boot(() => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:35626/x.jpg" } }));
    expect((await t.get(U)).status).toBe(404);
    expect(t.calls.length).toBe(1);
  });
  it("follows a redirect to a public host, at most 3 hops", async () => {
    const ok = boot((init) => jpg());
    let n = 0;
    const hop = boot(() => ++n === 1 ? new Response(null, { status: 301, headers: { Location: "/real.jpg" } }) : jpg());
    expect((await hop.get(U)).status).toBe(200);
    expect(hop.calls.map((c) => c.url)).toEqual([U, "https://upload.example.org/real.jpg"]);
    const loop = boot(() => new Response(null, { status: 302, headers: { Location: "/again.jpg" } }));
    expect((await loop.get(U)).status).toBe(404);
    expect(loop.calls.length).toBe(4);
    expect(ok).toBeDefined();
  });
  it("refuses an SVG and any non-raster image", async () => {
    for (const type of ["image/svg+xml", "image/x-icon", "image/tiff"]) {
      const t = boot(() => new Response("<svg/>", { status: 200, headers: { "Content-Type": type } }));
      expect((await t.get(U)).status).toBe(404);
      expect(readdirSync(t.dir).filter((n) => !n.endsWith(".fail")).length).toBe(0);
    }
  });
  it("serves with nosniff and a sandbox policy", async () => {
    const res = await boot().get(U);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  });
  it("stops reading a body that runs past 3 MB", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(1_000_000)); } });
    const t = boot(() => new Response(body, { status: 200, headers: { "Content-Type": "image/png" } }));
    expect((await t.get(U)).status).toBe(404);
    expect(pulled).toBeLessThan(8);
  });
  it("keeps no .tmp file and serves past the cache cap without caching", async () => {
    const t = boot(jpg, { maxCacheBytes: 1 });
    expect((await t.get(U)).status).toBe(200);
    expect(readdirSync(t.dir).filter((n) => n.endsWith(".tmp") || n.endsWith(".img")).length).toBe(0);
  });
  it("does not resolve the host again for a photo already on disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-photos-"));
    let lookups = 0;
    const hono = new Hono();
    photoRoutes(hono, { dir, fetch: (async () => jpg()) as unknown as typeof fetch, resolve: async () => { lookups++; return ["93.184.216.34"]; } });
    const get = () => hono.request(`/api/photo?u=${encodeURIComponent(U)}`);
    expect((await get()).status).toBe(200);
    expect((await get()).status).toBe(200);
    expect(lookups).toBe(1);
  });
  it("gives up on a host whose lookup hangs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trip-photos-"));
    const hono = new Hono();
    photoRoutes(hono, { dir, fetch: (async () => jpg()) as unknown as typeof fetch, resolve: () => new Promise<string[]>(() => {}), lookupTimeoutMs: 50 });
    const started = Date.now();
    expect((await hono.request(`/api/photo?u=${encodeURIComponent(U)}`)).status).toBe(400);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it("tells private addresses from public ones", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.1", "169.254.1.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1"]) expect(isPrivateAddress(a)).toBe(true);
    for (const a of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) expect(isPrivateAddress(a)).toBe(false);
  });
});
