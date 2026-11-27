// The Options page's words, worked out from a candidate row: pure, so tests/shortlist-model.test.ts checks them.
import type { CandidateRow, Offer } from "../../server/search/types";
import { siteName, siteNames, inWords } from "../../server/search/sites";
import { cleanPhotos } from "../../server/search/intake";
import { distanceText } from "../../server/search/travel";

export interface ShortlistCard {
  title: string;
  /** Every photo we got (Parallel's and the agent's), https links, at most 12; empty for none. */
  photos: string[];
  /** "8.9 · 1,240 reviews" (out of 10). */
  rating?: string;
  /** Stays "₹6,800/night · ₹20,400 total"; flights and trains "₹5,800/person · ₹23,200 total". */
  price: string;
  /** A points price shown beside the cash price. */
  points?: string;
  cancellation?: string;
  /** The cheapest site; `other_sites` are the rest, cheapest first. */
  site: string;
  other_sites: string[];
  why: string;
  /** The app's own distance, "1.2 km from Varkala Beach (straight line)": only when the server measured one. */
  distance?: string;
  labels: string[];
  url: string;
}

const CHIPS: Record<string, string> = { over_budget: "Over budget", few_reviews: "Few reviews", photos_unchecked: "Photos not checked" };
/** A label's chip text; unknown labels give "". */
export const chipText = (label: string): string => CHIPS[label] ?? "";

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const count = (n: number) => Math.round(n).toLocaleString("en-IN");
const ratingText = (r: number) => String(Math.round(r * 10) / 10);

/** One card from one candidate. `nights` prices a stay per night; `travellers` prices a flight or train per person. */
export function buildCard(c: CandidateRow, nights: number, budget?: number, travellers?: number): ShortlistCard {
  void budget; // the over-budget verdict comes from the server's labels
  const offers: Offer[] = [...(c.offers ?? [])].sort((a, b) => a.price_total - b.price_total);
  const best = offers[0];
  let price = "";
  if (best) {
    const total = `${rupees(best.price_total)} total`;
    if (c.kind === "stay") {
      const perNight = typeof best.price_per_night === "number" ? best.price_per_night : nights > 0 ? best.price_total / nights : null;
      price = perNight == null ? total : `${rupees(perNight)}/night · ${total}`;
    } else {
      price = travellers && travellers > 0 ? `${rupees(best.price_total / travellers)}/person · ${total}` : total;
    }
  }
  // Links, or the older `{ url, room }` objects, as links.
  const photos = cleanPhotos(c.photos);
  const rating = typeof c.rating === "number" ? (typeof c.reviews === "number" && c.reviews > 0 ? `${ratingText(c.rating)} · ${count(c.reviews)} reviews` : ratingText(c.rating)) : undefined;
  const points = offers.find((o) => o.points_price)?.points_price;
  const cancellation = best?.cancellation ?? (typeof c.cancellation === "string" && c.cancellation ? c.cancellation : undefined);
  const site = best ? siteName(best.site) : "";
  const labels = (Array.isArray(c.labels) ? (c.labels as string[]) : []).map(chipText).filter(Boolean);
  const out: ShortlistCard = {
    title: c.name ?? "", photos, price, site, other_sites: siteNames(offers.slice(1).map((o) => o.site)).filter((s) => s !== site),
    why: typeof c.why === "string" ? c.why : "", labels, url: best?.url ?? "",
  };
  if (rating) out.rating = rating;
  if (points) out.points = points;
  if (cancellation) out.cancellation = cancellation;
  if (typeof c.distance_km === "number" && typeof c.distance_from === "string" && c.distance_from) out.distance = distanceText({ distance_km: c.distance_km, from: c.distance_from });
  return out;
}

export interface RunStatus { status: string; pending_sites: string[]; missed_sites: string[]; sites_total: number; looking_at?: number }

/** The line under a section's heading: what the run is doing, or which sites it could not search. */
export function statusLine(r: RunStatus): string {
  const missed = siteNames(r.missed_sites);
  const couldnt = missed.length ? `Couldn't search ${inWords(missed)}` : "";
  if (r.status === "gathering") {
    const pending = siteNames(r.pending_sites);
    const searching = pending.length ? `Searching ${pending.join(", ")}… (${pending.length} of ${Math.max(r.sites_total, pending.length)} sites)` : "Searching…";
    return couldnt ? `${searching} · ${couldnt}` : searching;
  }
  if (r.status === "looking") {
    const n = r.looking_at ?? 0;
    const line = `Looking closer at ${n} option${n === 1 ? "" : "s"}…`;
    return couldnt ? `${line} · ${couldnt}` : line;
  }
  if (r.status === "ranking") return "Picking the best options…";
  if (r.status === "failed") return "This search didn't finish. Search again.";
  return couldnt;
}
