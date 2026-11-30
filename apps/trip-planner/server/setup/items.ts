// The trip's setup questions (spec 2026-11-29 §3), one item per key. Each item is needed or not for this trip (from the
// route: what is booked), filled or not (from the brief and the route), and known, confirmed or skipped (setup_items).
// A save marks the keys it fills: confirmed when it is the person's own words, known when the call names the field in
// `known` (from the calendar offer or Butler's memory). Only the person's yes (setup_confirm) or their correction (a save
// without `known`) confirms a known item; the app never does on its own.
import { asc, eq, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows } from "../db/schema";
import { setup_asks, setup_items } from "./schema";
import { readBrief, shortDate, type BriefView } from "../search/brief";
import { holdsBooking, nothingToBook } from "../route/held";
import type { RouteRow } from "../route/types";

export const KEYS = ["where", "when", "who", "from", "stay", "fare", "musts", "sites"] as const;
export type Key = typeof KEYS[number];
export type ItemState = "known" | "confirmed" | "skipped";

/** Each key's question and how a known answer is asked back ({{heard}} is what was saved), word for word from the spec. */
export const QUESTIONS: { key: Key; question: string; askBack: string }[] = [
  { key: "where", question: "Where would you like to go?", askBack: "Going to {{heard}}. Right?" },
  { key: "when", question: "When would you like to go, and for how many nights?", askBack: "{{heard}}. Right?" },
  { key: "who", question: "Who's going? If children are coming, how old are they?", askBack: "Going: {{heard}}. Anyone else?" },
  { key: "from", question: "Where will you leave from, and do you prefer flights or trains?", askBack: "From {{heard}}. Right?" },
  { key: "stay", question: "What kind of place do you like (hotel, homestay, Airbnb, resort), and about how much a night?", askBack: "{{heard}}, like last time?" },
  { key: "fare", question: "About how much per person for the flights?", askBack: "Up to {{heard}} each. Right?" },
  { key: "musts", question: "Anything you must have, like kid-friendly, a pool, breakfast or free cancellation? Anything you want to do there?", askBack: "{{heard}}. Anything else?" },
  { key: "sites", question: "Which sites do you usually book on? I'll look there first.", askBack: "{{heard}}, as usual?" },
];

/** The field (of set_brief or set_route) each key is filled by. A key's own name counts too. */
export const FIELD_KEY: Record<string, Key> = {
  place: "where", stops: "where",
  start_date: "when", end_date: "when", start: "when", end: "when",
  adults: "who", children_ages: "who", travellers: "who",
  from_place: "from", travel_modes: "from",
  stay_kinds: "stay", stay_budget_per_night: "stay", stay_budget_min_per_night: "stay",
  flight_budget_per_person: "fare",
  must_haves: "musts", must_dos: "musts", near: "musts",
  stay_sites: "sites", travel_sites: "sites",
};
const isKey = (x: unknown): x is Key => typeof x === "string" && (KEYS as readonly string[]).includes(x);
const keyOf = (name: string): Key | null => isKey(name) ? name : FIELD_KEY[name] ?? null;

type Refused = { ok: false; say: string };

/** A save's `known`: the fields (or keys) in it that came from the calendar offer or memory. Absent: none. */
export function parseKnown(raw: unknown): { ok: true; keys: Set<Key> } | Refused {
  if (raw === undefined || raw === null) return { ok: true, keys: new Set() };
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return { ok: false, say: "known is a list of the field names in this call that came from the calendar or your memory." };
  const bad = (raw as string[]).filter((n) => !keyOf(n));
  if (bad.length) return { ok: false, say: `known names ${bad.join(", ")}, which this call has no field for. Name its fields (${Object.keys(FIELD_KEY).join(", ")}).` };
  return { ok: true, keys: new Set((raw as string[]).map((n) => keyOf(n)!)) };
}

/** The keys a save fills: each field it sends with a value. */
export const keysOf = (body: Record<string, unknown>): Key[] =>
  [...new Set(Object.entries(body).filter(([k, v]) => k !== "known" && v !== undefined && v !== null && FIELD_KEY[k]).map(([k]) => FIELD_KEY[k]))];

// ── What the trip holds now ──

export type TripView = { brief: BriefView | null; rows: RouteRow[]; pending?: { from: string; to: string } | null;
  /** Every passenger the trip's live bookings name (live run 5: who is asked back from the tickets). */ ticketNames?: string[] };

