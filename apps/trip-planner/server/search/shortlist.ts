// What the Options page reads (GET /api/shortlist), the family's verdict on a card (POST /api/candidates/:id),
// and the one line sent to the person when a run is done.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { readBrief } from "./brief";
import { isStayRunStale } from "./activities";
import { directionOf, nightsOf } from "./rank";
import { search_runs, candidates, rejections, activities } from "./schema";
import { siteName, siteNames, inWords } from "./sites";
import { anchorsOf, distanceOf, type Anchor } from "./distance";
import { distanceText } from "./travel";
import { cleanPhotos } from "./intake";
import type { CandidateRow } from "./types";

type K = Pick<Kit, "db" | "emitChange">;
type Kind = "stay" | "travel";

/** A finished run's line is counted together with the other kind's run when that one finished this recently. */
export const BOTH_WITHIN_MIN = 30;
export const TELL_PERSON_INTENT = "tell-person";

const parse = <T>(s: unknown, fallback: T): T => { if (typeof s !== "string") return fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };
const kindsOf = (k: Kind) => (k === "stay" ? ["stay"] : ["flight", "train"]);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * `Found <n> stays and <m> flights for <place>, take a look.`, a part that is 0 left out, then
 * ` (Couldn't search <sites>.)` when sites were missed. Null when nothing at all was found (no message).
 * <m> counts every travel card, trains too: the line always says "flights".
 */
export function doneLine(p: { stays: number; flights: number; place: string; missed: string[] }): string | null {
  const parts = [p.stays > 0 ? plural(p.stays, "stay") : "", p.flights > 0 ? plural(p.flights, "flight") : ""].filter(Boolean);
  if (!parts.length) return null;
  const missed = siteNames(p.missed);
  return `Found ${parts.join(" and ")} for ${p.place}, take a look.${missed.length ? ` (Couldn't search ${inWords(missed)}.)` : ""}`;
}

/** Cards a run put in front of the family (shown, or since shortlisted). */
function shownCount(kit: K, run_id: string): number {
  return (kit.db.select({ id: candidates.id }).from(candidates)
    .where(and(eq(candidates.run_id, run_id), inArray(candidates.state, ["shown", "shortlisted"]))).all()).length;
}

/**
 * Tells the person a run is done, once per run: `said` is claimed (null → the line) before the message goes, so a
 * second call never sends again. A run that found nothing says nothing and keeps `said` null; the page shows its status.
 */
export async function tellRunDone(kit: K, intent: (name: string, payload: Record<string, unknown>) => Promise<unknown>, run: Record<string, any>): Promise<void> {
  if (run.said) return;
  const b = readBrief(kit as Pick<Kit, "db">) as Record<string, any> | null;
  const otherKind = run.kind === "stay" ? "travel" : "stay";
  // `updated_at` is stamped by the wall clock when a run turns done, so the window is read against it too.
  const since = new Date(Date.now() - BOTH_WITHIN_MIN * 60_000).toISOString();
  const other = (kit.db.select().from(search_runs)
    .where(and(eq(search_runs.kind, otherKind), eq(search_runs.status, "done"))).orderBy(sql`rowid`).all() as any[])
    .filter((r) => r.id !== run.id && r.updated_at >= since).at(-1);
  const mine = shownCount(kit, run.id), theirs = other ? shownCount(kit, other.id) : 0;
  const missedHere = parse<string[]>(run.missed_sites, []);
  // A run that showed nothing itself speaks only to say which sites it missed; it never repeats the other run's line.
  if (mine === 0 && !missedHere.length) return;
  const text = doneLine({
    stays: run.kind === "stay" ? mine : theirs,
    flights: run.kind === "stay" ? theirs : mine,
    place: (b?.place as string | undefined)?.trim() || "your trip",
    missed: missedHere,
  });
  if (!text) return;
  const claimed = kit.db.update(search_runs).set({ said: text } as any)
    .where(and(eq(search_runs.id, run.id), isNull(search_runs.said))).returning().get();
  if (!claimed) return;
  kit.emitChange("search_runs", run.id, "update", "app");
  try {
    const r = await intent(TELL_PERSON_INTENT, { text }) as any;
    if (r && typeof r === "object" && r.ok === false) console.error("[search] telling the person failed:", r.reason ?? r);
  } catch (e) { console.error("[search] telling the person failed:", e); }
}

const parseRow = (r: Record<string, any>): CandidateRow => ({
  ...r, offers: parse(r.offers, []), photos: cleanPhotos(parse(r.photos, [])), recent_reviews: parse(r.recent_reviews, []), trip: parse(r.trip, null),
  labels: parse(r.labels, []), scores: parse(r.scores, null),
} as unknown as CandidateRow);

const siteKey = (s: string) => s.trim().toLowerCase();

/** A run as the page needs it: its sites still searching, missed, and how many it set out to search. */
function runSummary(kit: K, r: Record<string, any>) {
  // The agent's search waits on the run's list as "search" but is not a site the page names.
  const pending = parse<string[]>(r.pending_sites, []).filter((s) => s.trim().toLowerCase() !== "search");
  const missed = parse<string[]>(r.missed_sites, []);
  const waiting = new Set([...pending, ...missed].map(siteKey));
  // Sites already answered are the site jobs' offers on the run's rows (Google and `api` offers are the search API, not a job).
  const answered = new Set<string>();
  for (const c of kit.db.select({ offers: candidates.offers }).from(candidates).where(eq(candidates.run_id, r.id)).all() as { offers: string | null }[]) {
    for (const o of parse<{ site: string; api?: boolean }[]>(c.offers, [])) {
      if (o.api) continue; // a search API seller's price, not a site job's answer
      const k = siteKey(o.site ?? "");
      if (k && k !== "google" && !waiting.has(k)) answered.add(k);
    }
  }
  // While looking closer: how many finalists the look is over.
  const looking_at = r.status === "looking"
    ? (kit.db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.run_id, r.id), eq(candidates.state, "finalist"))).all()).length
    : 0;
  return {
    id: r.id as string, kind: r.kind as Kind, status: r.status as string, pending_sites: pending, missed_sites: missed, looking_at,
    sites_total: pending.length + missed.length + answered.size, deadline_at: r.deadline_at as string | null, said: r.said as string | null,
    created_at: r.created_at as string, updated_at: r.updated_at as string,
  };
}

