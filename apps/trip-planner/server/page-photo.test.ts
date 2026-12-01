import { describe, it, expect } from "bun:test";
import { previewImage, pagePhoto, isPhotoLink, isSocialPage } from "./page-photo";

const PAGE = "https://resort.example.com/en/home";
const html = (head: string, type = "text/html; charset=utf-8") => new Response(`<!doctype html><html><head>${head}</head><body><meta property="og:image" content="https://resort.example.com/body.jpg"></body></html>`, { status: 200, headers: { "Content-Type": type } });
/** A fetch that answers by link, and a DNS that answers by host (public unless named). */
const net = (pages: Record<string, () => Response>, dns: Record<string, string[]> = {}) => {
  const calls: { url: string; ua: string | null; redirect?: string }[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, ua: new Headers(init?.headers).get("User-Agent"), redirect: init?.redirect });
    const p = pages[url];
    if (!p) throw new Error("offline");
    return p();
  }) as unknown as typeof fetch;
  return { calls, o: { fetch: fetcher, resolve: async (h: string) => dns[h] ?? ["93.184.216.34"] } };
};

describe("previewImage: the picture a page names for link previews", () => {
  it("reads og:image, either attribute order, single or double quotes, and decodes &amp;", () => {
    expect(previewImage(`<head><meta property="og:image" content="https://a.example/p.jpg?w=1&amp;h=2"></head>`, PAGE)).toBe("https://a.example/p.jpg?w=1&h=2");
    expect(previewImage(`<head><meta content='https://a.example/q.jpg' property='og:image' /></head>`, PAGE)).toBe("https://a.example/q.jpg");
  });
  it("resolves a relative link against the page's final address", () => {
    expect(previewImage(`<head><meta property="og:image" content="/img/pool.jpg"></head>`, PAGE)).toBe("https://resort.example.com/img/pool.jpg");
  });
  it("falls to og:image:secure_url, og:image:url, then twitter:image and twitter:image:src", () => {
    expect(previewImage(`<head><meta property="og:image" content="http://a.example/plain.jpg"><meta property="og:image:secure_url" content="https://a.example/secure.jpg"></head>`, PAGE)).toBe("https://a.example/secure.jpg");
    expect(previewImage(`<head><meta name="twitter:image" content="https://a.example/t.jpg"><meta property="og:image:url" content="https://a.example/u.jpg"></head>`, PAGE)).toBe("https://a.example/u.jpg");
    expect(previewImage(`<head><meta name="twitter:image:src" content="https://a.example/ts.jpg"></head>`, PAGE)).toBe("https://a.example/ts.jpg");
  });
  it("reads only the head's meta tags, and answers null when there is none", () => {
    expect(previewImage(`<head><title>x</title></head><body><meta property="og:image" content="https://a.example/body.jpg"></body>`, PAGE)).toBeNull();
    expect(previewImage("", PAGE)).toBeNull();
  });
  it("skips what is plainly not a photo: an svg, an ico, a logo, a favicon, a sprite, a placeholder, a default file", () => {
    for (const bad of ["https://a.example/brand.svg", "https://a.example/favicon.ico", "https://a.example/img/Logo-big.png", "https://a.example/logos/x.png", "https://a.example/sprite.png", "https://a.example/placeholder.jpg", "https://a.example/img/default.jpg", "https://a.example/default-share.png"])
      expect(isPhotoLink(bad)).toBe(false);
    // A Drupal site keeps every upload under /sites/default/files: only the file's own name says "default".
    expect(isPhotoLink("https://a.example/sites/default/files/pool.jpg")).toBe(true);
    expect(isPhotoLink("http://a.example/pool.jpg")).toBe(false);
    // Booking.com's photo with its signature dropped will not load as written (intake.ts).
    expect(isPhotoLink("https://cf.bstatic.com/xdata/images/hotel/max1024x768/1.jpg")).toBe(false);
    expect(previewImage(`<head><meta property="og:image" content="https://a.example/logo.png"><meta name="twitter:image" content="https://a.example/pool.jpg"></head>`, PAGE)).toBe("https://a.example/pool.jpg");
  });
});