/** New brief dates of another length than the route's (review TP-1): asked back as the trip's dates until set_route lays them. */
const PENDING = "dates-pending";
export function setPendingDates(kit: Pick<Kit, "db">, d: { from: string; to: string } | null): void {
  kit.db.run(sql`DELETE FROM asks WHERE key = ${PENDING}`);
  if (d) kit.db.run(sql`INSERT INTO asks (id, key, asked_at, base, created_at, updated_at, updated_by) VALUES (${crypto.randomUUID()}, ${PENDING}, ${new Date().toISOString()}, ${JSON.stringify(d)}, ${new Date().toISOString()}, ${new Date().toISOString()}, 'app')`);
}
export function pendingDates(kit: Pick<Kit, "db">): { from: string; to: string } | null {
  const r = (kit.db.all(sql`SELECT base FROM asks WHERE key = ${PENDING}`) as { base: string }[])[0];
  try { return r ? JSON.parse(r.base) : null; } catch { return null; }
}

/** The brief and the real route (the sample trip's rows never count). */
export function readView(kit: Pick<Kit, "db">): TripView {
  const samples = new Set((kit.db.all(sql`SELECT row_id FROM _samples WHERE table_name = 'route_rows'`) as { row_id: string }[]).map((r) => r.row_id));
  const rows = (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[])
    .filter((r) => !samples.has(r.id)).map(({ prefs: _p, ...r }) => r as RouteRow);
  return { brief: readBrief(kit), rows, pending: pendingDates(kit), ticketNames: ticketNamesOf(kit) };
}

/** A traveller entry that names no one: "The family", or counts sent for names ("3 adults, 1 child (6)"). */
const NO_NAME = /^(the family|\d+\s+(adult|child|children|people|person|travell?ers?)\b)/i;
/** The passengers the trip's live bookings name, each once, in booking order. */
function ticketNamesOf(kit: Pick<Kit, "db">): string[] {
  const out: string[] = [];
  for (const b of kit.db.all(sql`SELECT travellers FROM bookings WHERE status != 'cancelled' ORDER BY created_at`) as { travellers: string | null }[]) {
    let names: unknown = [];
    try { names = JSON.parse(b.travellers ?? "[]"); } catch { /* none */ }
    for (const n of Array.isArray(names) ? names : []) {
      if (typeof n !== "string" || !n.trim() || NO_NAME.test(n.trim())) continue;
      if (!out.some((x) => x.toLowerCase() === n.trim().toLowerCase())) out.push(n.trim());
    }
  }
  return out;
}

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const day = (s: string | null | undefined) => (s ?? "").slice(0, 10) || null;
const nightsBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const MUST_WORDS: Record<string, string> = { free_cancellation: "free cancellation", kid_friendly: "kid-friendly", pool: "a pool", breakfast: "breakfast", elder_friendly: "elder-friendly" };

/** The trip's dates: the route's start and end when both are dated (they follow the travel: the day the way out leaves to
 *  the day the way back arrives), else the brief's. A brief given a stay's last night (29 Dec) still asks back 25–30 Dec. */
function datesOf(v: TripView): { from: string; to: string } | null {
  if (v.pending) return v.pending;
  const start = v.rows.find((r) => r.type === "start"), end = v.rows.find((r) => r.type === "end");
  const from = day(start?.depart_at ?? start?.arrive_at), to = day(end?.arrive_at ?? end?.depart_at);
  if (from && to) return { from, to };
  const b = v.brief;
  return b?.start_date && b.end_date ? { from: b.start_date, to: b.end_date } : null;
}

/** Whether the trip holds an answer for the key. (Musts may also be answered with nothing: NOTHING_IS_AN_ANSWER.) */
export function filled(key: Key, v: TripView): boolean {
  const b = v.brief;
  switch (key) {
    case "where": return !!b?.place || v.rows.some((r) => r.type === "stop" && !!r.place);
    case "when": return !!datesOf(v);
    case "who": return b?.adults != null || !!v.ticketNames?.length;
    case "from": return !!b?.from_place && list(b.travel_modes).length > 0;
    case "stay": return list(b?.stay_kinds).length > 0 || b?.stay_budget_per_night != null;
    case "fare": return b?.flight_budget_per_person != null;
    case "musts": return list(b?.must_haves).length > 0 || list(b?.must_dos).length > 0 || !!(b as { near?: string | null } | null)?.near;
    case "sites": return list(b?.stay_sites).length > 0 || list(b?.travel_sites).length > 0;
  }
}