/** A stay with the app's own distance (`distance_km`, `distance_from`) when it and the anchor both have points. */
function withDistance(c: CandidateRow, anchors: Anchor[]): CandidateRow {
  const d = c.kind === "stay" ? distanceOf(c, anchors) : null;
  return d ? { ...c, distance_km: d.distance_km, distance_from: d.from } : c;
}

export function shortlistView(kit: K) {
  const b = readBrief(kit as Pick<Kit, "db">) as Record<string, any> | null;
  const anchors = anchorsOf(kit as Pick<Kit, "db">, b);
  const section = (kind: Kind) => {
    const runs = kit.db.select().from(search_runs).where(eq(search_runs.kind, kind)).orderBy(sql`rowid`).all() as any[];
    const latest = runs.at(-1);
    // The cards stay those of the last finished run while a new one gathers.
    const lastDone = [...runs].reverse().find((r) => r.status === "done");
    // Shortlisted cards from any run of this kind, one entry per option (kind + key: the latest pick).
    const picked = (kit.db.select().from(candidates)
      .where(and(inArray(candidates.kind, kindsOf(kind)), eq(candidates.state, "shortlisted"))).orderBy(sql`rowid`).all() as any[]).map(parseRow).reverse();
    const optionKey = (c: CandidateRow) => `${c.kind}|${c.key ?? c.id}`;
    const seen = new Set<string>();
    let shortlisted = picked.filter((c) => { const k = optionKey(c); if (seen.has(k)) return false; seen.add(k); return true; });
    // The last finished run's cards (kept while a new run gathers), minus any option already on the shortlist.
    let cards = lastDone
      ? (kit.db.select().from(candidates).where(and(eq(candidates.run_id, lastDone.id), eq(candidates.state, "shown"))).all() as any[]).map(parseRow)
        .filter((c) => !seen.has(optionKey(c)))
      : [];
    const byRank = (a: CandidateRow, c: CandidateRow) => ((a.rank as number | null) ?? 1e9) - ((c.rank as number | null) ?? 1e9);
    if (kind === "travel" && b) {
      // Ranked per direction: the way out first, then the way back.
      const withDir = cards.map((c) => ({ ...c, direction: directionOf(c, b as any) }));
      cards = [...withDir.filter((c) => c.direction === "out").sort(byRank), ...withDir.filter((c) => c.direction === "back").sort(byRank)];
    } else cards.sort(byRank);
    if (kind === "travel" && b) for (const c of shortlisted) (c as any).direction = directionOf(c, b as any);
    const run = latest ? runSummary(kit, latest) : null;
    if (kind === "stay") { cards = cards.map((c) => withDistance(c, anchors)); shortlisted = shortlisted.map((c) => withDistance(c, anchors)); }
    return { run, cards, shortlisted, missed_sites: run?.missed_sites ?? [], stale: kind === "stay" ? isStayRunStale(kit) : false };
  };
  return {
    stay: section("stay"),
    travel: section("travel"),
    activities: kit.db.select().from(activities).orderBy(sql`rowid`).all(),
    trip: {
      place: (b?.place as string | null) ?? null,
      nights: b ? nightsOf(b as any) : 0,
      travellers: Math.max(1, ((b?.adults as number | null) ?? 1) + (((b?.children_ages as number[] | null) ?? []).length)),
      // As the page shows them: adults, and each child by age (the head count above is for prices and searches).
      adults: (b?.adults as number | null) ?? null,
      children_ages: ((b?.children_ages as number[] | null) ?? []),
      stay_budget_per_night: (b?.stay_budget_per_night as number | null) ?? null,
    },
  };
}

/**
 * The options as the agent reads them (operation `options`): the family's shortlist first, then the latest finished
 * run's top five, per kind, with the facts the app holds and where each came from. `distance` is the app's own figure
 * (straight line from `from`); an option without one has no distance to state.
 */
