import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { brief, activities, candidates } from "./schema";
import { bookings, stops, route_rows } from "../db/schema";
import { tripSpan, currentDates, stopDates } from "../route/nights";
import type { RouteRow } from "../route/types";
import { normaliseSite } from "./sites";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.");
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullable().optional();
const num = z.number().int().nonnegative().nullable().optional();

export const BriefInput = z.object({
  place: z.string().trim().min(1).nullable().optional(),
  start_date: date.nullable().optional(),
  end_date: date.nullable().optional(),
  adults: z.number().int().min(1, "At least one adult.").nullable().optional(),
  children_ages: list(z.number().int().min(0).max(17)),
  stay_budget_per_night: num,
  /** The low end of a nightly range ("₹10–15k a night"): a stay well under it is not what they asked for either. */
  stay_budget_min_per_night: num,
  flight_budget_per_person: num,
  stay_kinds: list(z.enum(["hotel", "homestay", "airbnb", "resort", "other"])),
  stay_sites: list(z.string().trim().min(1)),
  travel_sites: list(z.string().trim().min(1)),
  must_haves: list(z.enum(["free_cancellation", "kid_friendly", "pool", "breakfast", "elder_friendly"])),
  must_dos: list(z.string().trim().min(1)),
  from_place: z.string().trim().min(1).nullable().optional(),
  travel_modes: list(z.enum(["flight", "train", "drive"])),
  /** The train classes the family takes, best first ("3A", "2A"): a train card shows these first. */
  train_classes: list(z.string().trim().min(1).max(4)),
  near: z.string().trim().min(1).nullable().optional(),
});
export type BriefInput = z.infer<typeof BriefInput>;

const JSON_FIELDS = ["children_ages", "stay_kinds", "stay_sites", "travel_sites", "must_haves", "must_dos", "travel_modes", "train_classes"] as const;
const STAY_NEEDS = ["place", "start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"] as const;
const TRAVEL_NEEDS = ["from_place", "travel_modes", "flight_budget_per_person", "travel_sites"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Brief fields in the words the agent reads, for the `cleared` list. */
const FIELD_WORDS: Record<string, string> = {
  start_date: "start date", end_date: "end date", adults: "adults", children_ages: "children's ages",
  stay_budget_per_night: "stay budget", stay_budget_min_per_night: "lowest stay budget", flight_budget_per_person: "flight budget", stay_kinds: "kinds of stay",
  stay_sites: "stay booking sites", travel_sites: "travel booking sites", must_haves: "must-haves", must_dos: "must-dos",
  from_place: "where they leave from", travel_modes: "flight, train or drive", train_classes: "train classes", near: "what to stay near",
};
const BRIEF_FIELDS = Object.keys(BriefInput.shape) as (keyof BriefInput)[];

/** A saved trip's dates may move this many days with no overlap and still be the same trip. */
export const SAME_TRIP_DAYS = 3;

/** "Varkala Beach, Kerala" → ["varkala", "beach"]: the words before the first comma. */
const placeWords = (s: string | null | undefined) => (s ?? "").split(",")[0].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** The same place when every word of the shorter name is in the longer one ("Varkala" and "Varkala Beach, Kerala"). */
export function samePlace(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = placeWords(a), y = placeWords(b);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w));
}
const dayNo = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
/** The same dates when the two ranges overlap, or the start moved by at most SAME_TRIP_DAYS. */
export function sameDates(before: { start_date?: string | null; end_date?: string | null }, after: { start_date?: string | null; end_date?: string | null }): boolean {
  const s0 = before.start_date, s1 = after.start_date;
  if (!s0 || !s1) return true;
  const e0 = before.end_date ?? s0, e1 = after.end_date ?? s1;
  if (s1 <= e0 && s0 <= e1) return true;
  return Math.abs(dayNo(s1) - dayNo(s0)) <= SAME_TRIP_DAYS;
}

/** What this copy already holds for its trip, in words ("bookings"), or null when it holds nothing yet. Samples don't count. */
export function tripHolds(kit: Pick<Kit, "db">): string | null {
  const real = (t: typeof bookings | typeof stops, name: string) => (kit.db.select({ n: sql<number>`count(*)` }).from(t)
    .where(sql`${t.id} NOT IN (SELECT row_id FROM _samples WHERE table_name = ${name})`).get() as { n: number } | undefined)?.n ?? 0;
  if (real(bookings, "bookings") > 0) return "bookings";
  if (real(stops, "stops") > 0) return "stops on its itinerary";
  if (kit.db.select({ id: candidates.id }).from(candidates).limit(1).get()) return "options from a search";
  return null;
}

