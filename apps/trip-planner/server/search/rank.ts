// Rank: the last step of a run. Stays get ONE model call that looks at the finalists' photos (Parallel's images and
// the ones the agent collected, all of them) and recent reviews, then code orders them the owner's way: rating (to the
// half point) → the photo score → nearness to the family's plans → what reviews say → cheapest price. Flights and trains are ranked in code only. The top five are shown, ranked 1–5.
// Pure over rows: persisting is the caller's job (gather.ts rankRun).
import type { CandidateRow } from "./types";
import { toIata } from "./iata";
import { nearestSpot, type Spot } from "./travel";
import { availabilityTier, notBookable, classWords } from "./availability";

type BriefLike = {
  from_place?: string | null; place?: string | null;
  start_date?: string | null; end_date?: string | null;
  adults?: number | null; children_ages?: number[] | null;
  stay_budget_per_night?: number | null; flight_budget_per_person?: number | null;
};
type ModelLike = { json<T = unknown>(req: any): Promise<{ ok: true; json?: T } | { ok: false; code: string; message: string }> };
type Judged = { room_photos: number; reviews_signal: number; why: string };

const SHOWN = 5;
const IMAGES_PER_CALL = 12;
const IMAGES_EACH = 3;
const RECENT_REVIEWS = 5;
const SITE_LABEL: Record<string, string> = { booking: "Booking", makemytrip: "MakeMyTrip", airbnb: "Airbnb", agoda: "Agoda", goibibo: "Goibibo", expedia: "Expedia", cleartrip: "Cleartrip", yatra: "Yatra" };
const siteLabel = (s: string) => SITE_LABEL[s] ?? (s ? s[0].toUpperCase() + s.slice(1) : s);
const WHY_MAX = 120;
const DEFAULT_CHECK_IN = "14:00";
const EARLY_ARRIVAL_MIN = 4 * 60;

export const RANK_SYSTEM = "You judge hotel options for a family. For each option: room_photos = how good the actual rooms look in its photos (0 none or not a room, 5 excellent, clean, recently done); reviews_signal = what the recent reviews say beyond the score (-2 serious problems, 0 nothing notable, +2 consistently praised); why = one plain line a parent would read, naming the rating, how near it is to their plans, how the rooms look and the price against budget. Judge only from what is given.";

const RANK_SCHEMA = {
  type: "object",
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "room_photos", "reviews_signal", "why"],
        properties: {
          id: { type: "string" },
          room_photos: { type: "integer", minimum: 0, maximum: 5 },
          reviews_signal: { type: "integer", minimum: -2, maximum: 2 },
          why: { type: "string", maxLength: WHY_MAX },
        },
      },
    },
  },
};

