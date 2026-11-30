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
import { commit, dropSlot, getSlot, listLibrary, listSlotDays, mergeSlots, type Change } from "./slotStore";
import { personToRename, renamePerson } from "./profiles";
import { isBaseDish } from "./kinds";
import { addDays } from "./dates";
import { firstPlanDay } from "./setupStatus";
import { ruleImpact } from "./ruleImpact";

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

// ── Feedback that changes the meals themselves (lane C, staging run 29 Nov) ──

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The kinds of feedback item that change the meals or the people, not one planned meal. */
export const MEAL_CHANGE_KINDS = ["rename", "merge", "remove"] as const;
export const isMealChange = (x: Record<string, unknown>): boolean => (MEAL_CHANGE_KINDS as readonly unknown[]).includes(x.kind);

/** What the family said that changes the meals or the people, each acted on: a name corrected ("Son's name is Leo (not
 *  Lio)": the same person renamed everywhere, never a second one), two meals that are one ("you are repeating two lunch
 *  boxes… make one box for Leo": one kept, for him, the other off the plan), a meal they stop ("no need for the kid's
 *  tiffin"). Renames first, so the meals after them read the right names. What cannot be placed is asked, never dropped. */
export function applyMealChanges(db: Db, emit: Emit, items: Record<string, unknown>[], today: string, by: string): { changed: string[]; confirm: string[] } {
  const changed: string[] = [], confirm: string[] = [];
  const ordered = [...items.filter((x) => x.kind === "rename"), ...items.filter((x) => x.kind !== "rename" && isMealChange(x))];
  for (const x of ordered) {
    const said = str(x.words);
    commit(db, emit, (tx, ch) => {
      if (x.kind === "rename") {
        const name = str(x.name) || str(x.to);
        const who = name ? personToRename(tx, str(x.person) || str(x.from) || null, name) : null;
        const r = who ? renamePerson(tx, who, name, by, ch) : null;
        if (r) changed.push(`${r.from} is ${r.to} now`);
        else if (name && !peopleNames(tx).some((p) => same(p, name))) confirm.push(`Whose name is ${name}?`);
        return;
      }
      if (x.kind === "merge") {
        const who = str(x.who) ? forPerson(tx, str(x.who), by, ch, changed) : null;
        const r = mergeSlots(tx, strs(x.meals).length ? strs(x.meals) : strs(x.slots), { people: who ? [who] : undefined }, today, by, ch);
        if (r) changed.push(who ? `One box for ${who} now: ${r.kept}` : `Just ${r.kept} now, no more ${r.dropped.join(" or ")}`);
        else confirm.push(said ? `Which meals are the same: "${said}"?` : "Which meals are the same?");
        return;
      }
      const slot = getSlot(tx, str(x.slot) || str(x.meal));
      if (slot?.active && dropSlot(tx, slot.name, today, by, ch)) changed.push(`No more ${slot.name}`);
      else confirm.push(said ? `Which meal should I stop: "${said}"?` : "Which meal should I stop?");
    });
  }
  return { changed, confirm };
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const peopleNames = (db: Db): string[] => db.select({ name: people.name, active: people.active }).from(people).all().filter((p) => p.active !== 0).map((p) => p.name);
/** The person a meal is said to be for, as saved. Null when the name is no one's (the merge is asked about). */
function forPerson(tx: Db, who: string, _by: string, _ch: Change[], _changed: string[]): string | null {
  return peopleNames(tx).find((p) => same(p, who)) ?? null;
}

/** The days a "plan these days again" item is about ("can you update the plan for Monday to Wednesday also"): its dates, from
 *  today at the earliest; a date not said is the first or last day planned from today. Null when nothing is planned there. */
export function replanDays(db: Db, items: Record<string, unknown>[], today: string, now?: Date | string | null): { from: string; days: number } | null {
  const asks = items.filter((x) => x.kind === "replan");
  if (!asks.length) return null;
  const planned = listSlotDays(db, { from: today }).map((d) => d.date!).sort();
  const froms = asks.map((x) => str(x.from_date)).filter((d) => DATE.test(d)), tos = asks.map((x) => str(x.to_date)).filter((d) => DATE.test(d));
  let from = froms.sort()[0] ?? planned[0], to = tos.sort().at(-1) ?? planned.at(-1);
  if (!from || !to) return null;
  // The first day a plan may start, as for the first plan (today early in the day, else tomorrow). A day they name before it is
  // that weekday next week (run 15a: "what about Monday" said on a Monday afternoon planned that day's eaten lunch, never the
  // next Monday): the days from the first one on to it are planned.
  const floor = firstPlanDay(today, now ?? null);
  if (from < floor) {
    const next = addDays(from, 7 * Math.ceil((Date.parse(`${floor}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / (7 * 86_400_000)));
    ruleImpact({ stage: "feedback", rule: "feedback.replanFloor", quote: from, before: { from, to }, after: { from: floor, to: to < next ? next : to }, effect: "rescoped" });
    if (to < next) to = next;
    from = floor;
  }
  if (to < from) return null;
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
  return { from, days };
}
