// Photos served by the app itself: the app's content policy lets the page load images only from the app, so a city's or an idea's
// photo link is fetched here once, kept on disk, and served same-origin. Shaped like tiles.ts.
import type { Hono } from "hono";
import { createHash } from "crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "fs/promises";
import { join } from "path";
import { lookup } from "dns/promises";
import { rm } from "fs/promises";

/** A generic name for the app, never the person's name, email or trip. */
export const PHOTO_USER_AGENT = "FlockTripPlanner/0.4 (photos for a self-hosted trip planner app)";
/** Photos barely change: the browser keeps each one for 30 days. */
const CACHE_HEADER = "public, max-age=2592000, immutable";
export const MAX_PHOTO_BYTES = 3_000_000;
export const MAX_PHOTO_CACHE_BYTES = 100 * 1024 * 1024;
const TIMEOUT_MS = 8000;
/** A link that failed is not asked again for a day. */
const FAIL_MS = 24 * 3600_000;

export const photoKey = (url: string): string => createHash("sha256").update(url).digest("hex");

/** True for an address that is not a public one: loopback, private, link-local, unique-local, unspecified (v4, v6, v4-mapped). */
export function isPrivateAddress(addr: string): boolean {
  const h = addr.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) return isPrivateAddress(mapped[1]);
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(":")) return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:");
  return false;
}

/** The hostname's addresses (all of them). */
export type Resolver = (host: string) => Promise<string[]>;
export const systemResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** A host lookup that does not answer in time is given up: a slow resolver never holds a photo request open. */
export const LOOKUP_TIMEOUT_MS = 3000;

/** An http(s) link that is not by name a local one, or null: never a file:, localhost or .local link. Its addresses are checked apart. */
function httpUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return null;
  return u;
}

/** True when every address the link's host resolves to is a public one (looked up within the timeout). */
async function publicHost(u: URL, resolve: Resolver, timeoutMs: number): Promise<boolean> {
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const literal = /^[\d.]+$/.test(h) || h.includes(":");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const addrs = literal ? [h] : await Promise.race([
      resolve(h),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("lookup timed out")), timeoutMs); }),
    ]);
    return addrs.length > 0 && !addrs.some(isPrivateAddress);
  } catch { return false; } finally { clearTimeout(timer); }
}

/** An http(s) link whose host is a public address (every address it resolves to), or null. */
export async function publicUrl(raw: string, resolve: Resolver, timeoutMs: number): Promise<URL | null> {
  const u = httpUrl(raw);
  return u && (await publicHost(u, resolve, timeoutMs)) ? u : null;
}

/** A Wikimedia file's width as the app asks for it: its originals run to many megabytes, over the cap. */
const COMMONS_WIDTH = 960;
/**
 * A Wikimedia file link as one that loads: a file's page ("/wiki/File:X.jpg") is a web page, and "Special:FilePath/X.jpg"
 * answers the original (live Bali run: the agent sent 8 such links, each 5 to 7 MB, so no thing to do had a photo). Both become
 * the same file at COMMONS_WIDTH, which Wikimedia scales itself. A link that already says a width, and any other link, is as given.
 */
export function sizedCommons(u: URL): URL {
  if (!/(^|\.)(wikimedia|wikipedia)\.org$/.test(u.hostname.toLowerCase())) return u;
  const m = /^\/wiki\/(?:File:|Special:FilePath\/|Special:Redirect\/file\/)(.+)$/i.exec(u.pathname);
  if (!m || u.searchParams.has("width")) return u;
  return new URL(`https://${u.hostname}/wiki/Special:FilePath/${m[1]}?width=${COMMONS_WIDTH}`);
}

/** Raster types only: an SVG is a document that can run script in the app's origin. */
const RASTER = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const MAX_HOPS = 3;

/**
 * One link fetched with its redirects followed by hand, each hop checked like the first link (a public host, every address of
 * it); null when a hop is refused or there are too many. The first link is the caller's to check. Also used for a place's own
 * page (page-photo.ts), which follows only https (`httpsOnly`).
 */
export async function fetchHops(u: URL, o: { fetch: typeof fetch; resolve: Resolver; lookupMs: number; signal: AbortSignal; accept: string; httpsOnly?: boolean }): Promise<{ res: Response; at: URL } | null> {
  let at = u;
  for (let hop = 0; ; hop++) {
    const res = await o.fetch(at.href, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: o.accept }, signal: o.signal, redirect: "manual" });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!to) return { res, at };
    await res.body?.cancel().catch(() => {});
    let next: URL | null = null;
    try { next = await publicUrl(new URL(to, at).href, o.resolve, o.lookupMs); } catch { next = null; }
    if (!next || hop === MAX_HOPS || (o.httpsOnly && next.protocol !== "https:")) return null;
    at = next;
  }
}

