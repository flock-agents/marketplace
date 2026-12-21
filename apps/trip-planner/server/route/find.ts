// find { row_id?, ask? } (spec rev 3 §3): the app finds a leg's or a stay's options in its own code. A flight leg or a stay is
// one platform search (flights / hotels) and ONE model call (task "rank") that picks the options fitting this family from what
// the app gathers of them (the brief, the household facts, a short memory search) and the person's words (`ask`). Prices only
// ever come from the search; the model gives each pick's id and why. A train leg has no search: the find-options job, as before.
// Pure over its inputs (the kit and the platform are the caller's): routes.ts runs the rows.
import type { Kit } from "@flock/app-kit";
import { isWebUrl } from "../search/intake";
import { readBrief } from "../search/brief";
import { candidatesFrom, flightsQuery, hotelsQuery, type FlightsQuery, type HotelsQuery } from "../search/sdk-adapter";
import { toIata } from "../search/iata";
import type { CandidateInput } from "../search/types";

/** platform.search(kind, body) as the app is given it (Flock Task 8): `{ ok, data } | { ok: false, code, message }`. */
export type SearchCall = (kind: "flights" | "hotels" | "places", body: Record<string, unknown>) => Promise<unknown>;
/** platform.household.get and platform.memory.search, as far as `find` reads them. Each optional; a failure is skipped. */
export type LikesDeps = {
  household?: () => Promise<unknown>;
  memory?: (query: string, opts: { any: boolean; limit: number }) => Promise<unknown>;
};
type ModelLike = { json?: (req: any) => Promise<any> };

/** What the app knows the family likes: sent to the model call (and to a find-options job). */
export type Likes = { brief: Record<string, unknown>; people?: Record<string, unknown>[]; memory?: string[] };

export const LIKES_QUERY = "trip travel holiday likes";
const MEMORY_LIMIT = 5;
/** How many options the model is shown, and how many it may pick. */
const SHOWN_TO_MODEL = 25;
export const PICKS = 5;
const WHY_MAX = 160;

const unwrap = (r: unknown): { ok: boolean; data?: any; code?: string; message?: string } => {
  if (!r || typeof r !== "object") return { ok: false, message: "no answer" };
  const x = r as Record<string, any>;
  if (x.ok === true) return { ok: true, data: x.data };
  return { ok: false, code: x.code ?? x.reason, message: x.message ?? x.reason };
};

const PERSON_FIELDS = ["name", "nicknames", "age", "birthday", "born", "relation", "role"];

/** The brief's likes, the household's people (names, ages) and up to five memory facts about the family's travel. A read that
 *  fails is left out, never the find. */
export async function gatherLikes(kit: Pick<Kit, "db">, deps: LikesDeps): Promise<Likes> {
  const b = (readBrief(kit) ?? {}) as Record<string, any>;
  const brief: Record<string, unknown> = {};
  for (const k of ["must_haves", "must_dos", "stay_kinds", "stay_budget_per_night", "flight_budget_per_person", "near"]) {
    const v = b[k];
    if (v != null && !(Array.isArray(v) && !v.length)) brief[k] = v;
  }
  const out: Likes = { brief };
  try {
    const r = unwrap(await deps.household?.());
    const h = r.ok ? (r.data?.household ?? r.data) : null;
    const people = Array.isArray(h?.["household.people"]) ? h["household.people"] : Array.isArray(h?.people) ? h.people : null;
    if (people) {
      out.people = people.filter((p: unknown) => p && typeof p === "object").map((p: Record<string, unknown>) =>
        Object.fromEntries(PERSON_FIELDS.filter((f) => p[f] != null).map((f) => [f, p[f]]))).filter((p: Record<string, unknown>) => Object.keys(p).length);
    }
  } catch { /* skipped */ }
  try {
    const r = unwrap(await deps.memory?.(LIKES_QUERY, { any: true, limit: MEMORY_LIMIT }));
    const facts = r.ok && Array.isArray(r.data?.facts) ? (r.data.facts as unknown[]).filter((f): f is string => typeof f === "string") : [];
    if (facts.length) out.memory = facts.slice(0, MEMORY_LIMIT);
  } catch { /* skipped */ }
  return out;
}

/** The row a find is for, as the code works it out (the same values the find-options job is sent). */
export type LegFind = { kind: "leg"; row_id: string; from: string; to: string; date: string; travellers: { adults: number; children_ages: number[] }; keep_nights: number | null; currency: string; for_dates: string;
  /** The two ends' airports, when the route worked them out (a stop with no airport of its own: the one that serves it). */ airports?: { from: string; to: string } };
