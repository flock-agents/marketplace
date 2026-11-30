// The household's score profile in the database (design 07): read with the defaults for anything absent or not valid, and
// changed only through checked steps, each logged with what moved and the family's words.
import { asc, sql } from "drizzle-orm";
import { score_log, score_profile } from "../db/schema";
import type { Db, Emit } from "../family";
import { commit, type Change } from "../slotStore";
import { CUTOFF_STEP, DEFAULT_PROFILE, profileErrors, SITUATIONS_MAX, stepProfile, WEIGHT_STEP, type ProfileChange, type ScoreProfile, type Situation } from "./profile";

const parse = (s: string | null | undefined): unknown => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
/** A stored profile over the defaults (a field it lacks takes the default); one that does not pass the checks: the defaults. */
function withDefaults(v: unknown): ScoreProfile {
  if (!v || typeof v !== "object") return DEFAULT_PROFILE;
  const stored = v as Partial<ScoreProfile>;
  // A factor added in a later version counts at its default weight in a profile saved before it (round 16: dish_repeat).
  const factors = stored.factors && typeof stored.factors === "object"
    ? Object.fromEntries(Object.entries(DEFAULT_PROFILE.factors).map(([k, d]) => [k, { ...d, ...((stored.factors as Record<string, object>)[k] ?? {}) }])) as ScoreProfile["factors"]
    : DEFAULT_PROFILE.factors;
  const p = { ...DEFAULT_PROFILE, ...stored, factors };
  return profileErrors(p).length ? DEFAULT_PROFILE : p;
}
const row = (db: Db) => db.select().from(score_profile).orderBy(asc(score_profile.created_at)).limit(1).get();

/** The household's score profile; none saved: the defaults. */
export function getScoreProfile(db: Db): ScoreProfile {
  try { return withDefaults(parse(row(db)?.profile)); } catch { return DEFAULT_PROFILE; }
}

/** One logged change: the change as read, and what moved. */
export type Applied = ProfileChange & { moved: string[] };

const sitKey = (x: Pick<Situation, "slot" | "days" | "cook" | "kind">) => JSON.stringify([x.slot.toLowerCase(), [...x.days].sort(), x.cook ?? null, x.kind ?? null]);
export const situationSaid = (x: Pick<Situation, "slot" | "days" | "cook" | "kind">) => `${x.slot} ${x.days.join(",")}${x.cook ? ` (${x.cook})` : ""}${x.kind ? ` on ${x.kind} days` : ""}`;
/** The situations asked about now (a meal kept far below its Ease bar, asked once): kept on the profile, so the same situation
 *  is never asked again; each logged. */
export function recordSituations(db: Db, emit: Emit, asked: Situation[], by: string): void {
  if (!asked.length) return;
  commit(db, emit, (tx, ch) => {
    const p = getScoreProfile(tx), had = p.situations ?? [];
    const next = [...had.filter((x) => !asked.some((y) => sitKey(y) === sitKey(x))), ...asked.map((y) => ({ ...(had.find((x) => sitKey(x) === sitKey(y)) ?? {}), ...y }))].slice(-SITUATIONS_MAX);
    const profile = { ...p, situations: next };
    if (profileErrors(profile).length) return;
    const json = JSON.stringify(profile);
    for (const y of asked) {
      const log = tx.insert(score_log).values({ change: "situation_asked", moved: `asked about ${situationSaid(y)}: ease ${y.asked?.ease}, about ${y.asked?.minutes} min`, quote: null, profile: json, updated_by: by }).returning().get();
      ch.push(["score_log", log.id, "insert", by]);
    }
    saveProfile(tx, json, by, ch);
  });
}
/** Where a change of how much cooking is fine holds: a meal's situation (round 16), when the change is the answer to the
 *  question asked about it, or names its meal and day; else null (the household's own step). `scopeOf`: who cooks that meal
 *  that day and the exception kind there. */