describe("pagePhoto: one guarded read of the place's own page", () => {
  it("answers the page's preview picture, asked with the app's generic User-Agent and redirects followed by hand", async () => {
    const t = net({ [PAGE]: () => html(`<meta property="og:image" content="/img/pool.jpg">`) });
    expect(await pagePhoto(PAGE, t.o)).toBe("https://resort.example.com/img/pool.jpg");
    expect(t.calls).toEqual([{ url: PAGE, ua: "FlockTripPlanner/0.4 (photos for a self-hosted trip planner app)", redirect: "manual" }]);
  });
  it("never asks a link that is not https, a local name, or a host on a private, loopback or link-local address", async () => {
    const t = net({}, { "intranet.example.com": ["10.0.0.5"], "meta.example.com": ["169.254.169.254"], "both.example.com": ["93.184.216.34", "127.0.0.1"] });
    for (const u of ["http://resort.example.com/", "https://localhost/x", "https://127.0.0.1/x", "https://[::1]/x", "https://intranet.example.com/", "https://meta.example.com/latest", "https://both.example.com/", "file:///etc/passwd", "not a link"])
      expect(await pagePhoto(u, t.o)).toBeNull();
    expect(t.calls).toEqual([]);
  });
  it("checks every redirect hop: one to a private address or to plain http is not followed", async () => {
    const to = (loc: string) => () => new Response(null, { status: 302, headers: { Location: loc } });
    const a = net({ [PAGE]: to("https://inside.example.com/admin") }, { "inside.example.com": ["192.168.1.1"] });
    expect(await pagePhoto(PAGE, a.o)).toBeNull();
    expect(a.calls.map((c) => c.url)).toEqual([PAGE]);
    const b = net({ [PAGE]: to("http://resort.example.com/plain") });
    expect(await pagePhoto(PAGE, b.o)).toBeNull();
    expect(b.calls.map((c) => c.url)).toEqual([PAGE]);
  });
  it("follows a public redirect and resolves the picture against the final address", async () => {
    const t = net({ [PAGE]: () => new Response(null, { status: 301, headers: { Location: "https://www.resort.example.com/home/" } }), "https://www.resort.example.com/home/": () => html(`<meta property="og:image" content="pool.jpg">`) });
    expect(await pagePhoto(PAGE, t.o)).toBe("https://www.resort.example.com/home/pool.jpg");
  });
  it("gives up after too many redirects", async () => {
    const pages: Record<string, () => Response> = {};
    for (let i = 0; i < 6; i++) pages[`https://resort.example.com/${i}`] = () => new Response(null, { status: 302, headers: { Location: `/${i + 1}` } });
    const t = net(pages);
    expect(await pagePhoto("https://resort.example.com/0", t.o)).toBeNull();
    expect(t.calls.length).toBe(4);
  });
  it("reads only an html answer, and only a 200", async () => {
    expect(await pagePhoto(PAGE, net({ [PAGE]: () => html(`<meta property="og:image" content="/p.jpg">`, "application/json") }).o)).toBeNull();
    expect(await pagePhoto(PAGE, net({ [PAGE]: () => new Response(`<head><meta property="og:image" content="/p.jpg"></head>`, { status: 404, headers: { "Content-Type": "text/html" } }) }).o)).toBeNull();
    expect(await pagePhoto(PAGE, net({}).o)).toBeNull(); // offline
  });
  it("reads only the first 200 KB: a picture named after that is not seen, and a huge page is not held whole", async () => {
    const late = `<head>${"<!-- pad -->".repeat(20_000)}<meta property="og:image" content="/late.jpg"></head>`;
    expect(late.length).toBeGreaterThan(200_000);
    expect(await pagePhoto(PAGE, net({ [PAGE]: () => new Response(late, { status: 200, headers: { "Content-Type": "text/html" } }) }).o)).toBeNull();
    const early = `<head><meta property="og:image" content="/early.jpg">${"<!-- pad -->".repeat(20_000)}</head>`;
    expect(await pagePhoto(PAGE, net({ [PAGE]: () => new Response(early, { status: 200, headers: { "Content-Type": "text/html" } }) }).o)).toBe("https://resort.example.com/early.jpg");
  });
  it("gives a hung page up at the time limit", async () => {
    const fetcher = ((_: string, init?: RequestInit) => new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await pagePhoto(PAGE, { fetch: fetcher, resolve: async () => ["93.184.216.34"], timeoutMs: 30 })).toBeNull();
  });
  it("never reads a social profile: its preview picture is an avatar or a logo", async () => {
    const t = net({ "https://www.instagram.com/someresort/": () => html(`<meta property="og:image" content="https://scontent.example/avatar.jpg">`) });
    for (const u of ["https://www.instagram.com/someresort/", "https://facebook.com/someresort", "https://m.facebook.com/x", "https://x.com/someresort", "https://twitter.com/someresort", "https://in.linkedin.com/company/x"]) {
      expect(isSocialPage(u)).toBe(true);
      expect(await pagePhoto(u, t.o)).toBeNull();
    }
    expect(isSocialPage("https://notfacebook.com/x")).toBe(false);
    expect(t.calls).toEqual([]);
  });
});