/** What is saved for the key, in words ("" when nothing). */
export function heardOf(key: Key, v: TripView): string {
  const b = v.brief;
  switch (key) {
    case "where": return b?.place ?? v.rows.filter((r) => r.type === "stop" && r.place).map((r) => r.place).join(" → ");
    case "when": {
      const d = datesOf(v);
      if (!d) return "";
      const n = nightsBetween(d.from, d.to);
      // The stays' nights beside the trip's when the trip runs longer (live run 6: "2 nights" read as Hyderabad's, which is 1).
      const stops = v.rows.filter((r) => r.type === "stop" && r.place && r.nights != null);
      const inStays = stops.reduce((a, r) => a + (r.nights ?? 0), 0);
      const said = stops.length && stops.length <= 3 && inStays < n ? ` (${stops.map((r) => `${r.nights} in ${r.place}`).join(", ")})` : "";
      return `${shortDate(d.from)}–${shortDate(d.to)}, ${n} night${n === 1 ? "" : "s"}${said}`;
    }
    case "who": {
      const names = v.ticketNames ?? [];
      const kids = list(b?.children_ages);
      const counts = b?.adults == null ? "" : (() => {
        const adults = `${b.adults} adult${b.adults === 1 ? "" : "s"}`;
        return kids.length ? `${adults}, ${kids.length === 1 ? "1 child" : `${kids.length} children`} (${kids.join(", ")})` : adults;
      })();
      if (!names.length) return counts;
      // The tickets name who is going: with the counts when they agree, else the tickets alone (never "just you").
      return counts && (b!.adults! + kids.length) === names.length ? `${counts}: ${names.join(", ")}` : `${names.length} on the tickets: ${names.join(", ")}`;
    }
    case "from": {
      const modes = list(b?.travel_modes);
      return [b?.from_place, modes.length ? `by ${modes.join(" or ")}` : ""].filter(Boolean).join(", ");
    }
    case "stay": {
      const kinds = list(b?.stay_kinds);
      const min = (b as { stay_budget_min_per_night?: number | null } | null)?.stay_budget_min_per_night;
      const budget = b?.stay_budget_per_night != null ? (min != null ? `${min}–${b.stay_budget_per_night} a night` : `up to ${b.stay_budget_per_night} a night`) : "";
      return [kinds.join(" or "), budget].filter(Boolean).join(", ");
    }
    case "fare": return b?.flight_budget_per_person != null ? `${b.flight_budget_per_person}` : "";
    case "musts": {
      // Every must they named (run 5 B: "Pool and near the beach" was asked back as "a pool" alone).
      const near = (b as { near?: string | null } | null)?.near;
      return [...list(b?.must_haves).map((m) => MUST_WORDS[m] ?? m), ...(near ? [`near ${near.replace(/^near\s+/i, "")}`] : []), ...list(b?.must_dos)].join(", ");
    }
    case "sites": return [...new Set([...list(b?.stay_sites), ...list(b?.travel_sites)])].join(", ");
  }
}

/** Whether this trip needs the key asked at all: what is booked needs no journey, stay, fare or site question. */
export function needed(key: Key, v: TripView): boolean {
  const legs = v.rows.filter((r) => r.type === "leg"), stays = v.rows.filter((r) => r.type === "stop");
  const openLegs = legs.filter((r) => !nothingToBook(r)), openStays = stays.filter((r) => !nothingToBook(r));
  const journeyOpen = legs.length === 0 || openLegs.length > 0;
  switch (key) {
    case "where": case "when": case "who": case "musts": return true;
    case "from": return journeyOpen;
    case "stay": return stays.length === 0 || openStays.length > 0;
    case "fare": return openLegs.some((r) => r.mode === "fly") || (list(v.brief?.travel_modes).includes("flight") && journeyOpen);
    case "sites": return journeyOpen || stays.length === 0 || openStays.length > 0;
  }
}

/** Keys a confirmed "nothing" answers (no must-haves): confirmed, they are done with no field filled. */
export const NOTHING_IS_AN_ANSWER: readonly Key[] = ["musts"];

// ── The states ──

export function readItems(kit: Pick<Kit, "db">): Partial<Record<Key, { state: ItemState; heard: string | null }>> {
  const out: Partial<Record<Key, { state: ItemState; heard: string | null }>> = {};
  for (const r of kit.db.select().from(setup_items).all() as any[]) if (isKey(r.key)) out[r.key as Key] = { state: r.state, heard: r.heard };
  return out;
}

