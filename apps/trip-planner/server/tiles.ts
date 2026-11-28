// Map tiles served by the app itself: the app's content policy lets the page load images only from the app, so the Map tab
// asks here and this fetches each OpenStreetMap tile once, keeps it on disk, and serves it same-origin.
import type { Hono } from "hono";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "fs/promises";
import { join } from "path";

const UPSTREAM = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
/** OpenStreetMap's tile policy asks for a User-Agent naming the app: generic, never the person's name, email or trip. */
export const TILE_USER_AGENT = "FlockTripPlanner/0.3 (map tiles for a self-hosted trip planner app)";
export const MAX_ZOOM = 19;
/** Tiles barely change: the browser keeps each one for 30 days. */
const CACHE_HEADER = "public, max-age=2592000, immutable";
/** A real tile is ~20 KB: anything past this is not one. */
const MAX_TILE_BYTES = 1_000_000;
/** Past this the cache stops growing (tiles are still served, fetched each time). */
export const MAX_CACHE_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 8000;

/** Bytes already in the cache directory (counted once, at the first tile asked after a start). */
async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  const walk = async (d: string) => {
    let names: string[] = [];
    try { names = await readdir(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      try { const s = await stat(p); if (s.isDirectory()) await walk(p); else total += s.size; } catch { /* gone meanwhile */ }
    }
  };
  await walk(dir);
  return total;
}

/** z, x and y as whole numbers in range for that zoom, or null. */
export function parseTile(z: string, x: string, file: string): { z: number; x: number; y: number } | null {
  const m = /^(\d{1,7})\.png$/.exec(file);
  if (!m || !/^\d{1,2}$/.test(z) || !/^\d{1,7}$/.test(x)) return null;
  const zz = Number(z), xx = Number(x), yy = Number(m[1]);
  if (zz > MAX_ZOOM) return null;
  const n = 2 ** zz;
  return xx < n && yy < n ? { z: zz, x: xx, y: yy } : null;
}

export function tileRoutes(hono: Hono<any>, opts: { dir: string; fetch?: typeof fetch; maxCacheBytes?: number; timeoutMs?: number }) {
  const doFetch = opts.fetch ?? fetch;
  const cap = opts.maxCacheBytes ?? MAX_CACHE_BYTES;
  const inflight = new Map<string, Promise<Uint8Array | null>>();
  /** What was on disk at the first tile, plus what this process has written since. */
  let onDisk: Promise<number> | null = null;
  let written = 0;

  /** The tile's bytes: from disk, else fetched once (two asks for one tile share the fetch) and written to disk. */
  const tile = (z: number, x: number, y: number): Promise<Uint8Array | null> => {
    const key = `${z}/${x}/${y}`;
    const running = inflight.get(key);
    if (running) return running;
    const path = join(opts.dir, String(z), String(x), `${y}.png`);
    const p = (async () => {
      try { return new Uint8Array(await readFile(path)); } catch { /* not cached yet */ }
      // A hung connection is given up, so the tile can be asked again.
      const res = await doFetch(UPSTREAM(z, x, y), { headers: { "User-Agent": TILE_USER_AGENT, Accept: "image/png" }, signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS) });
      // Only a real image is served or kept: a 200 page from a portal or proxy is not a tile.
      if (res.status !== 200 || !(res.headers.get("content-type") ?? "").startsWith("image/")) return null;
      if (Number(res.headers.get("content-length") ?? 0) > MAX_TILE_BYTES) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_TILE_BYTES) return null;
      onDisk ??= sizeOf(opts.dir);
      const before = await onDisk;
      if (before + written + bytes.length > cap) return bytes;
      written += bytes.length;
      await mkdir(join(opts.dir, String(z), String(x)), { recursive: true });
      // Written whole, then moved into place: a reader never sees half a tile.
      const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, bytes);
      await rename(tmp, path);
      return bytes;
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };

  hono.get("/api/tiles/:z/:x/:file", async (c) => {
    const t = parseTile(c.req.param("z"), c.req.param("x"), c.req.param("file"));
    if (!t) return c.json({ ok: false, say: "No such map tile." }, 400);
    let bytes: Uint8Array | null = null;
    try { bytes = await tile(t.z, t.x, t.y); } catch { /* network down: the page shows the map without this tile */ }
    if (!bytes) return c.json({ ok: false, say: "Couldn't load this part of the map." }, 502);
    return c.body(bytes as any, 200, { "Content-Type": "image/png", "Cache-Control": CACHE_HEADER });
  });
}
