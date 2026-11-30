// A city or a thing to do with no photo link gets one here, in code: the first Wikipedia article that matches its name (the
// city's name; the thing's name with its city) and that article's lead picture. The agent need not send one.
// "" marks a name Wikipedia answered for with no picture, so it is not asked again; a failed lookup leaves null, to try later.
// The lookup is the fallback: a photo that came with the thing (the agent's, from the page it read) is never looked up, and one
// sent later replaces a "" or a looked-up photo (search/activities.ts).
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows } from "./db/schema";
import { activities } from "./search/schema";
import { PHOTO_USER_AGENT } from "./photos";
import { kmBetween, type Point } from "./search/travel";

const API = "https://en.wikipedia.org/w/api.php";
const TIMEOUT_MS = 6000;
/** At most this many lookups at once: Wikipedia asks clients to go gently. */
const PARALLEL = 3;

/** What a looked-up photo must be of: the thing's name, and its city (its words may appear in the article's title too). */
export interface PhotoSubject { name: string; city?: string; /** The thing's own pin, when it is believed (see rowsToLook). */ at?: Point; /** A city's own photo: its search's top hit is the place however it is titled or spelled ("Kochi, Kerala", "Alappuzha"). */ kind?: "city" }

const STOP_WORDS = new Set(["the", "a", "an", "of", "and", "in", "at", "on", "with", "for", "to", "de", "la", "le", "du", "des", "het", "van", "von", "der", "die", "das"]);
/** A text's significant words: lower case, accents and possessives gone, a plural "s" dropped. */
const sigWords = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]s\b/g, "")
  .split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP_WORDS.has(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
/** An image file whose name says disaster, never a thing to do's picture. */
// Only words that say a disaster on their own (task 21: "war memorial" or a "fire show" is a fine picture of a place).
const GRIM = new Set(["crash", "wreck", "wreckage", "disaster", "accident", "explosion", "riot", "protest", "bombing", "massacre", "debri", "earthquake", "funeral"]);
/** A page about a person (a portrait is never a place's picture): its short description says born, or gives a lifespan. */
const PERSON = /\bborn\b|\(\s*(?:c\.\s*)?\d{3,4}\s*[–-]\s*\d{3,4}\s*\)/i;

/** True when the article found is of the thing: most of its title's significant words are in the name (or its city), its lead
 *  image's file is not a disaster's, and the page is not a person's (task 19: a cyclist for a bike tour, a crash for a flight
 *  simulator). */
export function photoFits(subject: PhotoSubject, hit: { title?: string; file?: string; description?: string }): boolean {
  // A disambiguation in brackets and a region after a comma ("Kochi, Kerala") are not the name.
  const title = sigWords((hit.title ?? "").replace(/\s*\([^()]*\)\s*/g, " ").replace(/,.*$/, ""));
  if (!title.length) return false;
  const have = new Set(sigWords(`${subject.name} ${subject.city ?? ""}`));
  if (subject.kind !== "city" && title.filter((w) => have.has(w)).length / title.length <= 0.5) return false;
  if (sigWords(hit.file ?? "").some((w) => GRIM.has(w))) return false;
  return !(hit.description && PERSON.test(hit.description));
}

/** An article's place further than this from the thing's pin is another place's (a district's sights are well within it). */
const NEAR_KM = 100;

/**
 * True when the article is of a thing in the thing's own place (live 2026-11-30: "Giant swing" on a Wayanad trip got the Giant
 * Swing of Bangkok, whose title matches word for word). Two checks, from what the same search answer carries:
 * - both the article's coordinates and the thing's pin known: the distance decides, either way (a name cannot fool it);
 * - else the city's name (before any comma: "Wayanad, Kerala" is Wayanad) must be in the article's title, short description or
 *   opening lines, every word of it. Most articles have no coordinates the thing's pin can be held against, and every article
 *   of a place says where it is in its first sentence.
 * A city's own photo, and a thing with neither a city nor a pin, are not checked (there is nothing to check against).
 */
export function inPlace(subject: PhotoSubject, hit: { title?: string; description?: string; extract?: string; at?: Point | null }): boolean {
  if (subject.kind === "city") return true;
  if (subject.at && hit.at) return kmBetween(subject.at, hit.at) <= NEAR_KM;
  const city = sigWords((subject.city ?? "").replace(/,.*$/, ""));
  if (!city.length) return true;
  const said = new Set(sigWords(`${hit.title ?? ""} ${hit.description ?? ""} ${hit.extract ?? ""}`));
  return city.every((w) => said.has(w));
}

/** The lead picture of the best-matching Wikipedia article: its link, "" when Wikipedia answered with none (or, with a `subject`,
 *  with an article that is not of it), or null when it could not be asked. */
export async function findPhoto(query: string, fetcher: typeof fetch = fetch, subject?: PhotoSubject): Promise<string | null> {
  const q = query.trim();
  if (!q) return "";
  const url = `${API}?action=query&format=json&formatversion=2&generator=search&gsrlimit=1&gsrsearch=${encodeURIComponent(q)}&prop=pageimages|description|coordinates|extracts&piprop=thumbnail|name&pithumbsize=960&exintro=1&explaintext=1&exchars=600`;
  try {
    const res = await fetcher(url, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { query?: { pages?: { title?: string; pageimage?: string; description?: string; extract?: string; coordinates?: { lat?: number; lon?: number; globe?: string }[]; thumbnail?: { source?: string } }[] } };
    const page = body.query?.pages?.[0];
    const src = page?.thumbnail?.source;
    if (!src) return "";
    const u = new URL(src);
    if (u.protocol !== "https:") return "";
    if (subject && !photoFits(subject, { title: page.title, file: page.pageimage ?? decodeURIComponent(u.pathname.split("/").pop() ?? ""), description: page.description })) return "";
    const c = page.coordinates?.find((x) => typeof x.lat === "number" && typeof x.lon === "number" && (x.globe ?? "earth") === "earth");
    if (subject && !inPlace(subject, { title: page.title, description: page.description, extract: page.extract, at: c ? { lat: c.lat!, lng: c.lon! } : null })) return "";
    return u.href;
  } catch {
    return null;
  }
}

/** One city or thing to do still without a photo: the row, its table, and what to look up. */
interface Want { table: "route_rows" | "activities"; id: string; queries: string[]; subject: PhotoSubject }

/** The cities and things to do `pick` chooses (by their photo and who set it), each with its lookups and what it must show. */
function rowsToLook(kit: Kit, pick: (r: { photo: string | null; photo_by?: string | null }) => boolean): Want[] {
  const rows = kit.db.select().from(route_rows).all() as { id: string; type: string; place: string | null; photo: string | null; photo_by?: string | null }[];
  const city = new Map(rows.filter((r) => r.type === "stop").map((r) => [r.id, r.place ?? ""]));
  const out: Want[] = [];
  for (const r of rows) if (r.type === "stop" && pick(r) && r.place?.trim()) out.push({ table: "route_rows", id: r.id, queries: [r.place], subject: { name: r.place, kind: "city" } });
  const acts = kit.db.select().from(activities).all() as { id: string; name: string; status: string; photo: string | null; photo_by?: string | null; stop_id: string | null; place: string | null; lat: number | null; lng: number | null }[];
  for (const a of acts) {
    if (!pick(a) || a.status === "rejected" || !a.name?.trim()) continue;
    const where = (a.stop_id && city.get(a.stop_id)) || "";
    // Its pin is believed only when it was found from its place: one found from a bare name ("Giant swing") may be anywhere.
    const at = a.place?.trim() && a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null;
    out.push({ table: "activities", id: a.id, queries: where ? [`${a.name} ${where}`, a.name] : [a.name], subject: { name: a.name, ...(where && { city: where }), ...(at && { at }) } });
  }
  return out;
}
const wanted = (kit: Kit) => rowsToLook(kit, (r) => r.photo == null);

/** A link this app's lookup set before photos were marked (its 960px Wikipedia thumbnail); an agent's link never looks like it
 *  only by chance, and from now on the lookup marks its own (`photo_by`). */
const LOOKUP_LINK = /^https:\/\/upload\.wikimedia\.org\/.+\/960px-[^/]+$/;

/**
 * Once, on boot (task 19): a photo this app's lookup found before it checked what it found is looked up again with the checks;
 * a bad one (a cyclist for a bike tour, a crash for a flight simulator) becomes "" (the card's icon). The agent's own photos are
 * never re-judged. Each row judged is marked, so it is not judged again. Returns how many were judged.
 */
export async function revalidatePhotos(kit: Kit, fetcher: typeof fetch = fetch): Promise<number> {
  const todo = rowsToLook(kit, (r) => !r.photo_by && !!r.photo && LOOKUP_LINK.test(r.photo));
  let n = 0;
  for (const w of todo) {
    let found: string | null = "";
    for (const q of w.queries) { found = await findPhoto(q, fetcher, w.subject); if (found) break; if (found === null) break; }
    if (found === null) continue; // Wikipedia not answering: judged on a later boot
    const table = w.table === "route_rows" ? route_rows : activities;
    const now = kit.db.select().from(table).where(eq(table.id, w.id)).get() as { photo: string | null; photo_by?: string | null } | undefined;
    if (!now || now.photo_by || !now.photo || !LOOKUP_LINK.test(now.photo)) continue; // the agent set one meanwhile
    kit.db.update(table).set({ photo: found, photo_by: "lookup" } as any).where(eq(table.id, w.id)).run();
    n++;
  }
  return n;
}

let running: Promise<void> | null = null;

/** Looks up every missing photo once (a second call while one runs joins it). Resolves when all are done. */
export function fillPhotos(kit: Kit, fetcher: typeof fetch = fetch): Promise<void> {
  if (running) return running;
  running = (async () => {
    const todo = wanted(kit);
    const work = async (w: Want) => {
      let found: string | null = "";
      for (const q of w.queries) { found = await findPhoto(q, fetcher, w.subject); if (found) break; if (found === null) return; }
      const table = w.table === "route_rows" ? route_rows : activities;
      // Only fills a photo still missing: one the agent sent meanwhile is kept.
      const now = kit.db.select().from(table).where(eq(table.id, w.id)).get() as { photo: string | null } | undefined;
      if (now && now.photo == null) kit.db.update(table).set({ photo: found, photo_by: "lookup" } as any).where(eq(table.id, w.id)).run();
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
