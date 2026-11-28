// Photos served by the app itself: the app's content policy lets the page load images only from the app, so a city's or an idea's
// photo link is fetched here once, kept on disk, and served same-origin. Shaped like tiles.ts.
import type { Hono } from "hono";
import { createHash } from "crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "fs/promises";
import { join } from "path";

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

/** An http(s) link to a public host, or null: a file:, a loopback, a private-range or a link-local address is never fetched. */
function publicUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return null;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return null;
  }
  if (h.includes(":") && (h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"))) return null;
  return u;
}

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return 0; }
  for (const n of names) { try { total += (await stat(join(dir, n))).size; } catch { /* gone meanwhile */ } }
  return total;
}

type Photo = { bytes: Uint8Array; type: string };

export function photoRoutes(hono: Hono<any>, opts: { dir: string; fetch?: typeof fetch; maxCacheBytes?: number; timeoutMs?: number }) {
  const doFetch = opts.fetch ?? fetch;
  const cap = opts.maxCacheBytes ?? MAX_PHOTO_CACHE_BYTES;
  const inflight = new Map<string, Promise<Photo | null>>();
  let onDisk: Promise<number> | null = null;
  let written = 0;

  const failed = async (path: string) => { try { return Date.now() - (await stat(path)).mtimeMs < FAIL_MS; } catch { return false; } };
  const remember = async (path: string) => { try { await mkdir(opts.dir, { recursive: true }); await writeFile(path, ""); } catch { /* best effort */ } };

  const photo = (u: URL): Promise<Photo | null> => {
    const key = photoKey(u.href);
    const running = inflight.get(key);
    if (running) return running;
    const path = join(opts.dir, `${key}.img`), typePath = join(opts.dir, `${key}.type`), failPath = join(opts.dir, `${key}.fail`);
    const p = (async (): Promise<Photo | null> => {
      try { return { bytes: new Uint8Array(await readFile(path)), type: (await readFile(typePath, "utf8")) || "image/jpeg" }; } catch { /* not cached yet */ }
      if (await failed(failPath)) return null;
      try {
        // A hung connection is given up (and remembered as a failure, so it is not tried in a loop).
        const res = await doFetch(u.href, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: "image/*" }, signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS) });
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        // Only a real image is served or kept: a 200 page from a portal or a proxy is not a photo.
        if (res.status !== 200 || !type.startsWith("image/") || Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) { await remember(failPath); return null; }
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) { await remember(failPath); return null; }
        onDisk ??= sizeOf(opts.dir);
        if ((await onDisk) + written + bytes.length > cap) return { bytes, type };
        written += bytes.length;
        await mkdir(opts.dir, { recursive: true });
        // Written whole, then moved into place: a reader never sees half a photo.
        const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, bytes);
        await writeFile(typePath, type);
        await rename(tmp, path);
        return { bytes, type };
      } catch { await remember(failPath); return null; }
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };

  hono.get("/api/photo", async (c) => {
    const u = publicUrl(c.req.query("u") ?? "");
    if (!u) return c.json({ ok: false, say: "No such photo." }, 400);
    const found = await photo(u);
    if (!found) return c.json({ ok: false, say: "No photo." }, 404);
    return c.body(found.bytes as any, 200, { "Content-Type": found.type, "Cache-Control": CACHE_HEADER });
  });
}
