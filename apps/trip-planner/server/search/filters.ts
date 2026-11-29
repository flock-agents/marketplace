import type { CandidateRow } from "./types";

type BriefLike = {
  adults?: number | null; children_ages?: number[] | null;
  stay_budget_per_night?: number | null; flight_budget_per_person?: number | null;
  must_haves?: string[] | null;
};
export type Dropped = { id: string; reason: "rejected" | "over_budget" | "rating" | "few_reviews" | "must_have" };

export const RATING_BARS: Record<string, { min: number; scale: 5 | 10 }> = {
  booking: { min: 8, scale: 10 }, agoda: { min: 8, scale: 10 },
  makemytrip: { min: 4, scale: 5 }, goibibo: { min: 4, scale: 5 },
  airbnb: { min: 4.7, scale: 5 }, google: { min: 4, scale: 5 },
};
const DEFAULT_BAR = { min: 8, scale: 10 as const };
export const MIN_REVIEWS = 20;
/** A tier-only rating (the search API's word, no number) passes the first look only at these. */
const GOOD_TIERS = new Set(["great", "excellent"]);
const KEEP_OVER = 3;

/** Bar for the site a rating came from, as a /10 number. "booking.com" matches key "booking". */
export function barTen(site: string | null): number {
  const s = (site ?? "").toLowerCase();
  const key = Object.keys(RATING_BARS).find((k) => s.includes(k));
  const bar = key ? RATING_BARS[key] : DEFAULT_BAR;
  return bar.min * (10 / bar.scale);
}

const KEYWORDS: Record<string, string[]> = {
  kid_friendly: ["kid", "child", "family", "families"],
  pool: ["pool"],
  breakfast: ["breakfast"],
  elder_friendly: ["elder", "elderly", "senior", "accessible", "lift", "elevator"],
};

/** The must-haves in the words a card shows ("Pool not listed"). */
export const MUST_HAVE_WORDS: Record<string, string> = { free_cancellation: "Free cancellation", kid_friendly: "Kid-friendly", pool: "Pool", breakfast: "Breakfast", elder_friendly: "Elder-friendly" };
/** The label a kept stay carries for a must-have its data does not show (owner ruling 2026-11-30, Task 9 fix C1). */
export const NOT_LISTED = "not_listed:";

/**
 * The option's data says it lacks the must-have: only cancellation terms can say so (every offer gives its terms and none is
 * free). Anything else the data cannot show (hotel search results carry no amenities) is never a lack: the option is kept,
 * labelled not listed, and the ranking weighs it.
 */
export function lacksMustHave(c: CandidateRow, m: string): boolean {
  if (m !== "free_cancellation") return false;
  return c.offers.length > 0 && c.offers.every((o) => !!o.cancellation?.trim()) && !c.offers.some((o) => /\bfree\b/i.test(o.cancellation ?? ""));
}

export function hasMustHave(c: CandidateRow, m: string): boolean {
  if (m === "free_cancellation") return c.offers.some((o) => /\bfree\b/i.test(o.cancellation ?? ""));
  const hay = [c.name ?? "", ...c.recent_reviews.map((r) => r.text), ...(Array.isArray(c.labels) ? (c.labels as unknown[]).map(String) : [])].join(" ").toLowerCase();
  return (KEYWORDS[m] ?? [m.replace(/_/g, " ")]).some((k) => new RegExp(`\\b${k}(?:s|ren)?\\b`, "i").test(hay));
}

/** Cheapest offer's price per night (stays) or per traveller (flights/trains). No price = Infinity (counts as over budget). */
function unitPrice(c: CandidateRow, nights: number, travellers: number): number {
  let best = Infinity;
  for (const o of c.offers) {
    const p = o.price_total != null
      ? o.price_total / (c.kind === "stay" ? Math.max(1, nights) : travellers)
      : c.kind === "stay" ? o.price_per_night ?? Infinity : Infinity;
    if (p < best) best = p;
  }
  return best;
}

const idOf = (c: CandidateRow) => (c.id ?? c.key) as string;
const withLabel = (c: CandidateRow, l: string): CandidateRow => ({ ...c, labels: [...(Array.isArray(c.labels) ? (c.labels as unknown[]) : []), l] });

/**
 * Order: rejected, budget, rating, reviews, must-haves. A stay with no number but a tier (the search API's) needs
 * great or excellent here; its per-site number is checked after the look closer. Fallbacks:
 * - Nothing within budget: run the rating/reviews/must-have stages on the over-budget pool and keep the 3
 *   closest of those that pass; if none pass, keep the 3 closest over-budget regardless. Labelled over_budget.
 * - Something is within budget but nothing survives: keep those whose rating is untrusted (under 20 reviews or
 *   no rating) and that pass the must-haves, labelled few_reviews.
 * Flights/trains skip rating and reviews; must-haves are for stays only.
 */
