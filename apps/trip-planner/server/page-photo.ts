// A thing to do's photo from its own page (owner, 2026-11-30: 5 of 6 Wayanad ideas were local businesses with no Wikipedia
// article, so their cards showed a placeholder). The place search gives each place's own page; the page names its main picture
// for link previews (og:image), and that is the photo. One guarded read of the page: photos.ts's own checks, nothing copied.
import { isWebUrl, loadsAsGiven } from "./search/intake";
import { fetchHops, publicUrl, readCapped, systemResolver, LOOKUP_TIMEOUT_MS, type Resolver } from "./photos";

const TIMEOUT_MS = 6000;
/** Only this much of a page is read: its head's meta tags come first. */
export const MAX_PAGE_BYTES = 200_000;

/** The preview picture's names, best first: Open Graph's, then Twitter's. */
const KEYS = ["og:image", "og:image:secure_url", "og:image:url", "twitter:image", "twitter:image:src"];
/** A path that says it is not a photo of the place. */
const NOT_PHOTO = /logo|favicon|sprite|placeholder/;

/**
 * True for a link kept as a place's photo: https, loads as written (intake.ts), and not plainly a non-photo: an .svg, an .ico,
 * a path naming a logo, favicon, sprite or placeholder, or a file named default. "default" is read in the file's name only:
 * a Drupal site keeps every upload under /sites/default/files.
 */
export function isPhotoLink(url: string): boolean {
  if (!isWebUrl(url) || !loadsAsGiven(url)) return false;
  const path = new URL(url).pathname.toLowerCase(), file = path.split("/").pop() ?? "";
  return !/\.(svg|ico)$/.test(path) && !NOT_PHOTO.test(path) && !file.includes("default");
}

/** A social network's page: its preview picture is the profile's avatar or logo (or the network's own), never the place, so such
 *  a page is not read at all. */
const SOCIAL = /(^|\.)(facebook\.com|instagram\.com|x\.com|twitter\.com|linkedin\.com)$/i;
export const isSocialPage = (url: string): boolean => { try { return SOCIAL.test(new URL(url).hostname); } catch { return false; } };

const ATTR = /([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** The picture a page names for link previews, as an absolute link that passes isPhotoLink, or null. Only the head's meta tags
 *  are read (either attribute order, single or double quotes); `base` is the page's final address. */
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

/**
 * The preview picture of a place's own page, or null (no picture, a refused link, a failed read: the next source is tried).
 * The guards are photos.ts's: https only, the host and every redirect hop resolved and refused on a private, loopback or
 * link-local address, redirects followed by hand, a time limit, the app's generic User-Agent. Only a 200 text/html answer is
 * read, and only its first 200 KB.
 */
export async function pagePhoto(page: string, o: { fetch?: typeof fetch; resolve?: Resolver; timeoutMs?: number; lookupTimeoutMs?: number } = {}): Promise<string | null> {
  if (!isWebUrl(page) || isSocialPage(page)) return null;
  const resolve = o.resolve ?? systemResolver, lookupMs = o.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS;
  try {
    const u = await publicUrl(page, resolve, lookupMs);
    if (!u) return null;
    const got = await fetchHops(u, { fetch: o.fetch ?? fetch, resolve, lookupMs, signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS), accept: "text/html", httpsOnly: true });
    if (!got) return null;
    const type = (got.res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // A redirect may have landed on a social profile (a business's site that is only its Facebook page).
    if (got.res.status !== 200 || type !== "text/html" || isSocialPage(got.at.href)) { await got.res.body?.cancel().catch(() => {}); return null; }
    const bytes = await readCapped(got.res, MAX_PAGE_BYTES, true);
    return bytes ? previewImage(new TextDecoder().decode(bytes), got.at.href) : null;
  } catch { return null; }
}
