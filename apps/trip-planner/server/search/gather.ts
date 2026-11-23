// Gather: one search run asks the search API for what it covers and wakes one agent job per booking site it does not,
// then folds what comes back into candidates. The run finishes when every site said done or the deadline passed.
import { z } from "zod";
import { and, eq, inArray, lt } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { readBrief, missingForStay, missingForTravel } from "./brief";
import { mergeCandidates } from "./dedupe";
import { toIata } from "./iata";
import { applyFilters, barTen, MIN_REVIEWS } from "./filters";
import { deepLook, needsLook, approvedSpots } from "./deep";
import { sellerSite } from "./sdk-adapter";
import { normaliseRating, cleanPhotos, cleanReviews, unionPhotos } from "./intake";
import { rankStays, rankTravel, nightsOf } from "./rank";
import { search_runs, candidates, rejections } from "./schema";
import { tellRunDone } from "./shortlist";
import type { SearchDeps } from "./routes";
import { RATING_TIERS, type ApiResult, type CandidateInput, type CandidateRow, type SearchApi } from "./types";

type K = Pick<Kit, "db" | "emitChange">;
export type SearchKind = "stay" | "travel";

export const RUN_DEADLINE_MIN = 30;
export const SEARCH_SITE_INTENT = "search-site";
export const LOOK_CLOSER_INTENT = "look-closer";
export const LOOK_DEADLINE_MIN = 20;
/** A run still `ranking` this long after it was claimed was cut off (a crash or restart mid-rank): the sweep fails it. */
export const RANKING_STUCK_MIN = 15;
const LOOK_URLS = 3;

const NO_API = { ok: false as const, code: "unavailable" as const, message: "search is not available on this Flock" };
const noApi: SearchApi = { hotels: async () => NO_API, flights: async () => NO_API, web: async () => NO_API, places: async () => NO_API };

/** The deps with their fallbacks: no API, nobody to wake, the wall clock. */
const use = (deps: SearchDeps) => ({
  api: deps.api ?? noApi,
  intent: deps.intent ?? (async () => ({ ok: false, reason: "no agent" })),
  now: deps.now ?? (() => new Date()),
});

/** Brief fields in the words the person reads. */
const LABELS: Record<string, string> = {
  place: "the place", start_date: "the start date", end_date: "the end date", adults: "how many adults",
  stay_budget_per_night: "the budget per night", stay_sites: "the booking sites",
  from_place: "where you leave from", travel_modes: "flight or train", flight_budget_per_person: "the flight budget per person",
  travel_sites: "the travel booking sites",
};
const inWords = (xs: string[]) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** A travel search also needs where and when the trip is (the flights go there on the first day and back on the last). */
const TRIP_BASICS = ["place", "start_date", "end_date", "adults"];
function missingFor(kind: SearchKind, b: Record<string, any> | null): string[] {
  if (kind === "stay") return missingForStay(b);
  const basics = missingForStay(b).filter((f) => TRIP_BASICS.includes(f));
  return [...basics, ...missingForTravel(b)];
}

const site = (s: string) => s.trim().toLowerCase();
const isGoogle = (s: string) => site(s).includes("google");
const isAirbnb = (s: string) => site(s).replace(/\.com$/, "") === "airbnb";

/** The booking sites a run wakes an agent job for: what the API does not cover. */
export function sitesFor(kind: SearchKind, b: Record<string, any>): string[] {
  if (kind === "travel") return dedupe(b.travel_sites ?? []);
  const named = dedupe((b.stay_sites ?? []).filter((s: string) => !isGoogle(s)));
  // The owner's call: Airbnb is always searched for homestays (and for Airbnb stays), named or not.
  const kinds: string[] = b.stay_kinds ?? [];
  if ((kinds.includes("airbnb") || kinds.includes("homestay")) && !named.some(isAirbnb)) named.push("airbnb");
  return named;
}
function dedupe(xs: string[]): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const x of xs) { const k = site(x); if (k && !seen.has(k)) { seen.add(k); out.push(x.trim()); } }
  return out;
}

const parse = <T>(s: unknown, fallback: T): T => { if (typeof s !== "string") return fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };
const JSON_COLS = ["offers", "photos", "recent_reviews", "trip"] as const;

