// Whether two place names are the same place, for matching a booking to its route row: "Bengaluru", "BLR" and "Kempegowda"
// are Bangalore; "Praha hl.n." is Prague. A small table of common cities with their airport codes, main airports and stations;
// else the words of the shorter name all in the longer; else (given a lookup into the `places` cache) within 60 km.
import { samePlace as sameWords } from "../search/brief";

const ALIASES = [
  "bangalore|bengaluru|blr|kempegowda|yelahanka|ynk|yesvantpur|yeshwantpur|ypr|ksr bengaluru|sbc|krishnarajapuram|smvt bengaluru",
  "hyderabad|hyd|rajiv gandhi|kacheguda|kcg|secunderabad|sc|nampally|hyb|lingampally",
  "prague|praha|prg|praha hl.n.|praha hlavni nadrazi|vaclav havel",
  "budapest|bud|keleti|nyugati|liszt ferenc|budapest keleti|budapest nyugati",
  "mumbai|bombay|bom|csmt|chhatrapati shivaji",
  "delhi|new delhi|del|ndls|indira gandhi",
  "goa|goi|gox|madgaon|thivim|dabolim|mopa",
  "trivandrum|thiruvananthapuram|trv|tvc",
  "varkala|vkl|varkala sivagiri",
  "kochi|cochin|cok|ers|ernakulam",
  "frankfurt|fra",
  "vienna|wien|vie",
  "munich|münchen|muc",
  "paris|cdg|ory|paris nord|charles de gaulle|orly",
  "london|lhr|lgw|stn|heathrow|gatwick|stansted",
].map((g) => g.split("|").map((n) => norm(n)));

/** "Praha hl.n., Czechia" → "praha hl n": the part before the first comma, lower case, no accents or punctuation. */
function norm(s: string | null | undefined): string {
  return (s ?? "").split(",")[0].normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The alias group a name belongs to: equal to one of its names, or (names of four letters or more) containing one as whole words. */
function groupOf(name: string): number {
  const n = norm(name);
  if (!n) return -1;
  const padded = ` ${n} `;
  return ALIASES.findIndex((g) => g.some((a) => a === n || (a.length >= 4 && padded.includes(` ${a} `))));
}

/** A code the table knows ("BUD", "ndls") as its city ("Budapest"); any other name as given. Only a whole-name match counts. */
export function cityOf(name: string): string {
  const n = norm(name);
  const g = ALIASES.findIndex((grp) => grp.includes(n));
  if (g < 0 || ALIASES[g][0] === n) return name;
  return ALIASES[g][0].replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export type Point = { lat: number; lng: number };
export const NEAR_KM = 60;

const km = (a: Point, b: Point) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

/** A name's point from the lookup: the name itself, else any other name of its alias group (so "TRV" finds "Trivandrum"). */
function pointOf(name: string, lookup: (name: string) => Point | null): Point | null {
  const own = lookup(name);
  if (own) return own;
  const g = groupOf(name);
  if (g < 0) return null;
  for (const a of ALIASES[g]) { const p = lookup(a); if (p) return p; }
  return null;
}

/** The same name for one place, strictly: the same name, or two names of one known city, airport or station group. Never two
 *  names that only share a word ("Goa" and "North Goa", "York" and "New York"): what set_route keeps a row on. */
export function sameNamedPlace(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const ga = groupOf(a!), gb = groupOf(b!);
  return ga >= 0 && ga === gb;
}

export function samePlace(a: string | null | undefined, b: string | null | undefined, lookup?: (name: string) => Point | null): boolean {
  if (!norm(a) || !norm(b)) return false;
  const ga = groupOf(a!), gb = groupOf(b!);
  if (ga >= 0 && ga === gb) return true;
  if (sameWords(norm(a), norm(b))) return true;
  if (!lookup) return false;
  const pa = pointOf(a!, lookup), pb = pointOf(b!, lookup);
  return !!pa && !!pb && km(pa, pb) <= NEAR_KM;
}