/** The body, read as it arrives and given up at the limit (null) so a huge answer is never held whole; with `keep`, its first
 *  `max` bytes are answered instead and the rest is never read. */
export async function readCapped(res: Response, max: number, keep = false): Promise<Uint8Array | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > max) {
      await reader.cancel().catch(() => {});
      if (!keep) return null;
      parts.push(value.subarray(0, max - total)); total = max;
      break;
    }
    total += value.length;
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return 0; }
  for (const n of names) { try { total += (await stat(join(dir, n))).size; } catch { /* gone meanwhile */ } }
  return total;
}

type Photo = { bytes: Uint8Array; type: string };

export function photoRoutes(hono: Hono<any>, opts: { dir: string; fetch?: typeof fetch; maxCacheBytes?: number; timeoutMs?: number; resolve?: Resolver; lookupTimeoutMs?: number }) {
  const resolve = opts.resolve ?? systemResolver;
  const lookupMs = opts.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS;
  const doFetch = opts.fetch ?? fetch;
  const cap = opts.maxCacheBytes ?? MAX_PHOTO_CACHE_BYTES;
  const inflight = new Map<string, Promise<Photo | null>>();
  let onDisk: Promise<number> | null = null;
  let written = 0;

  const failed = async (path: string) => { try { return Date.now() - (await stat(path)).mtimeMs < FAIL_MS; } catch { return false; } };
  const remember = async (path: string) => { try { await mkdir(opts.dir, { recursive: true }); await writeFile(path, ""); } catch { /* best effort */ } };

  const paths = (u: URL) => { const key = photoKey(u.href); return { key, path: join(opts.dir, `${key}.img`), typePath: join(opts.dir, `${key}.type`), failPath: join(opts.dir, `${key}.fail`) }; };
  const cached = async (u: URL): Promise<Photo | null> => {
    const { path, typePath } = paths(u);
    try { return { bytes: new Uint8Array(await readFile(path)), type: (await readFile(typePath, "utf8")) || "image/jpeg" }; } catch { return null; }
  };

  const photo = (u: URL): Promise<Photo | null> => {
    const { key, path, typePath, failPath } = paths(u);
    const running = inflight.get(key);
    if (running) return running;
    const p = (async (): Promise<Photo | null> => {
      const kept = await cached(u);
      if (kept) return kept;
      if (await failed(failPath)) return null;
      try {
        // A hung connection is given up (and remembered as a failure, so it is not tried in a loop). Redirects are followed by hand,
        // each hop checked like the first link.
        const signal = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
        const got = await fetchHops(u, { fetch: doFetch, resolve, lookupMs, signal, accept: "image/*" });
        if (!got) { await remember(failPath); return null; }
        const res = got.res;
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        // Only a real raster image is served or kept: a 200 page from a portal or a proxy, or an SVG, is not a photo.
        if (res.status !== 200 || !RASTER.has(type) || Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) { await res.body?.cancel().catch(() => {}); await remember(failPath); return null; }
        const bytes = await readCapped(res, MAX_PHOTO_BYTES);
        if (!bytes || !bytes.length) { await remember(failPath); return null; }
        onDisk ??= sizeOf(opts.dir);
        if ((await onDisk) + written + bytes.length > cap) return { bytes, type };
        await mkdir(opts.dir, { recursive: true });
        // Written whole, then moved into place: a reader never sees half a photo. The type follows the image.
        const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
        try {
          await writeFile(tmp, bytes);
          await rename(tmp, path);
          await writeFile(typePath, type);
          written += bytes.length;
        } catch { await rm(tmp, { force: true }).catch(() => {}); }
        return { bytes, type };
      } catch { await remember(failPath); return null; }
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };

  hono.get("/api/photo", async (c) => {
    const given = httpUrl(c.req.query("u") ?? "");
    const u = given && sizedCommons(given);
    if (!u) return c.json({ ok: false, say: "No such photo." }, 400);
    // A photo already kept is served without looking its host up again; a new one only once its host is public.
    const found = (await cached(u)) ?? ((await publicHost(u, resolve, lookupMs)) ? await photo(u) : undefined);
    if (found === undefined) return c.json({ ok: false, say: "No such photo." }, 400);
    if (!found) return c.json({ ok: false, say: "No photo." }, 404);
    return c.body(found.bytes as any, 200, { "Content-Type": found.type, "Cache-Control": CACHE_HEADER, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
  });
}