function rowsOf(kit: K, run_id: string): CandidateRow[] {
  return (kit.db.select().from(candidates).where(eq(candidates.run_id, run_id)).all() as any[]).map((r) => ({
    // cleanPhotos reads older `{ url, room }` rows as links too.
    ...r, offers: parse(r.offers, []), photos: cleanPhotos(parse(r.photos, [])), recent_reviews: parse(r.recent_reviews, []), trip: parse(r.trip, null),
  }));
}

/** Folds candidates into the run's own rows; returns how many were new and how many merged into one already there. */
function store(kit: K, run_id: string, items: CandidateInput[], by: string): { added: number; merged: number } {
  if (!items.length) return { added: 0, merged: 0 };
  const { insert, update } = mergeCandidates(rowsOf(kit, run_id), items);
  const cols = (r: CandidateRow) => {
    const out: Record<string, unknown> = {
      kind: r.kind, key: r.key, name: r.name, lat: r.lat, lng: r.lng, rating: r.rating, rating_site: r.rating_site, rating_tier: r.rating_tier ?? null, reviews: r.reviews, property_token: r.property_token,
    };
    for (const c of JSON_COLS) out[c] = r[c] == null ? null : JSON.stringify(r[c]);
    return out;
  };
  const now = new Date().toISOString();
  for (const r of insert) {
    const row = kit.db.insert(candidates).values({ ...cols(r), run_id, updated_by: by } as any).returning().get() as { id: string };
    kit.emitChange("candidates", row.id, "insert", by);
  }
  for (const r of update) {
    kit.db.update(candidates).set({ ...cols(r), updated_at: now, updated_by: by } as any).where(eq(candidates.id, r.id!)).run();
    kit.emitChange("candidates", r.id!, "update", by);
  }
  // Several incoming items can fold into one new row: count each item once, as new or merged.
  const merged = items.length - insert.length;
  return { added: insert.length, merged };
}

