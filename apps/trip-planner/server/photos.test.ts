import { describe, it, expect } from "bun:test";
import { mkdtempSync, readdirSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { photoRoutes, photoKey, MAX_PHOTO_BYTES } from "./photos";

const JPG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const jpg = () => new Response(JPG, { status: 200, headers: { "Content-Type": "image/jpeg" } });
const boot = (answer: (init?: RequestInit) => Response | Promise<Response> = jpg, extra: { maxCacheBytes?: number; timeoutMs?: number } = {}) => {
  const calls: { url: string; ua: string | null }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
    return answer(init);
  }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), "trip-photos-"));
  const hono = new Hono();
  photoRoutes(hono, { dir, fetch: fetcher, ...extra });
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
});
