// How long a cook's visit takes (owner, round 16: the cook's time is the model's estimate, not a sum): the meals made in one go
// (a cook's morning: breakfast, the boxes and lunch; the family's dinner) estimated together by the model, with what runs in
// parallel and the rough work of each dish (blocks.ts) as context; minutes and a one-line why, kept on the house by the visit
// and its dishes. A visit not estimated (or a call that failed, logged) keeps the summed minutes. Checked: within a fair range
// of the summed minutes, so a bad estimate never makes a visit free or endless.
import { eq } from "drizzle-orm";
import { house as house_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import type { Change } from "./slotStore";

export type VisitEstimate = { minutes: number; why: string };
/** The share of the summed minutes an estimate may come to, at least and at most. */
export const VISIT_LEAST = 0.3, VISIT_MOST = 1.5;

/** A visit's key: who cooks and their time, and its dishes (by their ids, sorted). */
export const visitKey = (group: string, minutes: number, dishIds: string[]): string => `${group}|${minutes}|${[...dishIds].sort().join("+")}`;

export const VISIT_SCHEMA = { type: "object", required: ["visits"], properties: { visits: { type: "array", items: { type: "object", required: ["key", "minutes"],
  properties: { key: { type: "string" }, minutes: { type: "number" }, why: { type: "string" } } } } } };
export const VISIT_SYSTEM = [
  "For each cooking session given (one cook's visit, or the family cooking one meal time), estimate the minutes a home cook in an Indian kitchen needs to make all of its dishes together: what can run at the same time (rice in the cooker while the sabzi cooks), what is shared (one dough, one batter), the rough work of each. Answer with JSON only: { visits: [{ key, minutes, why }] }, every session given, its key exactly as given.",
  "minutes: a whole number; why: one short line (what takes the time).",
].join("\n");

/** An estimate as answered, checked against the summed minutes; null when not in shape. */
export function checkedVisit(x: unknown, summed: number): VisitEstimate | null {
  const o = x && typeof x === "object" ? (x as Record<string, unknown>) : null;
  if (!o || typeof o.minutes !== "number" || !Number.isFinite(o.minutes)) return null;
  const minutes = Math.round(Math.min(Math.max(o.minutes, Math.max(5, VISIT_LEAST * summed)), Math.max(10, VISIT_MOST * summed)));
  return { minutes, why: typeof o.why === "string" ? o.why.trim().slice(0, 160) : "" };
}

const stateOf = (db: Db): Record<string, unknown> => { try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s === "object" ? s : {}; } catch { return {}; } };
/** The visits estimated before, by key (the newest kept, at most VISITS_KEPT). */
const VISITS_KEPT = 400;
export function listVisits(db: Db): Map<string, VisitEstimate> {
  const v = stateOf(db).visit_minutes;
  return new Map(v && typeof v === "object" ? Object.entries(v as Record<string, VisitEstimate>).filter(([, x]) => x && typeof x.minutes === "number") : []);
}
export function saveVisits(tx: Db, add: Map<string, VisitEstimate>, by: string, changes: Change[]): void {
  if (!add.size) return;
  const h = getHouse(tx), state = stateOf(tx), had = state.visit_minutes && typeof state.visit_minutes === "object" ? state.visit_minutes as Record<string, VisitEstimate> : {};
  const all = Object.entries({ ...had, ...Object.fromEntries(add) }).slice(-VISITS_KEPT);
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, visit_minutes: Object.fromEntries(all) }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}
