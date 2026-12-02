// What the family said about planned dishes (plan_feedback): every answer of record_feedback, every rating of rate_dishes and
// every dish swapped out with set_slot_day is kept, one row each. When one dish is turned down (disliked, swapped out or never
// again) PROPOSE_AFTER times, the operation's answer carries `proposed_rule`: a plain question for the agent to ask the family
// once, and the call that keeps the dish out of the plan for good on a yes (rate_dishes with again: false). Asked once: the
// rows it counted are marked.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { people, plan_feedback } from "./db/schema";
import { AGAINST_KINDS, PROPOSE_AFTER, type FeedbackKind } from "./db/constants";
import { dishKey } from "./dishText";
import type { Db, Emit } from "./family";
import { commit, dropSlot, getSlot, listLibrary, mergeSlots, type Change } from "./slotStore";
import { personToRename, renamePerson } from "./profiles";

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

// ── Feedback that changes the meals themselves (lane C, staging run 29 Nov) ──

/** The facts a feedback message gives about the meals or the people (judge/planEdit.ts): no plan edit, each acted on here. */
export type MealFacts = { rename: { person: string; name: string; words: string }[]; merge: { meals: string[]; who: string; words: string }[];
  remove: { slot: string; words: string }[] };
/** What the family said that changes the meals or the people, each acted on: a name corrected ("Son's name is Leo (not
 *  Lio)": the same person renamed everywhere, never a second one), two meals that are one ("you are repeating two lunch
 *  boxes… make one box for Leo": one kept, for him, the other off the plan), a meal they stop ("no need for the kid's
 *  tiffin"). Renames first, so the meals after them read the right names. What cannot be placed is asked, never dropped. */
export function applyMealChanges(db: Db, emit: Emit, facts: MealFacts, today: string, by: string): { changed: string[]; confirm: string[] } {
  const changed: string[] = [], confirm: string[] = [];
  for (const x of facts.rename) commit(db, emit, (tx, ch) => {
    const who = personToRename(tx, x.person || null, x.name);
    const r = who ? renamePerson(tx, who, x.name, by, ch) : null;
    if (r) changed.push(`${r.from} is ${r.to} now`);
    else if (!peopleNames(tx).some((p) => same(p, x.name))) confirm.push(`Whose name is ${x.name}?`);
  });
  for (const x of facts.merge) commit(db, emit, (tx, ch) => {
    const who = x.who ? peopleNames(tx).find((p) => same(p, x.who)) ?? null : null;
    const r = mergeSlots(tx, x.meals, { people: who ? [who] : undefined }, today, by, ch);
    if (r) changed.push(who ? `One box for ${who} now: ${r.kept}` : `Just ${r.kept} now, no more ${r.dropped.join(" or ")}`);
    else confirm.push(x.words ? `Which meals are the same: "${x.words}"?` : "Which meals are the same?");
  });
  for (const x of facts.remove) commit(db, emit, (tx, ch) => {
    const slot = getSlot(tx, x.slot);
    if (slot?.active && dropSlot(tx, slot.name, today, by, ch)) changed.push(`No more ${slot.name}`);
    else confirm.push(x.words ? `Which meal should I stop: "${x.words}"?` : "Which meal should I stop?");
  });
  return { changed, confirm };
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const peopleNames = (db: Db): string[] => db.select({ name: people.name, active: people.active }).from(people).all().filter((p) => p.active !== 0).map((p) => p.name);
