// The Butler's one write path for what the family says about food (design 03 "Proposed flow", "After setup"): update, and the
// setup's plan and feedback around it. The Butler talks and passes the family's words on; the Meal Planner alone structures,
// stores, checks and plans.
//
//   update { updates?: [{ topic?, who?, words, source?: chat | memory | household }], chat?: [{ id, who, text }], butler? }
//     1. Chat ids already read are skipped (idempotent); lines from a read that failed are kept and read again first. Calls
//        that come while one is reading are read together, in one read, once it is done (batchedUpdate).
//     2. One read of the new lines only (planner 4.5, readPrompt.ts): the saved household in short, the last few lines before
//        them, the setup's open questions and, after setup, the changes held for a question. It answers a change set (add /
//        change / remove, each with the family's words), questions when unsure, and after setup the lines to hold (a must, or
//        unclear whether for a while or for good) and the waiting changes a new line answers. The same read during setup and
//        after it: a week-2 message costs what a week-1 message does.
//     3. Code checks the shape and applies it (read.ts, saveRead); a new dish no catalog item answers and the read gave no
//        contents for is read for them once more. The rules a profile means are derived by code (profiles.ts).
//     4. Answers { saved, gaps (at most 3, ranked, the status's), confirm, changed } and, after setup, the affected meals only
//        planned again ({ meals, message }). A read that fails or runs out of time answers { not_read_yet: true } and the last
//        good gaps; nothing is lost.
//   plan { from?, days? }: the first plan, 3 days from tomorrow (make_plan from a date).
//   feedback { words, who?, chat? }: what the family said about the plan. One read edits the plan (judge/planEdit.ts): the meals
//     to change, what to remember (through update), the points that need no change with why, at most one question, and the
//     facts that are no edit; code reads what it notices about the edits, saves them (planEdits.ts) and plans again what they
//     made worse.
import { useHouseholdCatalog } from "./householdCatalog";
import type { Context, Hono } from "hono";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { house as house_t, library as library_t, people as people_t, rules as rules_t, slot_days } from "./db/schema";
import { addDays, mondayOf, saidDates, todayStr, weekdayLong, weekdayOf } from "./dates";
import { getHouse, houseView, isObject, list, refuse, writeRoutes, type Db, type Emit } from "./family";
import { READ_MAX_TOKENS, type ModelCall, type ModelRequest, type ModelResult, type ModelTask } from "./model";
import { containsRead, daysOf, householdOf as householdFacts, placePerson, plainWords, renamePlaceholder, ruleSaid, transcriptLines, WHO_ASK, withNamed, withPlannerPeople } from "./setup";
import { foldGroup, tidyHome } from "./tidyHome";
import { migratePlates, packedOn, platesOf, restorePlates } from "./plates";
import { SCORE_DAYS_MAX, scorePlan } from "./score/scorePlan";
import { noticedMatters } from "./repair";
import { FLEX_MIN, PERSON_MIN } from "./score/profile";
import { applyHousehold, categoryName, dayWordsIn, personIn, quoted, quotedItems, recentOf, savedState, seedHome, storeAsks } from "./read";
import { READ_SCHEMA, readSystem } from "./readPrompt";
import { checkFacts } from "./factChecks";
import { done, firstPlanFrom, handOutPlate, readSnapshot, setupStatus, FIRST_PLAN_DAYS, mergeWho, type Missing } from "./setupStatus";
import { savePlan } from "./route/savePoint";
import { keyOf, scopeOf, type MealRef } from "./route/scope";
import { commit, getLibraryDish, getSlot, removeRule, listLibrary, listRules, listSlotDays, listSlots, upsertLibrary, type Change, type LibraryDish, type Rule, type SlotDay } from "./slotStore";
import { catalogDishId, catalogKind, isItemsPart, isKindPart, matchDish, norm, PLANNER_READ_TAGS, suggestable, type MealTemplate, type TemplatePart } from "./kinds";
import { dishKey } from "./dishText";
import { changedMeals, houseCuisines } from "./makePlan";
import { PORTION_WORDS, syncAges, changedFields, checkProfile, getProfile, HOUSE, isHouseWord, listProfiles, listStays, rederive, renamePerson, savePerson, saveProfile, saveStay,
  stayDates, type DietProfile, type Said } from "./profiles";
import { foodWordsIn, resolveTargets } from "./targets";
import { meaningOf, saysNoFood } from "./ruleScope";
import { dataLog, ruleImpact } from "./ruleImpact";
import { dishBreaksAt, fillIngredients, peopleAt, replan, replannable, staleSlotDays, type ChangeDeps, type NamedMeal, type Replanned } from "./changes";
import { ruleHolds, slotDayKey } from "./planDays";
import { datesOf, holdsOn, listExceptions } from "./exceptions";
import { applyMealChanges, recordFeedback } from "./feedback";
import { changeMessage, joinChanges, weekLink, type ChangeText } from "./messages";
import { askKey, asksOf, closeAsked, closeAsks, markAsked, markRead, openAsks, patchUpdateState, readKeys, recordAsks, updateState, type ChatLine, type Gap, type Held, type NewAsk, type UpdateState } from "./updateState";
import { APP_NAMES, type SaidSource } from "./db/constants";
import { styleSaid } from "./score/feedback";
import { applyProfileChanges, getScoreProfile } from "./score/profileStore";
import { readPlanStyle } from "./score/setupStyle";
import { carriesPlan, markConfirmed, markShown, pendingAnswer, pendingRange, type SetupRange } from "./setupRanges";
import { settingUp } from "./planRange";
import { planEditRequest, readPlanEdit, type PlanEdit, type PlanEditAnswer, type PlanEditInput } from "./judge/planEdit";
import { actionPlanRequest, doneCheckRequest, readActionPlan, readDoneCheck, type ActionPoint, type PointOutcome } from "./judge/feedbackPlan";
import { actionPlanInput, datesText, doneCheckInput, editContext, mealId, mealOfId, newFindings, planScopeFindings, pointMeals, readEdits, saveEdits, type CheckedEdit,
  type EditContext } from "./planEdits";
import { findingTexts } from "./judge/findings";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** At most this many questions go back to the Butler at a time (2 to 3 per message: design 02 principle 6). */
export const ASK_MAX = 3;
/** How long a read may take before the answer is "not read yet" (Flock waits 3 minutes for an operation). */
export const READ_MS = 150_000;
/** The tier of update's one read of the new lines (owner, exp.9: the best model for every update cost too much). */
export const UPDATE_READ_TIER: ModelRequest["tier"] = "balanced";
const BUTLERS = ["butler", "assistant", "flock", "q"];

// ── The reads ──

async function withDeadline(p: Promise<ModelResult>, ms: number): Promise<ModelResult> {
  if (ms <= 0) return { ok: false, code: "timeout", message: "the read took too long" };
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ModelResult>((r) => { t = setTimeout(() => r({ ok: false, code: "timeout", message: "the read took too long" }), ms); });
  try { return await Promise.race([p.catch((e) => ({ ok: false as const, code: "unavailable" as const, message: String(e) })), late]); } finally { clearTimeout(t); }
}
/** A second try starts only with this much of the read's time left. */
const RETRY_FLOOR_MS = 30_000;
/** One structured read inside `ms`, with room for its answer (READ_MAX_TOKENS); an answer with no JSON (reasoning only, empty)
 *  is asked once more while RETRY_FLOOR_MS is left. */
async function readJson(model: ModelCall, req: Omit<ModelRequest, "maxTokens">, ms: number): Promise<ModelResult> {
  const until = Date.now() + ms;
  const ask = () => withDeadline(model({ ...req, maxTokens: READ_MAX_TOKENS }), until - Date.now());
  const r = await ask();
  return !r.ok && r.code === "invalid_output" && until - Date.now() >= RETRY_FLOOR_MS ? ask() : r;
}

// ── The lines ──

/** A line of this pass: a chat line, or an update the Butler sent (no id: keyed by its words). */
type Line = { key: string; q: boolean; who: string | null; text: string; source: SaidSource; confirmed: boolean;
  /** The family's answer released it: a question about it was asked and answered (a must may change then). */ answered?: boolean };
const updKey = (who: string | null, words: string) => `u:${plainWords(`${who ?? ""} ${words}`)}`;
/** Was a line sent as an update (keyed by its words) rather than a chat line (keyed by its id). */
const isUpdate = (l: Pick<Line, "key">) => l.key.startsWith("u:");
/** A family line's words as one kind of line sent them: one message sent as an update and again as a chat line is read once
 *  (a chat line said twice, "yes" to two questions, is two lines). */
const wordsKey = (l: Pick<Line, "text">, asUpdate: boolean) => `w${asUpdate ? "u" : "c"}:${plainWords(l.text)}`;
/** Are two family lines the one message sent both ways. */
const sentBothWays = (a: Line, b: Line) => !a.q && !b.q && isUpdate(a) !== isUpdate(b) && plainWords(a.text) === plainWords(b.text);

/** A line's words without the channel's label a relay puts before them ("[via flock-whatsapp] ..."): one message is one line. */
export const unprefixed = (text: string): string => text.replace(/^\[[^\]\n]{1,60}\]\s*/, "");
function linesOf(b: Record<string, unknown>): Line[] {
  const butler = str(b.butler).toLowerCase();
  const chat = b.chat === undefined ? [] : Array.isArray(b.chat) ? b.chat : refuse("chat must be a list of { id, who, text }: the setup chat's lines with their message ids");
  const updates = b.updates === undefined ? [] : Array.isArray(b.updates) ? b.updates : refuse("updates must be a list of { topic?, who?, words, source? }");
  const out: Line[] = [];
  for (const [i, c] of chat.entries()) {
    if (!isObject(c) || !str(c.id) || !str(c.text)) refuse(`chat[${i}] must be { id, who, text }`);
    const who = str(c.who) || null;
    const q = !!who && (BUTLERS.includes(who.toLowerCase()) || (!!butler && who.toLowerCase() === butler));
    out.push({ key: str(c.id), q, who: q ? null : who, text: unprefixed(str(c.text)), source: "chat", confirmed: true });
  }
  for (const [i, u] of updates.entries()) {
    if (!isObject(u) || !str(u.words)) refuse(`updates[${i}] must be { topic?, who?, words, source? }: words is what the family said, in their words`);
    const source = u.source === undefined ? "chat" : (["chat", "memory", "household"] as unknown[]).includes(u.source) ? u.source as SaidSource
      : refuse(`updates[${i}].source must be chat, memory or household`);
    const who = str(u.who) || null;
    // Facts the Butler knew from elsewhere are kept unconfirmed until the family says them (design 03 "Making failure unlikely").
    // The text is the family's words alone: the Butler's topic and who are no words of theirs to read or quote back.
    out.push({ key: updKey(who, unprefixed(str(u.words))), q: false, who, text: unprefixed(str(u.words)), source, confirmed: source === "chat" });
  }
  return out;
}

// ── Saving the people's half of the read ──

type Saving = { saved: string[]; confirm: string[]; mustsOpen: string[]; changed: string[]; renamed?: string[] };
/** The line an item's quote is from (else the first family line). */
const lineFor = (lines: Line[], quote: string): Line | undefined => {
  const q = plainWords(quote);
  return lines.find((l) => !l.q && q && plainWords(l.text).includes(q)) ?? lines.find((l) => !l.q);
};
const saidFor = (lines: Line[], quote: string): Said => {
  const line = lineFor(lines, quote);
  const q = quote || line?.text || "";
  return { quote: q, said_by: line?.source === "chat" ? line.who : null, said_at: new Date().toISOString(),
    source: line?.source ?? "chat", confirmed: line?.confirmed ?? false, ...(line?.text && line.text.trim() !== q.trim() ? { line: line.text } : {}) };
};
const DIET_TEXT: Record<string, string> = { veg: "vegetarian", veg_egg: "vegetarian with eggs", non_veg: "eats meat and fish", jain: "Jain", satvik: "satvik", vegan: "vegan" };
/** A profile's fields in plain words, for the Butler's `saved` / `changed` (never read back to the family). */
export function profileLine(p: DietProfile): string {
  const who = same(p.who, HOUSE) ? "At home" : p.who;
  const parts = [p.diet ? DIET_TEXT[p.diet] : "", p.may?.length ? `may have ${p.may.join(", ")}` : "", p.never?.length ? `never ${p.never.join(", ")}` : "",
    ...(p.allergies ?? []).map((a) => `${a.severity === "mild" ? "mild " : ""}allergy to ${a.tag.replace(/_/g, " ")}`), ...(p.health ?? []).map((h) => h.replace(/_/g, " ")),
    ...(p.goals ?? []).map((g) => g.replace(/_/g, " ")), p.spice ? `${p.spice} spice` : "", p.likes?.length ? `likes ${p.likes.join(", ")}` : "",
    p.dislikes?.length ? `doesn't like ${p.dislikes.join(", ")}` : "", p.separate_plate ? "cooked for separately" : "", p.portion_form ? PORTION_WORDS[p.portion_form] : ""].filter(Boolean);
  return parts.length ? `${who}: ${parts.join(", ")}` : "";
}
const dateText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Write the people's half of the read: people (placed among the saved by name, label or the Flock placeholder the read says
 *  they are), their food profiles, stays. A value no closed list holds is kept in words, and a must said only in words asked. */
