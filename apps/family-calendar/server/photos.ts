// An event's photo, kept by the calendar itself (3.7.0): the page may load images only from the app, and a source's own link
// (the trip app's, which is private) is not one the family can open. So the link is fetched here once, kept on disk under its
// key, and served same-origin at /api/photos/<key>. Only a kept key is ever served: the route fetches nothing.
// Ported from Trip Planner's photos.ts (its guards: public hosts only, every redirect hop checked, raster types, size caps).
import type { Hono } from "hono";
import { createHash } from "crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "fs/promises";
import { join } from "path";
import { lookup } from "dns/promises";

/** A generic name for the app, never the family's names or anything of theirs. */
export const PHOTO_USER_AGENT = "FlockFamilyCalendar/3.7 (event photos for a self-hosted family calendar app)";
const CACHE_HEADER = "public, max-age=2592000, immutable";
export const MAX_PHOTO_BYTES = 3_000_000;
export const MAX_PHOTO_CACHE_BYTES = 100 * 1024 * 1024;
const TIMEOUT_MS = 8000;
/** A link that failed is not asked again for a day. */
const FAIL_MS = 24 * 3600_000;
export const LOOKUP_TIMEOUT_MS = 3000;
const KEY = /^[a-f0-9]{64}$/;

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

export type Resolver = (host: string) => Promise<string[]>;
export const systemResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** An https link that is not by name a local one, or null. */
export function httpsUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return null;
  return u;
}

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

/** An https link whose host is a public address (every address it resolves to), or null. */
export async function publicUrl(raw: string, resolve: Resolver, timeoutMs: number): Promise<URL | null> {
  const u = httpsUrl(raw);
  return u && (await publicHost(u, resolve, timeoutMs)) ? u : null;
}

/** A Wikimedia file page or original as the same file at 960px wide (originals run to many megabytes). */
export function sizedCommons(u: URL): URL {
  if (!/(^|\.)(wikimedia|wikipedia)\.org$/.test(u.hostname.toLowerCase())) return u;
  const m = /^\/wiki\/(?:File:|Special:FilePath\/|Special:Redirect\/file\/)(.+)$/i.exec(u.pathname);
  if (!m || u.searchParams.has("width")) return u;
  return new URL(`https://${u.hostname}/wiki/Special:FilePath/${m[1]}?width=960`);
}

/** Raster types only: an SVG is a document that can run script in the app's origin. */
const RASTER = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const MAX_HOPS = 3;

/** One link fetched with its redirects followed by hand, each hop checked like the first (https, a public host). */
export async function fetchHops(u: URL, o: { fetch: typeof fetch; resolve: Resolver; lookupMs: number; signal: AbortSignal; accept: string }): Promise<{ res: Response; at: URL } | null> {
  let at = u;
  for (let hop = 0; ; hop++) {
    const res = await o.fetch(at.href, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: o.accept }, signal: o.signal, redirect: "manual" });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!to) return { res, at };
    await res.body?.cancel().catch(() => {});
    let next: URL | null = null;
    try { next = await publicUrl(new URL(to, at).href, o.resolve, o.lookupMs); } catch { next = null; }
    if (!next || hop === MAX_HOPS) return null;
    at = next;
  }
}

/** The body, read as it arrives and given up at the limit (null); with `keep`, its first `max` bytes instead. */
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
  let total = 0, names: string[] = [];
  try { names = await readdir(dir); } catch { return 0; }
  for (const n of names) { try { total += (await stat(join(dir, n))).size; } catch { /* gone meanwhile */ } }
  return total;
}

export const photoKey = (url: string): string => createHash("sha256").update(url).digest("hex");

export interface PhotoStore {
  /** Keeps the photo at `url` on disk: its key once kept (or already kept), null when it could not be (refused, failed, full). */
  keep(url: string): Promise<string | null>;
  /** A kept photo by its key, or null. */
  read(key: string): Promise<{ bytes: Uint8Array; type: string } | null>;
}

export function photoStore(opts: { dir: string; fetch?: typeof fetch; resolve?: Resolver; maxCacheBytes?: number; timeoutMs?: number; lookupTimeoutMs?: number }): PhotoStore {
  const resolve = opts.resolve ?? systemResolver, lookupMs = opts.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS;
  const doFetch = opts.fetch ?? fetch, cap = opts.maxCacheBytes ?? MAX_PHOTO_CACHE_BYTES;
  const inflight = new Map<string, Promise<string | null>>();
  let onDisk: Promise<number> | null = null;
  let written = 0;
  const paths = (key: string) => ({ path: join(opts.dir, `${key}.img`), typePath: join(opts.dir, `${key}.type`), failPath: join(opts.dir, `${key}.fail`) });
  const read = async (key: string) => {
    if (!KEY.test(key)) return null;
    const { path, typePath } = paths(key);
    try { return { bytes: new Uint8Array(await readFile(path)), type: (await readFile(typePath, "utf8")) || "image/jpeg" }; } catch { return null; }
  };
  const failed = async (p: string) => { try { return Date.now() - (await stat(p)).mtimeMs < FAIL_MS; } catch { return false; } };
  const remember = async (p: string) => { try { await mkdir(opts.dir, { recursive: true }); await writeFile(p, ""); } catch { /* best effort */ } };

  const keep = (raw: string): Promise<string | null> => {
    const given = httpsUrl(raw);
    if (!given) return Promise.resolve(null);
    const u = sizedCommons(given), key = photoKey(u.href);
    const running = inflight.get(key);
    if (running) return running;
    const p = (async (): Promise<string | null> => {
      const { path, typePath, failPath } = paths(key);
      if (await read(key)) return key;
      if (await failed(failPath)) return null;
      try {
        if (!(await publicHost(u, resolve, lookupMs))) { await remember(failPath); return null; }
        const got = await fetchHops(u, { fetch: doFetch, resolve, lookupMs, signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS), accept: "image/*" });
        if (!got) { await remember(failPath); return null; }
        const res = got.res;
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (res.status !== 200 || !RASTER.has(type) || Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) { await res.body?.cancel().catch(() => {}); await remember(failPath); return null; }
        const bytes = await readCapped(res, MAX_PHOTO_BYTES);
        if (!bytes || !bytes.length) { await remember(failPath); return null; }
        onDisk ??= sizeOf(opts.dir);
        if ((await onDisk) + written + bytes.length > cap) return null;   // full: no photo rather than an unbounded cache
        await mkdir(opts.dir, { recursive: true });
        // Written whole, then moved into place: a reader never sees half a photo.
        const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
        try {
          await writeFile(typePath, type);
          await writeFile(tmp, bytes);
          await rename(tmp, path);
          written += bytes.length;
          return key;
        } catch { await rm(tmp, { force: true }).catch(() => {}); return null; }
      } catch { await remember(failPath); return null; }
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
  return { keep, read };
}

/** GET /api/photos/:key: a kept photo, same-origin. Fetches nothing: an unknown key is a 404. */
export function photoRoutes(hono: Hono<any>, store: PhotoStore) {
  hono.get("/api/photos/:key", async (c) => {
    const found = await store.read(c.req.param("key"));
    if (!found) return c.json({ ok: false, say: "No such photo." }, 404);
    return c.body(found.bytes as any, 200, { "Content-Type": found.type, "Cache-Control": CACHE_HEADER, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
  });
}
