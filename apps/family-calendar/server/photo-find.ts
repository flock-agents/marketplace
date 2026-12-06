// Finding a photo for an event that came with none (3.7.0), ported from Trip Planner (photo-find.ts, page-photo.ts): the lead
// picture of the first Wikipedia article that is of the place, or a place's own page's preview picture (og:image) when its site
// is known. "" when the place has none that fits; null when it could not be asked (tried again later).
import { fetchHops, publicUrl, readCapped, systemResolver, LOOKUP_TIMEOUT_MS, PHOTO_USER_AGENT, type Resolver } from "./photos";

const API = "https://en.wikipedia.org/w/api.php";
const TIMEOUT_MS = 6000;

/** What a looked-up photo must be of: the place's name, and the city it is in; a city's own photo takes the search's top hit. */
export interface PhotoSubject { name: string; city?: string; kind?: "city" }

const STOP_WORDS = new Set(["the", "a", "an", "of", "and", "in", "at", "on", "with", "for", "to", "de", "la", "le", "du", "des", "het", "van", "von", "der", "die", "das"]);
const sigWords = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]s\b/g, "")
  .split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP_WORDS.has(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
const GRIM = new Set(["crash", "wreck", "wreckage", "disaster", "accident", "explosion", "riot", "protest", "bombing", "massacre", "debri", "earthquake", "funeral"]);
const PERSON = /\bborn\b|\(\s*(?:c\.\s*)?\d{3,4}\s*[–-]\s*\d{3,4}\s*\)/i;
const decent = (hit: { file?: string; description?: string }) => !sigWords(hit.file ?? "").some((w) => GRIM.has(w)) && !(hit.description && PERSON.test(hit.description));

/** True when the article found is of the place: most of its title's words are in the name (or its city), its picture is not a
 *  disaster's and the page is not a person's. A city's own photo only needs to be decent. */
export function photoFits(subject: PhotoSubject, hit: { title?: string; file?: string; description?: string }): boolean {
  const title = sigWords((hit.title ?? "").replace(/\s*\([^()]*\)\s*/g, " ").replace(/,.*$/, ""));
  if (!title.length) return false;
  const have = new Set(sigWords(`${subject.name} ${subject.city ?? ""}`));
  if (subject.kind !== "city" && title.filter((w) => have.has(w)).length / title.length <= 0.5) return false;
  return decent(hit);
}

/** True when the article is of a thing in the subject's city: every word of the city's name is in its title, description or
 *  opening lines. A city's own photo, and a place with no city, are not checked. */
export function inPlace(subject: PhotoSubject, hit: { title?: string; description?: string; extract?: string }): boolean {
  if (subject.kind === "city") return true;
  const city = sigWords((subject.city ?? "").replace(/,.*$/, ""));
  if (!city.length) return true;
  const said = new Set(sigWords(`${hit.title ?? ""} ${hit.description ?? ""} ${hit.extract ?? ""}`));
  return city.every((w) => said.has(w));
}

/** The lead picture of the best-matching Wikipedia article: its link, "" when none fits, null when Wikipedia could not be asked. */
export async function findPhoto(query: string, fetcher: typeof fetch = fetch, subject?: PhotoSubject): Promise<string | null> {
  const q = query.trim();
  if (!q) return "";
  const url = `${API}?action=query&format=json&formatversion=2&generator=search&gsrlimit=1&gsrsearch=${encodeURIComponent(q)}&prop=pageimages|description|extracts&piprop=thumbnail|name&pithumbsize=960&exintro=1&explaintext=1&exchars=600`;
  try {
    const res = await fetcher(url, { headers: { "User-Agent": PHOTO_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { query?: { pages?: { title?: string; pageimage?: string; description?: string; extract?: string; thumbnail?: { source?: string } }[] } };
    const page = body.query?.pages?.[0];
    const src = page?.thumbnail?.source;
    if (!src) return "";
    const u = new URL(src);
    if (u.protocol !== "https:") return "";
    if (subject && !photoFits(subject, { title: page.title, file: page.pageimage ?? decodeURIComponent(u.pathname.split("/").pop() ?? ""), description: page.description })) return "";
    if (subject && !inPlace(subject, { title: page.title, description: page.description, extract: page.extract })) return "";
    return u.href;
  } catch {
    return null;
  }
}

// ---- A place's own page -------------------------------------------------------------------------------------------------------

export const MAX_PAGE_BYTES = 200_000;
const KEYS = ["og:image", "og:image:secure_url", "og:image:url", "twitter:image", "twitter:image:src"];
const NOT_PHOTO = /logo|favicon|sprite|placeholder/;
const SOCIAL = /(^|\.)(facebook\.com|instagram\.com|x\.com|twitter\.com|linkedin\.com)$/i;
const isHttps = (u: string) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };
export const isSocialPage = (url: string): boolean => { try { return SOCIAL.test(new URL(url).hostname); } catch { return false; } };

/** True for a link kept as a place's photo: https, loads as written (a Booking.com image needs its signature), not a logo,
 *  favicon, sprite, placeholder, default, .svg or .ico. */
export function isPhotoLink(url: string): boolean {
  if (!isHttps(url)) return false;
  const u = new URL(url);
  if (/(^|\.)bstatic\.com$/i.test(u.hostname) && u.pathname.startsWith("/xdata/images/") && !u.searchParams.get("k")) return false;
  const path = u.pathname.toLowerCase(), file = path.split("/").pop() ?? "";
  return !/\.(svg|ico)$/.test(path) && !NOT_PHOTO.test(path) && !file.includes("default");
}

const ATTR = /([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** The picture a page's head names for link previews, as an absolute link that passes isPhotoLink, or null. */
export function previewImage(html: string, base: string): string | null {
  const start = html.search(/<head[\s>]/i), end = html.search(/<\/head\s*>|<body[\s>]/i);
  if (start < 0) return null;
  const head = html.slice(start, end < 0 ? undefined : end);
  const found = new Map<string, string>();
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const a: Record<string, string> = {};
    for (const m of tag.matchAll(ATTR)) a[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
    const key = (a.property ?? a.name ?? "").trim().toLowerCase();
    if (KEYS.includes(key) && a.content?.trim() && !found.has(key)) found.set(key, a.content.trim().replace(/&(amp|#0*38|#x0*26);/gi, "&"));
  }
  for (const k of KEYS) {
    const v = found.get(k);
    if (!v) continue;
    try { const u = new URL(v, base).href; if (isPhotoLink(u)) return u; } catch { /* not a link */ }
  }
  return null;
}

/** The preview picture of a place's own page, or null (none, refused, failed). https only, public hosts, a time limit. */
export async function pagePhoto(page: string, o: { fetch?: typeof fetch; resolve?: Resolver; timeoutMs?: number } = {}): Promise<string | null> {
  if (!isHttps(page) || isSocialPage(page)) return null;
  const resolve = o.resolve ?? systemResolver;
  try {
    const u = await publicUrl(page, resolve, LOOKUP_TIMEOUT_MS);
    if (!u) return null;
    const got = await fetchHops(u, { fetch: o.fetch ?? fetch, resolve, lookupMs: LOOKUP_TIMEOUT_MS, signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS), accept: "text/html" });
    if (!got) return null;
    const type = (got.res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (got.res.status !== 200 || type !== "text/html" || isSocialPage(got.at.href)) { await got.res.body?.cancel().catch(() => {}); return null; }
    const bytes = await readCapped(got.res, MAX_PAGE_BYTES, true);
    return bytes ? previewImage(new TextDecoder().decode(bytes), got.at.href) : null;
  } catch { return null; }
}
