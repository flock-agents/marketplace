// Map tiles served by the app itself: the app's content policy lets the page load images only from the app, so the Map tab
// asks here and this fetches each OpenStreetMap tile once, keeps it on disk, and serves it same-origin.
import type { Hono } from "hono";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { join } from "path";

const UPSTREAM = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
/** OpenStreetMap's tile policy asks for a User-Agent naming the app: generic, never the person's name, email or trip. */
export const TILE_USER_AGENT = "FlockTripPlanner/0.3 (map tiles for a self-hosted trip planner app)";
export const MAX_ZOOM = 19;
/** Tiles barely change: the browser keeps each one for 30 days. */
const CACHE_HEADER = "public, max-age=2592000, immutable";

/** z, x and y as whole numbers in range for that zoom, or null. */
export function parseTile(z: string, x: string, file: string): { z: number; x: number; y: number } | null {
  const m = /^(\d{1,7})\.png$/.exec(file);
  if (!m || !/^\d{1,2}$/.test(z) || !/^\d{1,7}$/.test(x)) return null;
  const zz = Number(z), xx = Number(x), yy = Number(m[1]);
  if (zz > MAX_ZOOM) return null;
  const n = 2 ** zz;
  return xx < n && yy < n ? { z: zz, x: xx, y: yy } : null;
}

export function tileRoutes(hono: Hono<any>, opts: { dir: string; fetch?: typeof fetch }) {
  const doFetch = opts.fetch ?? fetch;
  const inflight = new Map<string, Promise<Uint8Array | null>>();

  /** The tile's bytes: from disk, else fetched once (two asks for one tile share the fetch) and written to disk. */
  const tile = (z: number, x: number, y: number): Promise<Uint8Array | null> => {
    const key = `${z}/${x}/${y}`;
    const running = inflight.get(key);
    if (running) return running;
    const path = join(opts.dir, String(z), String(x), `${y}.png`);
    const p = (async () => {
      try { return new Uint8Array(await readFile(path)); } catch { /* not cached yet */ }
      const res = await doFetch(UPSTREAM(z, x, y), { headers: { "User-Agent": TILE_USER_AGENT, Accept: "image/png" } });
      if (!res.ok) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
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
