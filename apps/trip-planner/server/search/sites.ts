// Booking sites: the ones this app knows (where each lives, what it is for, the names people call it by) and their names
// as the person reads them. Plain code, no imports: the pages read it too.

export type KnownSite = {
  /** What the brief stores and the site job is woken for ("smartbuy"). */
  id: string;
  /** The name the person reads. */
  name: string;
  /** Where the agent opens it in its own browser. */
  url: string;
  kinds: ("stay" | "travel")[];
  /** Other names people use for it, matched without case, spaces, dots, "www." or a path ("hdfc smartbuy", "Booking.com"). */
  aliases: string[];
  /** What the site job should know about it (sign-in, points, read-only). */
  note?: string;
};

export const KNOWN_SITES: KnownSite[] = [
  {
    id: "smartbuy", name: "HDFC SmartBuy", url: "https://offers.smartbuy.hdfcbank.com", kinds: ["stay", "travel"],
    aliases: ["smartbuy", "smart buy", "hdfc smartbuy", "hdfc smart buy", "smartbuy hdfc", "hdfc", "offers.smartbuy.hdfcbank.com", "smartbuy.hdfcbank.com"],
    note: "HDFC Bank's points portal: it needs the person's HDFC sign-in, and it hands each search on to a partner site. Search from SmartBuy itself, so the price is SmartBuy's, and send it in cash (offer.price_total) and in points (offer.points_price, such as \"42,000 points\") when it shows both.",
  },
  { id: "makemytrip", name: "MakeMyTrip", url: "https://www.makemytrip.com", kinds: ["stay", "travel"], aliases: ["make my trip", "mmt"] },
  { id: "booking", name: "Booking", url: "https://www.booking.com", kinds: ["stay"], aliases: ["booking.com"] },
  { id: "airbnb", name: "Airbnb", url: "https://www.airbnb.co.in", kinds: ["stay"], aliases: ["air bnb"] },
  { id: "agoda", name: "Agoda", url: "https://www.agoda.com", kinds: ["stay"], aliases: [] },
  { id: "cleartrip", name: "Cleartrip", url: "https://www.cleartrip.com", kinds: ["stay", "travel"], aliases: ["clear trip"] },
  { id: "goibibo", name: "Goibibo", url: "https://www.goibibo.com", kinds: ["stay", "travel"], aliases: ["go ibibo"] },
  {
    id: "irctc", name: "IRCTC", url: "https://www.irctc.co.in", kinds: ["travel"], aliases: ["indian railways"],
    note: "Indian Railways' own site, for trains: searching is open, a booking needs the person's IRCTC sign-in.",
  },
  {
    id: "confirmtkt", name: "ConfirmTkt", url: "https://www.confirmtkt.com", kinds: ["travel"], aliases: ["confirm tkt", "confirm ticket"],
    note: "Train availability and waitlist chances, read-only: use it to check seats, never to book.",
  },
];

/** Display names for sites that are not booking sites of their own (the search API's sellers). */
const OTHER_NAMES: Record<string, string> = { google: "Google", ixigo: "ixigo" };

/** "https://www.Booking.com/x" → "booking"; "HDFC SmartBuy" → "hdfcsmartbuy": lower case, no scheme, www, path, TLD or punctuation. */
const compact = (s: string): string => {
  let x = (s ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "");
  if (!/\s/.test(x)) x = x.split(/[/?#]/)[0];
  return x.replace(/\.(com|in|co\.in|co)$/, "").replace(/[^a-z0-9]/g, "");
};
const BY_ALIAS = new Map<string, KnownSite>();
for (const s of KNOWN_SITES) for (const a of [s.id, s.name, s.url, ...s.aliases]) BY_ALIAS.set(compact(a), s);

/** The known site a name or link means ("hdfc smartbuy", "Booking.com", "https://www.irctc.co.in/nget"), else null. */
export function knownSite(s: string): KnownSite | null {
  const k = compact(s);
  return k ? BY_ALIAS.get(k) ?? null : null;
}

/** What the brief stores for a named site: a known site's id, else the name as given (trimmed). */
export const normaliseSite = (s: string): string => knownSite(s)?.id ?? (s ?? "").trim();

/** `booking` / `Booking.com` → Booking, `smartbuy` → HDFC SmartBuy; an unknown site gets its first letter capitalised. */
export function siteName(s: string): string {
  const raw = (s ?? "").trim();
  const known = knownSite(raw);
  if (known) return known.name;
  return OTHER_NAMES[compact(raw)] ?? (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : raw);
}

/** ["a"] → "a"; ["a", "b", "c"] → "a, b and c". */
export const inWords = (xs: string[]): string => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** Each site once (by its display name), in the order first seen. */
export function siteNames(xs: string[]): string[] {
  const out: string[] = [];
  for (const x of xs) { const n = siteName(x); if (n && !out.includes(n)) out.push(n); }
  return out;
}
