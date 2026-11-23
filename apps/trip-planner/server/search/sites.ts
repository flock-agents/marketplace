// Booking-site names as the person reads them. Plain code, no imports: the pages read it too.

const NAMES: Record<string, string> = {
  booking: "Booking", makemytrip: "MakeMyTrip", airbnb: "Airbnb", agoda: "Agoda", goibibo: "Goibibo",
  google: "Google", irctc: "IRCTC", cleartrip: "Cleartrip", ixigo: "ixigo",
};

/** `booking` / `Booking.com` → Booking, `makemytrip` → MakeMyTrip; an unknown site gets its first letter capitalised. */
export function siteName(s: string): string {
  const raw = (s ?? "").trim();
  const k = raw.toLowerCase().replace(/^www\./, "").replace(/\.(com|in|co\.in)$/, "");
  return NAMES[k] ?? (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : raw);
}

/** ["a"] → "a"; ["a", "b", "c"] → "a, b and c". */
export const inWords = (xs: string[]): string => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** Each site once (by its display name), in the order first seen. */
export function siteNames(xs: string[]): string[] {
  const out: string[] = [];
  for (const x of xs) { const n = siteName(x); if (n && !out.includes(n)) out.push(n); }
  return out;
}