function saveRead(tx: Db, json: Record<string, unknown>, lines: Line[], o: { after: boolean; by: string; changes: Change[]; household: unknown; today?: string }): Saving {
  const out: Saving = { saved: [], confirm: [], mustsOpen: [], changed: [] };
  const items = (k: string) => (Array.isArray(json[k]) ? (json[k] as unknown[]).filter(isObject) : []);
  /** `keep`: what the read says of them is theirs, so someone not placed yet is saved under the read's word and asked about
   *  once (X1: "grandma's diabetic" before his name was said was lost); a bare name with nothing said of it is only asked. */
  const placed = (name: string, info: Record<string, unknown> = {}, keep = false): { name: string } | null => {
    if (isHouseWord(name)) return { name };
    const r = placePerson(tx, { name, household_person: str(info.household_person) || null, relationship: str(info.relationship) || null, group: str(info.group) || null,
      age: typeof info.age === "number" ? info.age : null, label: str(info.label) || null, home: str(info.home) || null });
    if ("ask" in r) { out.confirm.push(r.ask); return keep ? { name } : null; }
    if ("none" in r) return null;
    if ("rename" in r && r.rename) { renamePlaceholder(tx, r.rename.from, r.to, o.by, o.changes); out.renamed = [...(out.renamed ?? []), r.to]; }
    return "new" in r ? { name } : { name: r.to };
  };
  // Who the read says a person is, by id (round 12, owner: never by spelling): one saved person under another word is that
  // person renamed (the older row kept); the people of a saved group take its place, each with what it had (L1).
  const byId = (id: string) => tx.select().from(people_t).all().find((x) => x.id === id);
  for (const p of items("people")) {
    const was = str(p.same_as) ? byId(str(p.same_as)) : undefined;
    if (was && !same(was.name, str(p.name)) && renamePerson(tx, was.name, str(p.name), o.by, o.changes))
      ruleImpact({ stage: "update", rule: "update.sameAs", quote: str(p.quote), before: was.name, after: str(p.name), effect: "merged" });
  }
  const groups = new Map<string, string[]>();
  for (const p of items("people")) { const g = str(p.of) ? byId(str(p.of)) : undefined; if (g && str(p.name)) groups.set(g.name, [...(groups.get(g.name) ?? []), str(p.name)]); }
  const folded = new Set<string>();
  for (const [g, members] of groups) if (foldGroup(tx, g, members, o.by, o.changes)) { folded.add(g.toLowerCase()); (o.after ? out.changed : out.saved).push(`${g} are ${members.join(" and ")}`); }
  for (const p of items("people")) {
    const name0 = str(p.name);
    if (!name0 || (str(p.op) === "remove" && folded.has(name0.toLowerCase()))) continue;
    // A name corrected is the one person renamed everywhere, never a second person (owner, 29 Nov: "Taara is her name, not Tira").
    if (str(p.was) && renamePlaceholder(tx, str(p.was), name0, o.by, o.changes)) (o.after ? out.changed : out.saved).push(`${str(p.was)} is ${name0}`);
    if (str(p.op) === "remove") {
      const row = tx.select().from(people_t).all().find((x) => same(x.name, name0));
      if (row) { tx.update(people_t).set({ active: 0, updated_at: new Date().toISOString(), updated_by: o.by }).where(eq(people_t.id, row.id)).run(); o.changes.push(["people", row.id, "update", o.by]); }
      continue;
    }
    const at = placed(name0, p);
    if (!at) continue;
    savePerson(tx, { name: at.name, label: str(p.label) || null, ...(typeof p.age === "number" ? { age: p.age } : {}), ...(p.home === "usually" || p.home === "visits" ? { home: p.home } : {}),
      ...(str(p.relationship) ? { relationship: str(p.relationship) } : {}), ...(str(p.group) ? { group: str(p.group) } : {}), said: saidFor(lines, str(p.quote)) }, o.by, o.changes);
  }
  for (const p of items("profiles")) {
    const c = checkProfile(p);
    if (!same(c.profile.who, HOUSE)) { const at = placed(c.profile.who, {}, true); if (!at) continue; c.profile.who = at.name; }
    const said = saidFor(lines, str(p.quote));
    for (const m of c.musts) { out.mustsOpen.push(`${c.profile.who}: ${m}`); out.confirm.push(`${same(c.profile.who, HOUSE) ? "At home" : c.profile.who}, ${m}: which foods does that keep off the plate?`); }
    if (!same(c.profile.who, HOUSE)) savePerson(tx, { name: c.profile.who }, o.by, o.changes);
    if (!changedFields(getProfile(tx, c.profile.who), c.profile).length && !c.words.length) continue;
    const line = profileLine(saveProfile(tx, { ...c.profile, said }, o.by, o.changes));
    if (line) (o.after ? out.changed : out.saved).push(line);
  }
  saveStays(tx, items("stays"), lines, out, o);
  return out;
}

/** A read's visits with their dates as stays (who comes, from, to, the meals), the visitors by their saved names; one without
 *  dates is asked. */
function saveStays(tx: Db, stays: Record<string, unknown>[], lines: Line[], out: Pick<Saving, "saved" | "confirm" | "changed">, o: { after: boolean; by: string; changes: Change[]; household: unknown; today?: string }): void {
  for (const s of stays) {
    // A start said by its weekday is worked out here, never by the read (N2).
    const { from, to } = o.today ? saidDates(s, o.today) : { from: str(s.from), to: str(s.to) || str(s.from) };
    const who = uniq(strs(s.who).filter((w) => !isHouseWord(w)).map((w) => personIn(tx, w, o.household)));
    if (!who.length) continue;
    if (!DATE.test(from) || !DATE.test(to) || to < from) { out.confirm.push(`When ${who.length > 1 || /s$/.test(who[0]) ? "are" : "is"} ${who.join(" and ")} coming, and until when?`); continue; }
    // A start their words leave open between two weeks (the read's `sure: false`) is saved as the read took it and asked once
    // (owner, round 17: nobody confirmed which Friday).
    const st = isObject(s.starts) ? s.starts : null, unsure = !!st && st.sure === false && !!o.today;
    saveStay(tx, { who, from, to, meals: strs(s.meals).length ? strs(s.meals) : null, said: { ...saidFor(lines, str(s.quote)), ...(unsure ? { confirmed: false } : {}) } }, o.by, o.changes);
    (o.after ? out.changed : out.saved).push(`${who.join(" and ")} at home ${dateText(from)}${to !== from ? ` to ${dateText(to)}` : ""}`);
    if (unsure) { const other = saidDates({ ...s, starts: { ...st, week: st!.week === "following" ? "coming" : "following" } }, o.today!);
      out.confirm.push(stayDateAsk(who, from, other.from)); }
  }
}

/** The one question for a stay whose start could be either of two days. */
export const stayDateAsk = (who: string[], said: string, other: string): string => {
  const [a, b] = [said, other].sort();
  return `Just checking: ${who.length > 1 || /s$/.test(who[0]) ? "are" : "is"} ${who.join(" and ")} coming on ${weekdayLong(a)} ${dateText(a)} or ${weekdayLong(b)} ${dateText(b)}?`;
};

/** A rule that holds every time: no meal, day, date, occasion or person it waits for. */
const always = (r: Rule) => !r.slots?.length && !r.days?.length && !r.from_date && !r.to_date && !r.occasion && !r.when_present?.length;
const targetKeys = (r: Rule) => (r.targets ?? []).map((t) => JSON.stringify(t));

/** The family's rows a profile already holds (one fact, one home), by structure only: an avoid that holds every time whose
 *  foods a derived rule for the same person keeps off already, a person's avoid with nothing to avoid, a note with no words. */
export function coveredReaderRows(rules: Rule[]): Rule[] {
  const derived = rules.filter((r) => r.source);
  const sameWho = (a: string | null, b: string | null) => same(a ?? HOUSE, b ?? HOUSE);
  return rules.filter((r) => {
    if (r.source) return false;
    if (r.what === "avoid" && r.who && !r.items?.length && !r.targets?.length) return true;
    if (r.what === "avoid" && always(r) && targetKeys(r).length)
      return derived.some((d) => d.what === "avoid" && always(d) && sameWho(d.who, r.who) && targetKeys(r).every((k) => targetKeys(d).includes(k)));
    if (r.what === "note" && !r.hard) return !plainWords(r.words ?? r.quote);
    return false;
  });
}

/** The diet rows a person's profile says in its own way (one fact, one home). */
const DIET_ROWS = ["veg", "egg", "no_eggs"];
/** What code notices about a saved rule, by its id: a finding for the read (owner, exp.8: code never deletes a rule on its own). */
export type RuleFinding = { id: string; rule: string; finding: string };
/** What code notices about the family's saved rules: an avoid of no food (a diet is the profile's), the same meaning as a rule
 *  before it, a diet row of someone whose profile says a diet (only theirs: round 15 audit), a row a profile already holds
 *  (coveredReaderRows). A person's own copy of a house rule is theirs (round 15 audit), never the same rule. */
export function ruleFindingsOf(db: Db): RuleFinding[] {
  const all = listRules(db), own = all.filter((x) => !x.source);
  const found = new Map<string, string>();
  const note = (r: Rule, finding: string) => { if (!found.has(r.id)) found.set(r.id, finding); };
  const diets = new Map(listProfiles(db).filter((p) => p.diet).map((p) => [same(p.who, HOUSE) ? null : p.who.toLowerCase(), p.diet!]));
  const seen = new Map<string, Rule>();
  for (const r of own) {
    if (saysNoFood(r)) note(r, "This avoid names no food.");
    const k = meaningOf(r), first = seen.get(k);
    if (first) note(r, `The same rule as ${first.id}.`); else seen.set(k, r);
    const who = r.who ? r.who.toLowerCase() : null;
    if (DIET_ROWS.includes(r.what) && diets.has(who)) note(r, `${r.who ?? "The house"}'s profile says the diet ${diets.get(who)}.`);
  }
  for (const r of coveredReaderRows(all)) note(r, "A rule from a profile already keeps this.");
  return own.filter((r) => found.has(r.id)).map((r) => ({ id: r.id, rule: ruleSaid(r), finding: found.get(r.id)! }));
}
/** The noticed rules the read said to remove (its `tidy`: remove true, by id); one it kept or left unanswered stays. Returns how
 *  many went. */
export function applyTidy(tx: Db, offered: RuleFinding[], answer: unknown, by: string, changes: Change[]): number {
  const said = (Array.isArray(answer) ? answer : []).filter(isObject).filter((x) => x.remove === true);
  let gone = 0;
  for (const f of offered) {
    const x = said.find((y) => str(y.id) === f.id);
    if (!x || !removeRule(tx, f.id, by, changes)) continue;
    gone++;
    ruleImpact({ stage: "update", rule: "update.tidy", quote: f.rule, before: f.finding, after: str(x.why) || "removed", effect: "dropped" });
  }
  return gone;
}

/** Every row written gets its said: a rule by its own quote, a dish by its name (`saidOf`: who said those words, and where); the
 *  derived rules follow the profiles. Returns the family's rows a profile already holds (coveredReaderRows): kept, never said
 *  as saved again. */
function tidyReaderRows(tx: Db, by: string, changes: Change[], saidOf: (quote: string) => Said): Rule[] {
  for (const r of tx.select().from(rules_t).where(and(isNull(rules_t.said), isNull(rules_t.source))).all())
    tx.update(rules_t).set({ said: JSON.stringify(saidOf(r.quote)) }).where(eq(rules_t.id, r.id)).run();
  for (const d of tx.select().from(library_t).where(isNull(library_t.provenance)).all())
    tx.update(library_t).set({ provenance: JSON.stringify(saidOf(d.name)) }).where(eq(library_t.id, d.id)).run();
  rederive(tx, by, changes);
  return coveredReaderRows(listRules(tx));
}

// ── The update ──

export type UpdateDeps = { db: Db; emit: Emit; model: ModelCall; hono: Hono<any>; now: () => Date; household?: () => Promise<unknown>; change: ChangeDeps; readMs?: number;
  /** update itself, as the route runs it (several calls at once read together: batchedUpdate); feedback's own updates go through it. */ update?: Update };
type Update = (b: Record<string, unknown>, by: string, headers: Record<string, string>) => Promise<UpdateAnswer>;
export type UpdateAnswer = { ok: true; saved: string[]; gaps: Gap[]; confirm: string[]; changed: string[]; meals?: { date: string; slot: string }[]; message?: string;
  send_to?: string[]; not_read_yet?: true; say?: string;
  /** What the message is made of, for feedback joining its changes into one message: never sent to the Butler. */ change?: ChangeText };

/** What the Butler does this turn when a read could not run yet (Flock adds nothing of its own). */
export const NOT_READ_SAY = "Not read yet, nothing is lost: the next update reads it. Tell them in a few words you'll come back to it; ask from these gaps; don't retry or wait this turn.";
export const FEEDBACK_NOT_READ_SAY = "Not read yet, nothing is lost. Tell them in a few words you'll come back to it, and go on; don't retry or wait this turn.";

const planned = (db: Db): boolean => !!db.select({ id: slot_days.id }).from(slot_days).where(isNotNull(slot_days.date)).limit(1).get();

/** Flock's household facts, with each waitlist placeholder the planner has named read by its name (setup.ts withNamed). */
const householdOf = async (deps: UpdateDeps): Promise<unknown> => withNamed(deps.household ? await deps.household().catch(() => null) : null, deps.db);
async function statusGaps(deps: UpdateDeps): Promise<Gap[]> {
  const gaps = setupStatus(readSnapshot(deps.db, await householdOf(deps)), todayStr(deps.now())).gaps;
  // The plate question handed out with them is kept asked: no plan asks it again (manual test 30 Nov: pasta asked twice).
  handOutPlate(deps.db, gaps);
  return gaps;
}
/** The task the reads are for (Flock's per-task limits): setup while the setup is open, update once it is done. */
const taskOf = (db: Db, household: unknown, today: string): ModelTask => (setupStatus(readSnapshot(db, household), today).stage === "done" ? "update" : "setup");

/** The open questions the profile read found answered and nothing saved fills: answered (as set_answered), with the family's
 *  words kept, so they are never asked again (a run asked "who cooks on other days" four times after "the cook handles
 *  everything"). The words kept, by id. */
