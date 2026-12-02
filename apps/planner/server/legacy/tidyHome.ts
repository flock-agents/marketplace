// The household kept tidy after every update (owner, 30 Nov: "Parents" kept beside Mohan and Uma): a group placeholder
// whose people are named becomes those people, one person in two rows is one, and what belongs to no one is gone. Structure
// only, every step logged (rule impact).
import { eq } from "drizzle-orm";
import { house as house_t, people as people_t, profiles as profiles_t, stays as stays_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import { getProfile, rederive, renamePerson, saveProfile, type DietProfile } from "./profiles";
import { addRule, listRules, listSlots, removeRule, updateRule, upsertSlot, type Change, type Rule, type RuleInput } from "./slotStore";
import { ruleImpact } from "./ruleImpact";
import { meaningOf } from "./ruleScope";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const list = (v: string | null): string[] => { try { const x = JSON.parse(v ?? "[]"); return Array.isArray(x) ? x : []; } catch { return []; } };
const uniq = (xs: string[]) => xs.filter((x, i) => xs.findIndex((y) => same(x, y)) === i);
const now = () => new Date().toISOString();

/** A group placeholder ("Parents") named as its people ("my parents are Mohan and Uma"): the first takes its place (renamed
 *  or merged), each other one gets what it had (its rules, its profile, its stays, its place in rules kept to who is here). */
export function foldGroup(tx: Db, from: string, members: string[], by: string, changes: Change[]): boolean {
  const row = tx.select().from(people_t).all().find((p) => same(p.name, from));
  const names = uniq(members.filter((m) => !same(m, from)));
  if (!row || !names.length) return false;
  const rules = listRules(tx).filter((r) => !r.source && r.who && same(r.who, from));
  const profile = getProfile(tx, from);
  const [first, ...rest] = names;
  renamePerson(tx, from, first, by, changes);
  recordFold(tx, from, names, by, changes);
  for (const m of rest) {
    for (const r of rules) addRule(tx, { ...ruleInput(r), who: m }, by, changes);
    if (profile && !getProfile(tx, m)) saveProfile(tx, { ...(profile as DietProfile), who: m }, by, changes);
  }
  // Rules kept to who is here and stays: every one of them, never the first alone.
  const withAll = (xs: string[]) => (xs.some((x) => same(x, first)) ? uniq([...xs, ...rest]) : xs);
  for (const r of listRules(tx)) if (r.when_present?.some((x) => same(x, first)) && !rest.every((m) => r.when_present!.some((x) => same(x, m))))
    updateRule(tx, r.id, { when_present: withAll(r.when_present) }, by, changes);
  for (const s of tx.select().from(stays_t).all()) {
    const who = list(s.who);
    if (!who.some((x) => same(x, first)) || rest.every((m) => who.some((x) => same(x, m)))) continue;
    tx.update(stays_t).set({ who: JSON.stringify(withAll(who)), updated_at: now(), updated_by: by }).where(eq(stays_t.id, s.id)).run();
    changes.push(["stays", s.id, "update", by]);
  }
  ruleImpact({ stage: "update", rule: "tidyHome.foldGroup", quote: from, before: from, after: names, effect: "changed" });
  return true;
}

/** A rule as its input, for a copy of it. */
function ruleInput(r: Rule): RuleInput {
  const { id: _i, created_at: _c, updated_at: _u, updated_by: _b, ...rest } = r as Rule & { created_at?: string; updated_at?: string; updated_by?: string };
  return rest as RuleInput;
}

/** One pass of tidying, silent (logged only): a person no longer in the house (removed) leaves no rows behind (their profile,
 *  their own rules, their place in rules kept to who is here, their stays, a box or add-on only for them), and a rule said twice
 *  is one. Never by spelling: who is one person is the read's word (same_as, of: update.ts). Returns what it did, in words. */
/** The groups folded into their people ("Grandparents" are their two names), kept on the house, by the group's word: a rule said
 *  later in the group's word ("no eggs when they are here", kept to "Parents") holds for its people. */
const stateOf = (tx: Db): Record<string, unknown> => { try { const v = JSON.parse(getHouse(tx).setup_state ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
export const foldsOf = (tx: Db): Record<string, string[]> => { const f = stateOf(tx).group_folds; return f && typeof f === "object" ? f as Record<string, string[]> : {}; };
function recordFold(tx: Db, from: string, names: string[], by: string, changes: Change[]): void {
  const h = getHouse(tx), state = stateOf(tx);
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, group_folds: { ...foldsOf(tx), [from.trim().toLowerCase()]: names } }), updated_at: now(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}
/** A rule kept to who is here, or of one person, in a folded group's word: its people now (never a name no one has). */
function resolveFolded(tx: Db, by: string, changes: Change[]): string[] {
  const folds = foldsOf(tx), people = tx.select().from(people_t).all().map((p) => p.name);
  const membersOf = (n: string) => (people.some((p) => same(p, n)) ? null : folds[n.trim().toLowerCase()] ?? null);
  const done: string[] = [];
  for (const r of listRules(tx)) {
    const present = r.when_present?.some((x) => !!membersOf(x)) ? uniq(r.when_present.flatMap((x) => membersOf(x) ?? [x])) : null;
    const group = r.who ? membersOf(r.who) : null;
    if (!present && !group) continue;
    updateRule(tx, r.id, { ...(present ? { when_present: present } : {}), ...(group ? { who: group[0] } : {}) }, by, changes);
    if (group) for (const m of group.slice(1)) addRule(tx, { ...ruleInput(r), ...(present ? { when_present: present } : {}), who: m }, by, changes);
    ruleImpact({ stage: "update", rule: "tidyHome.foldedGroup", quote: r.quote, before: { who: r.who, when_present: r.when_present }, after: { who: group ?? r.who, when_present: present ?? r.when_present }, effect: "rescoped" });
    done.push(`${r.quote}: ${(group ?? present)!.join(" and ")}`);
  }
  return done;
}

export function tidyHome(tx: Db, by: string, changes: Change[]): string[] {
  const done: string[] = resolveFolded(tx, by, changes);
  // One rule, two rows (the same meaning: who, what, foods, meals, days, dates, who it waits for): the first kept.
  const meaning = (r: Rule) => meaningOf(r as never);
  const seen = new Set<string>();
  for (const r of listRules(tx).filter((x) => !x.source)) {
    const k = meaning(r);
    if (seen.has(k)) { removeRule(tx, r.id, by, changes); done.push(`rule said twice: ${r.quote}`); continue; }
    seen.add(k);
  }
  // One person, one meal of their own for a meal: a second slot of the same people for the same meal on the same days (a
  // "lunch" beside their tiffin) goes (round 13).
  const own = listSlots(tx).filter((x) => x.kind !== "main" && x.usual_people.length);
  const mealOf = (x: (typeof own)[number]) => (x.kind === "addon" ? x.addon_of ?? "" : String(x.order));
  for (const [i, b] of own.entries()) {
    const twin = own.slice(0, i).find((a) => a.kind === b.kind && same(mealOf(a), mealOf(b)) && a.usual_people.length === b.usual_people.length
      && a.usual_people.every((p) => b.usual_people.some((q) => same(p, q))) && (!a.days.length || !b.days.length || a.days.some((dd) => b.days.includes(dd))));
    if (!twin) continue;
    // The one kept to more days (the box said for the school week) stays; the other goes.
    const [keep, drop] = (b.days.length || 7) > (twin.days.length || 7) ? [b, twin] : [twin, b];
    upsertSlot(tx, { name: drop.name, active: false }, by, changes);
    done.push(`${drop.name}: one meal with ${keep.name}`);
  }
  // Removed people: nothing of theirs is left.
  const rows = tx.select().from(people_t).all();
  const gone = rows.filter((p) => p.active === 0).map((p) => p.name);
  // Only who was removed: a word not saved as anyone ("my parents" in a rule kept to them) is never taken for gone.
  const goneOrUnknown = (n: string) => gone.some((g) => same(g, n));
  for (const r of listRules(tx)) {
    if (r.source) continue;
    if (r.who && gone.some((g) => same(g, r.who!))) { removeRule(tx, r.id, by, changes); done.push(`rule of ${r.who} removed`); continue; }
    if (!r.when_present?.length) continue;
    const left = r.when_present.filter((w) => !goneOrUnknown(w));
    if (left.length === r.when_present.length) continue;
    // A rule that waits for no one left would hold every day: it goes with them.
    if (!left.length) { removeRule(tx, r.id, by, changes); done.push(`rule kept to ${r.when_present.join(", ")} removed`); }
    else { updateRule(tx, r.id, { when_present: left }, by, changes); done.push(`rule kept to ${left.join(", ")}`); }
  }
  for (const s of tx.select().from(stays_t).all()) {
    const who = list(s.who), left = who.filter((w) => !goneOrUnknown(w));
    if (left.length === who.length) continue;
    if (!left.length) { tx.delete(stays_t).where(eq(stays_t.id, s.id)).run(); changes.push(["stays", s.id, "delete", by]); done.push(`stay of ${who.join(", ")} removed`); }
    else { tx.update(stays_t).set({ who: JSON.stringify(left), updated_at: now(), updated_by: by }).where(eq(stays_t.id, s.id)).run(); changes.push(["stays", s.id, "update", by]); }
  }
  for (const s of listSlots(tx)) {
    if (s.kind === "main" || !s.usual_people.length) continue;
    const left = s.usual_people.filter((w) => !goneOrUnknown(w));
    if (left.length === s.usual_people.length) continue;
    if (!left.length) { upsertSlot(tx, { name: s.name, active: false }, by, changes); done.push(`${s.name} removed`); }
    else upsertSlot(tx, { name: s.name, usual_people: left }, by, changes);
  }
  for (const g of gone) {
    const p = tx.select().from(profiles_t).all().find((x) => same(x.who, g));
    if (p) { tx.delete(profiles_t).where(eq(profiles_t.id, p.id)).run(); changes.push(["profiles", p.id, "delete", by]); }
    const row = rows.find((x) => same(x.name, g))!;
    tx.delete(people_t).where(eq(people_t.id, row.id)).run();
    changes.push(["people", row.id, "delete", by]);
    done.push(`${g} removed`);
  }
  if (gone.length) rederive(tx, by, changes);
  for (const d of done) ruleImpact({ stage: "update", rule: "tidyHome", quote: d, before: null, after: null, effect: "dropped" });
  return done;
}
