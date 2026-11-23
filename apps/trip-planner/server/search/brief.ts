import { z } from "zod";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { brief, activities } from "./schema";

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
  flight_budget_per_person: num,
  stay_kinds: list(z.enum(["hotel", "homestay", "airbnb", "resort", "other"])),
  stay_sites: list(z.string().trim().min(1)),
  travel_sites: list(z.string().trim().min(1)),
  must_haves: list(z.enum(["free_cancellation", "kid_friendly", "pool", "breakfast", "elder_friendly"])),
  must_dos: list(z.string().trim().min(1)),
  from_place: z.string().trim().min(1).nullable().optional(),
  travel_modes: list(z.enum(["flight", "train"])),
});
export type BriefInput = z.infer<typeof BriefInput>;

const JSON_FIELDS = ["children_ages", "stay_kinds", "stay_sites", "travel_sites", "must_haves", "must_dos", "travel_modes"] as const;
const STAY_NEEDS = ["place", "start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"] as const;
const TRAVEL_NEEDS = ["from_place", "travel_modes", "flight_budget_per_person", "travel_sites"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

/** Merge the sent fields into the one brief row (null clears a field). */
export function setBrief(kit: Pick<Kit, "db" | "emitChange">, input: unknown, by: string):
  { ok: true; said: string; missing: string[] } | { ok: false; say: string } {
  const parsed = BriefInput.safeParse(input ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, say: i?.message && !/^Invalid/.test(i.message) ? i.message : `I can't use ${i?.path.join(".") || "that"} in the brief.` };
  }
  const sent = parsed.data as Record<string, any>;
  const before = kit.db.select().from(brief).limit(1).get() as Record<string, any> | undefined;
  const merged: Record<string, any> = { ...(before ?? {}) };
  for (const [k, v] of Object.entries(sent)) {
    if (v === undefined) continue;
    merged[k] = v !== null && (JSON_FIELDS as readonly string[]).includes(k) ? JSON.stringify(v) : v;
  }
  if (merged.start_date && merged.end_date && merged.end_date < merged.start_date) return { ok: false, say: "The trip can't end before it starts." };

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

  const mustDos: string[] = sent.must_dos ?? [];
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
  return { ok: true, said: summary(view), missing: missingForStay(view) };
}
