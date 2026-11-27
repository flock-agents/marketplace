// The household's score profile in the database (design 07): read with the defaults for anything absent or not valid, and
// changed only through checked steps, each logged with what moved and the family's words.
import { asc, sql } from "drizzle-orm";
import { score_log, score_profile } from "../db/schema";
import type { Db, Emit } from "../family";
import { commit, type Change } from "../slotStore";
import { DEFAULT_PROFILE, profileErrors, stepProfile, type ProfileChange, type ScoreProfile } from "./profile";

const parse = (s: string | null | undefined): unknown => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
/** A stored profile over the defaults (a field it lacks takes the default); one that does not pass the checks: the defaults. */
function withDefaults(v: unknown): ScoreProfile {
  if (!v || typeof v !== "object") return DEFAULT_PROFILE;
  const p = { ...DEFAULT_PROFILE, ...(v as Partial<ScoreProfile>) };
  return profileErrors(p).length ? DEFAULT_PROFILE : p;
}
const row = (db: Db) => db.select().from(score_profile).orderBy(asc(score_profile.created_at)).limit(1).get();

/** The household's score profile; none saved: the defaults. */
export function getScoreProfile(db: Db): ScoreProfile {
  try { return withDefaults(parse(row(db)?.profile)); } catch { return DEFAULT_PROFILE; }
}

/** One logged change: what it was, what moved. */
export type Applied = { change: ProfileChange["change"]; moved: string[] };

/** Apply the family's changes in order, each one small checked step; each that moves something is saved and logged. */
export function applyProfileChanges(db: Db, emit: Emit, changes: ProfileChange[], by: string): Applied[] {
  if (!changes.length) return [];
  return commit(db, emit, (tx, ch) => {
    let p = getScoreProfile(tx);
    const out: Applied[] = [];
    for (const c of changes) {
      const step = stepProfile(p, c);
      if (!step.moved.length || profileErrors(step.profile).length) continue;
      p = step.profile;
      const json = JSON.stringify(p);
      const log = tx.insert(score_log).values({ change: c.change, moved: step.moved.join("; "), quote: c.quote ?? null, profile: json, updated_by: by }).returning().get();
      ch.push(["score_log", log.id, "insert", by]);
      out.push({ change: c.change, moved: step.moved });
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
