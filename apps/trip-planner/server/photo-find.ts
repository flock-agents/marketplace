// A city or a thing to do with no photo link gets one here, in code: the first Wikipedia article that matches its name (the
// city's name; the thing's name with its city) and that article's lead picture. The agent need not send one.
// "" marks a name Wikipedia answered for with no picture, so it is not asked again; a failed lookup leaves null, to try later.
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows } from "./db/schema";
import { activities } from "./search/schema";
import { PHOTO_USER_AGENT } from "./photos";

const API = "https://en.wikipedia.org/w/api.php";
const TIMEOUT_MS = 6000;
/** At most this many lookups at once: Wikipedia asks clients to go gently. */
const PARALLEL = 3;

/** The lead picture of the best-matching Wikipedia article: its link, "" when Wikipedia answered with none, or null when it could not be asked. */
export async function findPhoto(query: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const q = query.trim();
  if (!q) return "";
  const url = `${API}?action=query&format=json&formatversion=2&generator=search&gsrlimit=1&gsrsearch=${encodeURIComponent(q)}&prop=pageimages&piprop=thumbnail&pithumbsize=960`;
  try {
    const res = await fetcher(url, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { query?: { pages?: { thumbnail?: { source?: string } }[] } };
    const src = body.query?.pages?.[0]?.thumbnail?.source;
    if (!src) return "";
    const u = new URL(src);
    return u.protocol === "https:" ? u.href : "";
  } catch {
    return null;
  }
}

/** One city or thing to do still without a photo: the row, its table, and what to look up. */
interface Want { table: "route_rows" | "activities"; id: string; queries: string[] }

function wanted(kit: Kit): Want[] {
  const rows = kit.db.select().from(route_rows).all() as { id: string; type: string; place: string | null; photo: string | null }[];
  const city = new Map(rows.filter((r) => r.type === "stop").map((r) => [r.id, r.place ?? ""]));
  const out: Want[] = [];
  for (const r of rows) if (r.type === "stop" && r.photo == null && r.place?.trim()) out.push({ table: "route_rows", id: r.id, queries: [r.place] });
  const acts = kit.db.select().from(activities).all() as { id: string; name: string; status: string; photo: string | null; stop_id: string | null }[];
  for (const a of acts) {
    if (a.photo != null || a.status === "rejected" || !a.name?.trim()) continue;
    const where = (a.stop_id && city.get(a.stop_id)) || "";
    out.push({ table: "activities", id: a.id, queries: where ? [`${a.name} ${where}`, a.name] : [a.name] });
  }
  return out;
}

let running: Promise<void> | null = null;

/** Looks up every missing photo once (a second call while one runs joins it). Resolves when all are done. */
export function fillPhotos(kit: Kit, fetcher: typeof fetch = fetch): Promise<void> {
  if (running) return running;
  running = (async () => {
    const todo = wanted(kit);
    const work = async (w: Want) => {
      let found: string | null = "";
      for (const q of w.queries) { found = await findPhoto(q, fetcher); if (found) break; if (found === null) return; }
      const table = w.table === "route_rows" ? route_rows : activities;
      // Only fills a photo still missing: one the agent sent meanwhile is kept.
      const now = kit.db.select().from(table).where(eq(table.id, w.id)).get() as { photo: string | null } | undefined;
      if (now && now.photo == null) kit.db.update(table).set({ photo: found } as any).where(eq(table.id, w.id)).run();
    };
    for (let i = 0; i < todo.length; i += PARALLEL) await Promise.all(todo.slice(i, i + PARALLEL).map(work));
  })().catch((e) => { console.warn("[trip-planner] finding photos failed:", (e as Error).message); }).finally(() => { running = null; });
  return running;
}

/** For a page read: waits for the lookups at most `ms`, so the first view mostly has its photos and a slow Wikipedia never holds it. */
export async function photosSoon(kit: Kit, ms = 2500, fetcher: typeof fetch = fetch): Promise<void> {
  if (!wanted(kit).length) return;
  await Promise.race([fillPhotos(kit, fetcher), new Promise((r) => setTimeout(r, ms))]);
}
