// Gather: one search run hands the agent the search tool calls for what Flock's search covers (hotels, flights) and wakes
// one agent job per booking site it does not, then folds what comes back through add_candidates into candidates: the
// site jobs' batches and the agent's options from search alike. The run finishes when every site (and the search, when
// it asked for one) said done, or the deadline passed.
import { z } from "zod";
import { route_rows } from "../db/schema";
import { and, eq, inArray, lt } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { readBrief, briefForRow, missingForStay, missingForTravel } from "./brief";
import { mergeCandidates } from "./dedupe";
import { toIata } from "./iata";
import { applyFilters, barTen, MIN_REVIEWS } from "./filters";
import { deepLook, needsLook, approvedSpots } from "./deep";
import { sellerSite, siteOfUrl, hotelsQuery, flightsQuery, type ToolKind, type HotelsQuery, type FlightsQuery } from "./sdk-adapter";
import { normaliseRating, cleanPhotos, cleanReviews, unionPhotos } from "./intake";
import { rankStays, rankTravel, nightsOf } from "./rank";
import { search_runs, candidates, rejections } from "./schema";
import { tellRunDone } from "./shortlist";
import { knownSite } from "./sites";
import type { SearchDeps } from "./routes";
import { RATING_TIERS, type CandidateInput, type CandidateRow } from "./types";
import { parseAvailability } from "./availability";

type K = Pick<Kit, "db" | "emitChange">;
export type SearchKind = "stay" | "travel";

export const RUN_DEADLINE_MIN = 30;
export const SEARCH_SITE_INTENT = "search-site";
export const LOOK_CLOSER_INTENT = "look-closer";
/** Wakes the agent to run the search tool asks of a run started from the page (an agent that starts one gets them in the answer). */
export const RUN_SEARCH_INTENT = "run-search";
/**
 * The search's place on a run's wait list (`pending_sites`), beside the booking sites: the agent's options from Flock's
 * search tool come in through add_candidates with this site, the last batch with done. It is never counted as missed.
 */
export const SEARCH_SITE = "search";
const isSearchSite = (s: string) => s.trim().toLowerCase() === SEARCH_SITE;
export const LOOK_DEADLINE_MIN = 20;
/** A run still `ranking` this long after it was claimed was cut off (a crash or restart mid-rank): its deadline job fails it. */
export const RANKING_STUCK_MIN = 15;
const LOOK_URLS = 3;
/** The run's one-off job (platform.jobs), `run-deadline:<run id>`: Flock wakes the app when the run's deadline passes (or a
 *  claimed rank should have ended) and the handler finishes it if nothing else did. A second past, so the deadline has passed. */
export const RUN_DEADLINE_JOB = "run-deadline";
export const deadlineKey = (run_id: string) => `${RUN_DEADLINE_JOB}:${run_id}`;
const PAST_MS = 1000;

/** Arms (or moves) the run's deadline job to just after `at`. A refusal is logged: the run still finishes on its last batch. */
async function armDeadline(deps: SearchDeps, run_id: string, at: string): Promise<void> {
  if (!deps.jobs) return;
  const due = new Date(Date.parse(at) + PAST_MS).toISOString();
  const r = await deps.jobs.schedule(deadlineKey(run_id), { handler: RUN_DEADLINE_JOB, at: due }).catch((e: Error) => ({ ok: false as const, reason: e.message }));
  if (!r.ok) console.warn("[search] could not arm the deadline of run", run_id, ":", r.reason);
}

/** The run has ended (done or failed): its deadline job goes. */
async function dropDeadline(deps: SearchDeps, run_id: string): Promise<void> {
  if (!deps.jobs) return;
  await deps.jobs.cancel(deadlineKey(run_id)).catch((e: Error) => console.warn("[search] could not cancel the deadline of run", run_id, ":", e.message));
}