function closeAnswered(db: Db, emit: Emit, json: unknown, open: Missing[], household: unknown, by: string): Record<string, string> {
  const said = (isObject(json) && Array.isArray(json.answered) ? json.answered.filter(isObject) : [])
    .map((a) => ({ id: str(a.id), words: str(a.quote) })).filter((a) => a.words && open.some((m) => m.id === a.id));
  const snap = readSnapshot(db, household);
  const close = said.filter((a, i) => !done(a.id, snap) && said.findIndex((x) => x.id === a.id) === i);
  if (!close.length) return {};
  const h = getHouse(db);
  const answered = uniq([...list<string>(h.setup_answered), ...close.map((a) => a.id)]);
  commit(db, emit, (tx, ch) => {
    tx.update(house_t).set({ setup_answered: JSON.stringify(answered), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
    ch.push(["house", h.id, "update", by]);
  });
  return Object.fromEntries(close.map((a) => [a.id, a.words]));
}

/** What one pass of update read and changed, saved onto the state as it is when the pass ends (patchUpdateState): the lines it
 *  read, the chat it keeps, the unread lines it used or keeps, the questions it held or let go, the gaps, the musts said only in
 *  words, the questions answered with nothing to save. */
type Pass = { read?: Line[]; chat?: Line[]; consumed?: Line[]; unread?: Line[]; held?: { add: Held[]; drop: string[] }; gaps?: Gap[];
  musts?: { add: string[]; resolved: (m: string) => boolean }; answered?: Record<string, string> };
const keysOf = (ls: Line[]) => ls.flatMap((l) => (l.q ? [l.key] : [l.key, wordsKey(l, isUpdate(l))]));
function savePass(db: Db, id: string, p: Pass, by: string): void {
  patchUpdateState(db, id, (now) => {
    const used = new Set((p.consumed ?? []).map((l) => l.key)), drop = new Set(p.held?.drop ?? []), chatIds = new Set((now.chat ?? []).map((c) => c.id));
    const unread = (now.unread ?? []).filter((l) => !used.has(l.key)), held = (now.held ?? []).filter((x) => !drop.has(x.id));
    return { ...now, read: markRead(now, uniq(keysOf(p.read ?? []))), chat: [...(now.chat ?? []), ...(p.chat ?? []).map(chatOf).filter((c) => !chatIds.has(c.id))],
      unread: [...unread, ...(p.unread ?? []).filter((l) => !unread.some((x) => x.key === l.key))], held: [...held, ...(p.held?.add ?? []).filter((x) => !held.some((y) => y.id === x.id))],
      ...(p.gaps ? { gaps: p.gaps } : {}), ...(p.musts ? { musts_open: uniq([...(now.musts_open ?? []).filter((m) => !p.musts!.resolved(m)), ...p.musts.add]) } : {}),
      ...(p.answered ? { answered_words: { ...now.answered_words, ...p.answered } } : {}) };
  }, by);
}

/** What a pass may change that re-plans meals: the stays and each meal's ways of being plated, as they were before it, and the
 *  planned meals as they scored (round 16: a family's edit changes only what it is about, and what it makes fail). */
type Before = { stays: Set<string>; plates: Map<string, string[]>; rules: Set<string>; stale: Set<string>; wrong: Map<string, Judged> };
/** A planned meal as judged: what is wrong with it (empty: it passes; what code noticed about it included when the model says it
 *  matters, repair.ts noticedMatters) and its overall score. */
type Judged = { wrong: string[]; overall: number };
/** A plate rule (own, packed) as it holds: its person, meal, days and plates by their kinds and dishes; restored to a meal for
 *  the read and made a rule again after it, it is the same rule (round 16: every update re-planned every meal of theirs). */
const plateHeld = (r: Rule) => JSON.stringify([r.what, (r.who ?? "").toLowerCase(), [...(r.slots ?? [])].map((x) => x.toLowerCase()).sort(), [...(r.days ?? [])].sort(), r.to ?? null,
  platesOf(r).map((t) => t.parts.map((p) => `${"kind" in p ? (p as { kind?: string }).kind ?? "" : ""}:${"dish" in p ? (p as { dish?: string }).dish ?? "" : ""}`.toLowerCase()).sort().join("+")).sort()]);
/** A rule as it holds, its words aside: a new or changed one plans its days again. */
const ruleHeld = (r: Rule) => (r.what === "own" || r.what === "packed" ? plateHeld(r) : JSON.stringify([meaningOf(r), r.fast ?? null, r.fasting_food ?? null, r.occasion ?? null]));
/** What is wrong with each planned meal from today, by date|slot: the hard gates it fails, below its Ease bar, someone below
 *  their bar. Empty: it passes. */
function wrongNow(db: Db, today: string): Map<string, Judged> {
  try {
    const s = scorePlan(db, { from: today, to: addDays(today, SCORE_DAYS_MAX - 1) }, { today });
    const min = getScoreProfile(db).person_min ?? PERSON_MIN;
    return new Map(s.meals.map((m) => [`${m.date}|${m.slot.toLowerCase()}`, { overall: m.overall, wrong: [...m.gates.filter((g) => !g.ok).map((g) => g.gate),
      ...Object.entries(m.scores.person).filter(([, v]) => v < Math.min(min, FLEX_MIN)).map(([p]) => `low:${p.toLowerCase()}`), ...(noticedMatters(m) ? ["noticed"] : [])] }]));
  } catch { return new Map(); }
}
/** What is newly wrong with a meal after what the family just said: a hard gate it now fails, its cooking or someone now below
 *  their bar, what code noticed now mattering. Empty: not made wrong. */
const newWrong = (after: Judged | undefined, prior: Judged | undefined): string[] => (after?.wrong ?? []).filter((x) => !(prior?.wrong ?? []).includes(x));
const worseNow = (after: Judged | undefined, prior: Judged | undefined): boolean => newWrong(after, prior).length > 0;
/** One of those in plain words, for the model. */
const wrongSaid = (x: string): string => (x.startsWith("low:") ? `${x.slice(4)}'s plate scores low` : x.replace(/_/g, " "));
const before = (db: Db, today: string): Before => ({ stays: new Set(listStays(db).map((s) => s.id!)),
  plates: new Map(listSlots(db).map((s) => [s.name.toLowerCase(), (s.templates ?? []).map((t) => JSON.stringify(t))])), rules: new Set(listRules(db).map(ruleHeld)),
  stale: new Set(staleSlotDays(db, today).map((x) => `${x.date}|${x.slot.toLowerCase()}`)), wrong: wrongNow(db, today) });
/** After setup: the meals a pass changed, planned again: those a rule fails now, a new stay's days, a meal that lost or changed a
 *  way of being plated (one only added, "or chapati and aloo gobi", leaves the week as planned: owner, 28 Nov); never one the
 *  family edited or said was made. Nothing to plan: null. */
/** A question for the planned meals a way said of named meals would change too (owner, round 17: a reply naming one meal
 *  changes only that meal; the others made different are one question). */
export function othersAsk(meals: { date: string; slot: string }[]): string | null {
  if (!meals.length) return null;
  const slots = uniq(meals.map((m) => m.slot)), days = uniq(meals.map((m) => weekdayLong(m.date)));
  const and = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  return `Should ${and(days)} ${slots.length === 1 ? slots[0].toLowerCase() : "meals"} be like this too?`;
}
async function replanChanged(deps: UpdateDeps, today: string, was: Before, named: { date: string; slot: string }[] = [], asks: string[] = []): Promise<Replanned | null> {
  const { db } = deps;
  const open = listSlotDays(db, { from: today }).filter((d) => !d.edited && d.status !== "confirmed");
  const newStays = listStays(db).filter((s) => !was.stays.has(s.id!));
  // A new stay changes who is at the table at every meal of it, one the family set by hand too (its dishes kept, settled around:
  // a visitor's hard rule beats a dish set before they came).
  const stayMeals = listSlotDays(db, { from: today }).filter((d) => d.status !== "confirmed").filter((d) => newStays.some((s) => stayDates(s).includes(d.date!) && (!s.meals?.length || s.meals.some((m) => same(m, d.slot)))));
  const changedSlots = listSlots(db).filter((s) => { const now = new Set((s.templates ?? []).map((t) => JSON.stringify(t)));
    return (was.plates.get(s.name.toLowerCase()) ?? []).some((t) => !now.has(t)); }).map((s) => s.name);
  // A meal whose plates changed is planned again only where its plate is none of them now (A7: one plate said for lemon rice
  // re-planned every lunch, a good rice, sambar and thoran lunch among them).
  const kindOf = kindOfIn(listLibrary(db)), slotsNow = listSlots(db);
  // The family's plate only: someone's own dish beside it is no part of the meal's way (run exp15e: every breakfast with the
  // elder's own dish read as off-plate and re-planned, unsaid).
  const familyPlate = (d: SlotDay) => d.dishes.filter((x) => !x.for_people.length).map((x) => x.dish);
  const holdsAny = (d: SlotDay, ts: MealTemplate[]) => ts.some((t) => (!t.days?.length || t.days.includes(weekdayOf(d.date!))) && plateHolds(familyPlate(d), t, kindOf));
  const fitsNow = (d: SlotDay) => holdsAny(d, slotsNow.find((s) => same(s.name, d.slot))?.templates ?? []);
  const fitsBefore = (d: SlotDay) => holdsAny(d, (was.plates.get(d.slot.toLowerCase()) ?? []).map((t) => JSON.parse(t) as MealTemplate));
  // A meal the change took its way from: it fit a way before and fits none now. One that fit none before is not this pass's.
  const offWay = open.filter((d) => changedSlots.some((s) => same(s, d.slot)) && (!familyPlate(d).length || (!fitsNow(d) && fitsBefore(d))));
  // Words that named some meals change those only; the other planned meals the new way would change are one question.
  const isNamed = (d: SlotDay) => named.some((n) => n.date === d.date && same(n.slot, d.slot));
  const others = named.length ? offWay.filter((d) => familyPlate(d).length > 0 && !isNamed(d)) : [];
  const slotMeals = offWay.filter((d) => !others.includes(d));
  for (const d of others) ruleImpact({ stage: "update", rule: "update.namedOnly", quote: `${d.date} ${d.slot}`, before: "planned again", after: "asked", effect: "dropped" });
  const ask = othersAsk(others.map((d) => ({ date: d.date!, slot: d.slot })));
  if (ask) asks.push(ask);
  for (const d of open.filter((x) => changedSlots.some((s) => same(s, x.slot)) && !slotMeals.includes(x)))
    ruleImpact({ stage: "update", rule: "update.plateHolds", quote: `${d.date} ${d.slot}`, before: "planned again", after: "kept as it was", effect: "dropped" });
  // A meal that has plates only now (a school box first known after the plan, B2) is planned on the days already planned that it
  // is on, never only from the next plan.
  const plannedDates = uniq(listSlotDays(db, { from: today }).map((d) => d.date!));
  const newMeals = slotsNow.filter((s) => s.templates?.length && !(was.plates.get(s.name.toLowerCase()) ?? []).length)
    .flatMap((s) => plannedDates.filter((date) => (!s.days?.length || (s.days as string[]).includes(weekdayOf(date))) && !open.some((d) => d.date === date && same(d.slot, s.name))
      && !listSlotDays(db, { from: date, to: date }).some((d) => same(d.slot, s.name))).map((date) => ({ date, slot: s.name })));
  // A rule new or changed now (a fast, an avoid, a cap) plans again the open meals it holds at, for the person it is of (X2: an
  // every-Thursday fast left Thursday's breakfasts as planned); a fast of a main meal holds at that person's add-on of it too.
  const newRules = listRules(db).filter((r) => !was.rules.has(ruleHeld(r)));
  const ruleMeals = open.filter((d) => newRules.some((r) => (!r.who || d.people.some((p) => same(p, r.who!)) || slotsNow.find((s) => same(s.name, d.slot))?.usual_people.some((p) => same(p, r.who!)))
    && ruleHolds(r, d.date!, slotsNow.find((s) => same(s.name, d.slot)), d.slot, slotsNow)));
  // A meal a rule already failed before this pass is not this pass's to plan again (Y2: the same three dinners planned again on
  // every message, a new raita each time, while what was asked never landed).
  // What the family's words were about is planned again: a stay's meals, a meal whose plate is none of their ways now. A meal a
  // rule touches, already sent, stays exactly as it is unless what they said made it wrong (round 16, owner: one swap asked must
  // not re-plan half the week): a hard gate it now fails, someone or its cooking now below their bar; a meal not planned yet is
  // planned.
  // A meal a rule now fails (newly: a cap, an avoid, a fast) is what the words were about too.
  // Each meal goes to the re-plan with why code picked it (owner, exp.8: findings for the choice, which keeps its earlier plate
  // or changes it); a meal code did not pick stays as it is.
  const failsNow = staleSlotDays(db, today).filter((x) => x.why !== "check" && !was.stale.has(`${x.date}|${x.slot.toLowerCase()}`))
    .map(({ date, slot }) => ({ date, slot, noted: ["a rule just said reads as not kept here"] }));
  const about = [...failsNow, ...stayMeals.map((d) => ({ date: d.date!, slot: d.slot, noted: ["a new stay changes who is at this meal"] })),
    ...slotMeals.map((d) => ({ date: d.date!, slot: d.slot, noted: ["the family changed how they have this meal, and its plate reads as none of their ways now"] }))];
  const touched = ruleMeals.map((d) => ({ date: d.date!, slot: d.slot }))
    .filter((t, i, all) => all.findIndex((x) => x.date === t.date && same(x.slot, t.slot)) === i && !about.some((x) => x.date === t.date && same(x.slot, t.slot)));
  const now = wrongNow(db, today);
  const newlyWrong = (t: { date: string; slot: string }) => { const k = `${t.date}|${t.slot.toLowerCase()}`; return newWrong(now.get(k), was.wrong.get(k)); };
  const madeWrong = (t: { date: string; slot: string }) => newlyWrong(t).length > 0;
  const kept = touched.filter((t) => !madeWrong(t));
  for (const t of kept) ruleImpact({ stage: "update", rule: "update.keptAsSent", quote: `${t.date} ${t.slot}`, before: "planned again", after: "kept as sent: still passes", effect: "dropped" });
  if (about.length || touched.length) ruleImpact({ stage: "update", rule: "update.replanWhy", quote: "", before: { fails: failsNow.map((t) => `${t.date} ${t.slot}`), stays: stayMeals.length, plates: slotMeals.map((d) => `${d.date} ${d.slot}`), rules: touched.filter(madeWrong).map((t) => `${t.date} ${t.slot}`) }, after: null, effect: "added" });
  const meals = [...about, ...touched.filter(madeWrong).map((t) => ({ ...t, noted: [`what they said reads as making it worse here (${newlyWrong(t).map(wrongSaid).join(", ")})`] })), ...newMeals];
  return meals.length ? replan(deps.change, meals, { scope: { kind: "rule", why: "what the family's words made wrong" }, onlyChanged: true, settle: true }) : null;
}
/** A re-plan's part of the answer: the meals planned again, the message and what it is made of, who it goes to, and why not. */
const replanned = (a: UpdateAnswer, r: Replanned | null): UpdateAnswer => {
  if (!r) return a;
  // Joined with what the answer already says (a plate set for a day): every change in one message.
  const change = r.change ? joinChanges([...(a.change ? [a.change] : []), r.change]) : a.change;
  const message = change ? changeMessage(change) : r.message ?? a.message;
  return { ...a, meals: [...(a.meals ?? []), ...r.replanned], ...(message ? { message } : {}), ...(change ? { change } : {}),
    ...(r.say ? { changed: [...a.changed, r.say] } : {}), ...(r.send_to ? { send_to: r.send_to } : {}) };
};

/** Update's own questions as kept (updateState.ts), each with its kind and a key naming what it is about. */
export function updateAsk(text: string): NewAsk {
  let x: RegExpExecArray | null;
  const ask = (kind: NewAsk["kind"], subject: string): NewAsk => ({ key: askKey(kind, subject), text, kind });
  if ((x = WHO_ASK.exec(text))) return ask("who", x[1]);
  if ((x = /^(.+?), (.+): which foods does that keep off the plate\?$/.exec(text))) return ask("health", `${x[1]} ${x[2]}`);
  if ((x = /^When (?:is|are) (.+?) coming, and until when\?$/.exec(text))) return ask("visit", x[1]);
  if ((x = /^When is (.+?) this time\?/.exec(text))) return ask("visit", x[1]);
  if (/^Which meal is that for: /.test(text)) return ask("fallback", text);
  return ask("fallback", text);
}
/** A held change's question, keyed by its words: the same question is never asked twice, whichever line it holds (O3). */
const heldAsk = (x: Pick<Held, "ask">): NewAsk => ({ key: askKey("held", x.ask), text: x.ask, kind: "held" });
/** The questions this pass hands out. Every question is kept once (updateState.ts) and handed out once, a held change's too
 *  (O3: never the same confirm twice). During setup none go out here: the setup's confirm step asks them (setupStatus.ts, spec
 *  2026-11-29). After setup, the held changes first, then each open question not asked yet, marked asked as it goes. */
function confirmOut(db: Db, o: { during: boolean; held: Held[]; dropped?: string[]; made?: string[]; asks?: NewAsk[] }): string[] {
  recordAsks(db, [...o.held.map(heldAsk), ...(o.made ?? []).map(updateAsk), ...(o.asks ?? [])]);
  if (o.dropped?.length) closeAsks(db, o.dropped.map((ask) => heldAsk({ ask }).key));
  if (o.during) return [];
  const open = openAsks(db);
  // Every question handed out once (O3): a held change's question too; its line waits for the family's answer.
  const out = mergeWho([...open.filter((a) => a.kind === "held" && !a.asked_at), ...open.filter((a) => a.kind !== "held" && !a.asked_at)]).slice(0, ASK_MAX);
  markAsked(db, out.flatMap((a) => [a.key, ...(a.also ?? [])]));
  return uniq(out.map((a) => a.text));
}

/** An update, its person's own meals and boxes plate rules again however it ends (plates.ts). */
export async function runUpdate(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  useHouseholdCatalog(deps.db);
  try { return await updateOnce(deps, b, by, headers); } finally { commit(deps.db, deps.emit, (tx, ch) => migratePlates(tx, by, ch)); }
}
async function updateOnce(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const { db } = deps;
  const today = todayStr(deps.now());
  const log = deps.change.log ?? ((l: string) => console.log(`[planner] update: ${l}`));
  // What may re-plan meals, as it is before the pass, read while the plate rules are rules (round 16: read after they were
  // made meals again, every plate rule came back "new" and every open meal was planned again, unsaid).
  const was = before(db, today);
  // The family's words name a person's own meal or box as a meal ("Leo's tiffin"): the read sees them so, and its changes
  // are plate rules again when it is saved (plates.ts).
  commit(db, deps.emit, (tx, ch) => restorePlates(tx, by, ch));
  const h = getHouse(db);
  const st: UpdateState = updateState(h);
  const read = readKeys(st);
  const given = linesOf(b);
  // Lines a failed read kept come first, then the new ones; a line read before is skipped, by its key or its words (the
  // Butler may send one message as an update and again as a chat line).
  const unread: Line[] = st.unread ?? [];
  const seen = (l: Line) => read.has(l.key) || (!l.q && read.has(wordsKey(l, !isUpdate(l))));
  const fresh = [...unread, ...given].filter((l, i, all) => !seen(l) && all.findIndex((x) => x.key === l.key || sentBothWays(x, l)) === i);
  const household = await householdOf(deps);
  // A setup plan not confirmed yet: the Butler's own line carrying it says it was sent (setupRanges.ts).
  const pending = pendingRange(db, today);
  if (pending && fresh.some((l) => l.q && carriesPlan(pending, l.text))) markShown(db, "the Butler's line carried the plan");
  const status0 = setupStatus(readSnapshot(db, household), today);
  // Setup's question rounds (before the first plan): its confirm step asks; once a plan is out, update asks as it always did.
  const during = status0.stage !== "done" && !planned(db);
  if (!fresh.some((l) => !l.q)) {
    // Nothing new from the family: no read, the questions as they are.
    if (fresh.length) savePass(db, h.id, { read: fresh, chat: fresh }, by);
    return { ok: true, saved: [], gaps: await statusGaps(deps), confirm: confirmOut(db, { during, held: st.held ?? [] }), changed: [] };
  }
  // A family reply: every question asked before it is closed, answered or not ("I already told you"): never asked again.
  closeAsked(db, new Date().toISOString());
  const after = planned(db);
  const task: ModelTask = during ? "setup" : "update";
  const notRead = async (why: string): Promise<UpdateAnswer> => {
    log(`not read yet (${why}): ${fresh.length} lines kept for the next turn`);
    savePass(db, h.id, { unread: fresh }, by);
    return { ok: true, not_read_yet: true, say: NOT_READ_SAY, saved: [], gaps: st.gaps ?? await statusGaps(deps), confirm: confirmOut(db, { during, held: st.held ?? [] }), changed: [] };
  };

  // 2. The one read: the new lines (with the last few before them), the saved household in short, the setup's open questions and,
  // after setup, the changes held for a question. It answers a change set; code checks its shape and applies it. Nothing is read
  // again: a change it leaves out is not made.
  let held = [...(st.held ?? [])];
  const family = fresh.filter((l) => !l.q);
  // What code notices about the saved rules goes to the read, which keeps or removes each (owner, exp.8).
  const ruleFindings = ruleFindingsOf(db);
  const newLines = (() => { let n = 0; return fresh.map((l) => (l.q ? `Q: ${l.text}` : `${n++}. ${l.who ? `${l.who}: ` : ""}${l.text}`)); })();
  const r = await readJson(deps.model, { tier: UPDATE_READ_TIER, task, purpose: "update: read the new lines", system: readSystem(), schema: READ_SCHEMA,
    user: JSON.stringify({ today, weekday: weekdayLong(today), after_setup: after, household: household ?? {}, saved: savedState(db),
      open: status0.missing.map((m) => ({ id: m.id, ask: m.ask ?? m.what })), waiting: after ? held.map((x) => ({ id: x.id, ask: x.ask, lines: x.lines })) : [],
      recent: recentOf(st.chat ?? []), new: newLines, ...(ruleFindings.length ? { rule_findings: ruleFindings } : {}), ...(pending ? { plan_sent: planSent(db, pending) } : {}),
      ...(after ? { planned: listSlotDays(db, { from: today, to: addDays(today, 13) }).filter((d) => d.dishes.length || d.skip).map((d) => ({ date: d.date, day: weekdayLong(d.date!), meal: d.slot,
        ...(d.skip ? { skip: d.skip } : mealForRead(d)) })) } : {}) }) }, deps.readMs ?? READ_MS);
  if (!r.ok) return notRead(`read: ${r.code}`);
  const asRead: Record<string, unknown> = isObject(r.json) ? r.json : {};
  // The read's answer as it came, one line per read (the planner log and data/read-log.jsonl): what a run is diagnosed from.
  log(`read: ${JSON.stringify(asRead)}`);
  dataLog("read-log", { lines: newLines, answer: asRead });
  // Its big-effect facts checked once more against the family's words before they are saved (factChecks.ts).
  const j = await checkFacts(asRead, { ask: (req) => readJson(deps.model, req, deps.readMs ?? READ_MS), lines: newLines, task,
    savedWords: (who) => getProfile(db, who)?.words ?? null });

  // After setup: a line held for its question waits (none of its changes are applied); a waiting change a new line answers is
  // released (yes, permanent, temporary: its lines may be quoted now), or let go (no). A question is answered only by a new
  // line's own words (live run 27 Nov).
  const released: Line[] = [], holdN = new Set<number>();
  if (after) {
    for (const a of (Array.isArray(j.released) ? j.released : []).filter(isObject)) {
      const x = held.find((y) => y.id === str(a.id));
      if (!x || !quoted(str(a.quote), family)) continue;
      held = held.filter((y) => y !== x);
      if (a.answer === "no") continue;
      for (const t of x.lines) released.push({ key: `${x.id}:${t}`, q: false, who: x.by ?? null, text: t, source: "chat", confirmed: true, answered: true });
    }
    // A question asked once is never asked again (O3): a line it would hold again is read as said.
    const asked = new Set(asksOf(db).filter((a) => a.asked_at || a.closed_at).map((a) => a.key));
    for (const k of (Array.isArray(j.hold) ? j.hold : []).filter(isObject)) {
      const n = Number(k.n), line = family[n], ask = str(k.ask) || "Is that for a while, or from now on?";
      if (!line || holdN.has(n) || asked.has(heldAsk({ ask }).key)) continue;
      holdN.add(n);
      held.push({ id: `h${Date.now().toString(36)}${n}`, lines: [line.text], ask, why: k.why === "must" ? "must" : "unclear", by: line.who, source: line.source });
    }
  }
  const release = [...family.filter((_, n) => !holdN.has(n)), ...released];
  // The family reacting to the setup plan (an OK, or what to change on its days) confirms it; anything else does not.
  const reply = isObject(j.plan_reply) ? j.plan_reply : null;
  if (pending && reply && (reply.reply === "ok" || reply.reply === "changes") && quoted(str(reply.quote), family)) markConfirmed(db, str(reply.quote));
  const heldNow = () => ({ add: held.filter((x) => !(st.held ?? []).includes(x)), drop: (st.held ?? []).filter((x) => !held.includes(x)).map((x) => x.id) });
  const toChat = [...fresh.filter((l) => l.q), ...family];
  const only = (k: string) => quotedItems(j[k], release, k);

  // 3. Applied in one transaction: the household's half (meals, plates, dishes, rules, cooks), then the people's (people, their
  // food, stays, dated rules).
  const saving = commit(db, deps.emit, (tx, ch) => {
    seedHome(tx, household, by, ch);
    // People first, so the meals and rules said of them find them by their name now. Who is at the table is no must: a visit
    // with its dates is saved at once, also from a line held for its question.
    const out = saveRead(tx, { people: only("people"), profiles: only("profiles"), stays: quotedItems(j.stays, family, "stays") }, [...family, ...released],
      { after, by, changes: ch, household, today });
    const home = applyHousehold(tx, j, { by, changes: ch, lines: release, household, after, first: !after, saidOf: (q) => saidFor(release, q), today });
    // The household tidied after every update: no placeholder beside its people, no one twice, nothing of someone removed.
    tidyHome(tx, by, ch);
    migratePlates(tx, by, ch);
    syncAges(tx, household);
    return { ...out, home, covered: tidyReaderRows(tx, by, ch, (quote) => saidFor(release, quote)) };
  });
  // The contents of a new dish no catalog item answers and the read gave none for: one more read, of those dishes only.
  if (saving.home.unread.length) await readContents(deps, saving.home.unread, task, by);
  for (const s of saving.home.subscriptions) {
    const res = await post(deps, headers, "/api/items/subscription", { item: s.item, source: s.source || "a subscription", active: true });
    // Its amount and how often, as they said it ("one litre every morning"): the item's stated cycle.
    if (res.ok && s.amount && s.every_days) await post(deps, headers, "/api/items", { item: s.item, usual_amount: s.amount, ...(s.unit ? { unit: s.unit } : {}), every_days: s.every_days });
    if (res.ok) (after ? saving.changed : saving.saved).push(`${s.item} comes on subscription${s.source ? ` from ${s.source}` : ""}.`);
  }
  if (saving.home.apps) {
    const res = await post(deps, headers, "/api/family/shopping-apps", { ...saving.home.apps, connected: houseView(getHouse(db)).connected_apps });
    if (res.ok) (after ? saving.changed : saving.saved).push(`Groceries from ${APP_NAMES[saving.home.apps.main]}.`);
  }
  // A name asked about and answered is one person: merged into one known (a spelling, a placeholder of their relation), else
  // saved once, with the relation and spelling the answer gives (owner, 30 Nov).
  commit(db, deps.emit, (tx, ch) => { applyTidy(tx, ruleFindings, j.tidy, by, ch); });
  const known = listPeopleBrief(db).map((p) => p.name);
  // How the plan should feel (design 07): the household's score profile, each change a checked step logged with their words.
  const styleLines = applyProfileChanges(db, deps.emit, readPlanStyle(j.plan_style, listSlots(db), known), by).map(styleSaid);
  const answered = closeAnswered(db, deps.emit, j, status0.missing, household, by);
  const confirm = confirmOut(db, { during, held, dropped: (st.held ?? []).filter((x) => !held.includes(x)).map((x) => x.ask), made: [...saving.confirm],
    asks: [...saving.home.asks, ...storeAsks(db)] });
  // A reader row a profile already holds (tidyReaderRows): its line is never said as saved.
  const gone = saving.covered.map((x) => `${x.who ?? "Everyone"}: ${x.quote}`);
  const lines = (xs: string[]) => uniq(xs).filter((l) => !gone.includes(l));
  let answer: UpdateAnswer = { ok: true, saved: after ? [] : lines([...saving.saved, ...saving.home.saved, ...styleLines]), gaps: [], confirm,
    changed: after ? lines([...saving.changed, ...saving.home.changed, ...styleLines]) : [] };
  // A plate asked for on one planned day ("rajma chawal on Friday lunch"): that day now, before the re-plan of what the words
  // changed, so the re-plan scores and repairs around the family's own plate; said with it as one message.
  // A plate for a meal the feedback of these same words already changed is left as the feedback set it (round 16: the update
  // the Butler sends after a feedback turn set it again from its own read).
  const fed = fedMeals(st), sameWords = (a: string, b: string) => !!a && !!b && (a.includes(b) || b.includes(a));
  const dayPlates = saving.home.dayPlates.filter((x) => {
    const k = `${x.date}|${x.meal.toLowerCase()}`, by = fed.find((m) => m.meal === k && family.some((l) => sameWords(plainWords(l.text), m.words)));
    if (by) ruleImpact({ stage: "update", rule: "update.fedAlready", quote: x.quote, before: x.dishes, after: "kept as the feedback set it", effect: "dropped" });
    return !by;
  });
  if (dayPlates.length) answer = await withDayPlates(deps, answer, dayPlates, today, headers);
  if (after) {
    const named = Array.isArray(b.named) ? b.named.filter(isObject).map((x) => ({ date: str(x.date), slot: str(x.slot) })).filter((x) => DATE.test(x.date) && !!x.slot) : [];
    const asks: string[] = [];
    answer = replanned(answer, await replanChanged(deps, today, was, named, asks));
    if (asks.length) answer = { ...answer, confirm: uniq([...answer.confirm, ...asks]) };
  }
  // A stay saved now is said as it is planned (R5: "I'll redo the week once they arrive" for a stay already planned): its days
  // the plan has are planned with them at the table, the rest come with the next weekly plan.
  if (after) for (const s of listStays(db).filter((x) => !was.stays.has(x.id!))) {
    const planned = new Set(listSlotDays(db, { from: s.from, to: s.to }).map((d) => d.date!));
    const all = stayDates(s), have = all.filter((d) => planned.has(d));
    const who = s.who.join(" and ");
    answer.changed.push(!have.length ? `${who}'s stay is not planned yet: it comes with the weekly plan.`
      : have.length === all.length ? `${who}'s stay is planned: every day of it has them at the table.`
      : `${who}'s stay is planned up to ${dateText(have[have.length - 1])}, them at the table; the rest comes with the next weekly plan.`);
  }
  // An exception said for planned days ("no tiffin tomorrow"): those days planned again with it.
  const exDays = (saving.home.exceptions ?? []).flatMap((e) => listSlotDays(db, { from: today }).filter((d) => replannable(d, today) && datesOf(e, d.date!, d.date!).length > 0).map((d) => ({ date: d.date!, slot: d.slot })));
  if (exDays.length) {
    const r = await replan(deps.change, exDays, { scope: { kind: "exception", why: "an exception said for planned days" } });
    if (r.message) answer = { ...answer, message: answer.message ? `${answer.message}\n\n${r.message}` : r.message };
  }
  // A correction of something saved ("she comes at 9, not 8"): the Butler says in a few words that it is changed.
  // Acknowledged also when the plan's message goes out (round 16: a cook's time corrected was saved and never acknowledged).
  if (after && saving.home.corrected && answer.changed.length)
    answer = { ...answer, say: answer.message ? "They corrected something: acknowledge it in a few words (\"Got it, 9.\") with the message."
      : "They corrected something: acknowledge it in a few words (\"Got it, 9.\"), reading nothing else back." };
  // The plan kept to what is expected of it (round 14 invariants): a planned day that leaves out a visitor of a saved stay, or a
  // child whose box day it is, is planned again from the expected state (stays, boxes, away days, the family's own edits and
  // the calendar's events, which the plan reads); a day the family set by hand is their exception and kept.
  const settled = new Set(updateState(getHouse(db)).settled ?? []);
  const off = invariantGaps(db, today).filter((g) => !settled.has(`${g.date}|${g.slot.toLowerCase()}`));
  if (off.length) {
    patchUpdateState(db, h.id, (now) => ({ ...now, settled: [...(now.settled ?? []), ...off.map((g) => `${g.date}|${g.slot.toLowerCase()}`)].slice(-200) }), by);
    for (const g of off) ruleImpact({ stage: "update", rule: "invariant.replan", quote: `${g.date} ${g.slot}`, before: g.why, after: "planned again", effect: "changed" });
    const r = await replan(deps.change, off.map(({ date, slot, why }) => ({ date, slot, noted: [why] })), { scope: { kind: "correction", why: "a planned day off what is expected of it" }, onlyChanged: true });
    // Said with the rest, never dropped (round 16: a change the family never heard of).
    const joined = r.change ? joinChanges([...(answer.change ? [answer.change] : []), r.change]) : null;
    if (joined) answer = { ...answer, change: joined, message: changeMessage(joined) };
    else if (r.message) answer = { ...answer, message: answer.message ? `${answer.message}\n\n${r.message}` : r.message };
  }
  answer.gaps = await statusGaps(deps);
  savePass(db, h.id, { read: fresh, chat: toChat, consumed: fresh, held: heldNow(), gaps: answer.gaps, musts: { add: saving.mustsOpen, resolved: (m) => resolvedMust(db, m) },
    answered }, by);
  return answer;
}

/** The setup plan as the read sees it: its days and each meal's dishes as saved now. */
function planSent(db: Db, r: SetupRange): { days: string; meals: { date: string; day: string; meal: string; dishes?: string[]; skip?: string }[] } {
  return { days: `${r.from} to ${r.to}`, meals: listSlotDays(db, { from: r.from, to: r.to }).filter((d) => d.dishes.length || d.skip)
    .map((d) => ({ date: d.date!, day: weekdayLong(d.date!), meal: d.slot, ...(d.skip ? { skip: d.skip } : { dishes: d.dishes.map((x) => x.dish) }) })) };
}

/** The planned days that differ from what is expected of them, with why: a visitor of a saved stay at none of that day's home
 *  meals (the stay's meals when it names them), or a child with a box that day counted at the home meal it replaces and no box
 *  planned. Days the family set by hand, made, or eaten out are kept as they are (their exception). */
export function invariantGaps(db: Db, today: string): { date: string; slot: string; why: string }[] {
  const out: { date: string; slot: string; why: string }[] = [];
  const days = listSlotDays(db, { from: today }).filter((d) => !d.edited && d.status !== "confirmed" && !d.skip);
  // The expected state reads the family's exceptions: someone away, eating out or fasting at a meal, or with their box off,
  // is expected so (round 15).
  const exs = listExceptions(db);
  const excused = (p: string, date: string, slot: string) => exs.some((e) => ["away", "eat_out", "skip", "fast", "box_off"].includes(e.kind) && holdsOn(e, date, slot)
    && (!e.who?.length || e.who.some((x) => same(x, p))));
  const slots = listSlots(db), main = (n: string) => slots.find((s) => same(s.name, n))?.kind === "main";
  for (const st of listStays(db)) for (const d of days.filter((x) => x.date! >= st.from && x.date! <= st.to && main(x.slot) && (!st.meals?.length || st.meals.some((m) => same(m, x.slot))))) {
    const missing = st.who.filter((p) => !d.people.some((x) => same(x, p)) && !excused(p, d.date!, d.slot));
    if (missing.length) out.push({ date: d.date!, slot: d.slot, why: `${missing.join(", ")} staying, not at it` });
  }
  // A packed plate's person is at its home meal on its days (their plate is packed from it), unless an exception says not.
  const rules = listRules(db);
  for (const d of days.filter((x) => main(x.slot))) for (const p of packedOn(rules, d.date!, d.slot))
    if (!d.people.some((x) => same(x, p.who)) && !excused(p.who, d.date!, d.slot)) out.push({ date: d.date!, slot: d.slot, why: `${p.who}'s ${p.name} day, not at ${d.slot}` });
  return out.filter((x, i) => out.findIndex((y) => y.date === x.date && same(y.slot, x.slot)) === i);
}

/** Each plate asked for on one planned day put on that day (its category words as named dishes, A4), never one the family
 *  edited or said was made; their message joined with the answer's own. */
/** A plate asked for "somewhere" (no weekday in its words) on the day the read picked, moved off a day next to one that has
 *  its dish at that meal (S8-2: rajma chawal "twice a week, add it somewhere" put on Friday beside Thursday's): the nearest
 *  planned day of the meal free of it on both sides. Dates only. */
export function spacedDate(db: Db, x: { date: string; meal: string; dishes: string[]; quote: string }, today: string): string {
  if (daysOf(dayWordsIn(x.quote)).length) return x.date;
  const days = listSlotDays(db, { from: mondayOf(x.date), to: addDays(mondayOf(x.date), 6) }).filter((d) => same(d.slot, x.meal));
  const own = x.dishes.filter((n) => !catalogKind(matchDish(n)?.kind ?? "")?.staple).map(dishKey);
  const has = (date: string) => days.some((d) => d.date === date && d.dishes.some((y) => own.includes(dishKey(y.dish))));
  const near = (date: string) => has(addDays(date, -1)) || has(addDays(date, 1));
  if (!own.length || !near(x.date)) return x.date;
  // Never a day whose plate is the meal's dish for that weekday ("friday is pasta night").
  const dayDish = (d: SlotDay) => (getSlot(db, x.meal)?.templates ?? []).some((t) => t.days?.includes(weekdayOf(d.date!))
    && t.parts.some((p) => isKindPart(p) && !!p.dish && d.dishes.some((y) => dishKey(y.dish) === dishKey(p.dish!))));
  const free = days.filter((d) => d.date! >= today && !d.edited && d.status !== "confirmed" && !d.skip && !has(d.date!) && !near(d.date!) && !dayDish(d))
    .map((d) => d.date!).sort((p, q) => Math.abs(Date.parse(p) - Date.parse(x.date)) - Math.abs(Date.parse(q) - Date.parse(x.date)));
  if (free[0]) ruleImpact({ stage: "update", rule: "update.spacedDate", quote: x.quote, before: x.date, after: free[0], effect: "rescoped" });
  return free[0] ?? x.date;
}

/** A meal's dishes for everyone, and each person's own there (for_people). */
const familyDishes = (d: Pick<SlotDay, "dishes">) => d.dishes.filter((x) => !x.for_people.length);
const ownDishes = (d: Pick<SlotDay, "dishes">) => d.dishes.filter((x) => x.for_people.length > 0);
/** Are two dish names one dish: the same name, or the same catalog dish ("Oats" and "Oats porridge"). */
const sameDish = (a: string, b: string): boolean => dishKey(a) === dishKey(b) || (!!matchDish(a) && !!matchDish(b) && catalogDishId(a) === catalogDishId(b));
/** A person's own dish at a meal that a word names (the read saw it beside the meal's dishes): that dish, else none. */
export const ownNamed = (d: Pick<SlotDay, "dishes">, word: string) => ownDishes(d).find((x) => sameDish(x.dish, foodWord(word)));
/** A planned meal as a read sees it: its dishes for everyone, and each person's own there apart. */
export function mealForRead(d: SlotDay): { dishes: string[]; own?: Record<string, string[]> } {
  const own: Record<string, string[]> = {};
  for (const x of ownDishes(d)) { const who = x.for_people.join(" and "); own[who] = [...(own[who] ?? []), x.dish]; }
  return { dishes: familyDishes(d).map((x) => x.dish), ...(Object.keys(own).length ? { own } : {}) };
}
/** A plate asked for a planned day as dishes to set: each word a named dish (namedDishOf; a dish with its rice, two), a person's
 *  own dish there kept by its own name (it stays theirs: never also the family's), one dish of each rice or bread kind (round 16:
 *  "Steamed rice, Rice"). */
export function dayPlateDishes(db: Db, day: SlotDay, words: string[], cuisines: string[], quote = ""): string[] {
  const kindOf = kindOfIn(listLibrary(db)), out: string[] = [];
  // A dish the read put on the plate that is neither on the meal nor in their words, and is at another meal that day, is no
  // part of what they asked (round 16: curd rice added to a lunch beside the same day's curd rice dinner).
  const others = day.date ? listSlotDays(db, { from: day.date, to: day.date }).filter((d) => !same(d.slot, day.slot)).flatMap((d) => d.dishes.map((x) => x.dish)) : [];
  const said = ` ${plainWords(quote)} `;
  const unasked = (w: string) => !!quote && !day.dishes.some((y) => sameDish(y.dish, foodWord(w))) && !plainWords(foodWord(w)).split(" ").some((x) => said.includes(` ${x} `))
    && others.some((o) => sameDish(o, foodWord(w)));
  const stapleKind = (d: string) => { const k = kindOf(d).kind; return k && catalogKind(k)?.staple ? k.toLowerCase() : null; };
  for (const w of words.flatMap(withStaple)) {
    const own = ownNamed(day, w);
    if (!own && unasked(w)) { ruleImpact({ stage: "update", rule: "update.dayPlateUnasked", quote, before: words, after: w, effect: "dropped" }); continue; }
    const named = own?.dish ?? namedDishOf(db, day, w, cuisines, out) ?? cap(foodWord(w));
    const k = own ? null : stapleKind(named);
    if (out.some((d) => dishKey(d) === dishKey(named) || (!!k && stapleKind(d) === k && !ownNamed(day, d)))) {
      if (k) ruleImpact({ stage: "update", rule: "update.oneStaple", quote: w, before: [...out, named], after: out, effect: "dropped" });
      continue;
    }
    out.push(named);
  }
  return out;
}

async function withDayPlates(deps: UpdateDeps, a: UpdateAnswer, said: { date: string; meal: string; dishes: string[]; quote: string }[], today: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const swapped: Swapped[] = [], notDone: string[] = [], cuisines = houseCuisines(deps.db), settled: ChangeText[] = [], plates: NamedMeal[] = [];
  for (const x0 of said) {
    const x = { ...x0, date: spacedDate(deps.db, x0, today) };
    // A meal they set before is theirs to set again ("that's it really": the plate they said); only one made is not changed.
    const day = x.date >= today ? listSlotDays(deps.db, { from: x.date, to: x.date }).find((d) => same(d.slot, x.meal) && d.status !== "confirmed") : undefined;
    if (!day) { notDone.push(`I couldn't change ${weekdayLong(x.date)} ${x.meal.toLowerCase()}: it is made or set already.`); continue; }
    const dishes = dayPlateDishes(deps.db, day, x.dishes, cuisines, x.quote);
    // An add-on asked to be the family's own plate that day (U3: "he can just eat the chapati and dal like normal") is no
    // add-on that day: they eat the meal with everyone, never a copy of it.
    const slot = getSlot(deps.db, day.slot);
    const main = slot?.kind === "addon" && slot.addon_of ? listSlotDays(deps.db, { from: x.date, to: x.date }).find((d) => same(d.slot, slot.addon_of!)) : undefined;
    if (main && dishes.every((n) => main.dishes.some((m) => dishKey(m.dish) === dishKey(n)))) {
      const meal = { date: x.date, slot: day.slot };
      commit(deps.db, deps.emit, (tx, ch) => savePlan(tx, { scope: scopeOf("meal", [meal], "an add-on eaten as the family's meal"), drop: [meal], said: new Set([keyOf(meal)]) }, "app", ch));
      ruleImpact({ stage: "update", rule: "update.addonAsMain", quote: x.quote, before: dishes, after: null, effect: "dropped" });
      swapped.push({ date: x.date, slot: day.slot, dishes: [{ name: `the family's ${main.slot.toLowerCase()}` }] as Swapped["dishes"] });
      continue;
    }
    // A hard rule beats a request (R1: a dish asked on a dinner a guest eats at, while their rule holds then): the
    // meal stays as it was, and the reply says why in a few words and offers a day it can go.
    const b = dishBreaksAt(deps.db, x.date, day.slot, dishes, today);
    if (b.why.length) {
      ruleImpact({ stage: "update", rule: "update.dayPlateBreaks", quote: x.quote, before: dishes, after: null, effect: "dropped" });
      const other = b.instead[0];
      notDone.push(`I kept ${weekdayLong(x.date)} ${x.meal.toLowerCase()} as it was: ${b.rules.length ? `"${b.rules[0]}"` : "a food rule"} holds then.${other ? ` ${weekdayLong(other)} ${x.meal.toLowerCase()} works instead: shall I put it there?` : ""}`);
      continue;
    }
    plates.push({ date: x.date, slot: day.slot, count: (slot ? peopleAt(deps.db, day, slot).length : day.people.length) + day.guests.reduce((n, g) => n + g.count, 0),
      dishes: dishes.map((dish) => ({ dish, given: false })) });
  }
  // The plates' ingredients read in one call, then each set as said; those to settle are settled together, in one re-plan (owner:
  // "merge multiple llm calls into one"), the plan's loop then sees every plate the family set at once.
  await fillIngredients(deps.change, plates);
  const toSettle: { date: string; slot: string }[] = [];
  for (const m of plates) {
    const res = await post(deps, headers, "/api/slot-days", { date: m.date, slot: m.slot, settle: false,
      dishes: m.dishes.map(({ dish, ingredients }) => (ingredients?.length ? { dish, ingredients } : { dish })) });
    if (!res.ok) continue;
    if (res.body?.to_settle) toSettle.push(res.body.to_settle);
    swapped.push({ date: m.date, slot: m.slot, dishes: savedDishes(res.body) });
  }
  const r = toSettle.length ? await replan(deps.change, toSettle, { scope: { kind: "meal", why: `${toSettle.map((m) => `${m.slot} on ${m.date}`).join(", ")} set by hand` }, settle: true }) : null;
  if (r?.change) settled.push(r.change);
  if (!swapped.length) return { ...a, confirm: uniq([...a.confirm, ...notDone]) };
  // A plate settled by the plan's loop says every meal it changed (round 16); else the plate as set.
  const change = joinChanges([...(settled.length ? settled : [swapChange(swapped, deps.change.basePath)]), ...(a.change ? [a.change] : [])]);
  return { ...a, confirm: uniq([...a.confirm, ...notDone]), meals: [...(a.meals ?? []), ...swapped.map((m) => ({ date: m.date, slot: m.slot }))], changed: [...a.changed, ...swapped.map(swapLine)],
    ...(change ? { change, message: changeMessage(change) } : {}) };
}
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** One write through the app's own route, as the Butler's call made it. */
async function post(deps: UpdateDeps, headers: Record<string, string>, path: string, body: unknown): Promise<{ ok: boolean; body: any }> {
  const res = await deps.hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { ok: res.ok, body: await res.json().catch(() => null) };
}

/** The contents read for dishes new to the library that no catalog item answers (the read gave none): every planner tag. */
async function readContents(deps: UpdateDeps, dishes: { name: string; slot: string }[], task: ModelTask, by: string): Promise<void> {
  const ask = new Map(dishes.map((d) => [dishKey(d.name), { name: d.name, tags: new Set(PLANNER_READ_TAGS) }]));
  const read = await containsRead(deps.model, ask, Date.now() + CONTAINS_MS, deps.change.log ?? (() => {}), task);
  if (!read.size) return;
  commit(deps.db, deps.emit, (tx, ch) => {
    for (const d of dishes) {
      const r = read.get(dishKey(d.name)), row = getLibraryDish(tx, d.name, d.slot);
      if (!r || !row) continue;
      upsertLibrary(tx, { name: row.name, slot: d.slot, contains_read: uniq([...row.contains_read, ...Object.keys(r)]),
        contains: uniq([...row.contains.filter((t) => r[t] !== false), ...Object.keys(r).filter((t) => r[t])]) }, by, ch);
    }
  });
}
/** How long the contents read of new dishes may take. */
const CONTAINS_MS = 45_000;

const chatOf = (l: Line): ChatLine => ({ id: l.key, who: l.q ? "Q" : l.who ?? "A", text: l.text });
const listPeopleBrief = (db: Db) => db.select().from(people_t).all().filter((p) => p.active !== 0)
  .map((p) => ({ name: p.name, label: p.label, home: p.usually_home === 0 ? "visits" : "usually" }));
/** A must said in words is resolved once that person's (or the house's) allergies or diet are saved. */
const resolvedMust = (db: Db, m: string): boolean => {
  const who = m.split(":")[0];
  const p = getProfile(db, who);
  return !!p && (!!p.diet || !!p.allergies?.length);
};

// ── Feedback on the plan ──

/** A meal changed to the dishes the family named (`note`: said beside it). */
type Swapped = { date: string; slot: string; dishes: { name: string; note: string | null; for_people?: string[]; not_for?: string[] }[]; note?: string };
const swapLabel = (m: Swapped) => `${weekdayLong(m.date)} ${m.slot}`;
const swapLine = (m: Swapped) => `${swapLabel(m)}: ${m.dishes.map((d) => d.name).join(", ")}`;
/** The meals the family changed by name, as a change's message is made of them. */
const swapChange = (meals: Swapped[], basePath: string): ChangeText => ({ unmet: [], new_dishes: [], link: weekLink(basePath, mondayOf(meals[0].date)),
  meals: meals.map((m) => ({ label: swapLabel(m), skip: null, dishes: m.dishes, ...(m.note ? { note: m.note } : {}) })) });
/** A meal's dishes as saved, for its line: whose each is, so a person's own dish is said as theirs. */
const dishesOf = (d: Pick<SlotDay, "dishes"> | undefined): Swapped["dishes"] => (d?.dishes ?? []).map((y) => ({ name: y.dish, note: y.note ?? null, for_people: y.for_people, not_for: y.not_for }));
const savedDishes = (body: any): Swapped["dishes"] => dishesOf(body?.slot_day);

/** A family's word for a food, its count or article left out ("one dal", "a sabji": dal, sabji). */
const foodWord = (word: string): string => word.trim().replace(/^(?:a|an|one|some|any|just|only|the)\s+/i, "");
/** A dish's kind and sub-kind: the family's row, else the catalog's. */
const kindOfIn = (library: LibraryDish[]) => (dish: string) => { const r = library.find((x) => x.key === dishKey(dish)); const m = matchDish(dish); return { kind: r?.kind ?? m?.kind ?? null, sub: r?.sub ?? m?.sub ?? null }; };
/** Is a planned plate one of a meal's plates: a dish of each of its parts' kinds (and sub-kinds, when said), each family word's
 *  dish, and nothing of a kind it does not have (its staples aside). A linked part fits any plate. */
export function plateHolds(dishes: readonly string[], t: MealTemplate, kindOf: (dish: string) => { kind: string | null; sub: string | null }): boolean {
  const ofPart = (p: TemplatePart, d: string) => isItemsPart(p) ? p.items.some((x) => dishKey(x) === dishKey(d))
    : isKindPart(p) ? same(kindOf(d).kind ?? "", p.kind) && (!p.sub || same(kindOf(d).sub ?? "", p.sub)) : true;
  const parts = t.parts.filter((p) => isItemsPart(p) || isKindPart(p));
  if (!parts.every((p) => dishes.some((d) => ofPart(p, d)))) return false;
  return dishes.every((d) => parts.some((p) => ofPart(p, d)) || !!catalogKind(kindOf(d).kind ?? "")?.staple);
}
/** The words of a food said with a word before it that names no food ("usual sabji", "some normal dal": K2, round 15): its
 *  last words that name one. A dish named whole ("brinjal sabzi", "curd rice": a food before the kind) is those words. */
function dishWordOf(w0: string): string {
  if (matchDish(w0)) return w0;
  const ws = w0.split(/\s+/);
  const at = ws.findIndex((_, i) => i > 0 && !!matchDish(ws.slice(i).join(" ")));
  return at > 0 && !foodWordsIn(ws.slice(0, at).join(" ")).length ? ws.slice(at).join(" ") : w0;
}
/** A food said as a dish with its rice or bread ("rajma chawal"): the dish and the staple, each its own word; else the word.
 *  Catalog data only: the dish's own name, and a staple the rest of the words name. */
export function withStaple(word: string): string[] {
  const w0 = foodWord(word), m = matchDish(w0);
  if (!m?.item) return [word];
  const own = new Set(norm(m.item).split(" ")), rest = norm(w0).split(" ").filter((x) => x && !own.has(x)).join(" ");
  const s = rest ? matchDish(rest) : null;
  return s && catalogKind(s.kind)?.staple && !same(s.kind, m.kind) && !same(norm(w0), norm(m.item)) ? [m.item, rest] : [word];
}
/** A named dish for a category word at a meal ("sabji" at dinner: Bhindi), never the word itself as a dish (A4: "Sabji" planned):
 *  the family's own dish of that kind at that meal, else an everyday catalog dish of it in their cuisine, the one planned least
 *  that week and not on the plate. A word that names a dish ("aloo gobi", "chapati", "rice") is that dish. Null: no food. */
function namedDishOf(db: Db, day: SlotDay, word: string, cuisines: string[], plate: readonly string[] = [], avoid: (dish: string) => boolean = () => false): string | null {
  const w0 = foodWord(word);
  // The family's own dish of that meal by its name is that dish.
  const theirOwn = listLibrary(db).find((r) => same(r.slot, day.slot) && r.key === dishKey(w0));
  if (theirOwn) return theirOwn.name;
  const w = dishWordOf(w0), m = matchDish(w);
  // A dish named whole that the catalog does not hold ("Curd rice", "Brinjal sabzi") is that dish as said, never a dish of the
  // kind its last word names (round 16: curd rice saved as Rice, a brinjal sabzi as Bhindi sabzi).
  if (!m) return w === w0 && foodWordsIn(w0).length ? cap(w0) : null;
  if (m.item) return m.item;
  // A word for one dish of a kind ("sambar", "rasam") is that dish as said; a word for a whole kind of curry or vegetable
  // ("sabji", "dal") or for a food ("paneer", round 10: "Paneer, Sabzi" planned) is made a dish of it.
  if (m.by === "sub" && !same(m.sub ?? "", m.kind) && resolveTargets(w)[0]?.type !== "ingredient") return w.charAt(0).toUpperCase() + w.slice(1);
  // A base said by its word ("rice", "roti") is that plain dish, and so is a whole dish's ("dosa", "upma"): a cook knows it.
  const k = catalogKind(m.kind);
  if (k?.staple || k?.part === "complete") return w.charAt(0).toUpperCase() + w.slice(1);
  const library = listLibrary(db), week = listSlotDays(db, { from: mondayOf(day.date!), to: addDays(mondayOf(day.date!), 6) });
  const planned = (name: string) => week.filter((d) => d.dishes.some((x) => dishKey(x.dish) === dishKey(name))).length;
  const theirs = library.filter((r) => same(r.slot, day.slot) && !r.suggested && r.origin !== "planner_suggested" && same(r.kind ?? "", m.kind) && (!m.sub || same(r.sub ?? "", m.sub)));
  const pool = (theirs.length ? theirs.map((r) => r.name) : suggestable(m.kind, { sub: m.sub, cuisines }).filter((it) => it.tier === "everyday").map((it) => it.name))
    .filter((n) => !plate.some((p) => dishKey(p) === dishKey(n)) && !avoid(n));
  return [...pool].sort((a, b) => planned(a) - planned(b))[0] ?? null;
}
/** A plate set by hand with category words ("Rice, Sambar, Sabji": the Butler's own set_slot_day, Q6): each category word a named
 *  dish of that kind at that meal (namedDishOf), never the word as a dish. A dish's own name stays as given. One for each given. */
export function namedPlate(db: Db, date: string, slot: string, dishes: string[]): string[] {
  const day = { date, slot, dishes: [] } as unknown as SlotDay, cuisines = houseCuisines(db), out: string[] = [];
  // A category word, or one said with a word before it ("Usual sabji"), is a named dish of that kind (K2).
  const loose = (d: string) => { const ws = d.trim().split(/\s+/); return ws.length > 1 && !matchDish(d) && ws.slice(1).map((_, i) => ws.slice(i + 1).join(" ")).some((x) => categoryName(x)); };
  for (const d of dishes) out.push(categoryName(d) || loose(d) ? namedDishOf(db, day, d, cuisines, [...dishes, ...out]) ?? d : d);
  return out;
}
/** The read key that marks a meal a feedback message changed: a later update of the same words leaves it as the feedback set it. */
const fedKey = (meal: string, words: string) => `fb:${JSON.stringify([meal, plainWords(words)])}`;
/** The meals feedback changed, with its words, as marked (fedKey). */
const fedMeals = (st: UpdateState): { meal: string; words: string }[] => [...readKeys(st)].filter((k) => k.startsWith("fb:")).flatMap((k) => {
  try { const [meal, words] = JSON.parse(k.slice(3)); return typeof meal === "string" && typeof words === "string" ? [{ meal, words }] : []; } catch { return []; }
});

/** The plan feedback, its person's own meals and boxes plate rules again however it ends (plates.ts). */
export async function runFeedback(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  useHouseholdCatalog(deps.db);
  try { return await feedbackOnce(deps, b, by, headers); } finally { commit(deps.db, deps.emit, (tx, ch) => migratePlates(tx, by, ch)); }
}

/** The chat lines a feedback message answers: those sent with it, else the last ones kept. */
function chatAnswered(b: Record<string, unknown>, st: UpdateState): string[] {
  const given = Array.isArray(b.chat) ? linesOf({ chat: b.chat }) : [];
  return given.length ? given.map((l) => `${l.q ? "Q" : "A"}: ${l.text}`) : recentOf(st.chat ?? []);
}
/** Owner copy from the model said plainly (no long dashes). */
const plain = (t: string): string => t.replace(/\s*[—–]\s*/g, ", ");
/** A meal as its line in the message: its dishes as saved. */
const mealLine = (d: SlotDay): ChangeText["meals"][number] => ({ label: `${weekdayLong(d.date!)} ${d.slot}`, skip: d.skip ?? null, dishes: dishesOf(d) });
/** A meal's plate in a log line. */
const plateOf = (d: Pick<SlotDay, "dishes">): string[] => d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`);

/** What the family said about the plan, planned first and then acted on (owner, exp.9): the plan of action (judge/feedbackPlan.ts)
 *  says what each point means, its dates and meals and what stays; one read acts on it (judge/planEdit.ts); what they want kept
 *  goes through update, with the dates the plan resolved; the facts that are no edit (a name, two meals that are one, a meal
 *  stopped, a dish not made, a rating) through their own code; what code notices about each edit (findings, an edit outside the
 *  plan's meals among them) asked about once and the answer applied (planEdits.ts); the edits saved, the week scored again and
 *  every meal the edits made worse planned again around them (the plan's own loop). Then each point is checked against the
 *  saved plan; a point not done is acted on once more, then said plainly. One reply: every changed meal as saved, a short line
 *  for a point that needed no change or is not done, and the question if any. */
async function feedbackOnce(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const { db } = deps;
  const words = str(b.words) || refuse("words is required: what the family said about the plan, in their words");
  const who = str(b.who) || null, today = todayStr(deps.now());
  const log = deps.change.log ?? ((l: string) => console.log(`[planner] feedback: ${l}`));
  commit(db, deps.emit, (tx, ch) => restorePlates(tx, by, ch));
  // The week as it stands before their words: what the edits change, and what they make worse.
  const daysBefore = listSlotDays(db, { from: today }), judgedBefore = wrongNow(db, today);
  const chat = chatAnswered(b, updateState(getHouse(db)));
  const task = taskOf(db, await householdOf(deps), today);
  const readMs = deps.readMs ?? READ_MS;
  const first = editContext(db, { today, said: words, by: who, chat });

  // 1. The plan of action: every point, what it means, its dates and meals, what stays. None (the read failed): the act reads alone.
  const planned = await readJson(deps.model, actionPlanRequest(actionPlanInput(first.input), task), readMs);
  const points = planned.ok ? readActionPlan(planned.json) : [];
  log(planned.ok ? `action plan: ${JSON.stringify(planned.json)}` : `action plan not read (${planned.code}): acting without one`);
  dataLog("feedback-log", { said: words, chat, action_plan: planned.ok ? planned.json : null });
  const withPlan = (input: PlanEditInput): PlanEditInput => (points.length ? { ...input, action_plan: points } : input);
  const ask = (input: PlanEditInput) => readJson(deps.model, planEditRequest(withPlan(input), task), readMs);

  // 2. Acting on it.
  const r = await ask(first.input);
  if (!r.ok) return { ok: true, not_read_yet: true, say: FEEDBACK_NOT_READ_SAY, saved: [], gaps: [], confirm: [], changed: [] };
  // The read's answer as it came: what a run is diagnosed from.
  log(`edit read: ${JSON.stringify(r.json)}`);
  dataLog("feedback-log", { said: words, chat, answer: r.json });
  const read = readPlanEdit(r.json);

  // What they want kept from now on, read and saved first: the edits are checked against it. Each with the dates its point
  // resolved, and only the meals the edits and its point name planned again.
  const kept: UpdateAnswer[] = [];
  const remember = async (items: PlanEditAnswer["remember"], edits: PlanEdit[], ctx: EditContext) => {
    if (!items.length) return;
    const pointOf = (x: { point?: string }) => points.find((p) => p.id === x.point);
    const named = [...edits.flatMap((e) => { const t = mealOfId(ctx.meals, e.meal); return t ? [{ date: t.day.date!, slot: t.day.slot }] : []; }),
      ...items.flatMap((x) => { const p = pointOf(x); return p ? pointMeals(ctx, p) : []; })];
    const said = items.map((x) => { const when = datesText(pointOf(x)?.dates ?? []); return { topic: "plan", ...(who ? { who } : {}), words: when ? `${x.words} (${when})` : x.words }; });
    kept.push(await (deps.update ?? ((x, y, z) => runUpdate(deps, x, y, z)))({ updates: said, ...(b.chat !== undefined ? { chat: b.chat } : {}),
      ...(named.length ? { named: uniqMeals(named) } : {}) }, by, headers));
    commit(db, deps.emit, (tx, ch) => restorePlates(tx, by, ch));
  };
  await remember(read.remember, read.edits, first);

  // The facts that are no plan edit, each through its own code.
  const facts = applyMealChanges(db, deps.emit, read, today, by);
  const changed = [...facts.changed], confirm = [...facts.confirm];
  for (const x of read.not_made) {
    const t = mealOfId(first.meals, x.meal);
    if (!t) continue;
    const res = await post(deps, headers, "/api/slot-days/feedback", { date: t.day.date, slot: t.day.slot, dish: x.dish, made: false, ...(who ? { who } : {}), quote: x.words || words });
    if (res.ok) changed.push(`${x.dish} on ${dateText(t.day.date!)}: noted as not made`);
  }
  for (const x of read.rating) {
    const t = x.meal ? mealOfId(first.meals, x.meal) : undefined;
    const res = await post(deps, headers, "/api/dish-book/ratings", { ...(t ? { date: t.day.date } : {}), ratings: [{ dish: x.dish, rating: x.rating, note: x.words || words, ...(who ? { said_by: who } : {}) }] });
    if (res.ok) changed.push(`${x.dish}: noted`);
  }

  // The edits read for what code notices about them (findings, owner exp.6: never a refusal; an edit of a meal the plan of action
  // names for no point among them) and saved. The edits with findings the read had not seen, an edit of no planned meal, and
  // those the save point refused are asked about once more, with what was noticed; what the model answers then is applied (an
  // edit it says nothing more of stands as it first chose). The op never throws for an edit.
  const lastPerMeal = (es: PlanEdit[]) => es.filter((e, i) => !es.slice(i + 1).some((y) => same(y.meal, e.meal)));
  const ctx = editContext(db, { today, said: words, by: who, chat });
  const save = (es: CheckedEdit[]) => {
    const failed = saveEdits(db, deps.emit, es, by, who);
    for (const x of failed) ruleImpact({ stage: "feedback", rule: "feedback.editRefused", quote: x.meal, before: x.dishes, after: x.why, effect: "dropped" });
    for (const e of es) if (e.findings.length && !failed.some((f) => same(f.meal, mealId(e.ref))))
      ruleImpact({ stage: "feedback", rule: "feedback.editFindings", quote: mealId(e.ref), before: e.family, after: findingTexts(e.findings), effect: "added" });
    return { saved: es.filter((e) => !failed.some((f) => same(f.meal, mealId(e.ref)))), failed };
  };
  const edits1 = lastPerMeal(read.edits);
  const read1 = readEdits(db, ctx, edits1);
  const pointOfEdit = (e: CheckedEdit) => edits1.find((x) => same(x.meal, mealId(e.ref)))?.point;
  const noticed = read1.ok.flatMap((e) => { const fs = [...newFindings(ctx, e), ...planScopeFindings(points, e, pointOfEdit(e))];
    return fs.length ? [{ meal: mealId(e.ref), dishes: e.family, findings: fs }] : []; });
  const held = read1.ok.filter((e) => noticed.some((x) => same(x.meal, mealId(e.ref))));
  const firstSaved = save(read1.ok.filter((e) => !held.includes(e)));
  const checked: { ok: CheckedEdit[]; same: CheckedEdit[]; refused: { meal: string }[] } = { ok: firstSaved.saved, same: read1.same, refused: [] };
  const noChange = [...read.no_change];
  const asked: PlanEdit[] = [];
  let question = read.question;
  const reasks = [...noticed, ...read1.unplaced, ...firstSaved.failed.map((f) => ({ meal: f.meal, dishes: f.dishes, findings: f.why }))];
  if (reasks.length) {
    const again = await ask({ ...ctx.input, findings: reasks });
    const second = again.ok ? readPlanEdit(again.json) : null;
    if (again.ok) { log(`edit read again: ${JSON.stringify(again.json)}`); dataLog("feedback-log", { said: words, findings: reasks, answer: again.json }); }
    const isAsked = (m: string) => reasks.some((x) => same(x.meal, m));
    const said = (m: string) => (second?.edits ?? []).some((e) => same(e.meal, m)) || !!second?.no_change.length || !!second?.question;
    asked.push(...(second?.edits ?? []));
    const re = readEdits(db, ctx, lastPerMeal((second?.edits ?? []).filter((e) => isAsked(e.meal))));
    const last = save([...re.ok, ...held.filter((e) => !said(mealId(e.ref)))]);
    checked.ok.push(...last.saved);
    checked.same.push(...re.same);
    checked.refused.push(...last.failed, ...re.unplaced, ...[...read1.unplaced, ...firstSaved.failed].filter((x) => !said(x.meal)));
    noChange.push(...(second?.no_change ?? []).filter((x) => !noChange.some((y) => y.reason === x.reason)));
    question ??= second?.question ?? null;
  }
  // An edit still not saved (the save point's scope, or no planned meal) is said honestly, and asked about.
  const refusedAsks = checked.refused.flatMap((x) => { const t = mealOfId(ctx.meals, x.meal);
    return t ? [`I couldn't change ${weekdayLong(t.day.date!)} ${t.day.slot.toLowerCase()} that way. What would you like there instead?`] : []; });
  const questions = uniq([...(question ? [plain(question)] : []), ...refusedAsks]);

  // The week scored again: a meal the edits made worse (a hard gate it now fails, its cooking or someone now below their bar) is
  // planned again with the edited meals, those kept as set and settled (the plan's own repair, plate, meal then day).
  const settled: Replanned[] = [];
  const settle = async (edited: MealRef[]) => {
    const editedKeys = new Set(edited.map((m) => slotDayKey(m.date, m.slot)));
    const judgedNow = wrongNow(db, today);
    const worse = listSlotDays(db, { from: today }).filter((d) => replannable(d, today) && !editedKeys.has(slotDayKey(d.date!, d.slot))
      && worseNow(judgedNow.get(slotDayKey(d.date!, d.slot)), judgedBefore.get(slotDayKey(d.date!, d.slot)))).map((d) => ({ date: d.date!, slot: d.slot }));
    for (const m of worse) ruleImpact({ stage: "feedback", rule: "feedback.repair", quote: words, before: `${m.date} ${m.slot}`, after: "planned again: made worse by the edits", effect: "changed" });
    if (!edited.length && !worse.length) return;
    const s = await replan(deps.change, [...edited, ...worse], { scope: { kind: "meal", why: "the family's feedback on the plan" }, settle: "whole" });
    if (s?.planned === false) log(`edits saved, not settled: ${s.say ?? "the plan could not run"}`);
    if (s) settled.push(s);
  };
  await settle(checked.ok.map((e) => e.ref));

  // 3. Each point checked against the saved plan; one not done is acted on once more, then checked again.
  const check = async (ps: ActionPoint[]): Promise<PointOutcome[]> => {
    if (!ps.length) return [];
    const input = doneCheckInput(db, { today, points: ps, before: daysBefore, remembered: kept.flatMap((x) => x.saved), asked: questions });
    const c = await readJson(deps.model, doneCheckRequest(input, task), readMs);
    log(c.ok ? `done check: ${JSON.stringify(c.json)}` : `done check not read (${c.code})`);
    const out = c.ok ? readDoneCheck(c.json, ps.map((p) => p.id)) : [];
    dataLog("feedback-log", { said: words, done_check: out });
    return out;
  };
  const outcomes = new Map((await check(points)).map((o) => [o.id, o]));
  const missed = points.filter((p) => outcomes.get(p.id)?.done === false && actsOnPlan(p));
  if (missed.length) {
    const now = editContext(db, { today, said: words, by: who, chat });
    const again = await ask({ ...now.input, not_done: missed.map((p) => ({ point: p.id, quote: p.quote, missing: outcomes.get(p.id)?.missing ?? "" })) });
    if (again.ok) {
      log(`edit read for points not done: ${JSON.stringify(again.json)}`);
      dataLog("feedback-log", { said: words, not_done: missed.map((p) => p.id), answer: again.json });
      const third = readPlanEdit(again.json);
      asked.push(...third.edits);
      await remember(third.remember, third.edits, now);
      const re = readEdits(db, editContext(db, { today, said: words, by: who, chat }), lastPerMeal(third.edits));
      const last = save(re.ok);
      checked.ok.push(...last.saved);
      checked.same.push(...re.same);
      await settle(last.saved.map((e) => e.ref));
    }
    for (const o of await check(missed)) outcomes.set(o.id, o);
  }
  for (const p of points) ruleImpact({ stage: "feedback", rule: "feedback.point", quote: p.quote, before: p.means,
    after: outcomes.get(p.id) ? (outcomes.get(p.id)!.done ? "done" : `not done: ${outcomes.get(p.id)!.missing}`) : "not checked", effect: "added" });
  for (const e of checked.ok) ruleImpact({ stage: "feedback", rule: "feedback.edit", quote: e.words || words, before: plateOf(e.before), after: [...e.family, ...e.own.flatMap((o) => o.dishes.map((n) => `${n} (${o.who.join("+")})`))], effect: "changed" });
  for (const e of checked.same) ruleImpact({ stage: "feedback", rule: "feedback.noChange", quote: e.words || words, before: plateOf(e.before), after: "already as asked", effect: "added" });
  for (const x of noChange) ruleImpact({ stage: "feedback", rule: "feedback.noChange", quote: x.words || words, before: null, after: x.reason, effect: "added" });
  for (const q of questions) ruleImpact({ stage: "feedback", rule: "feedback.question", quote: words, before: null, after: q, effect: "added" });

  // Their words kept beside the edits saved.
  const said = [...checked.ok.map((e) => ({ date: e.ref.date, slot: e.ref.slot, dish: plateOf(e.before).join(", ") || e.ref.slot, to: e.family.join(", "), quote: e.words || words })),
    ...noChange.map((x) => ({ date: null, slot: null, dish: "the plan", to: null, quote: x.words || words }))];
  if (said.length) commit(db, deps.emit, (tx, ch) => recordFeedback(tx, said.map((x) => ({ ...x, kind: "said" as const, who })), by, ch));

  // The setup's plan is confirmed by this reply only once its edits are saved, or every point needed no change.
  const pending = pendingRange(db, today);
  if (pending && !questions.length && (checked.ok.length || checked.same.length || noChange.length)) markConfirmed(db, words);

  // One reply, from the plan as saved: every meal this message changed as its new plate; a short line for each point that needed
  // no change (never one the check found the saved plan does not do) or is still not done; the question.
  const nowDays = listSlotDays(db, { from: today });
  const changedKeys = changedMeals(daysBefore, nowDays);
  const slotsOrder = listSlots(db), order = (slot: string) => slotsOrder.find((x) => same(x.name, slot))?.order ?? 99;
  const lines = nowDays.filter((d) => changedKeys.has(slotDayKey(d.date!, d.slot))).sort((x, y) => x.date!.localeCompare(y.date!) || order(x.slot) - order(y.slot));
  const notDone = points.flatMap((p) => { const o = outcomes.get(p.id); return o && !o.done && actsOnPlan(p) ? [notDoneLine(o.missing || p.quote)] : []; });
  const stays = noChange.filter((x, i) => x.reason && outcomes.get(x.point ?? "")?.done !== false && !(x.point && noChange.findIndex((y) => y.point === x.point) < i)).map((x) => plain(x.reason));
  const pointLines = uniq([...stays, ...notDone]);
  // A meal asked for as it already is: its plate as saved, unless the check found its point not done.
  const pointOfSame = (e: CheckedEdit) => [...edits1, ...asked].find((x) => same(x.meal, mealId(e.ref)))?.point;
  const asIs = checked.same.filter((e) => !changedKeys.has(slotDayKey(e.ref.date, e.ref.slot)) && outcomes.get(pointOfSame(e) ?? "")?.done !== false)
    .flatMap((e) => nowDays.filter((d) => d.date === e.ref.date && same(d.slot, e.ref.slot)));
  const mine: ChangeText = { meals: [...lines.map((d) => mealLine(d)), ...asIs.map((d) => ({ ...mealLine(d), unchanged: true as const }))], unmet: settled.flatMap((s) => s.change?.unmet ?? []), new_dishes: settled.flatMap((s) => s.change?.new_dishes ?? []),
    question: questions[0] ?? settled.find((s) => s.change?.question)?.change?.question ?? null,
    link: weekLink(deps.change.basePath, mondayOf(lines[0]?.date ?? today)), ...(pointLines.length ? { points: pointLines } : {}) };
  const more = joinAnswers(kept);
  const joined = joinChanges([mine, ...(more?.change ? [more.change] : [])]);
  const change = joined && (joined.meals.length || joined.points?.length || joined.question || joined.unmet.length || joined.new_dishes.length) ? joined : null;
  const message = change ? changeMessage(change) : "";
  changed.push(...lines.map((d) => `${weekdayLong(d.date!)} ${d.slot}: ${d.dishes.map((x) => x.dish).join(", ")}`));
  // The meals this message changed are marked with its words: the update the Butler sends with the same lines leaves them as
  // they are now (round 16: it set them again from its own read).
  const fed = uniq([...changedKeys, ...checked.same.map((e) => slotDayKey(e.ref.date, e.ref.slot))]).map((k) => fedKey(k, words));
  patchUpdateState(db, getHouse(db).id, (now) => ({ ...now, feedback_rounds: (now.feedback_rounds ?? 0) + 1, ...(fed.length ? { read: markRead(now, fed) } : {}) }), by);
  // Its questions kept as the update's are, handed out now: the setup is not done while one waits for the family (Y5). The
  // first is in the message; the others go beside it.
  const asks = uniq([...questions, ...confirm]).map((text) => ({ key: askKey("feedback", text), text, kind: "feedback" as const }));
  if (asks.length) { recordAsks(db, asks); markAsked(db, asks.map((x) => x.key)); }
  const settledTo = settled.flatMap((s) => s.send_to ?? []);
  const sendTo = more?.send_to ?? (settledTo.length ? uniq(settledTo) : undefined);
  return { ok: true, saved: more?.saved ?? [], gaps: more?.gaps ?? [], confirm: uniq([...questions.slice(1), ...confirm, ...(more?.confirm ?? [])]).slice(0, ASK_MAX),
    changed: [...changed, ...(more?.changed ?? [])], meals: [...lines.map((d) => ({ date: d.date!, slot: d.slot })), ...(more?.meals ?? [])].filter((m, i, all) => all.findIndex((x) => x.date === m.date && same(x.slot, m.slot)) === i),
    ...(message ? { message } : {}), ...(change ? { change } : {}), ...(sendTo ? { send_to: sendTo } : {}),
    ...(more?.not_read_yet ? { not_read_yet: true as const, say: more.say } : more?.say ? { say: more.say } : {}) };
}

/** A point whose doing is in the plan: meals changed, something kept from now on, or meals that already do it. */
const actsOnPlan = (p: ActionPoint): boolean => p.actions.some((a) => a === "edit" || a === "remember" || a === "no_change");
/** A point still not in the plan after a second try, said plainly. */
const notDoneLine = (what: string): string => `I couldn't get this in yet: ${plain(what).replace(/[.\s]+$/, "")}.`;
/** Meals named once each. */
const uniqMeals = (ms: MealRef[]): MealRef[] => ms.filter((m, i) => ms.findIndex((x) => x.date === m.date && same(x.slot, m.slot)) === i);
/** The updates of one feedback message as one answer (the first one's, with the later ones' saved lines, meals and change). */
function joinAnswers(as: UpdateAnswer[]): UpdateAnswer | null {
  if (as.length <= 1) return as[0] ?? null;
  const a = as[0];
  const changes = as.flatMap((x) => (x.change ? [x.change] : []));
  const change = joinChanges(changes);
  return { ...a, saved: uniq(as.flatMap((x) => x.saved)), gaps: as.flatMap((x) => x.gaps), confirm: uniq(as.flatMap((x) => x.confirm)),
    changed: as.flatMap((x) => x.changed), meals: as.flatMap((x) => x.meals ?? []), ...(change ? { change } : {}),
    ...(as.find((x) => x.not_read_yet) ? { not_read_yet: true as const, say: as.find((x) => x.not_read_yet)!.say } : {}) };
}

// ── The routes ──

/** An answer as the Butler gets it: what a message is made of stays here. */
const sent = ({ change: _c, ...a }: UpdateAnswer): Omit<UpdateAnswer, "change"> => a;

const forwarded = (c: Context): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const k of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(k); if (v) out[k] = v; }
  return out;
};