/** "2026-12-20" → "20 Dec". */
export const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1] ?? ""}`;

export type BriefView = { [K in keyof BriefInput]-?: K extends typeof JSON_FIELDS[number] ? any[] | null : BriefInput[K] };

/** The brief row with its JSON columns as arrays (null when there is no row yet). */
export function readBrief(kit: Pick<Kit, "db">): (BriefView & { id: string }) | null {
  const row = kit.db.select().from(brief).limit(1).get() as Record<string, any> | undefined;
  if (!row) return null;
  const out: Record<string, any> = { ...row };
  for (const f of JSON_FIELDS) out[f] = row[f] == null ? null : JSON.parse(row[f]);
  return out as any;
}

/**
 * The brief a run for one route row works from: the row's place, dates and own preferences (near, parking) over the
 * trip-wide brief (budget, rating bar, sites, travel modes, travellers stay as they are). A stay row gives its place and
 * check-in/out; a leg gives where it leaves from, where it goes and its travel day. Null when the row does not exist
 * or the trip has no span yet.
 */
export function briefForRow(kit: Pick<Kit, "db">, rowId: string): (Record<string, any> & { row_id: string; for_dates: string; row_type: string }) | null {
  const all = kit.db.select().from(route_rows).orderBy(route_rows.seq).all() as any[];
  const rows = all.map(({ prefs: _p, ...r }) => r as RouteRow);
  const i = rows.findIndex((r) => r.id === rowId);
  if (i < 0) return null;
  const row = rows[i];
  const { from, to } = tripSpan(rows);
  if (!from || !to) return null;
  const for_dates = currentDates(rows, row);
  const base = { ...(readBrief(kit) ?? {}) } as Record<string, any>;
  if (row.type === "stop") {
    const d = stopDates(rows, from, to)[row.id];
    if (!d) return null;
    let prefs: Record<string, any> = {};
    try { prefs = JSON.parse(all[i].prefs ?? "{}") ?? {}; } catch { /* no prefs */ }
    return { ...base, place: row.place, start_date: d.from, end_date: d.to, near: prefs.near ?? null, parking: prefs.parking ?? null, row_id: row.id, for_dates, row_type: row.type };
  }
  if (row.type !== "leg" || !for_dates) return null;
  return { ...base, from_place: rows[i - 1]?.place ?? null, place: rows[i + 1]?.place ?? null, start_date: for_dates, end_date: for_dates, row_id: row.id, for_dates, row_type: row.type, one_way: true };
}

const empty = (v: unknown) => v == null || (Array.isArray(v) && v.length === 0);
const missingFor = (b: Record<string, any> | null, needs: readonly string[]) => needs.filter((f) => empty(b?.[f]));

/** What a stay search and a travel search still need from the brief. */
export const missingForStay = (b: Record<string, any> | null) => missingFor(b, STAY_NEEDS);
export const missingForTravel = (b: Record<string, any> | null) => missingFor(b, TRAVEL_NEEDS);

function summary(b: Record<string, any>): string {
  const parts: string[] = [];
  if (b.place) parts.push(b.place);
  if (b.start_date && b.end_date) parts.push(`${shortDate(b.start_date)}–${shortDate(b.end_date)}`);
  else if (b.start_date) parts.push(`from ${shortDate(b.start_date)}`);
  if (b.adults) parts.push(`${b.adults} adults`);
  const k = (b.children_ages ?? []).length;
  if (k > 0) parts.push(k === 1 ? "1 child" : `${k} children`);
  return `Saved: ${parts.join(", ")}.`;
}

/**
 * Merge the sent fields into the one brief row (null clears a field). Named booking sites are stored as the known site's
 * id ("HDFC SmartBuy" → "smartbuy"); an unknown site is kept as given.
 * One copy is one trip:
 * - A copy that already holds bookings, real stops or search options refuses another place (samePlace) or dates that
 *   neither overlap the saved ones nor move by at most SAME_TRIP_DAYS: the refusal (`code: "OTHER_TRIP"`) names the trip
 *   this copy is for and says to make the new trip its own copy (member_choose_help with new_copy) and save the brief there.
 * - A copy that holds nothing yet takes a new place as a fresh brief: every field not sent in the same call is cleared,
 *   and so are the things to do (they were for the old place). `cleared` names what was dropped.
 */
/** A start this many days gone or more is taken for the wrong year. */
const STALE_START_DAYS = 300;

/** A must-do that names nothing to go to or do: "something fun", "anything nice to do", "things to do with the kids", "fun
 *  stuff" (live run 5: "something fun to do together as a family" became an activity). */
export const vagueMustDo = (s: string) =>
  /^\s*(just\s+)?(need\s+)?(some|any)(thing|where|one)s?\b/i.test(s) || /^\s*(fun\s+)?(stuff|things?)(\s+(to\s+do|for|with)\b|\s*$)/i.test(s);

export function setBrief(kit: Pick<Kit, "db" | "emitChange"> & Partial<Pick<Kit, "settings">>, input: unknown, by: string):
  { ok: true; said: string; missing: string[]; cleared?: string[] } | { ok: false; say: string; code?: "OTHER_TRIP" } {
  const parsed = BriefInput.safeParse(input ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, say: i?.message && !/^Invalid/.test(i.message) ? i.message : `I can't use ${i?.path.join(".") || "that"} in the brief.` };
  }
  const sent = parsed.data as Record<string, any>;
  for (const k of ["stay_sites", "travel_sites"] as const) {
    if (!Array.isArray(sent[k])) continue;
    const ids: string[] = [];
    for (const s of sent[k] as string[]) { const id = normaliseSite(s); if (id && !ids.some((x) => x.toLowerCase() === id.toLowerCase())) ids.push(id); }
    sent[k] = ids;
  }
  const before = kit.db.select().from(brief).limit(1).get() as Record<string, any> | undefined;
  const oldPlace: string | null = before?.place ?? (kit.settings?.get<string>("destination") || null);
  const newPlace: string | null | undefined = sent.place;
  const placeChanges = typeof newPlace === "string" && !!oldPlace && !samePlace(oldPlace, newPlace);
  const dates = { start_date: sent.start_date !== undefined ? sent.start_date : before?.start_date, end_date: sent.end_date !== undefined ? sent.end_date : before?.end_date };
  const datesChange = !!before && !sameDates(before, dates);

  // "X instead" (batch live 35895 c): the family corrected this trip's destination. The same copy switches, keeping who, from,
  // budgets, kinds and sites; the old place's options, things to do, must-dos and near go. Never a trip with bookings.
  const replace = (input as Record<string, unknown> | null)?.replace === true;
  let switching = false;
  if (placeChanges || datesChange) {
    const holds = tripHolds(kit);
    if (holds && replace) {
      if (holds === "bookings") {
        return { ok: false, say: `This Trip Planner has bookings for ${oldPlace ?? "its trip"}, so it can't switch to ${newPlace ?? "other dates"}. Ask whether ${newPlace ?? "that"} is a second plan to compare: then make it its own Trip Planner with member_choose_help { app: "trip-planner", new_copy: true, name }.` };
      }
      switching = true;
    } else if (holds) {
      const when = before?.start_date && before?.end_date ? `, ${shortDate(before.start_date)}–${shortDate(before.end_date)}` : "";
      const other = placeChanges ? newPlace : dates.start_date && dates.end_date ? `${shortDate(dates.start_date)}–${shortDate(dates.end_date)}` : "That";
      return {
        ok: false, code: "OTHER_TRIP",
        say: holds === "bookings"
          ? `This Trip Planner is for ${oldPlace ?? "another trip"}${when} and already has ${holds}. ${other} is another trip: make it its own Trip Planner with member_choose_help { app: "trip-planner", new_copy: true, name }, named for that trip the way a person would (such as "${other} trip", never "Trip Planner"), and save the brief there.`
          // No bookings yet: "X instead" switches this copy (batch live 35895 c); a comparison is a second copy.
          : `This Trip Planner is for ${oldPlace ?? "another trip"}${when} and already has ${holds}. If the family switched this trip to ${other} ("${other} instead"), send set_brief again with replace: true, then set_route for the new places. If ${other} is a second plan to compare, make it its own Trip Planner with member_choose_help { app: "trip-planner", new_copy: true, name }, named for that trip the way a person would (such as "${other} trip", never "Trip Planner"), and save the brief there. Not sure which: ask them once.`,
      };
    }
  }

  // A new place on a copy that holds nothing yet: a fresh brief, not the old one with a new place. A switch keeps the brief.
  const fresh = placeChanges && !!before?.place && !switching;
  if (switching) {
    for (const f of ["must_dos", "near"] as const) if (sent[f] === undefined) sent[f] = null;
  }
  const merged: Record<string, any> = { ...(before ?? {}) };
  const cleared: string[] = [];
  if (fresh) {
    for (const f of BRIEF_FIELDS) {
      if (f === "place" || sent[f] !== undefined) continue;
      const v = before![f];
      if (v != null && v !== "[]") cleared.push(FIELD_WORDS[f] ?? f);
      merged[f] = null;
      sent[f] = null;
    }
  }
  for (const [k, v] of Object.entries(sent)) {
    if (v === undefined) continue;
    merged[k] = v !== null && (JSON_FIELDS as readonly string[]).includes(k) ? JSON.stringify(v) : v;
  }
  if (merged.start_date && merged.end_date && merged.end_date < merged.start_date) return { ok: false, say: "The trip can't end before it starts." };
  // A start most of a year gone is the wrong year ("15 to 18 January" said in November saved as this January): refused, naming
  // the year it falls next. Recent past dates are left alone (a trip just back still reads its own dates).
  if (typeof sent.start_date === "string" && Date.parse(sent.start_date) < Date.now() - STALE_START_DAYS * 86_400_000) {
    const [y, m, d] = sent.start_date.split("-").map(Number);
    const next = new Date(Date.UTC(y + 1, m - 1, d));
    return { ok: false, say: `${shortDate(sent.start_date)} ${y} has passed. Did you mean ${shortDate(next.toISOString().slice(0, 10))} ${y + 1}? Save the dates in the year they fall next.` };
  }

  const patch: Record<string, any> = {};
  for (const k of Object.keys(sent)) if (sent[k] !== undefined) patch[k] = merged[k];
  const now = new Date().toISOString();
  let id: string;
  if (before) {
    id = before.id;
    kit.db.update(brief).set({ ...patch, updated_at: now, updated_by: by }).where(eq(brief.id, id)).run();
    kit.emitChange("brief", id, "update", by);
  } else {
    const row = kit.db.insert(brief).values({ ...patch, updated_by: by }).returning().get() as { id: string };
    id = row.id;
    kit.emitChange("brief", id, "insert", by);
  }
  if (switching) {
    // The old place's options and things to do go with it.
    const options = kit.db.delete(candidates).returning({ id: candidates.id }).all() as { id: string }[];
    for (const o of options) kit.emitChange("candidates", o.id, "delete", by);
    const gone = kit.db.delete(activities).returning({ id: activities.id }).all() as { id: string }[];
    for (const g of gone) kit.emitChange("activities", g.id, "delete", by);
    if (options.length) cleared.push("options for the old place");
    if (gone.length) cleared.push("things to do");
  }
  if (fresh) {
    // The things to do were for the old place (the samples too): the new place starts with none.
    const gone = kit.db.delete(activities).returning({ id: activities.id }).all() as { id: string }[];
    if (gone.length) {
      kit.db.run(sql`DELETE FROM _samples WHERE table_name = 'activities'`);
      cleared.push("things to do");
      for (const g of gone) kit.emitChange("activities", g.id, "delete", by);
    }
  }

  // A vague wish ("something fun to do together as a family", live run 5) names no place or thing: never an activity.
  const mustDos: string[] = (sent.must_dos ?? []).filter((m: string) => !vagueMustDo(m));
  if (mustDos.length) {
    const rows = kit.db.select().from(activities).all() as { id: string; name: string; status: string }[];
    const have = new Map(rows.map((a) => [a.name.toLowerCase(), a]));
    for (const name of mustDos) {
      const hit = have.get(name.toLowerCase());
      if (hit) {
        // A must-do the family names outranks a suggestion or a no.
        if (hit.status !== "approved") {
          kit.db.update(activities).set({ status: "approved", source: "family", updated_at: now, updated_by: by }).where(eq(activities.id, hit.id)).run();
          kit.emitChange("activities", hit.id, "update", by);
          hit.status = "approved";
        }
        continue;
      }
      const a = kit.db.insert(activities).values({ name, source: "family", status: "approved", updated_by: by }).returning().get() as { id: string };
      kit.emitChange("activities", a.id, "insert", by);
      have.set(name.toLowerCase(), { id: a.id, name, status: "approved" });
    }
  }

  const view = readBrief(kit as Pick<Kit, "db">)!;
  // `missing` is what a stay search needs; a travel search's list comes from missingForTravel.
  return { ok: true, said: summary(view), missing: missingForStay(view), ...(cleared.length ? { cleared } : {}) };
}
