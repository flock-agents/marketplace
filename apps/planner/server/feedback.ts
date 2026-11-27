// What the family said about planned dishes (plan_feedback): every answer of record_feedback, every rating of rate_dishes and
// every dish swapped out with set_slot_day is kept, one row each. When one dish is turned down (disliked, swapped out or never
// again) PROPOSE_AFTER times, the operation's answer carries `proposed_rule`: a plain question for the agent to ask the family
// once, and the call that keeps the dish out of the plan for good on a yes (rate_dishes with again: false). Asked once: the
// rows it counted are marked.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { plan_feedback } from "./db/schema";
import { AGAINST_KINDS, PROPOSE_AFTER, type FeedbackKind } from "./db/constants";
import { dishKey } from "./dishText";
import type { Db } from "./family";
import { listLibrary, type Change } from "./slotStore";
import { isBaseDish } from "./kinds";

export type FeedbackEntry = { date: string | null; slot: string | null; dish: string; kind: FeedbackKind; to?: string | null; who?: string | null; quote?: string | null };
/** A rule worth asking about: the question, and the call to make on a yes. */
export type ProposedRule = { dish: string; times: number; who: string | null; say: string; op: "rate_dishes";
  body: { ratings: { dish: string; rating: "didnt_work"; again: false; said_by?: string }[] } };

/** Keep what was said, one row an entry. */
export function recordFeedback(tx: Db, entries: FeedbackEntry[], by: string, changes: Change[]): void {
  for (const e of entries) {
    const row = tx.insert(plan_feedback).values({ date: e.date, slot: e.slot, dish: e.dish.trim(), kind: e.kind, to: e.to ?? null, who: e.who ?? null,
      quote: e.quote ?? null, updated_by: by }).returning().get();
    changes.push(["plan_feedback", row.id, "insert", by]);
  }
}

/** The rows that turned a dish down and were not yet counted in a question. */
function againstRows(db: Db, dish: string) {
  return db.select().from(plan_feedback).where(and(sql`lower(trim(${plan_feedback.dish})) = ${dishKey(dish)}`, inArray(plan_feedback.kind, [...AGAINST_KINDS]),
    eq(plan_feedback.proposed, 0))).orderBy(asc(plan_feedback.created_at), sql`rowid`).all();
}

/** The question for the first of these dishes turned down PROPOSE_AFTER times or more (and not already kept out of the plan), as
 *  the answer's `proposed_rule`; the rows counted are marked so it is asked once. One question at a time. */
export function proposeRule(tx: Db, dishes: string[], by: string, changes: Change[]): { proposed_rule?: ProposedRule } {
  for (const dish of [...new Map(dishes.map((d) => [dishKey(d), d.trim()])).values()]) {
    if (listLibrary(tx, { names: [dish] }).some((r) => r.disliked)) continue;
    const rows = againstRows(tx, dish);
    if (rows.length < PROPOSE_AFTER) continue;
    const people = [...new Set(rows.map((r) => r.who?.trim()).filter((w): w is string => !!w))];
    const who = people.length === 1 && rows.every((r) => r.who) ? people[0] : null;
    for (const r of rows) {
      tx.update(plan_feedback).set({ proposed: 1, updated_at: new Date().toISOString(), updated_by: by }).where(eq(plan_feedback.id, r.id)).run();
      changes.push(["plan_feedback", r.id, "update", by]);
    }
    return { proposed_rule: { dish, times: rows.length, who, say: `Should I stop planning ${dish}?`, op: "rate_dishes",
      body: { ratings: [{ dish, rating: "didnt_work", again: false, ...(who ? { said_by: who } : {}) }] } } };
  }
  return {};
}

/** The plate a named swap makes ("swap the mixed dal for sambar and rice"): the dish swapped out gives way, in its place, to the
 *  dishes they named, and so does the plate's rice or bread when they name another; every other dish stays. The dish not on
 *  the plate: the meal is what they named. */
export function swappedPlate(plate: string[], out: string, into: string[]): string[] {
  if (!plate.some((d) => dishKey(d) === dishKey(out))) return into;
  const newBase = into.some(isBaseDish);
  const gives = (d: string) => (newBase && isBaseDish(d)) || into.some((n) => dishKey(n) === dishKey(d));
  return plate.flatMap((d) => (dishKey(d) === dishKey(out) ? into : gives(d) ? [] : [d]));
}
