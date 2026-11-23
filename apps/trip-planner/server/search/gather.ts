// Gather: one search run asks the search API for what it covers and wakes one agent job per booking site it does not,
// then folds what comes back into candidates. The run finishes when every site said done or the deadline passed.
import { and, eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { readBrief, missingForStay, missingForTravel } from "./brief";
import { mergeCandidates } from "./dedupe";
import { toIata } from "./iata";
import { search_runs, candidates } from "./schema";
import type { SearchDeps } from "./routes";
import type { ApiResult, CandidateInput, CandidateRow, SearchApi } from "./types";

type K = Pick<Kit, "db" | "emitChange">;
export type SearchKind = "stay" | "travel";

export const RUN_DEADLINE_MIN = 30;
export const SEARCH_SITE_INTENT = "search-site";

const NO_API = { ok: false as const, code: "unavailable" as const, message: "search is not available on this Flock" };
const noApi: SearchApi = { hotels: async () => NO_API, hotel: async () => NO_API, flights: async () => NO_API, web: async () => NO_API };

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
const isGoogle = (s: string) => /^google(\s*(hotels|travel|flights))?$/.test(site(s));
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
    ...r, offers: parse(r.offers, []), photos: parse(r.photos, []), recent_reviews: parse(r.recent_reviews, []), trip: parse(r.trip, null),
  }));
}

/** Folds candidates into the run's own rows; returns how many were new and how many merged into one already there. */
function store(kit: K, run_id: string, items: CandidateInput[], by: string): { added: number; merged: number } {
  if (!items.length) return { added: 0, merged: 0 };
  const { insert, update } = mergeCandidates(rowsOf(kit, run_id), items);
  const cols = (r: CandidateRow) => {
    const out: Record<string, unknown> = {
      kind: r.kind, key: r.key, name: r.name, lat: r.lat, lng: r.lng, rating: r.rating, rating_site: r.rating_site, reviews: r.reviews, property_token: r.property_token,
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
  return results.flatMap((r) => (r.ok ? r.items : []));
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
  // A new run each time; earlier runs and the rejections (kept by kind + key, not by run) stay as they are.
  const run = kit.db.insert(search_runs).values({ kind, status: "gathering", pending_sites: JSON.stringify(sites), missed_sites: "[]", deadline_at: deadline, updated_by: by } as any).returning().get() as { id: string };
  kit.emitChange("search_runs", run.id, "insert", by);

  store(kit, run.id, await fromApi(d.api, kind, b), "app");

  const missed: string[] = [];
  const { id: _id, ...brief } = b;
  for (const s of sites) {
    let woke = true;
    try {
      const r = await d.intent(SEARCH_SITE_INTENT, { run_id: run.id, site: s, kind, brief, api: `/api/search/${run.id}/candidates` }) as any;
      if (r && typeof r === "object" && r.ok === false) woke = false;
    } catch { woke = false; }
    // A job that could not be started will never answer: count the site as missed now rather than wait out the deadline.
    if (!woke) missed.push(s);
  }
  if (missed.length) patchRun(kit, run.id, { pending_sites: JSON.stringify(sites.filter((s) => !missed.includes(s))), missed_sites: JSON.stringify(missed) }, "app");
  await finishIfDone(kit, deps, run.id, d.now());
  return { ok: true, run_id: run.id, sites };
}

const validItem = (x: any): boolean =>
  !!x && typeof x === "object" && typeof x.name === "string" && x.name.trim() !== "" &&
  !!x.offer && typeof x.offer.url === "string" && x.offer.url.trim() !== "" &&
  typeof x.offer.price_total === "number" && Number.isFinite(x.offer.price_total) && x.offer.price_total > 0;

/** A site job's batch: items without a link or a whole-stay price are dropped one by one; `done` takes the site off the wait list. */
export async function addCandidates(kit: K, deps: SearchDeps,
  input: { run_id: string; site: string; items: CandidateInput[]; done: boolean; note?: string }, by: string):
  Promise<{ ok: true; added: number; merged: number; dropped: number } | { ok: false; say: string; status: number }> {
  const run = readRun(kit, input.run_id);
  if (!run) return { ok: false, say: "There is no such search.", status: 404 };
  if (run.status !== "gathering") return { ok: false, say: "That search has already finished.", status: 409 };
  const items = Array.isArray(input.items) ? input.items : [];
  const travelKind = /irctc|rail|train/i.test(input.site) ? "train" : "flight";
  const good = items.filter(validItem).map((x: any): CandidateInput => ({
    ...x,
    kind: x.kind === "stay" || x.kind === "flight" || x.kind === "train" ? x.kind : run.kind === "stay" ? "stay" : travelKind,
    offer: { ...x.offer, site: x.offer.site || input.site },
  }));
  const { added, merged } = store(kit, input.run_id, good, by);

  if (input.done) {
    const pending = parse<string[]>(run.pending_sites, []);
    patchRun(kit, input.run_id, { pending_sites: JSON.stringify(pending.filter((s) => site(s) !== site(input.site))) }, by);
  }
  await finishIfDone(kit, deps, input.run_id, use(deps).now());
  return { ok: true, added, merged, dropped: items.length - good.length };
}

/**
 * Tasks 4–6 seam: drop, check and rank the run's candidates. Identity for now (no candidate changes);
 * the later tasks fill it in.
 */
export async function rankRun(_kit: K, _deps: SearchDeps, _run: Record<string, any>): Promise<void> {}

/** Task 8 seam: tell the person the run is done (the WhatsApp line). A no-op until then. */
export async function sayRunDone(_kit: K, _deps: SearchDeps, _run: Record<string, any>): Promise<void> {}

/** When every site is done or the deadline has passed: leftovers become missed, the run is ranked, then done. Safe to call often. */
export async function finishIfDone(kit: K, deps: SearchDeps, run_id: string, now: Date = use(deps).now()): Promise<Record<string, any> | undefined> {
  const run = readRun(kit, run_id);
  if (!run || run.status !== "gathering") return run;
  const pending = parse<string[]>(run.pending_sites, []);
  const late = run.deadline_at ? now.getTime() > Date.parse(run.deadline_at) : false;
  if (pending.length && !late) return run;

  const missed = [...parse<string[]>(run.missed_sites, []), ...pending];
  // Claim the run (only one caller moves it out of gathering), then rank it.
  const claimed = kit.db.update(search_runs)
    .set({ status: "ranking", pending_sites: "[]", missed_sites: JSON.stringify(missed), updated_at: now.toISOString(), updated_by: "app" } as any)
    .where(and(eq(search_runs.id, run_id), eq(search_runs.status, "gathering"))).returning().get();
  if (!claimed) return readRun(kit, run_id);
  kit.emitChange("search_runs", run_id, "update", "app");
  try {
    await rankRun(kit, deps, readRun(kit, run_id)!);
  } catch {
    patchRun(kit, run_id, { status: "failed" }, "app");
    return readRun(kit, run_id);
  }
  patchRun(kit, run_id, { status: "done" }, "app");
  const done = readRun(kit, run_id)!;
  await sayRunDone(kit, deps, done);
  return done;
}

/** The 5-minute sweep: finishes every run still gathering whose sites are done or whose deadline passed. */
export async function finishDueRuns(kit: K, deps: SearchDeps): Promise<void> {
  const open = kit.db.select({ id: search_runs.id }).from(search_runs).where(eq(search_runs.status, "gathering")).all() as { id: string }[];
  for (const r of open) await finishIfDone(kit, deps, r.id, use(deps).now());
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