export function agentOptions(kit: K) {
  const v = shortlistView(kit);
  const { nights, travellers } = v.trip;
  const one = (c: CandidateRow & Record<string, any>) => {
    const offers = [...(c.offers ?? [])].sort((a, b) => a.price_total - b.price_total);
    const best = offers[0];
    const out: Record<string, unknown> = { id: c.id, kind: c.kind, name: c.name, state: c.state, rank: c.rank ?? null };
    if (c.direction) out.direction = c.direction;
    if (best) {
      out.price_total = best.price_total;
      if (c.kind === "stay") out.price_per_night = Math.round(best.price_per_night ?? best.price_total / Math.max(1, nights));
      else out.price_per_person = Math.round(best.price_total / Math.max(1, travellers));
      out.site = siteName(best.site);
      out.url = best.url;
      if (best.points_price) out.points_price = best.points_price;
      if (best.cancellation) out.cancellation = best.cancellation;
    }
    const others = siteNames(offers.slice(1).map((o) => o.site)).filter((n) => n !== out.site);
    if (others.length) out.other_sites = others;
    if (typeof c.rating === "number") { out.rating = `${Math.round(c.rating * 10) / 10}/10${c.rating_site ? ` on ${siteName(c.rating_site)}` : ""}`; if (typeof c.reviews === "number") out.reviews = c.reviews; }
    else if (c.rating_tier) out.rating = `rated ${c.rating_tier} by the search`;
    if (c.trip) out.trip = c.trip;
    if (c.why) out.why = c.why;
    if (typeof c.distance_km === "number") { out.distance_km = c.distance_km; out.from = c.distance_from; out.distance = distanceText({ distance_km: c.distance_km, from: c.distance_from }); }
    return out;
  };
  const section = (s: ReturnType<typeof shortlistView>["stay"]) => ({ status: s.run?.status ?? null, options: [...s.shortlisted, ...s.cards].map((c) => one(c as any)) });
  return {
    trip: v.trip, stay: section(v.stay), travel: section(v.travel),
    note: "Distances are the app's own, in a straight line from the named point; an option without one has none to state.",
  };
}

export const CARD_STATES = ["shortlisted", "rejected", "shown"] as const;

/** Where a card may go from: only options the family has in front of them, and "shown" only as an undo. */
const FROM: Record<string, string[]> = {
  shortlisted: ["shown", "shortlisted", "rejected"],
  rejected: ["shown", "shortlisted", "rejected"],
  shown: ["shortlisted", "rejected", "shown"],
};

/**
 * The family's verdict on one option. The same option (kind + dedupe key) can have a row in several runs, so taking it
 * off the shortlist or saying "Not this" moves every such row: off the shortlist means off it from every run. "rejected"
 * also files kind + key under rejections, so no later run shows it again from any site; moving it back to shown or
 * shortlisted takes that rejection away. The row writes and the rejection are one transaction.
 */
export function setCandidateState(kit: K, id: string, state: string, by: string): { ok: true } | { ok: false; say: string; status: 400 | 404 | 409 } {
  if (!(CARD_STATES as readonly string[]).includes(state)) return { ok: false, say: "Say shortlisted, rejected or shown.", status: 400 };
  const row = kit.db.select().from(candidates).where(eq(candidates.id, id)).get() as Record<string, any> | undefined;
  if (!row) return { ok: false, say: "There is no such option.", status: 404 };
  if (!FROM[state].includes(row.state) || (state === "shown" && row.state === "shown"))
    return state === "shown" && row.state === "shown" ? { ok: true } : { ok: false, say: "That option is not on the list any more.", status: 409 };
  // Which rows of the same option move with this one.
  const siblings = state === "rejected" ? ["shown", "shortlisted"] : state === "shown" ? [row.state] : [];
  const now = new Date().toISOString();
  const events: [string, string, "insert" | "update" | "delete"][] = [];
  kit.db.transaction((tx: any) => {
    const moved = row.key && siblings.length
      ? tx.update(candidates).set({ state, updated_at: now, updated_by: by } as any)
        .where(and(eq(candidates.kind, row.kind), eq(candidates.key, row.key), inArray(candidates.state, siblings))).returning({ id: candidates.id }).all() as { id: string }[]
      : [];
    tx.update(candidates).set({ state, updated_at: now, updated_by: by } as any).where(eq(candidates.id, id)).run();
    for (const m of new Set([id, ...moved.map((m) => m.id)])) events.push(["candidates", m, "update"]);
    if (!row.key) return;
    if (state === "rejected") {
      const added = tx.insert(rejections).values({ kind: row.kind, key: row.key, updated_by: by } as any).onConflictDoNothing().returning().get() as { id: string } | undefined;
      if (added) events.push(["rejections", added.id, "insert"]);
    } else if (row.state === "rejected") {
      for (const r of tx.delete(rejections).where(and(eq(rejections.kind, row.kind), eq(rejections.key, row.key))).returning().all() as { id: string }[]) events.push(["rejections", r.id, "delete"]);
    }
  });
  for (const [t, i, op] of events) kit.emitChange(t, i, op, by);
  return { ok: true };
}