/**
 * Who a save or a confirm comes from (run 4 guard). `agent`: the agent's call (an operation), else the person's own page.
 * `askerAt`: when the message of the person who started this turn was sent (Flock's x-flock-asker-message-at, ms), or null
 * for a turn no person's message started (a wake, a routine) or an older Flock.
 */
export type Turn = { agent: boolean; askerAt: number | null };
export const PAGE_TURN: Turn = { agent: false, askerAt: null };
/** The in-process requests apply_setup makes with the person's own words (quotes checked against their lines): never a header,
 *  which an agent could send through Flock's proxy (final review F2). */
export const PERSON_WORDS = new WeakSet<Request>();
/** A turn from the request: its headers, and whether it is one of apply_setup's own in-process requests. */
export function turnOf(get: (n: string) => string | undefined, request?: Request): Turn {
  if (request && PERSON_WORDS.has(request)) return PAGE_TURN;
  const agent = !!get("x-flock-agent")?.trim();
  const raw = get("x-flock-asker-message-at")?.trim();
  const ms = !raw ? NaN : /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
  return { agent, askerAt: Number.isFinite(ms) ? ms : null };
}

/** When each key was first asked (null: never), from setup_asks. */
export function askedAt(kit: Pick<Kit, "db">, key: Key): number | null {
  const r = kit.db.select().from(setup_asks).where(eq(setup_asks.key, key)).get() as { asked_at: string } | undefined;
  return r ? Date.parse(r.asked_at) : null;
}
/** A status or setup_now listing these keys was returned to the agent now: each one not asked yet is asked from now. */
export function recordAsks(kit: Pick<Kit, "db">, keys: readonly Key[], now = new Date()) {
  for (const key of keys) {
    if (askedAt(kit, key) != null) continue;
    kit.db.insert(setup_asks).values({ key, asked_at: now.toISOString(), updated_by: "app" }).onConflictDoNothing().run();
  }
}
const forgetAsk = (kit: Pick<Kit, "db">, key: Key) => { kit.db.delete(setup_asks).where(eq(setup_asks.key, key)).run(); };
/** The person answered this key in their own turn, after it was asked (or it was never asked: their own first words). */
const answeredByPerson = (kit: Pick<Kit, "db">, key: Key, turn: Turn, needAsk: boolean) => {
  if (!turn.agent) return true;
  if (turn.askerAt == null) return false;
  const asked = askedAt(kit, key);
  return asked == null ? !needAsk : turn.askerAt > asked;
};

function put(kit: Pick<Kit, "db" | "emitChange">, key: Key, state: ItemState, heard: string, by: string) {
  const was = kit.db.select().from(setup_items).where(eq(setup_items.key, key)).get() as { id: string; state: string; heard: string | null } | undefined;
  // A new value to ask back is asked again from its next listing.
  if (state === "known" && (!was || was.heard !== heard || was.state !== "known")) forgetAsk(kit, key);
  if (was) {
    kit.db.update(setup_items).set({ state, heard, updated_at: new Date().toISOString(), updated_by: by }).where(eq(setup_items.id, was.id)).run();
    kit.emitChange("setup_items", was.id, "update", by);
  } else {
    const row = kit.db.insert(setup_items).values({ key, state, heard, updated_by: by }).returning().get() as { id: string };
    kit.emitChange("setup_items", row.id, "insert", by);
  }
}

/**
 * After a save: each key it filled is confirmed, or known when `known` names it. A known save that only repeats what the
 * person already confirmed (the same words) leaves it confirmed.
 */
export function markSaved(kit: Pick<Kit, "db" | "emitChange">, keys: Key[], known: Set<Key>, by: string, turn: Turn = PAGE_TURN) {
  if (!keys.length) return;
  const v = readView(kit), items = readItems(kit);
  for (const key of keys) {
    const heard = heardOf(key, v), was = items[key];
    // A save without known is the person's words only in a turn their own message started, after the key was asked (run 4:
    // travellers saved in Flock's "app is ready" wake read as their answer to who); else it is known, to be asked back.
    const theirs = !known.has(key) && answeredByPerson(kit, key, turn, false);
    const state: ItemState = theirs ? "confirmed" : was?.state === "confirmed" && was.heard === heard ? "confirmed" : "known";
    put(kit, key, state, heard, by);
  }
}