export function applyFilters(cands: CandidateRow[], brief: BriefLike, rejected: Set<string>, nights: number):
  { passed: CandidateRow[]; dropped: Dropped[] } {
  const travellers = Math.max(1, (brief.adults ?? 1) + (brief.children_ages?.length ?? 0));
  const musts = brief.must_haves ?? [];
  const dropped = new Map<string, Dropped>();
  const drop = (c: CandidateRow, reason: Dropped["reason"]) => dropped.set(idOf(c), { id: idOf(c), reason });

  const live: CandidateRow[] = [];
  for (const c of cands) (rejected.has(c.key) ? drop(c, "rejected") : live.push(c));

  /** First failing stage, or null. `untrusted` is true when it failed just on trust. */
  const stage = (c: CandidateRow): { reason: Dropped["reason"] | null; untrusted: boolean } => {
    if (c.kind !== "stay") return { reason: null, untrusted: false };
    if (c.rating != null && c.rating < barTen(c.rating_site)) return { reason: "rating", untrusted: false };
    // No number but a tier: first pass on the tier alone; the per-site number bar comes in the look closer.
    if (c.rating == null && c.rating_tier && !GOOD_TIERS.has(c.rating_tier)) return { reason: "rating", untrusted: false };
    const untrusted = c.rating == null ? !c.rating_tier : c.reviews == null || c.reviews < MIN_REVIEWS;
    if (untrusted) return { reason: "few_reviews", untrusted: true };
    if (musts.some((m) => lacksMustHave(c, m))) return { reason: "must_have", untrusted: false };
    return { reason: null, untrusted: false };
  };
  const mustOk = (c: CandidateRow) => c.kind !== "stay" || !musts.some((m) => lacksMustHave(c, m));
  /** A kept stay names each must-have its data does not show. */
  const listed = (c: CandidateRow): CandidateRow => {
    if (c.kind !== "stay") return c;
    const missing = musts.filter((m) => !hasMustHave(c, m));
    const labels = (Array.isArray(c.labels) ? (c.labels as unknown[]).map(String) : []).filter((l) => !l.startsWith(NOT_LISTED));
    return { ...c, labels: [...labels, ...missing.map((m) => `${NOT_LISTED}${m}`)] };
  };
  const run = (pool: CandidateRow[]) => {
    const ok: CandidateRow[] = [];
    const fail: { c: CandidateRow; reason: Dropped["reason"]; untrusted: boolean }[] = [];
    for (const c of pool) {
      const s = stage(c);
      if (s.reason) fail.push({ c, reason: s.reason, untrusted: s.untrusted }); else ok.push(c);
    }
    return { ok, fail };
  };

  /** The whole pipeline (budget, stages, both fallbacks) for one group, so stays and travel never share a fallback. */
  const group = (pool0: CandidateRow[]): CandidateRow[] => {
    const within: CandidateRow[] = [];
    const over: { c: CandidateRow; by: number }[] = [];
    for (const c of pool0) {
      const limit = c.kind === "stay" ? brief.stay_budget_per_night : brief.flight_budget_per_person;
      const price = unitPrice(c, nights, travellers);
      if (limit == null || price <= limit) within.push(c);
      else over.push({ c, by: price - limit }); // unpriced: by = Infinity
    }
    const passedSet = new Map<string, CandidateRow>();
    if (within.length) {
      const { ok, fail } = run(within);
      if (ok.length) {
        for (const c of ok) passedSet.set(idOf(c), c);
        for (const f of fail) drop(f.c, f.reason);
      } else {
        for (const f of fail) {
          if (f.untrusted && mustOk(f.c)) passedSet.set(idOf(f.c), withLabel(f.c, "few_reviews"));
          else drop(f.c, f.untrusted ? "must_have" : f.reason);
        }
      }
      for (const o of over) drop(o.c, "over_budget");
      return pool0.filter((c) => passedSet.has(idOf(c))).map((c) => passedSet.get(idOf(c))!);
    }
    if (over.length) {
      const okIds = new Set(run(over.map((o) => o.c)).ok.map(idOf));
      let cand = over.filter((o) => okIds.has(idOf(o.c)));
      if (!cand.length) cand = over;
      // Unpriced rows only when nothing priced exists; closest first, unpriced last.
      const priced = cand.filter((o) => Number.isFinite(o.by));
      if (priced.length) cand = priced;
      const pick = cand.slice().sort((a, b) => (Number.isFinite(a.by) ? a.by : Number.MAX_VALUE) - (Number.isFinite(b.by) ? b.by : Number.MAX_VALUE)).slice(0, KEEP_OVER);
      for (const p of pick) passedSet.set(idOf(p.c), withLabel(p.c, "over_budget"));
      for (const o of over) if (!passedSet.has(idOf(o.c))) drop(o.c, "over_budget");
      return pick.map((p) => passedSet.get(idOf(p.c))!);
    }
    return [];
  };

  const passed = [...group(live.filter((c) => c.kind === "stay")), ...group(live.filter((c) => c.kind !== "stay"))].map(listed);
  return { passed, dropped: cands.filter((c) => dropped.has(idOf(c))).map((c) => dropped.get(idOf(c))!) };
}