/** Nights between the trip's dates (at least 1). */
export function nightsOf(b: BriefLike): number {
  if (!b.start_date || !b.end_date) return 1;
  const d = Math.round((Date.parse(`${b.end_date}T00:00:00Z`) - Date.parse(`${b.start_date}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(d) && d > 0 ? d : 1;
}

const idOf = (c: CandidateRow) => (c.id ?? c.key) as string;
const labelsOf = (c: CandidateRow): string[] => (Array.isArray(c.labels) ? (c.labels as unknown[]).map(String) : []);
const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const count = (n: number) => Math.round(n).toLocaleString("en-IN");

type OfferT = CandidateRow["offers"][number];
/** An offer's whole price: price_total, else price_per_night × nights; null when it has neither. */
const offerTotal = (o: OfferT, nights: number): number | null =>
  typeof o.price_total === "number" && Number.isFinite(o.price_total) ? o.price_total
    : typeof o.price_per_night === "number" && Number.isFinite(o.price_per_night) ? o.price_per_night * nights : null;
/** The cheapest priced offer, by the same measure as perNight. */
function cheapestOffer(c: CandidateRow, nights = 1): { offer: OfferT; total: number } | null {
  let best: { offer: OfferT; total: number } | null = null;
  for (const o of c.offers) {
    const t = offerTotal(o, nights);
    if (t != null && (!best || t < best.total)) best = { offer: o, total: t };
  }
  return best;
}
/** Cheapest price per night across the offers, or null when nothing is priced. */
function perNight(c: CandidateRow, nights: number): number | null {
  const best = cheapestOffer(c, nights);
  return best ? Math.round(best.total / nights) : null;
}

/** What a tier counts as out of 10, for ordering only (never shown as a number). */
export const TIER_PROXY: Record<string, number> = { excellent: 9, great: 8, good: 7, fair: 6 };
/** The rating ordering uses: the number, else the tier's proxy, else null. */
export const ratingForOrder = (c: Pick<CandidateRow, "rating" | "rating_tier">): number | null =>
  typeof c.rating === "number" ? c.rating : c.rating_tier ? TIER_PROXY[c.rating_tier] ?? null : null;
/** Rating rounded down to the half point; unknown sorts last. */
const band = (r: number | null) => (typeof r === "number" ? Math.floor(r * 2) / 2 : -Infinity);
const fmtRating = (r: number) => String(Number(r.toFixed(1)));

/**
 * The code's own line, from facts, unknown parts left out: `8.9 on Booking · 12 min from Mattupetty Dam · ₹1,200 under
 * budget` (`Rated excellent · …` with only a tier; minutes to the NEAREST approved activity, named; `₹6,000/night`
 * without a budget). `unchecked` (no photo score for it) ends it with "Photos not checked."
 */
export function codeWhy(c: CandidateRow, b: BriefLike, nights: number, unchecked = true, spots: Spot[] = []): string {
  const parts: string[] = [];
  if (typeof c.rating === "number") parts.push(c.rating_site ? `${fmtRating(c.rating)} on ${siteLabel(c.rating_site)}` : `${fmtRating(c.rating)}/10`);
  else if (c.rating_tier) parts.push(`Rated ${c.rating_tier}`);
  const near = nearestSpot(c, spots);
  if (near) parts.push(`${near.minutes} min from ${near.name}`);
  const p = perNight(c, nights);
  if (p != null) {
    const budget = b.stay_budget_per_night;
    if (typeof budget === "number") {
      const diff = budget - p;
      parts.push(diff === 0 ? "on budget" : diff > 0 ? `${rupees(diff)} under budget` : `${rupees(-diff)} over budget`);
    } else parts.push(`${rupees(p)}/night`);
  }
  const line = parts.join(" · ");
  if (!unchecked) return line;
  return line ? `${line}. Photos not checked.` : "Photos not checked.";
}

const isHttps = (u: unknown): u is string => typeof u === "string" && u.startsWith("https://");
/** Up to 12 photos (any of an option's, https), one per option (in order) before anyone's second, three at most each. */
function pickImages(finalists: CandidateRow[]): { images: { url: string }[]; byId: Map<string, number[]> } {
  // Older rows may hold `{ url, room }` objects: their url counts the same.
  const rooms = finalists.map((c) => (c.photos as unknown[]).map((p) => (typeof p === "string" ? p : (p as any)?.url)).filter(isHttps).slice(0, IMAGES_EACH));
  const images: { url: string }[] = [];
  const byId = new Map<string, number[]>(finalists.map((c) => [idOf(c), []]));
  for (let round = 0; round < IMAGES_EACH && images.length < IMAGES_PER_CALL; round++) {
    finalists.forEach((c, i) => {
      const url = rooms[i][round];
      if (!url || images.length >= IMAGES_PER_CALL) return;
      images.push({ url });
      byId.get(idOf(c))!.push(images.length);
    });
  }
  return { images, byId };
}

/** The model's verdicts by id, or null when the call failed (refused, unavailable, threw, no usable answer). */
async function judge(finalists: CandidateRow[], b: BriefLike, nights: number, model: ModelLike | undefined): Promise<{ verdicts: Map<string, Judged>; sent: Map<string, number[]> } | null> {
  if (!model || typeof model.json !== "function" || !finalists.length) return null;
  const { images, byId } = pickImages(finalists);
  // No photos to send for anyone: no verdict could count (see rankStays), so no call.
  if (!images.length) return null;
  const options = finalists.map((c) => ({
    id: idOf(c), name: c.name, rating: c.rating, reviews: c.reviews, ...(c.rating == null && c.rating_tier ? { rating_tier: c.rating_tier } : {}),
    price_per_night: perNight(c, nights),
    cancellation: cheapestOffer(c, nights)?.offer.cancellation ?? (typeof c.cancellation === "string" ? c.cancellation : null),
    minutes_to_activities: typeof c.minutes_to_activities === "number" ? c.minutes_to_activities : null,
    recent_reviews: c.recent_reviews.slice(0, RECENT_REVIEWS).map((r) => r.text),
    images: byId.get(idOf(c)) ?? [],
  }));
  const user = JSON.stringify({
    note: "Ratings are out of 10; an option with only a rating_tier has no number yet. Each option's `images` lists the numbers (1-based, in the order sent) of the attached photos that are its; an option with none has no photos to judge.",
    budget_per_night: b.stay_budget_per_night ?? null,
    options,
  });
  let res: any;
  try {
    // ModelRequest has no `images` field in the SDK yet (lane F adds it): the narrow cast is on purpose.
    res = await model.json({ tier: "balanced", task: "rank", purpose: "rank-stays", system: RANK_SYSTEM, user, images, schema: RANK_SCHEMA } as any);
  } catch (e) {
    console.error("[search] ranking model call threw:", e);
    return null;
  }
  if (res?.ok !== true) {
    console.error("[search] ranking model call refused:", res?.code, res?.message);
    return null;
  }
  const items = res.json?.items;
  if (!Array.isArray(items)) {
    console.error("[search] ranking model call gave no items");
    return null;
  }
  const known = new Set(finalists.map(idOf));
  const out = new Map<string, Judged>();
  for (const x of items) {
    if (!x || typeof x.id !== "string" || !known.has(x.id) || out.has(x.id)) continue;
    if (!Number.isFinite(x.room_photos) || !Number.isFinite(x.reviews_signal)) continue;
    out.set(x.id, {
      room_photos: Math.max(0, Math.min(5, Math.round(x.room_photos))),
      reviews_signal: Math.max(-2, Math.min(2, Math.round(x.reviews_signal))),
      why: typeof x.why === "string" ? x.why.trim().slice(0, WHY_MAX) : "",
    });
  }
  return { verdicts: out, sent: byId };
}

const nullsLast = (a: number | null | undefined, b: number | null | undefined) => {
  const x = typeof a === "number" ? a : Infinity, y = typeof b === "number" ? b : Infinity;
  return x === y ? 0 : x < y ? -1 : 1;
};

/**
 * One model call over the finalists, then the owner's order. The top five become `shown` with rank 1–5; the rest
 * keep their state with no rank. A finalist without a photo score — the call failed (no model, refused, out of
 * credits), the model gave no verdict for it, or none of its photos was sent — is ranked in code below any scored
 * one, gets the code's line ending "Photos not checked." and, when shown, the `photos_unchecked` label.
 * `spots` (approved activities with coordinates) name the nearest one in the code's line.
 */
export async function rankStays(finalists: CandidateRow[], brief: BriefLike, model: ModelLike | undefined, spots: Spot[] = []): Promise<CandidateRow[]> {
  const nights = nightsOf(brief);
  const judged = await judge(finalists, brief, nights, model);
  // A verdict counts only for an option whose photos the model was actually sent.
  const v = (c: CandidateRow) => (judged?.sent.get(idOf(c))?.length ? judged.verdicts.get(idOf(c)) : undefined);
  const sorted = [...finalists].sort((a, b) =>
    band(ratingForOrder(b)) - band(ratingForOrder(a)) ||
    // No photo score counts as −1: below any scored option, even 0, since nobody has looked at its photos.
    (v(b)?.room_photos ?? -1) - (v(a)?.room_photos ?? -1) ||
    nullsLast(a.minutes_to_activities as number | null, b.minutes_to_activities as number | null) ||
    (v(b)?.reviews_signal ?? 0) - (v(a)?.reviews_signal ?? 0) ||
    nullsLast(perNight(a, nights), perNight(b, nights)));
  return sorted.map((c, i): CandidateRow => {
    const j = v(c);
    const shown = i < SHOWN;
    const labels = labelsOf(c).filter((l) => l !== "photos_unchecked");
    if (shown && !j) labels.push("photos_unchecked");
    return {
      ...c,
      state: shown ? "shown" : c.state,
      rank: shown ? i + 1 : null,
      labels,
      // A scored option with no line of its own gets the code's line; its photos were checked, so it does not say otherwise.
      why: j ? (j.why || codeWhy(c, brief, nights, false, spots)) : codeWhy(c, brief, nights, true, spots),
      scores: { rating_band: Number.isFinite(band(ratingForOrder(c))) ? band(ratingForOrder(c)) : null, room_photos: j?.room_photos ?? null, reviews_signal: j?.reviews_signal ?? null, price_per_night: perNight(c, nights) },
    };
  });
}

/** "2026-12-20T06:05" (or "06:05") → "06:05"; null when there is no time. */
const hhmm = (s: string | undefined) => {
  const m = /(?:T|^)(\d{1,2}):(\d{2})/.exec(s ?? "");
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
};
const minutesOfDay = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
const dateOf = (s: string | undefined | null) => /^(\d{4}-\d{2}-\d{2})/.exec(s ?? "")?.[1] ?? null;
const dayNo = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/**
 * Flights and trains of ONE direction, code only: fewer stops → shorter → arrives in time for check-in → cheaper.
 * Top five shown, ranked 1–5. `checkInTime` null skips the arrival rule (the way home has no check-in).
 * The arrival rule, on full date-times: an arrival on the trip's first day no earlier than four hours before check-in
 * fits (earlier means a long wait with the luggage); one on a later day does not (a night of the stay is lost).
 */
export function rankFlights(finalists: CandidateRow[], brief: BriefLike, checkInTime: string | null = DEFAULT_CHECK_IN): CandidateRow[] {
  const travellers = Math.max(1, (brief.adults ?? 1) + (brief.children_ages?.length ?? 0));
  const checkIn = checkInTime == null ? null : minutesOfDay(hhmm(checkInTime)) ?? minutesOfDay(DEFAULT_CHECK_IN)!;
  const price = (c: CandidateRow) => cheapestOffer(c)?.total ?? null;
  const fits = (c: CandidateRow) => {
    if (checkIn == null) return 0;
    const at = c.trip?.arrive_at, day = dateOf(at), t = minutesOfDay(hhmm(at));
    if (!day || t == null) return 1;
    const first = brief.start_date ?? day;
    const mins = (dayNo(day) - dayNo(first)) * 1440 + t;
    return mins >= checkIn - EARLY_ARRIVAL_MIN && day <= first ? 0 : 1;
  };
  // A train is ranked by its tickets first (owner 2026-11-30): confirmed seats, RAC, not checked, waitlisted, none to buy.
  const seats = (c: CandidateRow) => (c.kind === "train" ? availabilityTier(c.trip?.availability) : 0);
  const sorted = [...finalists].sort((a, b) =>
    seats(a) - seats(b) ||
    nullsLast(a.trip?.stops, b.trip?.stops) ||
    nullsLast(a.trip?.duration_min, b.trip?.duration_min) ||
    fits(a) - fits(b) ||
    nullsLast(price(a), price(b)));
  return sorted.map((c, i): CandidateRow => {
    const shown = i < SHOWN;
    const p = price(c);
    const av = c.kind === "train" ? c.trip?.availability : undefined;
    const labels = labelsOf(c).filter((l) => l !== "availability_not_checked" && l !== "not_bookable");
    if (c.kind === "train" && !av?.length) labels.push("availability_not_checked");
    if (c.kind === "train" && notBookable(av)) labels.push("not_bookable");
    return {
      ...c,
      state: shown ? "shown" : c.state,
      rank: shown ? i + 1 : null,
      labels,
      why: flightWhy(c, p == null ? null : p / travellers),
      scores: { per_person: p == null ? null : Math.round(p / travellers) },
    };
  });
}

/** Out (from home towards the trip) or back. Home end first, then the depart date, else whichever trip date is nearer. */
export function directionOf(c: CandidateRow, brief: BriefLike): "out" | "back" {
  const t = c.trip;
  const home = brief.from_place ? [brief.from_place.trim().toLowerCase(), toIata(brief.from_place).toLowerCase()] : [];
  const isHome = (s: string | undefined) => !!s && home.includes(s.trim().toLowerCase());
  if (isHome(t?.from)) return "out";
  if (isHome(t?.to)) return "back";
  const d = dateOf(t?.depart_at);
  if (d && brief.start_date && d === brief.start_date) return "out";
  if (d && brief.end_date && d === brief.end_date) return "back";
  if (d && brief.start_date && brief.end_date) return Math.abs(dayNo(d) - dayNo(brief.start_date)) <= Math.abs(dayNo(d) - dayNo(brief.end_date)) ? "out" : "back";
  return "out";
}

/** A travel run: each direction ranked on its own, top five of each shown; only the way out meets the check-in rule. */
export function rankTravel(finalists: CandidateRow[], brief: BriefLike, checkInTime: string = DEFAULT_CHECK_IN): CandidateRow[] {
  const out = finalists.filter((c) => directionOf(c, brief) === "out");
  const back = finalists.filter((c) => directionOf(c, brief) === "back");
  return [...rankFlights(out, brief, checkInTime), ...rankFlights(back, brief, null)];
}

/** `<carrier> <number> · <HH:MM>→<HH:MM> · <non-stop|n stop(s)> · <Hh Mm> · ₹<per person>/person<, 15 kg bag>`, unknown parts left out. */
function flightWhy(c: CandidateRow, perPerson: number | null): string {
  const t = c.trip;
  const parts: string[] = [];
  const who = [t?.carrier, t?.number].filter(Boolean).join(" ") || c.name || "";
  if (who) parts.push(who);
  const dep = hhmm(t?.depart_at), arr = hhmm(t?.arrive_at);
  if (dep && arr) parts.push(`${dep}→${arr}`);
  if (typeof t?.stops === "number") parts.push(t.stops === 0 ? "non-stop" : `${t.stops} stop${t.stops === 1 ? "" : "s"}`);
  if (typeof t?.duration_min === "number") parts.push(`${Math.floor(t.duration_min / 60)}h ${t.duration_min % 60}m`);
  if (perPerson != null) parts.push(`${rupees(perPerson)}/person${typeof t?.baggage_kg === "number" ? `, ${t.baggage_kg} kg bag` : ""}`);
  // A train's tickets, never its times alone (owner 2026-11-30).
  if (c.kind === "train") {
    const av = t?.availability;
    if (!av) parts.push("availability not checked");
    else if (!av.length) parts.push("availability could not be read");
    else if (notBookable(av)) parts.push(`Not bookable: ${av.map((x) => classWords(x)).join(", ")}`);
    else parts.push(av.map((x) => classWords(x)).join(", "));
  }
  return parts.join(" · ");
}