const KEY_LIST = KEYS.join(", ");

/** setup_confirm { keys }: the person said yes to what was asked back. */
export function confirmKeys(kit: Pick<Kit, "db" | "emitChange">, raw: unknown, by: string, turn: Turn = PAGE_TURN): { ok: true; confirmed: Key[] } | Refused {
  const keys = Array.isArray(raw) ? raw : null;
  if (!keys?.length || !keys.every(isKey)) return { ok: false, say: `keys is a list of the setup's keys: ${KEY_LIST}.` };
  // Only the person's own reply, after it was asked back (run 4: Butler confirmed where and when in a wake turn).
  const early = [...new Set(keys as Key[])].filter((k) => !answeredByPerson(kit, k, turn, true));
  if (early.length) return { ok: false, say: `Not confirmed: ${early.join(", ")} stay${early.length === 1 ? "s" : ""} known. A confirm counts only from the person's own reply, after you asked it back: ask them, and confirm when they answer.` };
  const v = readView(kit);
  for (const key of new Set(keys as Key[])) put(kit, key, "confirmed", heardOf(key, v), by);
  return { ok: true, confirmed: [...new Set(keys as Key[])] };
}

/** setup_skip { key }: the person wants to leave this one. */
/** Where, when and who: every trip needs them, so they are never skipped. */
export const NEVER_SKIPPED: readonly Key[] = ["where", "when", "who"];

export function skipKey(kit: Pick<Kit, "db" | "emitChange">, raw: unknown, by: string, turn: Turn = PAGE_TURN): { ok: true } | Refused {
  if (!isKey(raw)) return { ok: false, say: `key is one of the setup's keys: ${KEY_LIST}.` };
  if (NEVER_SKIPPED.includes(raw)) return { ok: false, say: `${raw} can't be skipped: every trip needs it. Ask it, or ask it back.` };
  if (!answeredByPerson(kit, raw, turn, true)) return { ok: false, say: `Not skipped: ${raw} is skipped only on the person's own reply, after you asked it. Ask them first.` };
  put(kit, raw, "skipped", heardOf(raw, readView(kit)), by);
  return { ok: true };
}

/**
 * A skipped stay is a stay with family or friends (live 35871: "Staying in my brother's house in Hyderabad. So no need for any
 * hotel"), on a trip of one stop only: there the trip-wide stay item is that stop's. While it is skipped, the stop, unless a
 * stay is chosen, booked or being bought, is mode "own": no stay search, and its options are set aside (stale, never
 * deleted). Once the stay is answered again, it is searched as before. A trip of several stops is never marked from the
 * trip-wide item (review I3: "my brother's in Hyderabad" while Goa still needs a hotel): the stop they named is marked with
 * change_route { op: "set_stay" }. Run after each save that can change the item or the route, and once on boot.
 */
export function syncOwnStays(kit: Pick<Kit, "db" | "sqlite"> & Partial<Pick<Kit, "emitChange">>, by = "app"): string[] {
  const stops = kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'stop' AND id NOT IN (SELECT row_id FROM _samples WHERE table_name = 'route_rows')").all() as { id: string }[];
  if (stops.length !== 1) return [];
  const state = readItems(kit).stay?.state;
  const now = new Date().toISOString();
  const id = stops[0].id;
  if (state === "skipped") {
    const hit = kit.sqlite.prepare("UPDATE route_rows SET mode = 'own', status = 'todo', none_found = NULL, none_found_for = NULL, deadline_at = NULL, updated_at = ?, updated_by = ? WHERE id = ? AND booking_id IS NULL AND chosen_id IS NULL AND status NOT IN ('done', 'booking', 'clash', 'book') AND (mode IS NULL OR mode != 'own')").run(now, by, id) as { changes: number };
    if (!hit.changes) return [];
    kit.sqlite.prepare("UPDATE candidates SET stale = 1 WHERE row_id = ?").run(id);
  } else if (state === "known" || state === "confirmed") {
    // The stay answered again (they want one after all).
    const hit = kit.sqlite.prepare("UPDATE route_rows SET mode = NULL, updated_at = ?, updated_by = ? WHERE id = ? AND mode = 'own'").run(now, by, id) as { changes: number };
    if (!hit.changes) return [];
  } else return [];
  kit.emitChange?.("route_rows", id, "update", by);
  return [id];
}