/** Several update calls sent while one is reading (messages that came during one Butler turn, each passed on): read together,
 *  in one read, once the running one is done, and each of those calls answered with that one read's answer. A call that comes
 *  when none is reading starts at once. Their chat lines are joined in order (a line sent twice is one), their updates too. */
export function batchedUpdate(run: Update): Update {
  type Waiting = { b: Record<string, unknown>; by: string; headers: Record<string, string>; done: (a: Promise<UpdateAnswer>) => void };
  let queue: Waiting[] = [], busy = false;
  const join = (bs: Record<string, unknown>[]): Record<string, unknown> => {
    const chat = bs.flatMap((b) => (Array.isArray(b.chat) ? b.chat : [])).filter((c, i, all) => !isObject(c) || all.findIndex((x) => isObject(x) && x.id === c.id) === i);
    const updates = bs.flatMap((b) => (Array.isArray(b.updates) ? b.updates : []));
    const butler = bs.map((b) => b.butler).find((x) => typeof x === "string" && x.trim());
    return { ...(chat.length ? { chat } : {}), ...(updates.length ? { updates } : {}), ...(butler ? { butler } : {}) };
  };
  const drain = async () => {
    busy = true;
    while (queue.length) {
      const batch = queue;
      queue = [];
      const answer = run(batch.length === 1 ? batch[0].b : join(batch.map((x) => x.b)), batch[0].by, batch[batch.length - 1].headers);
      for (const x of batch) x.done(answer);
      await answer.catch(() => null);
    }
    busy = false;
  };
  return (b, by, headers) => new Promise<UpdateAnswer>((resolve, reject) => {
    queue.push({ b, by, headers, done: (a) => a.then(resolve, reject) });
    if (!busy) void drain();
  });
}