function situationFor(p: ScoreProfile, c: ProfileChange, scopeOf?: (slot: string, day: string) => { cook: string | null; kind: string | null }): Situation | null {
  if (!["too_much_work", "happy_to_cook_more", "person_fine"].includes(c.change)) return null;
  const fits = (x: Situation) => (!c.slot || x.slot.toLowerCase() === c.slot.toLowerCase()) && (!c.day || x.days.includes(c.day));
  // The question asked about a meal and not yet answered: the answer is about it.
  const open = [...(p.situations ?? [])].filter((x) => x.asked && !x.quote && fits(x)).sort((a, b) => (b.asked!.at > a.asked!.at ? 1 : -1))[0];
  if (open) return open;
  if (c.change === "person_fine" || !c.slot || !c.day || !scopeOf) return null;
  const scope = scopeOf(c.slot, c.day);
  return (p.situations ?? []).find((x) => x.slot.toLowerCase() === c.slot!.toLowerCase() && x.days.includes(c.day!) && x.cook === scope.cook && x.kind === scope.kind)
    ?? { slot: c.slot, days: [c.day], cook: scope.cook, kind: scope.kind };
}
/** A situation learned from the family's words: fine as it is (its Ease bar just below the meal they accepted), or too much
 *  (Ease weighs more there and its bar is a step higher). The household's other meals keep their settings. */
function learnSituation(p: ScoreProfile, x: Situation, c: ProfileChange): { profile: ScoreProfile; moved: string } {
  const was = x.ease_cutoff ?? p.ease_cutoff;
  const fine = c.change !== "too_much_work";
  const next: Situation = fine
    ? { ...x, ease_cutoff: Math.max(0, Math.floor(((x.asked?.ease ?? was) - 0.5) * 2) / 2), quote: c.quote ?? "fine as it is" }
    : { ...x, ease_cutoff: Math.min(7, was + CUTOFF_STEP), ease_weight: (x.ease_weight ?? 0) + WEIGHT_STEP, quote: c.quote ?? "too much work" };
  const situations = [...(p.situations ?? []).filter((y) => sitKey(y) !== sitKey(x)), next].slice(-SITUATIONS_MAX);
  return { profile: { ...p, situations }, moved: `${situationSaid(x)}: ease bar ${was} → ${next.ease_cutoff}${next.ease_weight ? `, ease weight +${next.ease_weight}` : ""}` };
}

/** Apply the family's changes in order, each one small checked step; each that moves something is saved and logged. A change of
 *  how much cooking is fine that answers a meal's question, or names its meal and day, is learned for that situation only. */
export function applyProfileChanges(db: Db, emit: Emit, changes: ProfileChange[], by: string, scopeOf?: (slot: string, day: string) => { cook: string | null; kind: string | null }): Applied[] {
  if (!changes.length) return [];
  return commit(db, emit, (tx, ch) => {
    let p = getScoreProfile(tx);
    const out: Applied[] = [];
    for (const c of changes) {
      const sit = situationFor(p, c, scopeOf);
      const step = sit ? (() => { const l = learnSituation(p, sit, c); return { profile: l.profile, moved: [l.moved] }; })() : stepProfile(p, c);
      if (!step.moved.length || profileErrors(step.profile).length) continue;
      p = step.profile;
      const json = JSON.stringify(p);
      const log = tx.insert(score_log).values({ change: c.change, moved: step.moved.join("; "), quote: c.quote ?? null, profile: json, updated_by: by }).returning().get();
      ch.push(["score_log", log.id, "insert", by]);
      out.push({ ...c, moved: step.moved });
    }
    if (out.length) saveProfile(tx, JSON.stringify(p), by, ch);
    return out;
  });
}
function saveProfile(tx: Db, json: string, by: string, ch: Change[]): void {
  const had = row(tx);
  if (had) { tx.update(score_profile).set({ profile: json, updated_by: by, updated_at: new Date().toISOString() }).run(); ch.push(["score_profile", had.id, "update", by]); return; }
  const made = tx.insert(score_profile).values({ profile: json, updated_by: by }).returning().get();
  ch.push(["score_profile", made.id, "insert", by]);
}

/** The change log, oldest first. */
export const scoreLog = (db: Db) => db.select().from(score_log).orderBy(asc(score_log.created_at), sql`rowid`).all();
