// The search eval. `bun evals/run.ts [--live] [brief...]`, or `bun evals/run.ts --record <brief>`.
// Imports only pure modules (no kit, drizzle, zod or SDK), so it runs from the app folder without node_modules.
// Offline: applyFilters -> finalist selection (the same order as deep.ts: rating or tier proxy, then cheapest; top 15) ->
// rankStays with the code fallback. No agent look closer (seller pages) happens here, and no API call.
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFilters } from "../server/search/filters";
import { mergeCandidates, dedupeKey } from "../server/search/dedupe";
import { rankStays, nightsOf, ratingForOrder } from "../server/search/rank";
import { adaptSearch } from "../server/search/sdk-adapter";
import type { CandidateInput, CandidateRow } from "../server/search/types";
import { summarize, type Label, type BriefOutcome } from "./score";

const HERE = dirname(fileURLToPath(import.meta.url));
const FINALISTS = 15; // deep.ts
type Brief = {
  id: string; notes?: string; place?: string; start_date?: string; end_date?: string; adults?: number; children_ages?: number[];
  stay_budget_per_night?: number; flight_budget_per_person?: number; must_haves?: string[]; [k: string]: any;
};
type CandFile = { recorded_at: string; sources: string[]; notes?: string; items: CandidateInput[] };

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8"));
const briefs = (): Brief[] => readdirSync(join(HERE, "briefs")).filter((f) => f.endsWith(".json")).sort().map((f) => readJson<Brief>(join(HERE, "briefs", f)));
const candPath = (id: string) => join(HERE, "candidates", `${id}.json`);

const need = (...names: string[]) => {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) { console.error(`Missing environment: ${missing.join(", ")}. Set them to an installed trip app's API (FLOCK_API_URL), its app token (FLOCK_APP_TOKEN) and its app id (FLOCK_APP_ID).`); process.exit(1); }
};

/** POST to the platform as the SDK does: `<FLOCK_API_URL>/api/apps/<app id>/<path>` with the app token as a Bearer. The token is never printed. */
async function post(path: string, body: unknown): Promise<any> {
  const url = `${process.env.FLOCK_API_URL!.replace(/\/$/, "")}/api/apps/${process.env.FLOCK_APP_ID}/${path}`;
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${process.env.FLOCK_APP_TOKEN}` }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`platform ${res.status} on ${path}`);
  return res.json();
}

/** platform.model.json over HTTP, same request the SDK sends. */
const liveModel = {
  async json(req: any) {
    try {
      const r = await post("model", req);
      return r && r.ok === true ? r : { ok: false as const, code: "unavailable", message: "not a model result" };
    } catch (e) { return { ok: false as const, code: "unavailable", message: e instanceof Error ? e.message : String(e) }; }
  },
};

async function shownNames(b: Brief, file: CandFile, live: boolean): Promise<string[]> {
  const rows = mergeCandidates([], file.items).insert.map((r, i): CandidateRow => ({ ...r, id: `c${i}`, state: "candidate" }));
  const nights = nightsOf(b);
  const { passed } = applyFilters(rows, b, new Set(), nights);
  const cheapest = (c: CandidateRow) => (c.offers.length ? Math.min(...c.offers.map((o) => o.price_total)) : Infinity);
  const finalists = passed.filter((c) => c.kind === "stay")
    .sort((a, c) => (ratingForOrder(c) ?? -Infinity) - (ratingForOrder(a) ?? -Infinity) || cheapest(a) - cheapest(c))
    .slice(0, FINALISTS).map((c) => ({ ...c, state: "finalist", minutes_to_activities: null }));
  const ranked = await rankStays(finalists, b, live ? liveModel : undefined);
  return ranked.filter((c) => c.state === "shown").sort((a, c) => (a.rank as number) - (c.rank as number)).map((c) => c.name ?? c.key);
}

/** --record: platform search hotels for the brief, mapped through the app's sdk-adapter, written as the brief's candidates file. */
async function record(id: string) {
  const found = briefs().find((x) => x.id === id);
  if (!found) { console.error(`No brief called ${id}.`); process.exit(1); return; }
  const b: Brief = found;
  need("FLOCK_API_URL", "FLOCK_APP_TOKEN", "FLOCK_APP_ID");
  const search = { hotels: (req: any) => post("search/hotels", req), flights: (req: any) => post("search/flights", req), places: (req: any) => post("search/places", req), web: (req: any) => post("search/web", req) };
  const r = await adaptSearch(search).hotels({ place: b.place ?? "", check_in: b.start_date ?? "", check_out: b.end_date ?? "", adults: b.adults ?? 1, children_ages: b.children_ages ?? [], currency: "INR" });
  if (!r.ok) { console.error(`Search failed (${r.code}): ${r.message}`); process.exit(1); return; }
  const out: CandFile = { recorded_at: new Date().toISOString().slice(0, 10), sources: [...new Set(r.items.map((i) => i.offer.site))].sort(), items: r.items };
  writeFileSync(candPath(id), JSON.stringify(out, null, 2) + "\n");
  console.log(`${id}: recorded ${r.items.length} items to evals/candidates/${id}.json`);
}

async function main() {
  const args = process.argv.slice(2);
  const ri = args.indexOf("--record");
  if (ri >= 0) {
    if (!args[ri + 1]) { console.error("Usage: bun evals/run.ts --record <brief>"); process.exit(1); }
    return record(args[ri + 1]);
  }
  const live = args.includes("--live");
  if (live) need("FLOCK_API_URL", "FLOCK_APP_TOKEN", "FLOCK_APP_ID");
  const wanted = args.filter((a) => !a.startsWith("--"));
  const all = briefs();
  const unknown = wanted.filter((w) => !all.some((b) => b.id === w));
  if (unknown.length) { console.error(`No brief called ${unknown.join(", ")}.`); process.exit(1); }
  const labels = readJson<Record<string, Label>>(join(HERE, "labels.json"));
  const outcomes: BriefOutcome[] = [];
  for (const b of all.filter((x) => !wanted.length || wanted.includes(x.id))) {
    const has = existsSync(candPath(b.id));
    outcomes.push({ id: b.id, label: labels[b.id], shown: has ? await shownNames(b, readJson<CandFile>(candPath(b.id)), live) : null });
  }
  // A brief with no candidates is reported as such even when labelled; summarize() handles unlabelled ones.
  const { lines } = summarize(outcomes);
  console.log(lines.join("\n"));
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
