// Event photos in the background (3.7.0): a photo a source sent is kept as the calendar's own copy; an event that came with none
// and is a journey, a trip, a stay or an outing (photo-subject.ts) gets one the calendar finds. Never blocks an import or a
// page: an import only kicks it, and every failure is quiet (a link that failed is not asked again for a day; a lookup
// Wikipedia did not answer is tried on the next kick).
import { eq } from "drizzle-orm";
import { events } from "./db/schema";
import { findPhoto, pagePhoto } from "./photo-find";
import { photoPlan, type Ask } from "./photo-subject";
import type { PhotoStore, Resolver } from "./photos";
import type { KitLike } from "./calendar";

type Row = typeof events.$inferSelect;
export interface PhotoDeps { kit: KitLike; store: PhotoStore; now: () => Date; fetch?: typeof fetch; resolve?: Resolver; types?: () => Record<string, string>;
  /** The household's home town, when Flock knows it (a trip is never photographed at home). */ home?: () => Promise<string | null> }

const stamp = () => new Date().toISOString();
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Looks up an event's photo: the first ask that finds one; "" when none fits; null when one could not be asked. */
async function lookUp(asks: Ask[], d: PhotoDeps, seen: Map<string, Promise<string | null>>): Promise<string | null> {
  let unanswered = false;
  for (const a of asks) {
    const k = "page" in a ? `page:${a.page}` : `q:${a.query}|${a.subject.name}|${a.subject.city ?? ""}|${a.subject.kind ?? ""}`;
    // One lookup per pass for the same thing (a trip's five events to one city ask Wikipedia once).
    if (!seen.has(k)) seen.set(k, "page" in a ? pagePhoto(a.page, { fetch: d.fetch, resolve: d.resolve }).then((x) => x ?? "") : findPhoto(a.query, d.fetch ?? fetch, a.subject));
    const got = await seen.get(k)!;
    if (got) return got;
    if (got === null) unanswered = true;
  }
  return unanswered ? null : "";
}

/** One pass over the events still on or ahead: keeps sent photos, finds missing ones. Returns how many events it changed. */
export async function fillEventPhotos(d: PhotoDeps): Promise<number> {
  const { db } = d.kit;
  const today = localDay(d.now());
  const all = db.select().from(events).all() as Row[];
  const types = d.types?.() ?? {};
  const home = d.home ? await d.home().catch(() => null) : null;
  const seen = new Map<string, Promise<string | null>>();
  let n = 0;
  const save = (id: string, patch: Partial<Row>, guard: (now: Row) => boolean) => {
    const now = db.select().from(events).where(eq(events.id, id)).get() as Row | undefined;
    if (!now || !guard(now)) return;   // changed meanwhile (a source sent a photo): left as it is
    if (Object.entries(patch).every(([k, v]) => (now as any)[k] === v)) return;   // nothing new: no write, no page refresh
    db.update(events).set({ ...patch, updated_at: stamp(), updated_by: "app" }).where(eq(events.id, id)).run();
    d.kit.emitChange("events", id, "update", "app");
    n++;
  };
  for (const e of all) {
    if (e.status === "cancelled" || (e.repeat === "none" && (e.end_date && e.end_date > e.date ? e.end_date : e.date) < today)) continue;
    if (e.photo_by === "source") {
      if (e.photo_url && !e.photo) {
        const key = await d.store.keep(e.photo_url).catch(() => null);
        if (key) save(e.id, { photo: key }, (r) => r.photo_by === "source" && r.photo_url === e.photo_url);
      }
      continue;
    }
    const p = photoPlan(e, all, types, home);
    if (!p) {
      // No longer an event with a place worth a photo (its title changed): a found photo goes.
      if (e.photo_by) save(e.id, { photo: null, photo_url: null, photo_by: null, photo_for: null }, (r) => r.photo_by !== "source");
      continue;
    }
    if (e.photo_for === p.key && (e.photo_by === "none" || e.photo)) continue;
    let url = e.photo_for === p.key && e.photo_by === "found" ? e.photo_url : null;
    if (!url) {
      const found = await lookUp(p.asks, d, seen);
      if (found === null) continue;   // not answered: the next kick asks again
      if (!found) { save(e.id, { photo: null, photo_url: null, photo_by: "none", photo_for: p.key }, (r) => r.photo_by !== "source"); continue; }
      url = found;
    }
    const key = await d.store.keep(url).catch(() => null);
    save(e.id, { photo: key, photo_url: url, photo_by: "found", photo_for: p.key }, (r) => r.photo_by !== "source");
  }
  return n;
}

let deps: PhotoDeps | null = null;
let running: Promise<void> | null = null;
let again = false;

/** Wires the job (index.ts, once the kit is up); a test may wire its own, or none (null). */
export function setPhotoJob(d: PhotoDeps | null) { deps = d; }

/** Starts a pass in the background, never awaited by the caller; a kick while one runs makes one more pass after it. */
export function kickPhotos(): Promise<void> {
  if (!deps) return Promise.resolve();
  if (running) { again = true; return running; }
  const d = deps;
  running = (async () => {
    do { again = false; await fillEventPhotos(d); } while (again);
  })().catch((e) => { console.warn(`[family-calendar] event photos: ${(e as Error).message}`); }).finally(() => { running = null; });
  return running;
}