function readRun(kit: K, run_id: string): Record<string, any> | undefined {
  return kit.db.select().from(search_runs).where(eq(search_runs.id, run_id)).get() as any;
}
function patchRun(kit: K, run_id: string, patch: Record<string, unknown>, by: string) {
  kit.db.update(search_runs).set({ ...patch, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(search_runs.id, run_id)).run();
  kit.emitChange("search_runs", run_id, "update", by);
}

/** What the API covers: hotels for a stay; for travel, flights out on the first day and back on the last (trains only through site jobs). */
async function fromApi(api: SearchApi, kind: SearchKind, b: Record<string, any>): Promise<CandidateInput[]> {
  const results: ApiResult<CandidateInput[]>[] = [];
  const children: number[] = b.children_ages ?? [];
  if (kind === "stay") {
    results.push(await api.hotels({ place: b.place, check_in: b.start_date, check_out: b.end_date, adults: b.adults, children_ages: children, currency: "INR" }));
  } else if ((b.travel_modes ?? []).includes("flight")) {
    const home = toIata(b.from_place), there = toIata(b.place);
    results.push(await api.flights({ from: home, to: there, date: b.start_date, adults: b.adults, children: children.length, currency: "INR" }));
    results.push(await api.flights({ from: there, to: home, date: b.end_date, adults: b.adults, children: children.length, currency: "INR" }));
  }
  return results.flatMap((r) => {
    if (r.ok) return r.items;
    console.error(`[search] ${kind} api answered ${r.code}: ${r.message}`);
    return [];
  });
}

/** Starts a search: refuses an incomplete brief, else opens a run, stores the API's options and wakes one job per uncovered site. */
export async function startSearch(kit: K, deps: SearchDeps, kind: SearchKind, by = "app"):
  Promise<{ ok: true; run_id: string; sites: string[] } | { ok: false; say: string }> {
  const d = use(deps);
  const b = readBrief(kit as Pick<Kit, "db">) as Record<string, any> | null;
  const missing = missingFor(kind, b);
  if (missing.length || !b) return { ok: false, say: `I still need ${inWords(missing.map((f) => LABELS[f] ?? f.replace(/_/g, " ")))} before I can search.` };

  const deadline = new Date(d.now().getTime() + RUN_DEADLINE_MIN * 60_000).toISOString();
  const sites = sitesFor(kind, b);
  // Ask the API before the run exists, so the 5-minute sweep can never finish (and rank) a run whose API options have not landed.
  const found = await fromApi(d.api, kind, b);
  // A new run each time; earlier runs and the rejections (kept by kind + key, not by run) stay as they are.
  const run = kit.db.insert(search_runs).values({ kind, status: "gathering", pending_sites: JSON.stringify(sites), missed_sites: "[]", deadline_at: deadline, updated_by: by } as any).returning().get() as { id: string };
  kit.emitChange("search_runs", run.id, "insert", by);
  store(kit, run.id, found, "app");

  const { id: _id, ...brief } = b;
  const woke = await Promise.all(sites.map(async (s) => {
    try {
      const r = await d.intent(SEARCH_SITE_INTENT, { run_id: run.id, site: s, kind, brief, api: `/api/search/${run.id}/candidates` }) as any;
      return !(r && typeof r === "object" && r.ok === false);
    } catch { return false; }
  }));
  // A job that could not be started will never answer: count the site as missed now rather than wait out the deadline.
  const missed = sites.filter((_, i) => !woke[i]);
  if (missed.length) {
    // Jobs may already have posted while the others were being woken: work from the run as it is now.
    const now = readRun(kit, run.id)!;
    patchRun(kit, run.id, {
      pending_sites: JSON.stringify(parse<string[]>(now.pending_sites, []).filter((s) => !missed.some((m) => site(m) === site(s)))),
      missed_sites: JSON.stringify([...parse<string[]>(now.missed_sites, []), ...missed]),
    }, "app");
  }
  await finishIfDone(kit, deps, run.id, d.now());
  return { ok: true, run_id: run.id, sites };
}

/** An optional field that is dropped (undefined) when it is not what it should be, rather than losing the item. */
const opt = <T extends z.ZodType>(t: T) => t.optional().catch(undefined);
const finite = z.number(); // zod 4 numbers are finite

/**
 * One site-job item. Required (else the item is dropped): a name, the offer's link and a whole-stay price above 0, and a
 * known kind when one is given. Every other field is dropped on its own when bad: photos and reviews become none, bad
 * coordinates, tiers or tokens are left off. The rating stays raw here: the dedupe fold normalises it (normaliseRating).
 */
const SiteItem = z.object({
  kind: z.enum(["stay", "flight", "train"]).optional(),
  name: z.string().trim().min(1),
  lat: opt(finite.min(-90).max(90)), lng: opt(finite.min(-180).max(180)),
  rating: opt(finite), rating_scale: opt(z.union([z.literal(5), z.literal(10)])),
  reviews: opt(finite.min(0).transform(Math.round)),
  rating_tier: opt(z.enum(RATING_TIERS as unknown as ["fair", "good", "great", "excellent"])),
  property_type: opt(z.enum(["hotel", "vacation_rental"])),
  property_token: opt(z.string().trim().min(1)),
  offer: z.object({
    url: z.string().trim().min(1),
    price_total: finite.positive(),
    price_per_night: opt(finite.positive()),
    points_price: opt(z.string()), cancellation: opt(z.string()), member_price: opt(z.boolean()),
  }),
  photos: z.unknown().optional().transform(cleanPhotos),
  recent_reviews: z.unknown().optional().transform(cleanReviews),
  trip: opt(z.looseObject({
    number: z.string().min(1), carrier: z.string(), from: z.string(), to: z.string(), depart_at: z.string().min(1), arrive_at: z.string(),
    stops: finite.min(0), duration_min: finite.min(0),
  })),
});

/**
 * A site job's batch. Only a site this run is still waiting for may post. Items without a link or a whole-stay price,
 * or of a kind that does not fit the run (stay run: stay; travel run: flight or train), are dropped one by one.
 * `done` takes the site off the wait list; a site that is done having given this run nothing (blocked, no sign-in) counts as missed.
 */
export async function addCandidates(kit: K, deps: SearchDeps,
  input: { run_id: string; site: string; items: CandidateInput[]; done: boolean; note?: string }, by: string):
  Promise<{ ok: true; added: number; merged: number; dropped: number } | { ok: false; say: string; status: number }> {
  const run = readRun(kit, input.run_id);
  if (!run) return { ok: false, say: "There is no such search.", status: 404 };
  if (run.status !== "gathering") return { ok: false, say: "That search has already finished.", status: 409 };
  const seller = sellerSite(input.site);
  if (!parse<string[]>(run.pending_sites, []).some((s) => sellerSite(s) === seller))
    return { ok: false, say: `This search is not waiting for ${input.site}.`, status: 409 };
  const items = Array.isArray(input.items) ? input.items : [];
  const travelKind = /irctc|rail|train/i.test(input.site) ? "train" : "flight";
  const fits = (k: unknown) => run.kind === "stay" ? k === "stay" : k === "flight" || k === "train";
  // Filed under the seller's name ("Booking.com" → "booking"), so it folds into the API's price from the same seller.
  const good = items.flatMap((raw): CandidateInput[] => {
    const p = SiteItem.safeParse(raw);
    if (!p.success) return [];
    const x = p.data;
    const kind = x.kind ?? (run.kind === "stay" ? "stay" : travelKind);
    if (!fits(kind)) return [];
    const item = { ...x, kind, offer: { ...x.offer, site: seller } } as CandidateInput;
    for (const k of Object.keys(item) as (keyof CandidateInput)[]) if (item[k] === undefined) delete item[k];
    return [item];
  });
  const { added, merged } = store(kit, input.run_id, good, by);

  if (input.done) {
    const now = readRun(kit, input.run_id)!;
    // The search API's own price from the same seller is not the site job's answer.
    const gave = rowsOf(kit, input.run_id).some((r) => r.offers.some((o) => !o.api && sellerSite(o.site) === seller));
    patchRun(kit, input.run_id, {
      pending_sites: JSON.stringify(parse<string[]>(now.pending_sites, []).filter((s) => sellerSite(s) !== seller)),
      ...(gave ? {} : { missed_sites: JSON.stringify([...parse<string[]>(now.missed_sites, []), input.site]) }),
    }, by);
  }
  await finishIfDone(kit, deps, input.run_id, use(deps).now());
  return { ok: true, added, merged, dropped: items.length - good.length };
}

const labelsOf = (c: CandidateRow): string[] => (Array.isArray(c.labels) ? (c.labels as unknown[]).map(String) : []);

/** Writes every row's outcome back (fresh: a value this pass did not set is cleared). `out` holds the rows this pass decided. */
function writeOutcome(kit: K, rows: CandidateRow[], out: Map<string, CandidateRow>) {
  const now = new Date().toISOString();
  for (const r of rows) {
    const c = out.get(r.id!) ?? r;
    kit.db.update(candidates).set({
      state: c.state ?? "new", reason: (c.reason as string | null) ?? null, rank: (c.rank as number | null) ?? null, why: (c.why as string | null) ?? null,
      labels: JSON.stringify(labelsOf(c)), scores: c.scores == null ? null : JSON.stringify(c.scores),
      minutes_to_activities: (c.minutes_to_activities as number | null) ?? null,
      photos: JSON.stringify(c.photos ?? []), recent_reviews: JSON.stringify(c.recent_reviews ?? []), lat: c.lat ?? null, lng: c.lng ?? null,
      // updated_by stays who found the option: ranking only adds the app's verdict.
      updated_at: now,
    } as any).where(eq(candidates.id, r.id!)).run();
    kit.emitChange("candidates", r.id!, "update", "app");
  }
}

/**
 * Wakes ONE look-closer job for the finalists that want one: the run turns `looking` (deadline 20 minutes on) before
 * the job is woken, so its first details are taken. False when the job could not be woken (the run is then ranked at once).
 */
async function startLook(kit: K, deps: SearchDeps, run_id: string, want: CandidateRow[]): Promise<boolean> {
  const d = use(deps);
  const deadline = new Date(d.now().getTime() + LOOK_DEADLINE_MIN * 60_000).toISOString();
  const before = readRun(kit, run_id)?.deadline_at ?? null;
  patchRun(kit, run_id, { status: "looking", deadline_at: deadline }, "app");
  const items = want.map((c) => ({ id: c.id!, name: c.name, urls: [...new Set(c.offers.map((o) => o.url).filter(Boolean))].slice(0, LOOK_URLS) }));
  let ok = false;
  try {
    const r = await d.intent(LOOK_CLOSER_INTENT, { run_id, items, api: `/api/search/${run_id}/details` }) as any;
    ok = !(r && typeof r === "object" && r.ok === false);
  } catch { ok = false; }
  if (!ok) patchRun(kit, run_id, { status: "ranking", deadline_at: before }, "app");
  return ok;
}

/**
 * Drop, look closer and rank the run's candidates, then write every row's outcome back.
 * First phase: filters (rejections of the run's kinds count) → deep look (stays). When stay finalists lack a number
 * or have fewer than three photos, ONE look-closer job is woken and the run waits (`looking`); else (or when no job could be
 * woken) rankStays / rankTravel (per direction) at once. Phase `after_look` ranks what the look brought (rankLooked).
 * No model (or a failed call, or a finalist with no photos) still ranks, in code, and says the photos were not checked.
 */
export async function rankRun(kit: K, deps: SearchDeps, run: Record<string, any>, phase: "first" | "after_look" = "first"): Promise<"looking" | void> {
  const b = readBrief(kit as Pick<Kit, "db">);
  if (!b) throw new Error("no brief to rank against");
  if (phase === "after_look") return rankLooked(kit, deps, run, b);
  const rows = rowsOf(kit, run.id).map((r): CandidateRow => ({ ...r, labels: [], state: "new", reason: null, rank: null, why: null, scores: null }));
  const kinds = run.kind === "stay" ? ["stay"] : ["flight", "train"];
  const rejected = new Set((kit.db.select({ key: rejections.key }).from(rejections).where(inArray(rejections.kind, kinds)).all() as { key: string }[]).map((r) => r.key));
  const { passed, dropped } = applyFilters(rows, b as any, rejected, nightsOf(b));
  const withDropped = (ranked: CandidateRow[]) => {
    const out = new Map<string, CandidateRow>(ranked.map((c) => [c.id!, c]));
    for (const d of dropped) {
      const c = rows.find((r) => r.id === d.id);
      if (c && !out.has(d.id)) out.set(d.id, { ...c, state: "dropped", reason: d.reason });
    }
    return out;
  };

  let ranked: CandidateRow[];
  if (run.kind === "stay") {
    const looked = await deepLook(kit as Pick<Kit, "db">, passed);
    const finalists = looked.filter((c) => c.state === "finalist");
    const want = finalists.filter(needsLook);
    if (want.length) {
      // The finalists are written first, so the job's details find them.
      writeOutcome(kit, rows, withDropped(looked));
      if (await startLook(kit, deps, run.id, want)) return "looking";
    }
    ranked = [...await rankStays(finalists, b, deps.model, approvedSpots(kit as Pick<Kit, "db">)), ...looked.filter((c) => c.state !== "finalist")];
  } else {
    // Each direction ranked on its own: five ways out and five ways home.
    ranked = rankTravel(passed.map((c) => ({ ...c, state: "finalist" })), b as any);
  }
  writeOutcome(kit, rows, withDropped(ranked));
}

/**
 * After the look: the per-site numeric bar (and at least 20 reviews) for finalists that now have a number (those kept
 * as a filter fallback, labelled few_reviews or over_budget, are not checked again). If that leaves none, the ones
 * that failed only on reviews stay, labelled few_reviews. Finalists that never got a number stay, ranked on their tier.
 */
async function rankLooked(kit: K, deps: SearchDeps, run: Record<string, any>, b: NonNullable<ReturnType<typeof readBrief>>): Promise<void> {
  const rows = rowsOf(kit, run.id).map((r): CandidateRow => ({ ...r, labels: parse(r.labels, []), scores: parse(r.scores, null) }));
  const finalists = rows.filter((r) => r.state === "finalist");
  const kept: CandidateRow[] = [];
  const failed: { c: CandidateRow; reason: "rating" | "few_reviews" }[] = [];
  for (const c of finalists) {
    const fallback = labelsOf(c).some((l) => l === "few_reviews" || l === "over_budget");
    if (c.rating == null || fallback) kept.push(c);
    else if (c.rating < barTen(c.rating_site)) failed.push({ c, reason: "rating" });
    else if (c.reviews == null || c.reviews < MIN_REVIEWS) failed.push({ c, reason: "few_reviews" });
    else kept.push(c);
  }
  let pool = kept;
  if (!pool.length) pool = failed.filter((f) => f.reason === "few_reviews").map((f) => ({ ...f.c, labels: [...labelsOf(f.c), "few_reviews"] }));
  const inPool = new Set(pool.map((c) => c.id));
  const out = new Map<string, CandidateRow>((await rankStays(pool, b, deps.model, approvedSpots(kit as Pick<Kit, "db">))).map((c) => [c.id!, c]));
  for (const f of failed) if (!inPool.has(f.c.id)) out.set(f.c.id!, { ...f.c, state: "dropped", reason: f.reason, rank: null, why: null });
  writeOutcome(kit, rows, out);
}

/** The seams finishIfDone calls, kept on one object so a test can make ranking throw. */
export const seams = { rankRun, sayRunDone };

/** Tells the person the run is done (the one line, through intent tell-person), once per run. */
export async function sayRunDone(kit: K, deps: SearchDeps, run: Record<string, any>): Promise<void> {
  await tellRunDone(kit, use(deps).intent, run);
}

/**
 * When every site is done or the deadline has passed: leftovers become missed, the run is ranked (or starts looking
 * closer), then done. A `looking` run past its deadline is ranked on what the look brought. Safe to call often.
 */
export async function finishIfDone(kit: K, deps: SearchDeps, run_id: string, now: Date = use(deps).now()): Promise<Record<string, any> | undefined> {
  const run = readRun(kit, run_id);
  if (!run) return run;
  const late = run.deadline_at ? now.getTime() > Date.parse(run.deadline_at) : false;
  if (run.status === "looking") return late ? advance(kit, deps, run_id, "looking", {}, "after_look", now) : run;
  if (run.status !== "gathering") return run;
  const pending = parse<string[]>(run.pending_sites, []);
  if (pending.length && !late) return run;
  const missed = [...parse<string[]>(run.missed_sites, []), ...pending];
  return advance(kit, deps, run_id, "gathering", { pending_sites: "[]", missed_sites: JSON.stringify(missed) }, "first", now);
}

/** Claims the run (only one caller moves it out of `from`), ranks it, then marks it done and says so; a failure leaves it failed and silent. */
async function advance(kit: K, deps: SearchDeps, run_id: string, from: "gathering" | "looking", patch: Record<string, unknown>, phase: "first" | "after_look", now: Date) {
  const claimed = kit.db.update(search_runs)
    .set({ status: "ranking", ...patch, updated_at: now.toISOString(), updated_by: "app" } as any)
    .where(and(eq(search_runs.id, run_id), eq(search_runs.status, from))).returning().get();
  if (!claimed) return readRun(kit, run_id);
  kit.emitChange("search_runs", run_id, "update", "app");
  let r: "looking" | void;
  try {
    r = await seams.rankRun(kit, deps, readRun(kit, run_id)!, phase);
  } catch (e) {
    // A failed run says nothing to the person (no line is sent) and keeps no line: said stays null.
    console.error("[search] ranking run", run_id, "failed:", e);
    patchRun(kit, run_id, { status: "failed", said: null }, "app");
    return readRun(kit, run_id);
  }
  if (r === "looking") return readRun(kit, run_id);
  patchRun(kit, run_id, { status: "done" }, "app");
  const done = readRun(kit, run_id)!;
  await seams.sayRunDone(kit, deps, done);
  return done;
}

/**
 * The 5-minute sweep: finishes every run still gathering or looking closer whose sites are done or whose deadline passed,
 * and fails a run left `ranking` for over 15 minutes (cut off mid-rank), so the page offers Search again.
 */
export async function finishDueRuns(kit: K, deps: SearchDeps): Promise<void> {
  const now = use(deps).now();
  const cutoff = new Date(now.getTime() - RANKING_STUCK_MIN * 60_000).toISOString();
  const stuck = kit.db.update(search_runs).set({ status: "failed", said: null, updated_at: now.toISOString(), updated_by: "app" } as any)
    .where(and(eq(search_runs.status, "ranking"), lt(search_runs.updated_at, cutoff))).returning({ id: search_runs.id }).all() as { id: string }[];
  for (const r of stuck) {
    console.error("[search] ranking run", r.id, "stuck for over", RANKING_STUCK_MIN, "minutes: failed");
    kit.emitChange("search_runs", r.id, "update", "app");
  }
  const open = kit.db.select({ id: search_runs.id }).from(search_runs).where(inArray(search_runs.status, ["gathering", "looking"])).all() as { id: string }[];
  for (const r of open) await finishIfDone(kit, deps, r.id, now);
}

const numOr = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/**
 * The look-closer job's details for a run's finalists. A seller-page number (out of 10 by normaliseRating) replaces a
 * tier-only rating, or one from fewer reviews, with rating_site the site read; photos (https links, at most 12) and reviews are
 * unioned; cancellation set. Items for unknown or non-finalist ids, or without a site, are skipped.
 * `done` (or the deadline) ranks the run.
 */
export async function addDetails(kit: K, deps: SearchDeps, input: { run_id: string; items: unknown[]; done: boolean }, by: string):
  Promise<{ ok: true; updated: number; skipped: number } | { ok: false; say: string; status: number }> {
  const run = readRun(kit, input.run_id);
  if (!run) return { ok: false, say: "There is no such search.", status: 404 };
  if (run.status !== "looking") return { ok: false, say: "That search is not looking closer now.", status: 409 };
  const rows = rowsOf(kit, input.run_id);
  let updated = 0, skipped = 0;
  for (const raw of Array.isArray(input.items) ? input.items : []) {
    const x = raw as Record<string, any>;
    const c = x && typeof x === "object" ? rows.find((r) => r.id === x.id && r.state === "finalist") : undefined;
    if (!c || typeof x.site !== "string" || !x.site.trim()) { skipped++; continue; }
    const set: Record<string, unknown> = {};
    const ten = normaliseRating(x.rating, x.rating_scale, x.site);
    if (ten !== undefined && ten > 0) {
      const n = numOr(x.reviews);
      const reviews = n !== undefined && n >= 0 ? Math.round(n) : null;
      // As in the dedupe fold: a page read replaces the number only when there is none yet or it has strictly more reviews.
      if (c.rating == null || (reviews ?? 0) > (c.reviews ?? 0)) {
        Object.assign(set, { rating: ten, rating_site: sellerSite(x.site), reviews });
        Object.assign(c, set);
      }
    }
    const photos = unionPhotos(c.photos, x.photos);
    const reviews = [...c.recent_reviews];
    for (const v of cleanReviews(x.recent_reviews)) if (!reviews.some((r) => r.text === v.text)) reviews.push(v);
    // Later items for the same option in this batch build on this one.
    c.photos = photos; c.recent_reviews = reviews;
    if (typeof x.cancellation === "string" && x.cancellation.trim()) set.cancellation = x.cancellation.trim();
    kit.db.update(candidates).set({ ...set, photos: JSON.stringify(photos), recent_reviews: JSON.stringify(reviews), updated_at: new Date().toISOString(), updated_by: by } as any)
      .where(eq(candidates.id, c.id!)).run();
    kit.emitChange("candidates", c.id!, "update", by);
    updated++;
  }
  const now = use(deps).now();
  if (input.done) await advance(kit, deps, input.run_id, "looking", {}, "after_look", now);
  else await finishIfDone(kit, deps, input.run_id, now);
  return { ok: true, updated, skipped };
}

/** A run with its JSON columns parsed, and its candidates, for GET /api/search/:run. */
export function runView(kit: K, run_id: string) {
  const run = readRun(kit, run_id);
  if (!run) return null;
  return {
    run: { ...run, pending_sites: parse(run.pending_sites, []), missed_sites: parse(run.missed_sites, []) },
    candidates: rowsOf(kit, run_id).map((r) => ({ ...r, labels: parse(r.labels, []), scores: parse(r.scores, null) })),
  };
}