/** The deps with their fallbacks: nobody to wake, the wall clock. */
const use = (deps: SearchDeps) => ({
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

/** The booking sites a run wakes an agent job for: what the search tool does not cover. */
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
function store(kit: K, existing: CandidateRow[], extra: Record<string, unknown>, items: CandidateInput[], by: string): { added: number; merged: number } {
  if (!items.length) return { added: 0, merged: 0 };
  const { insert, update } = mergeCandidates(existing, items);
  const cols = (r: CandidateRow) => {
    const out: Record<string, unknown> = {
      kind: r.kind, key: r.key, name: r.name, lat: r.lat, lng: r.lng, rating: r.rating, rating_site: r.rating_site, rating_tier: r.rating_tier ?? null, reviews: r.reviews, property_token: r.property_token,
    };
    for (const c of JSON_COLS) out[c] = r[c] == null ? null : JSON.stringify(r[c]);
    return out;
  };
  const now = new Date().toISOString();
  for (const r of insert) {
    const row = kit.db.insert(candidates).values({ ...cols(r), ...extra, updated_by: by } as any).returning().get() as { id: string };
    kit.emitChange("candidates", row.id, "insert", by);
  }
  for (const r of update) {
    // Found again for the row's dates as they are now: no longer one "found for the old dates" (the route was changed and
    // the same flight came back; left stale, the leg said nothing fits).
    kit.db.update(candidates).set({ ...cols(r), ...(extra.stale === false && { stale: false }), updated_at: now, updated_by: by } as any).where(eq(candidates.id, r.id!)).run();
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

/** What a site job is told about a site this app knows: its name, where to open it, and its note (sign-in, points, read-only). */
export function siteFacts(s: string): { site_name?: string; site_url?: string; site_note?: string } {
  const k = knownSite(s);
  if (!k) return {};
  return { site_name: k.name, site_url: k.url, ...(k.note ? { site_note: k.note } : {}) };
}

/** One search tool call for the agent: Flock's `search` tool input. */
export type ToolSearch = { tool: "search"; kind: ToolKind; query: HotelsQuery | FlightsQuery };

/** What the search tool covers: hotels for a stay; for travel, flights out on the first day and back on the last (trains only through site jobs). */
export function searchesFor(kind: SearchKind, b: Record<string, any>): ToolSearch[] {
  const children: number[] = b.children_ages ?? [];
  if (kind === "stay") {
    return [{ tool: "search", kind: "hotels", query: hotelsQuery({ place: b.place, check_in: b.start_date, check_out: b.end_date, adults: b.adults, children_ages: children, currency: "INR" }) }];
  }
  if (!(b.travel_modes ?? []).includes("flight")) return [];
  const home = toIata(b.from_place), there = toIata(b.place);
  return [
    { tool: "search", kind: "flights", query: flightsQuery({ from: home, to: there, date: b.start_date, adults: b.adults, children: children.length, currency: "INR" }) },
    // A leg's run is one way: only the trip-wide run also searches the way home.
    ...(b.one_way ? [] : [{ tool: "search" as const, kind: "flights" as const, query: flightsQuery({ from: there, to: home, date: b.end_date, adults: b.adults, children: children.length, currency: "INR" }) }]),
  ];
}

/** What the agent does with a run's search list (the `search` operation's `next`, and the run-search job's). */
export const SEARCH_NEXT = "Run each entry of search with Flock's search tool (its kind and query as given). Then send the options with add_candidates {run_id, site: \"search\", items, done: true}: one item per option and seller, offer.site the seller as the option's offers say (booking.com, airbnb, an airline), offer.price_total the whole stay or ticket for everyone travelling, offer.url the seller's link. An option with no price or link is dropped. If the tool fails, send done true with no items. Then show the person only the app's shortlist when it is done, never the search's own list.";

/** The brief a run works from: its route row's place, dates and preferences over the trip brief, or the trip brief for a trip-wide run. */
function runBrief(kit: K, run: Record<string, any>): NonNullable<ReturnType<typeof readBrief>> | null {
  const trip = readBrief(kit as Pick<Kit, "db">);
  const row = run.row_id ? briefForRow(kit as Pick<Kit, "db">, run.row_id) : null;
  return (row ?? trip) as any;
}

/** Starts a search: refuses an incomplete brief, else opens a run, hands back the search tool calls and wakes one job per uncovered site.
 * With `rowId` the run is for that route row (its place, dates, near and parking); without, it is trip-wide as before. */
export async function startSearch(kit: K, deps: SearchDeps, kind: SearchKind, by = "app", rowId?: string):
  Promise<{ ok: true; run_id: string; sites: string[]; search: ToolSearch[]; next?: string } | { ok: false; say: string }> {
  const d = use(deps);
  let b = readBrief(kit as Pick<Kit, "db">) as Record<string, any> | null;
  let rowFor: { row_id: string; for_dates: string } | null = null;
  if (rowId) {
    const rb = briefForRow(kit as Pick<Kit, "db">, rowId);
    if (!rb) return { ok: false, say: "There is no such row on the route to search for." };
    if ((rb.row_type === "stop") !== (kind === "stay")) return { ok: false, say: kind === "stay" ? "A stay search is for a stop on the route, not a leg." : "A travel search is for a leg on the route, not a stop." };
    rowFor = { row_id: rb.row_id, for_dates: rb.for_dates };
    const { row_id: _r, for_dates: _f, row_type: _t, ...rest } = rb;
    b = rest;
  }
  const missing = missingFor(kind, b);
  if (missing.length || !b) return { ok: false, say: `I still need ${inWords(missing.map((f) => LABELS[f] ?? f.replace(/_/g, " ")))} before I can search.` };

  const deadline = new Date(d.now().getTime() + RUN_DEADLINE_MIN * 60_000).toISOString();
  const sites = sitesFor(kind, b);
  // The search waits on the list like a site, so the run (and its deadline job) never ranks before its options land:
  // without it a run with no site jobs would finish the moment it opened.
  const search = searchesFor(kind, b);
  const waitFor = search.length ? [...sites, SEARCH_SITE] : sites;
  // A new run each time; earlier runs and the rejections (kept by kind + key, not by run) stay as they are.
  const run = kit.db.insert(search_runs).values({ kind, ...(rowFor ?? {}), status: "gathering", pending_sites: JSON.stringify(waitFor), missed_sites: "[]", deadline_at: deadline, updated_by: by } as any).returning().get() as { id: string };
  kit.emitChange("search_runs", run.id, "insert", by);
  await armDeadline(deps, run.id, deadline);

  const { id: _id, ...brief } = b;
  const woke = await Promise.all(sites.map(async (s) => {
    try {
      const r = await d.intent(SEARCH_SITE_INTENT, { run_id: run.id, site: s, ...siteFacts(s), kind, brief, api: `/api/search/${run.id}/candidates` }) as any;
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
  // Started from the page, not by the agent: nobody holds the search list, so one job is woken to run it. When that
  // job cannot be started the search is taken off the wait list now rather than waited out.
  if (search.length && !by.startsWith("agent:")) {
    let ok = false;
    try {
      const r = await d.intent(RUN_SEARCH_INTENT, { run_id: run.id, search, next: SEARCH_NEXT, api: `/api/search/${run.id}/candidates` }) as any;
      ok = !(r && typeof r === "object" && r.ok === false);
    } catch { ok = false; }
    if (!ok) {
      const now = readRun(kit, run.id)!;
      patchRun(kit, run.id, { pending_sites: JSON.stringify(parse<string[]>(now.pending_sites, []).filter((s) => !isSearchSite(s))) }, "app");
    }
  }
  await finishIfDone(kit, deps, run.id, d.now());
  return { ok: true, run_id: run.id, sites, search, ...(search.length ? { next: SEARCH_NEXT } : {}) };
}

/** An optional field that is dropped (undefined) when it is not what it should be, rather than losing the item. */
const opt = <T extends z.ZodType>(t: T) => t.optional().catch(undefined);
const finite = z.number(); // zod 4 numbers are finite

/**
 * One site-job item. Required (else the item is dropped): a name, the offer's link and a whole-stay price above 0, and a
 * known kind when one is given. Every other field is dropped on its own when bad: photos and reviews become none, bad
 * coordinates, tiers or tokens are left off. The rating stays raw here: the dedupe fold normalises it (normaliseRating).
 */
export const SiteItem = z.object({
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
    /** The price's ISO currency ("INR", "EUR"); a bad code is left off (the page then reads it as the trip's currency). */
    currency: z.unknown().optional().transform((v) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : undefined)),
  }),
  photos: z.unknown().optional().transform(cleanPhotos),
  recent_reviews: z.unknown().optional().transform(cleanReviews),
  trip: opt(z.looseObject({
    number: z.string().min(1), carrier: z.string(), from: z.string(), to: z.string(), depart_at: z.string().min(1), arrive_at: z.string(),
    stops: finite.min(0), duration_min: finite.min(0),
  })),
  /** A train's ticket availability per class on the travel date (owner 2026-11-30): kept on its trip. Left out: not checked. */
  availability: z.unknown().optional().transform((v) => (v === undefined ? undefined : parseAvailability(v) ?? undefined)),
});

/**
 * A batch of options for a gathering run, from a site job or from the agent's search. Items without a link or a
 * whole-stay price, or of a kind that does not fit the run (stay run: stay; travel run: flight or train), are dropped one
 * by one, never the batch.
 * - A site the run waits for: its offers are filed under that site; `done` takes it off the wait list, and a site done
 *   having given this run nothing (blocked, no sign-in) counts as missed.
 * - site "search": the agent's options from Flock's search tool. Each offer is filed under its own seller (offer.site,
 *   else its link's site) and marked as the search's price (`api`), never a site job's answer; `done` ends the search's wait.
 * - Any other site (a seller the brief did not name, or a site already done): its options are taken as extra prices from
 *   that seller; `done` changes nothing.
 */
export async function addCandidates(kit: K, deps: SearchDeps,
  input: { run_id: string; site: string; items: CandidateInput[]; done: boolean; note?: string }, by: string):
  Promise<{ ok: true; added: number; merged: number; dropped: number } | { ok: false; say: string; status: number }> {
  const run = readRun(kit, input.run_id);
  if (!run) return { ok: false, say: "There is no such search.", status: 404 };
  if (run.status !== "gathering") return { ok: false, say: "That search has already finished.", status: 409 };
  const fromSearch = isSearchSite(input.site);
  const seller = fromSearch ? SEARCH_SITE : sellerSite(input.site);
  const waiting = parse<string[]>(run.pending_sites, []).some((s) => (fromSearch ? isSearchSite(s) : !isSearchSite(s) && sellerSite(s) === seller));
  const items = Array.isArray(input.items) ? input.items : [];
  const travelKind = /irctc|rail|train/i.test(input.site) ? "train" : "flight";
  const fits = (k: unknown) => run.kind === "stay" ? k === "stay" : k === "flight" || k === "train";
  // Filed under the seller's name ("Booking.com" → "booking"), so it folds into the search tool's price from the same seller.
  const good = items.flatMap((raw): CandidateInput[] => {
    const p = SiteItem.safeParse(raw);
    if (!p.success) return [];
    const x = p.data;
    const kind = x.kind ?? (run.kind === "stay" ? "stay" : travelKind);
    if (!fits(kind)) return [];
    const offer = fromSearch ? { ...x.offer, site: offerSeller(raw, x.offer.url), api: true } : { ...x.offer, site: seller };
    const item = { ...x, kind, offer } as CandidateInput;
    for (const k of Object.keys(item) as (keyof CandidateInput)[]) if (item[k] === undefined) delete item[k];
    return [item];
  });
  const { added, merged } = store(kit, rowsOf(kit, input.run_id), { run_id: input.run_id, ...(run.row_id ? { row_id: run.row_id, for_dates: run.for_dates ?? "" } : {}) }, good, by);

  if (input.done && waiting && fromSearch) {
    const now = readRun(kit, input.run_id)!;
    patchRun(kit, input.run_id, { pending_sites: JSON.stringify(parse<string[]>(now.pending_sites, []).filter((s) => !isSearchSite(s))) }, by);
  } else if (input.done && waiting) {
    const now = readRun(kit, input.run_id)!;
    // The search tool's own price from the same seller is not the site job's answer.
    const gave = rowsOf(kit, input.run_id).some((r) => r.offers.some((o) => !o.api && sellerSite(o.site) === seller));
    patchRun(kit, input.run_id, {
      pending_sites: JSON.stringify(parse<string[]>(now.pending_sites, []).filter((s) => isSearchSite(s) || sellerSite(s) !== seller)),
      ...(gave ? {} : { missed_sites: JSON.stringify([...parse<string[]>(now.missed_sites, []), input.site]) }),
    }, by);
  }
  await finishIfDone(kit, deps, input.run_id, use(deps).now());
  return { ok: true, added, merged, dropped: items.length - good.length };
}

/** The seller of one option from search: the offer's own site ("Booking.com" → "booking"), else its link's site. */
function offerSeller(raw: unknown, url: string): string {
  const named = (raw as any)?.offer?.site;
  if (typeof named === "string" && named.trim() && !isSearchSite(named)) return sellerSite(named);
  return siteOfUrl(url);
}

/**
 * A stay the family hearted for other dates, found again for the row's dates now: the same stay (kind and dedupe key, its
 * name without filler words) keeps its heart and what was read of its listing, at the price just found. One not found again
 * has no option for these dates, so it is not on the list (owner 2026-11-30: no availability, no heart).
 */
function carryHearts(kit: K, rowId: string, forDates: string, by: string): void {
  // Hearted on this row for other dates, or on a row the route no longer has (a stop moved in the route is a new row; live Bali
  // run, Ubud and Seminyak swapped). Never one hearted at another stop of the trip.
  const live = new Set((kit.db.select({ id: route_rows.id }).from(route_rows).all() as { id: string }[]).map((r) => r.id));
  const hearted = kit.db.select().from(candidates).where(and(eq(candidates.kind, "stay"), eq(candidates.state, "shortlisted"))).all() as any[];
  const old = hearted.filter((h) => h.key && h.row_id && (h.row_id === rowId ? h.for_dates !== forDates : !live.has(h.row_id)));
  if (!old.length) return;
  const now = kit.db.select().from(candidates).where(and(eq(candidates.row_id, rowId), eq(candidates.for_dates, forDates))).all() as any[];
  const empty = (v: unknown) => v == null || v === "" || v === "[]";
  for (const h of old) {
    // The stay as found for these dates, hearted again by hand or not: what was read of its listing comes along either way.
    const c = now.find((x) => x.kind === h.kind && x.key === h.key && x.state !== "rejected");
    if (!c) continue;
    const patch: Record<string, unknown> = {};
    if (c.state !== "shortlisted") patch.state = "shortlisted";
    for (const col of ["room", "highlights", "location", "lat", "lng", "loc_approx", "rating", "rating_site", "reviews"]) if (empty(c[col]) && !empty(h[col])) patch[col] = h[col];
    // The search's own few photos are joined with the listing's (the listing's first); reviews likewise.
    const photos = unionPhotos(cleanPhotos(parse(h.photos, [])), cleanPhotos(parse(c.photos, [])));
    if (photos.length > cleanPhotos(parse(c.photos, [])).length) patch.photos = JSON.stringify(photos);
    const had = cleanReviews(parse(c.recent_reviews, [])), read = cleanReviews(parse(h.recent_reviews, []));
    const reviews = [...read, ...had.filter((r) => !read.some((x) => x.text === r.text))];
    if (reviews.length > had.length) patch.recent_reviews = JSON.stringify(reviews);
    if (!Object.keys(patch).length) continue;
    Object.assign(patch, { updated_at: new Date().toISOString(), updated_by: by });
    kit.db.update(candidates).set(patch as any).where(eq(candidates.id, c.id)).run();
    kit.emitChange("candidates", c.id, "update", by);
  }
}

/**
 * Options the agent adds for one route row (route add_candidates): folded into the row's options for those dates by the
 * same dedupe a run uses, then, when they are for the row's current dates, filtered and ranked like a run's, scoped to the
 * row (the row's own place, dates and preferences over the trip brief). No look-closer job: options keep what they came with.
 */
export async function addRowOptions(kit: K, deps: Pick<SearchDeps, "model">, input: { row_id: string; for_dates: string; stale: boolean; items: CandidateInput[] }, by: string): Promise<void> {
  const existing = (kit.db.select().from(candidates).where(and(eq(candidates.row_id, input.row_id), eq(candidates.for_dates, input.for_dates))).all() as any[])
    .map((r) => ({ ...r, offers: parse(r.offers, []), photos: cleanPhotos(parse(r.photos, [])), recent_reviews: parse(r.recent_reviews, []), trip: parse(r.trip, null) } as CandidateRow));
  store(kit, existing, { row_id: input.row_id, for_dates: input.for_dates, stale: input.stale }, input.items, by);
  if (input.stale) return;
  carryHearts(kit, input.row_id, input.for_dates, by);
  const b = briefForRow(kit as Pick<Kit, "db">, input.row_id);
  if (!b) return;
  const rows = (kit.db.select().from(candidates).where(and(eq(candidates.row_id, input.row_id), eq(candidates.for_dates, input.for_dates))).all() as any[])
    .map((r): CandidateRow & { was?: string } => ({ ...r, offers: parse(r.offers, []), photos: cleanPhotos(parse(r.photos, [])), recent_reviews: parse(r.recent_reviews, []), trip: parse(r.trip, null), labels: [], state: "new", was: r.state, reason: null, rank: null, why: null, scores: null }));
  // Only the app's own verdicts are redone: an option the family shortlisted, rejected or was shown keeps its state.
  const kept = rows.filter((r) => ["new", "finalist", "dropped"].includes(String((r as any).was)));
  rows.splice(0, rows.length, ...kept);
  const stayRow = b.row_type === "stop";
  const rejected = new Set((kit.db.select({ key: rejections.key }).from(rejections).where(inArray(rejections.kind, stayRow ? ["stay"] : ["flight", "train"])).all() as { key: string }[]).map((r) => r.key));
  const { passed, dropped } = applyFilters(rows, b as any, rejected, nightsOf(b as any));
  const ranked = stayRow
    ? [...await rankStays(passed.filter((c) => c.state === "finalist"), b as any, deps.model, approvedSpots(kit as Pick<Kit, "db">)), ...passed.filter((c) => c.state !== "finalist")]
    : rankTravel(passed.map((c) => ({ ...c, state: "finalist" })), b as any);
  const out = new Map<string, CandidateRow>(ranked.map((c) => [c.id!, c]));
  for (const d of dropped) { const c = rows.find((r) => r.id === d.id); if (c && !out.has(d.id)) out.set(d.id, { ...c, state: "dropped", reason: d.reason }); }
  writeOutcome(kit, rows, out);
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
  if (ok) {
    await armDeadline(deps, run_id, deadline);
    return true;
  }
  // Back to ranking at once: the stuck-rank job counts from now, as the failed run's updated_at does.
  patchRun(kit, run_id, { status: "ranking", deadline_at: before }, "app");
  await armDeadline(deps, run_id, new Date(d.now().getTime() + RANKING_STUCK_MIN * 60_000).toISOString());
  return false;
}

/**
 * Drop, look closer and rank the run's candidates, then write every row's outcome back.
 * First phase: filters (rejections of the run's kinds count) → deep look (stays). When stay finalists lack a number
 * or have fewer than three photos, ONE look-closer job is woken and the run waits (`looking`); else (or when no job could be
 * woken) rankStays / rankTravel (per direction) at once. Phase `after_look` ranks what the look brought (rankLooked).
 * No model (or a failed call, or a finalist with no photos) still ranks, in code, and says the photos were not checked.
 */
export async function rankRun(kit: K, deps: SearchDeps, run: Record<string, any>, phase: "first" | "after_look" = "first"): Promise<"looking" | void> {
  const b = runBrief(kit, run);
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
 * When every site (and the search) is done, or the deadline has passed: leftover sites become missed (a search that never
 * said done is not a site, so it is not), the run is ranked (or starts looking closer), then done. A `looking` run past its deadline is ranked on what the look brought. Safe to call often.
 */
export async function finishIfDone(kit: K, deps: SearchDeps, run_id: string, now: Date = use(deps).now()): Promise<Record<string, any> | undefined> {
  const run = readRun(kit, run_id);
  if (!run) return run;
  const late = run.deadline_at ? now.getTime() > Date.parse(run.deadline_at) : false;
  if (run.status === "looking") return late ? advance(kit, deps, run_id, "looking", {}, "after_look", now) : run;
  if (run.status !== "gathering") return run;
  const pending = parse<string[]>(run.pending_sites, []);
  if (pending.length && !late) return run;
  const missed = [...parse<string[]>(run.missed_sites, []), ...pending.filter((s) => !isSearchSite(s))];
  return advance(kit, deps, run_id, "gathering", { pending_sites: "[]", missed_sites: JSON.stringify(missed) }, "first", now);
}

/** Claims the run (only one caller moves it out of `from`), ranks it, then marks it done and says so; a failure leaves it failed and silent. */
async function advance(kit: K, deps: SearchDeps, run_id: string, from: "gathering" | "looking", patch: Record<string, unknown>, phase: "first" | "after_look", now: Date) {
  const claimed = kit.db.update(search_runs)
    .set({ status: "ranking", ...patch, updated_at: now.toISOString(), updated_by: "app" } as any)
    .where(and(eq(search_runs.id, run_id), eq(search_runs.status, from))).returning().get();
  if (!claimed) return readRun(kit, run_id);
  kit.emitChange("search_runs", run_id, "update", "app");
  // A rank cut off by a restart never ends on its own: the deadline job comes back to fail it.
  await armDeadline(deps, run_id, new Date(now.getTime() + RANKING_STUCK_MIN * 60_000).toISOString());
  let r: "looking" | void;
  try {
    r = await seams.rankRun(kit, deps, readRun(kit, run_id)!, phase);
  } catch (e) {
    // A failed run says nothing to the person (no line is sent) and keeps no line: said stays null.
    console.error("[search] ranking run", run_id, "failed:", e);
    patchRun(kit, run_id, { status: "failed", said: null }, "app");
    await dropDeadline(deps, run_id);
    return readRun(kit, run_id);
  }
  if (r === "looking") return readRun(kit, run_id);
  patchRun(kit, run_id, { status: "done" }, "app");
  await dropDeadline(deps, run_id);
  const done = readRun(kit, run_id)!;
  await seams.sayRunDone(kit, deps, done);
  return done;
}

/**
 * The run-deadline job's handler: finishes every run still gathering or looking closer whose sites are done or whose
 * deadline passed, and fails a run left `ranking` for over 15 minutes (cut off mid-rank), so the page offers Search again.
 * Safe to run twice: a run already moved on is left as it is.
 */
export async function finishDueRuns(kit: K, deps: SearchDeps): Promise<void> {
  const now = use(deps).now();
  const cutoff = new Date(now.getTime() - RANKING_STUCK_MIN * 60_000).toISOString();
  const stuck = kit.db.update(search_runs).set({ status: "failed", said: null, updated_at: now.toISOString(), updated_by: "app" } as any)
    .where(and(eq(search_runs.status, "ranking"), lt(search_runs.updated_at, cutoff))).returning({ id: search_runs.id }).all() as { id: string }[];
  for (const r of stuck) {
    console.error("[search] ranking run", r.id, "stuck for over", RANKING_STUCK_MIN, "minutes: failed");
    kit.emitChange("search_runs", r.id, "update", "app");
    await dropDeadline(deps, r.id);
  }
  const open = kit.db.select({ id: search_runs.id }).from(search_runs).where(inArray(search_runs.status, ["gathering", "looking"])).all() as { id: string }[];
  for (const r of open) await finishIfDone(kit, deps, r.id, now);
}

/** At boot: every run still out gets its deadline job (a run opened before deadline jobs, or whose job was lost). Same key, so
 *  an armed one is only replaced. */
export async function armOpenRuns(kit: K, deps: SearchDeps): Promise<void> {
  const open = kit.db.select().from(search_runs).where(inArray(search_runs.status, ["gathering", "looking", "ranking"])).all() as Record<string, any>[];
  for (const r of open) {
    const stuckAt = new Date(Date.parse(r.updated_at) + RANKING_STUCK_MIN * 60_000).toISOString();
    await armDeadline(deps, r.id, r.status === "ranking" || !r.deadline_at ? stuckAt : r.deadline_at);
  }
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