export function mountUpdateRoutes(hono: Hono<any>, deps: Omit<UpdateDeps, "hono">) {
  const write = writeRoutes(hono);
  const d: UpdateDeps = { ...deps, hono };
  const update = batchedUpdate((b, by, h) => runUpdate(d, b, by, h));
  d.update = update;
  write("/api/setup/update", async (b, by, c) => ({ body: sent(await update(b, by, forwarded(c))) }));
  // apply_setup { household?, transcript, butler? } (the one-call setup the evals use): the transcript's lines not read before,
  // through the same one read; its answer in apply_setup's shape.
  write("/api/family/setup", async (b, by, c) => {
    if (b.butler !== undefined && b.butler !== null && typeof b.butler !== "string") refuse("butler must be the Butler's name as it labels its lines");
    const facts = b.household ?? (d.household ? await d.household().catch(() => null) : null) ?? undefined;
    const transcript = transcriptLines(b.transcript, { butler: typeof b.butler === "string" ? b.butler : undefined, people: householdFacts(withPlannerPeople(facts, d.db)).people.map((p) => p.name) });
    if (!transcript.length) refuse("transcript is required: the planner's questions and the family's replies, word for word, as Q: / A: lines");
    if (!transcript.some((l) => /^A\d*:/i.test(l))) refuse("transcript has no family replies: send the planner's questions and the family's replies word for word, as Q: / A: lines (\"A: rice, sambar and a poriyal\"), never a summary");
    const speaker = householdFacts(facts).speaker || "Family";
    const chat = transcript.map((l, i) => { const q = /^Q:/i.test(l), text = l.replace(/^(?:Q|A\d*):\s*/i, "");
      return { id: `t${i}:${plainWords(text).slice(0, 60)}`, who: q ? "Butler" : speaker, text }; });
    const a = await runUpdate({ ...d, household: async () => facts }, { chat }, by, forwarded(c));
    if (a.not_read_yet) return { body: { ok: false, reason: "not_read_yet", say: "I couldn't save the setup just now. Tell me \"save my setup\" in a little while; nothing you told me is lost." } };
    const asks = openAsks(d.db).filter((x) => !x.asked_at).map((x) => x.text);
    return { body: { ok: true, said: [...a.saved, ...a.changed, ...asks].join("\n") || "I didn't change anything from that.", facts: a.saved, changed: a.changed, noted: [], dropped: [],
      asks, correction: planned(d.db), model: "read" } };
  });
  write("/api/setup/feedback", async (b, by, c) => ({ body: sent(await runFeedback(d, b, by, forwarded(c))) }));
  // plan { from?, days? }: the first plan of the setup, 3 days from tomorrow (today when the day has barely begun) unless said.
  write("/api/setup/plan", async (b, _by, c) => {
    // The setup's plan step while a plan is not confirmed: that plan again with the ask, whatever days were asked for.
    const today = todayStr(d.now()), pending = settingUp(d.db, today) ? pendingRange(d.db, today) : null;
    if (pending) return { body: pendingAnswer(d.db, pending) };
    const from = b.from === undefined ? firstPlanFrom(todayStr(d.now()), d.now()) : str(b.from);
    const days = b.days === undefined ? FIRST_PLAN_DAYS : b.days;
    const res = await hono.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json", ...forwarded(c) }, body: JSON.stringify({ from, days }) });
    const body = await res.json().catch(() => null) as any;
    if (!res.ok) refuse(body?.reason ?? `the plan was not made (${res.status})`);
    return { body };
  });
}