export type StayFind = { kind: "stay"; row_id: string; place: string; check_in: string; check_out: string; travellers: { adults: number; children_ages: number[] }; near?: string; currency: string; for_dates: string };

/** The search body for the row: flights between the two places' airports on the leg's day, or hotels for the stay's nights. */
export function queryFor(r: LegFind | StayFind): { kind: "flights"; query: FlightsQuery } | { kind: "hotels"; query: HotelsQuery } {
  const currency = r.currency as "INR";
  if (r.kind === "stay") return { kind: "hotels", query: hotelsQuery({ place: r.place, check_in: r.check_in, check_out: r.check_out, adults: r.travellers.adults, children_ages: r.travellers.children_ages, currency }) };
  return { kind: "flights", query: flightsQuery({ from: r.airports?.from ?? toIata(r.from), to: r.airports?.to ?? toIata(r.to), date: r.date, adults: r.travellers.adults, children: r.travellers.children_ages.length, currency }) };
}

/** Said when this Flock gives the app no search (an older Flock, or one that refuses it). */
export const NO_SEARCH = "Search is not available on this Flock.";
/** The search answers that mean there is no search here: the row goes to the agent's job instead. */
export const NO_SEARCH_CODES = ["no_search", "unavailable", "not_declared"];

/** One search for the row: its options as candidates (each priced by the search, in the search's currency), or why none. */
export async function searchRow(search: SearchCall | undefined, r: LegFind | StayFind): Promise<{ ok: true; items: CandidateInput[] } | { ok: false; why: string; code: string }> {
  const q = queryFor(r);
  if (!search) return { ok: false, why: NO_SEARCH, code: "no_search" };
  let res;
  try { res = unwrap(await search(q.kind, q.query as unknown as Record<string, unknown>)); } catch (e) { res = { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  if (!res.ok) return { ok: false, code: String(res.code ?? "error"), why: res.code === "unavailable" || res.code === "not_declared" ? NO_SEARCH : `The ${q.kind === "hotels" ? "stay" : "flight"} search failed${res.code ? ` (${res.code})` : ""}.` };
  const items = candidatesFrom(q.kind, res.data, q.query).map((c) => ({ ...c, offer: { ...c.offer, currency: r.currency } }));
  return { ok: true, items };
}

/** The options as the model is shown them: one per option (a stay's sellers folded), never a link. */
type Shown = { id: string; key: string; summary: Record<string, unknown> };
const keyOf = (c: CandidateInput) => (c.kind === "stay" ? `stay:${c.name.toLowerCase()}` : `${c.kind}:${c.name.toLowerCase()}:${c.trip?.depart_at ?? ""}`);
function shownOf(items: CandidateInput[]): Shown[] {
  const by = new Map<string, CandidateInput[]>();
  for (const c of items) { const k = keyOf(c); by.set(k, [...(by.get(k) ?? []), c]); }
  const groups = [...by.entries()].sort(([, a], [, b]) => Math.min(...a.map((x) => x.offer.price_total)) - Math.min(...b.map((x) => x.offer.price_total))).slice(0, SHOWN_TO_MODEL);
  return groups.map(([key, cs], i) => {
    const c = cs[0];
    const price = Math.min(...cs.map((x) => x.offer.price_total));
    const summary: Record<string, unknown> = { name: c.name, price_total: price, currency: c.offer.currency };
    if (c.kind === "stay") {
      if (c.rating_tier) summary.rating = c.rating_tier;
      if (c.property_type) summary.type = c.property_type;
      if (cs.some((x) => x.offer.cancellation)) summary.free_cancellation = true;
      summary.sellers = [...new Set(cs.map((x) => x.offer.site))];
    } else if (c.trip) {
      Object.assign(summary, { carrier: c.trip.carrier, depart_at: c.trip.depart_at, arrive_at: c.trip.arrive_at, stops: c.trip.stops, duration_min: c.trip.duration_min });
    }
    return { id: `o${i + 1}`, key, summary };
  });
}

const CURRENCY = /(₹|\brs\.?|\binr\b|\$|€|£|\busd\b|\beur\b|\brupees?\b|\bdollars?\b|\beuros?\b|\blakh\b|\bk\b)/i;
const numbersIn = (t: string) => (t.replace(/(\d),(\d)/g, "$1$2").match(/\d+(?:\.\d+)?/g) ?? []);

/**
 * The model's why, kept to the reason (Task 9 fix I2): a sentence naming a currency or an amount, the option's price, or any
 * number the option's data does not hold is left out. Prices on a card come only from the search.
 */
export function cleanWhy(why: string, summary: Record<string, unknown>): string {
  const given = new Set(numbersIn(JSON.stringify({ ...summary, price_total: undefined })));
  const price = String(summary.price_total ?? "");
  const keep = why.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean).filter((sentence) => {
    if (CURRENCY.test(sentence)) return false;
    return numbersIn(sentence).every((n) => n !== price && given.has(n));
  });
  return keep.join(" ").slice(0, WHY_MAX);
}

export const FIND_RANK_SYSTEM = [
  "You pick the options that fit one family best, for one leg or one stay of their trip.",
  "You are given the row (where and when), the options a search found, what the family likes (their brief, the people going with their ages, and what is remembered about how they travel), and what they asked for now (ask, their own words; it outranks the rest).",
  `Pick up to ${PICKS} options, best first. For each: its id, and why: one plain line a parent would read, naming what fits them.`,
  "Never state a price, an amount or a number the options do not give: say why it fits, in words. Use only what is given, and never invent an option.",
].join("\n");

const RANK_SCHEMA = {
  type: "object", required: ["picks"], additionalProperties: false,
  properties: { picks: { type: "array", maxItems: PICKS, items: { type: "object", required: ["id", "why"], additionalProperties: false, properties: { id: { type: "string" }, why: { type: "string", maxLength: WHY_MAX } } } } },
};

/** The user content of the rank call: the row, the ask, the likes and the options. */
export function rankInput(r: LegFind | StayFind, ask: string | undefined, likes: Likes, shown: Shown[]): string {
  const row = r.kind === "stay"
    ? { kind: "stay", place: r.place, check_in: r.check_in, check_out: r.check_out, travellers: r.travellers, ...(r.near && { near: r.near }) }
    : { kind: "leg", from: r.from, to: r.to, date: r.date, travellers: r.travellers };
  return JSON.stringify({ row, ...(ask && { ask }), likes, options: shown.map((s) => ({ id: s.id, ...s.summary })) });
}

/**
 * The one model call: the search's options picked and ordered for this family, each with its why. Answers the items to save, in
 * the pick order, and each item's why by its key. With no model, a failed call or no valid pick: every item, cheapest first, no why.
 */
export async function pickOptions(model: ModelLike | undefined, r: LegFind | StayFind, ask: string | undefined, likes: Likes, items: CandidateInput[]):
  Promise<{ items: CandidateInput[]; why: Map<string, string>; ranked: boolean }> {
  const shown = shownOf(items);
  const all = () => ({ items: shown.flatMap((s) => items.filter((c) => keyOf(c) === s.key)).slice(0, 10 * 3), why: new Map<string, string>(), ranked: false });
  if (!shown.length || typeof model?.json !== "function") return all();
  let res: any;
  try {
    res = await model.json({ tier: "fast", task: "rank", purpose: "trip find: pick options", system: FIND_RANK_SYSTEM, user: rankInput(r, ask, likes, shown), schema: RANK_SCHEMA, maxTokens: 1200 });
  } catch { res = null; }
  const picks: { id: string; why: string }[] = res?.ok && Array.isArray(res.json?.picks) ? res.json.picks : [];
  const why = new Map<string, string>();
  const order: string[] = [];
  for (const p of picks) {
    const s = shown.find((x) => x.id === p?.id);
    if (!s || order.includes(s.key)) continue;
    order.push(s.key);
    const clean = typeof p.why === "string" ? cleanWhy(p.why, s.summary) : "";
    if (clean) why.set(s.key, clean);
    if (order.length >= PICKS) break;
  }
  if (!order.length) return all();
  return { items: order.flatMap((k) => items.filter((c) => keyOf(c) === k)), why, ranked: true };
}

export { keyOf as findKeyOf };

/** One row's find, as `find` answers it: started (by the app's search or the agent's job), or why not. */
export type RowFound = { row_id: string; ok: true; status: string; how: "search" | "job"; say?: string } | { row_id: string; ok: false; say: string; code: number };

/** The trip's finder (routes.ts makes it): the setup's routes and the brief's save reach it through `finderOf(kit)`. */
export type Finder = {
  /** find { row_id?, ask? }: the Find button and the op both. */
  find(input: { row_id?: string; ask?: string }, by: string): Promise<{ status: number; body: Record<string, unknown> }>;
  /** Each row's dates now, before a save that may move them. */
  snapshot(): Map<string, string>;
  /** After such a save: find again for the rows whose dates moved (booked rows kept). Runs in the background. */
  refindMoved(before: Map<string, string>, by: string): Promise<void>;
  /** After a setup save: when it closed the setup (`wasDone` false, done now), find for the whole trip, once. */
  /** `by`: who made the save (`agent:<id>` / `user:<id>`), for what the app does in their name (the sample trip cleared). */
  afterSetupSave(wasDone: boolean, by?: string): void;
  /** Resolves once every find started so far has landed (tests). */
  settled(): Promise<void>;
};
const finders = new WeakMap<object, Finder>();
export const setFinder = (kit: object, f: Finder) => { finders.set(kit, f); };
export const finderOf = (kit: object): Finder | undefined => finders.get(kit);

/** An amount in its own currency: "₹5,063", "EUR 58". */
export const money = (n: number, currency = "INR") => (currency === "INR" ? `₹${Math.round(n).toLocaleString("en-IN")}` : `${currency} ${Math.round(n).toLocaleString("en")}`);
const KIND_FITS: Record<string, string[]> = { hotel: ["hotel", "resort", "other"], vacation_rental: ["homestay", "airbnb", "other"] };
const TYPE_WORDS: Record<string, string> = { hotel: "a hotel", vacation_rental: "a holiday rental" };
const KIND_WORDS: Record<string, string> = { hotel: "a hotel", resort: "a resort", homestay: "a homestay", airbnb: "an Airbnb", other: "another kind of stay" };

/** An option's price, only when it can be held against the brief's budgets: those are in rupees (search/schema.ts). */
const rupeePrice = (item: CandidateInput): number | undefined => ((item.offer?.currency ?? "INR") === "INR" ? item.offer?.price_total : undefined);
/**
 * How an option misses what the family asked (batch live 35895 a), in their words: a stay's price a night against their range,
 * its kind against theirs, a must-have its data says it lacks; a flight's price a person against their budget. [] when it fits.
 * What the data cannot show is never a miss (Task 9 fix C1), and nor is a price in another currency than the budget's.
 */
export function missesOf(item: CandidateInput, brief: Record<string, any> | null, o: { nights: number; travellers: number }): string[] {
  const out: string[] = [];
  const price = rupeePrice(item);
  if (item.kind === "stay") {
    const max = brief?.stay_budget_per_night, min = brief?.stay_budget_min_per_night;
    const range = min != null && max != null ? `${money(min)}–${Math.round(max).toLocaleString("en-IN")}` : max != null ? money(max) : min != null ? money(min) : "";
    if (typeof price === "number" && o.nights > 0) {
      const night = price / o.nights;
      if (max != null && night > max) out.push(`${money(night)} a night, over your ${range}`);
      else if (min != null && night < min) out.push(`${money(night)} a night, under your ${range}`);
    }
    const kinds: string[] = Array.isArray(brief?.stay_kinds) ? brief!.stay_kinds : [];
    if (kinds.length && item.property_type && !(KIND_FITS[item.property_type] ?? []).some((k) => kinds.includes(k)))
      out.push(`${TYPE_WORDS[item.property_type] ?? item.property_type}, not ${kinds.map((k) => KIND_WORDS[k] ?? k).join(" or ")}`);
    const musts: string[] = Array.isArray(brief?.must_haves) ? brief!.must_haves : [];
    const terms = item.offer?.cancellation;
    if (musts.includes("free_cancellation") && typeof terms === "string" && terms.trim() && !/\bfree\b/i.test(terms)) out.push("no free cancellation");
  } else {
    const max = brief?.flight_budget_per_person;
    if (item.kind === "flight" && max != null && typeof price === "number" && o.travellers > 0 && price / o.travellers > max) out.push(`${money(price / o.travellers)} per person, over your ${money(max)}`);
  }
  return out;
}
/** How far an option is from fitting, for the nearest ones when none fits: its price's distance from the budget. */
export function missDistance(item: CandidateInput, brief: Record<string, any> | null, o: { nights: number; travellers: number }): number {
  const price = rupeePrice(item) ?? Infinity;
  if (item.kind === "stay") {
    const night = price / Math.max(1, o.nights), max = brief?.stay_budget_per_night, min = brief?.stay_budget_min_per_night;
    return max != null && night > max ? night - max : min != null && night < min ? min - night : 0;
  }
  const max = brief?.flight_budget_per_person;
  return max != null ? Math.max(0, price / Math.max(1, o.travellers) - max) : 0;
}
/** The label a missing option carries, one per way it misses. */
export const MISS = "miss:";


/**
 * Things to do near one stop (owner, live 35895: "Places and days are empty"): one places search near the stop, then the app's
 * model call picks those that fit this family (their ages, what they like, the brief's must-dos), each with a why and when it is
 * best. Answers suggest_activities items; [] when nothing could be found or picked.
 */
export async function thingsToDo(search: SearchCall | undefined, model: ModelLike | undefined, stop: { place: string }, likes: Likes, kids: boolean): Promise<ThingToDo[]> {
  if (!search) return [];
  let res;
  try { res = unwrap(await search("places", { query: kids ? "family things to do with kids" : "things to do", location: stop.place, max_distance_km: 30, max_results: 20 })); } catch { res = { ok: false }; }
  const options: PlaceOption[] = res.ok && Array.isArray(res.data?.options) ? res.data.options.filter((o: any) => o && typeof o.name === "string" && o.name.trim()) : [];
  if (!options.length) return [];
  const shown = options.slice(0, 20).map((o, i) => ({ id: `p${i + 1}`, o }));
  const fallback = () => shown.slice(0, TODO_PICKS).map(({ o }) => ({ name: o.name, place: o.address || stop.place, why: `Near ${stop.place}.`, ...placeFacts(o) }));
  if (typeof model?.json !== "function") return fallback();
  let r: any;
  try {
    r = await model.json({ tier: "fast", task: "rank", purpose: "trip find: things to do", system: TODO_SYSTEM, maxTokens: 1200, schema: TODO_SCHEMA,
      user: JSON.stringify({ stop: stop.place, likes, options: shown.map(({ id, o }) => ({ id, name: o.name, ...(o.rating && { rating: o.rating }), ...(o.distance_km != null && { distance_km: o.distance_km }) })) }) });
  } catch { r = null; }
  const picks: { id: string; why?: string; best_time?: string }[] = r?.ok && Array.isArray(r.json?.picks) ? r.json.picks : [];
  if (!r?.ok) return fallback();
  const out: ThingToDo[] = [];
  for (const p of picks) {
    const s = shown.find((x) => x.id === p?.id);
    if (!s || out.some((x) => x.name === s.o.name)) continue;
    const why = typeof p.why === "string" ? cleanWhy(p.why, { name: s.o.name }) : "";
    out.push({ name: s.o.name, place: s.o.address || stop.place, why: why || `Near ${stop.place}.`, ...(TIMES.includes(String(p.best_time)) && { best_time: String(p.best_time) }), ...placeFacts(s.o) });
    if (out.length >= TODO_PICKS) break;
  }
  return out;
}
const TODO_PICKS = 6;
type PlaceOption = { name: string; address?: string; rating?: string; distance_km?: number; url?: unknown; lat?: unknown; lng?: unknown };
/** A picked place, with the search's own page link and point for it (the photo's first source, photo-find.ts). */
export type ThingToDo = { name: string; place: string; why: string; best_time?: string; page?: string; lat?: number; lng?: number };
/** The place's own page and point, taken from the search's option (the pick is matched back to it by id): never from the model's
 *  answer, so a link cannot be invented. An https link only; a point only when both numbers are on the map. */
const placeFacts = (o: PlaceOption): Pick<ThingToDo, "page" | "lat" | "lng"> => {
  const at = typeof o.lat === "number" && typeof o.lng === "number" && Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180;
  return { ...(isWebUrl(o.url) && { page: o.url }), ...(at && { lat: o.lat as number, lng: o.lng as number }) };
};
const TIMES = ["morning", "afternoon", "evening", "sunset", "any"];
const TODO_SYSTEM = [
  "You pick things to do near one stop of a family's trip, from places a search found.",
  "Pick only what fits this family: their people and ages, what they like and want to do (likes). Never a place unfit for a child when a child is going (a bar, a night club).",
  `Pick up to ${TODO_PICKS}, best first. For each: its id, why (one plain line a parent would read, no price or number the options do not give), and best_time: morning, afternoon, evening, sunset or any.`,
].join("\n");
const TODO_SCHEMA = {
  type: "object", required: ["picks"], additionalProperties: false,
  properties: { picks: { type: "array", maxItems: TODO_PICKS, items: { type: "object", required: ["id", "why"], additionalProperties: false,
    properties: { id: { type: "string" }, why: { type: "string", maxLength: 160 }, best_time: { type: "string", enum: TIMES } } } } },
};
