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
//   feedback { words, who?, chat? }: plan feedback, ratings, swaps and "we didn't make this", through the same path; a small one
//     changes one meal.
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
import { FLEX_MIN, PERSON_MIN } from "./score/profile";
import { applyHousehold, categoryName, dayWordsIn, personIn, quoted, quotedItems, recentOf, savedState, seedHome, storeAsks } from "./read";
import { READ_SCHEMA, readSystem } from "./readPrompt";
import { done, firstPlanFrom, handOutPlate, readSnapshot, setupStatus, FIRST_PLAN_DAYS, mergeWho, type Missing } from "./setupStatus";
import { savePlan } from "./route/savePoint";
import { doublePlatesOf, hardBreaksOf } from "./route/checks";
import { keyOf, scopeOf } from "./route/scope";
import { commit, getLibraryDish, getSlot, removeRule, listLibrary, listRules, listSlotDays, listSlots, upsertLibrary, type Change, type LibraryDish, type Rule, type SlotDay, type SlotDishInput } from "./slotStore";
import { catalogDishId, catalogKind, isBaseDish, isItemsPart, isKindPart, matchDish, norm, PLANNER_READ_TAGS, suggestable, type MealTemplate, type TemplatePart } from "./kinds";
import { dishKey } from "./dishText";
import { changedMeals, houseCuisines, kitchenCooks } from "./makePlan";
import { editQuestion } from "./editEffects";
import { windowBase } from "./score/window";
import { says } from "./score/factors";
import { PORTION_WORDS, syncAges, changedFields, checkProfile, getProfile, HOUSE, isHouseWord, listProfiles, listStays, rederive, renamePerson, savePerson, saveProfile, saveStay,
  stayDates, type DietProfile, type Said } from "./profiles";
import { foodWordsIn, resolveTargets } from "./targets";
import { meaningOf, saysNoFood } from "./ruleScope";
import { dataLog, ruleImpact } from "./ruleImpact";
import { dishBreaksAt, replan, replannable, staleSlotDays, type ChangeDeps, type Replanned } from "./changes";
import { replacedMeal, ruleHolds } from "./planDays";
import { datesOf, holdsOn, kindAt, listExceptions } from "./exceptions";
import { applyMealChanges, isMealChange, recordFeedback, replanDays, swappedPlate } from "./feedback";
import { ALREADY_NOTE, changeMessage, joinChanges, weekLink, type ChangeText } from "./messages";
import { askKey, asksOf, closeAsked, closeAsks, markAsked, markRead, openAsks, patchUpdateState, readKeys, recordAsks, updateState, type ChatLine, type Gap, type Held, type NewAsk, type UpdateState } from "./updateState";
import { APP_NAMES, type SaidSource } from "./db/constants";
import { STYLE_PROPS, STYLE_READ, styleChange, styleSaid } from "./score/feedback";
import { applyProfileChanges, getScoreProfile } from "./score/profileStore";
import type { ProfileChange } from "./score/profile";
import { readPlanStyle } from "./score/setupStyle";
import { carriesPlan, markConfirmed, markShown, onRangeDays, pendingAnswer, pendingRange, type SetupRange } from "./setupRanges";
import { settingUp } from "./planRange";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** At most this many questions go back to the Butler at a time (2 to 3 per message: design 02 principle 6). */
export const ASK_MAX = 3;
/** How long a read may take before the answer is "not read yet" (Flock waits 3 minutes for an operation). */
export const READ_MS = 150_000;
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

/** The family's rules as one meaning each, by structure: an avoid of no food goes (a diet is the profile's), two of one meaning
 *  are one (the first kept). Returns how many were let go. */
export function tidyRules(tx: Db, by: string, changes: Change[]): number {
  let gone = 0;
  for (const r of listRules(tx).filter((x) => !x.source)) {
    if (saysNoFood(r)) { removeRule(tx, r.id, by, changes); gone++; ruleImpact({ stage: "update", rule: "ruleScope.saysNoFood", quote: r.quote, before: ruleSaid(r), after: null, effect: "dropped" }); }
  }
  // A person's own copy of a house rule stays theirs (round 15 audit: it was lost when the house rule changed); only the same
  // rule twice is one.
  const seen = new Set<string>();
  for (const r of listRules(tx).filter((x) => !x.source)) {
    const k = meaningOf(r);
    if (seen.has(k)) { removeRule(tx, r.id, by, changes); gone++; ruleImpact({ stage: "update", rule: "ruleScope.meaningOf", quote: r.quote, before: ruleSaid(r), after: "one rule of that meaning", effect: "merged" }); } else seen.add(k);
  }
  return gone;
}

/** The family's diet rows give way to the profiles (one fact, one home): a veg, egg or no_eggs row goes once a profile says a
 *  diet, so do the rows a profile already holds (coveredReaderRows), and every row written gets its said: a rule by its own
 *  quote, a dish by its name (`saidOf`: who said those words, and where). */
function tidyReaderRows(tx: Db, by: string, changes: Change[], saidOf: (quote: string) => Said): Rule[] {
  const drop = (r: Rule) => { tx.delete(rules_t).where(eq(rules_t.id, r.id)).run(); changes.push(["rules", r.id, "delete", by]); };
  // Only the rows of whoever's profile says a diet (round 15 audit: every person's went when any profile had one).
  const dieted = listProfiles(tx).filter((p) => p.diet).map((p) => (same(p.who, HOUSE) ? null : p.who.toLowerCase()));
  for (const r of listRules(tx).filter((x) => !x.source && ["veg", "egg", "no_eggs"].includes(x.what) && dieted.includes(x.who ? x.who.toLowerCase() : null))) drop(r);
  for (const r of tx.select().from(rules_t).where(and(isNull(rules_t.said), isNull(rules_t.source))).all())
    tx.update(rules_t).set({ said: JSON.stringify(saidOf(r.quote)) }).where(eq(rules_t.id, r.id)).run();
  for (const d of tx.select().from(library_t).where(isNull(library_t.provenance)).all())
    tx.update(library_t).set({ provenance: JSON.stringify(saidOf(d.name)) }).where(eq(library_t.id, d.id)).run();
  rederive(tx, by, changes);
  const covered = coveredReaderRows(listRules(tx));
  for (const r of covered) drop(r);
  return covered;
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
/** A planned meal as judged: what is wrong with it (empty: it passes) and its overall score. */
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
      ...Object.entries(m.scores.person).filter(([, v]) => v < Math.min(min, FLEX_MIN)).map(([p]) => `low:${p.toLowerCase()}`)] }]));
  } catch { return new Map(); }
}
/** Is a meal made wrong by what the family just said: a hard gate it now fails, its cooking or someone now below their bar. */
const worseNow = (after: Judged | undefined, prior: Judged | undefined): boolean => !!after && after.wrong.some((x) => !(prior?.wrong ?? []).includes(x));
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
  const failsNow = staleSlotDays(db, today).filter((x) => x.why !== "check" && !was.stale.has(`${x.date}|${x.slot.toLowerCase()}`)).map(({ date, slot }) => ({ date, slot }));
  const about = [...failsNow, ...[...stayMeals, ...slotMeals].map((d) => ({ date: d.date!, slot: d.slot }))];
  const touched = ruleMeals.map((d) => ({ date: d.date!, slot: d.slot }))
    .filter((t, i, all) => all.findIndex((x) => x.date === t.date && same(x.slot, t.slot)) === i && !about.some((x) => x.date === t.date && same(x.slot, t.slot)));
  const now = wrongNow(db, today);
  const madeWrong = (t: { date: string; slot: string }) => { const k = `${t.date}|${t.slot.toLowerCase()}`; return worseNow(now.get(k), was.wrong.get(k)); };
  const kept = touched.filter((t) => !madeWrong(t));
  for (const t of kept) ruleImpact({ stage: "update", rule: "update.keptAsSent", quote: `${t.date} ${t.slot}`, before: "planned again", after: "kept as sent: still passes", effect: "dropped" });
  if (about.length || touched.length) ruleImpact({ stage: "update", rule: "update.replanWhy", quote: "", before: { fails: failsNow.map((t) => `${t.date} ${t.slot}`), stays: stayMeals.length, plates: slotMeals.map((d) => `${d.date} ${d.slot}`), rules: touched.filter(madeWrong).map((t) => `${t.date} ${t.slot}`) }, after: null, effect: "added" });
  const meals = [...about, ...touched.filter(madeWrong), ...newMeals].filter((t, i, all) => all.findIndex((x) => x.date === t.date && same(x.slot, t.slot)) === i);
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
  const newLines = (() => { let n = 0; return fresh.map((l) => (l.q ? `Q: ${l.text}` : `${n++}. ${l.who ? `${l.who}: ` : ""}${l.text}`)); })();
  const r = await readJson(deps.model, { tier: "best", task, purpose: "update: read the new lines", system: readSystem(), schema: READ_SCHEMA,
    user: JSON.stringify({ today, weekday: weekdayLong(today), after_setup: after, household: household ?? {}, saved: savedState(db),
      open: status0.missing.map((m) => ({ id: m.id, ask: m.ask ?? m.what })), waiting: after ? held.map((x) => ({ id: x.id, ask: x.ask, lines: x.lines })) : [],
      recent: recentOf(st.chat ?? []), new: newLines, ...(pending ? { plan_sent: planSent(db, pending) } : {}),
      ...(after ? { planned: listSlotDays(db, { from: today, to: addDays(today, 13) }).filter((d) => d.dishes.length || d.skip).map((d) => ({ date: d.date, day: weekdayLong(d.date!), meal: d.slot,
        ...(d.skip ? { skip: d.skip } : mealForRead(d)) })) } : {}) }) }, deps.readMs ?? READ_MS);
  if (!r.ok) return notRead(`read: ${r.code}`);
  const j: Record<string, unknown> = isObject(r.json) ? r.json : {};
  // The read's answer as it came, one line per read (the planner log and data/read-log.jsonl): what a run is diagnosed from.
  log(`read: ${JSON.stringify(j)}`);
  dataLog("read-log", { lines: newLines, answer: j });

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
  commit(db, deps.emit, (tx, ch) => { tidyRules(tx, by, ch); });
  const known = listPeopleBrief(db).map((p) => p.name);
  // How the plan should feel (design 07): the household's score profile, each change a checked step logged with their words.
  const styleLines = applyProfileChanges(db, deps.emit, readPlanStyle(j.plan_style, listSlots(db), known), by).map(styleSaid);
  const answered = closeAnswered(db, deps.emit, j, status0.missing, household, by);
  const confirm = confirmOut(db, { during, held, dropped: (st.held ?? []).filter((x) => !held.includes(x)).map((x) => x.ask), made: [...saving.confirm],
    asks: [...saving.home.asks, ...storeAsks(db)] });
  // A reader row a profile says already left (tidyReaderRows): its line is never said as saved.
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
    const r = await replan(deps.change, off.map(({ date, slot }) => ({ date, slot })), { scope: { kind: "correction", why: "a planned day off what is expected of it" }, onlyChanged: true });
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
/** The meal's dishes for everyone a swap's dish names: that dish, else each whose whole name it says (a whole plate named,
 *  "Steamed rice, Bhindi sabzi"). None: []. */
export function dishesNamed(d: Pick<SlotDay, "dishes">, said: string): string[] {
  if (!said) return [];
  const fam = familyDishes(d).map((x) => x.dish), exact = fam.filter((x) => sameDish(x, said));
  if (exact.length) return exact;
  const w = ` ${plainWords(said)} `;
  return fam.filter((x) => w.includes(` ${plainWords(x)} `));
}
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

async function withDayPlates(deps: UpdateDeps, a: UpdateAnswer, plates: { date: string; meal: string; dishes: string[]; quote: string }[], today: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const swapped: Swapped[] = [], notDone: string[] = [], cuisines = houseCuisines(deps.db), settled: ChangeText[] = [];
  for (const x0 of plates) {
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
    const res = await post(deps, headers, "/api/slot-days", { date: x.date, slot: day.slot, dishes: dishes.map((dish) => ({ dish })) });
    if (res.ok && res.body?.change) settled.push(res.body.change);
    if (res.ok) swapped.push({ date: x.date, slot: day.slot, dishes: savedDishes(res.body) });
  }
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

const FEEDBACK_SCHEMA = {
  type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["kind", "words"], properties: {
    kind: { type: "string", enum: ["swap", "add", "not_made", "rating", "preference", "style", "rename", "merge", "remove", "replan"] }, date: { type: "string" }, slot: { type: "string" }, dish: { type: "string" },
    person: { type: "string" }, name: { type: "string" }, meals: { type: "array", items: { type: "string" } }, from_date: { type: "string" }, to_date: { type: "string" },
    to: { type: "array", items: { type: "string" } }, add: { type: "array", items: { type: "string" } }, who: { type: "string" },
    rating: { type: "string", enum: ["good", "okay", "didnt_work"] }, words: { type: "string" }, way: { type: "boolean" }, ...STYLE_PROPS } } } },
};
export const FEEDBACK_SYSTEM = `An Indian family said something about their meal plan. The planned meals are given (date, day: its weekday, meal, dishes); a meal they name by its weekday ("wednesday dinner") is the one of that day. Write every thing they said as its own item, however many there are in one message: swap (they want a planned dish changed: its date, meal and dish exactly as planned; to: the dishes they want instead, each its own ("sambar and rice": ["sambar", "rice"]), only when they said them; a choice they leave to you ("idli or dosa") is the one of them that fits the plate, never both; what they say about the swap itself, like how often they have it, is the swap's words, never a preference), add (they want something more on a planned meal, the meal kept: its date and meal exactly as planned; add: what they want added, each choice its own, as the food ("add some paneer or maybe a side of curd": ["paneer", "curd"]); who: the person it is for, when said; "that one too" or "same as tuesday" said of another meal is an add of its own for that meal), not_made (they did not make a planned dish: date, meal, dish), rating (how a dish they ate went: good, okay or didnt_work, with the dish), preference (anything about what they eat in general: a like, a dislike, a rule, someone's diet, a visit; and anything else they tell the planner: who shops, their grocery apps, signing in to a shop now or later), ${STYLE_READ}, rename (a person's name corrected, "Son's name is Aarav (not Arav)": person: their name as in people, when you can tell which; name: the right name, as they spell it), merge (two meals they say are the same one, "you are repeating two lunch boxes, make one box for Aarav": meals: their names exactly as in slots; who: the person the one kept is for, when said), remove (a meal they no longer want planned at all, "no need for the kid's tiffin": slot: its name exactly as in slots), replan (they ask for planned days to be planned again, "update Monday to Wednesday too", "redo the plan with this": from_date and to_date, YYYY-MM-DD, the days they name; none named: leave them out). way: true on a swap they say as how that meal always is from now on, not only that day ("just do chapati with dal and a sabji, keep it consistent with the rest of the week"; "always rice and sambar on Saturdays"); left out for a swap of one day ("sambar and rice on Saturday instead"). One thing said can be a swap and a style ("Monday breakfast was too much work, something simpler"). A swap of the whole meal they name ("rice with bhindi"): dish is each of its planned dishes joined by ", ". A repeat they point out and fix by changing one meal ("rajma twice in a row is a bit much, swap one of them, maybe wednesday lunch ...") is a swap of that one meal; the other meals they name stay as they are, no item of their own. A meal they say is right or fine as it is is no swap. A style said of some planned meals ("Wednesday and Friday tiffin is a bit much") is one item for each meal they name, with its date and meal exactly as planned. words: their own words for the item, copied exactly. Never guess a dish or a date they did not mean.`;

/** A style item that says a meal is fine as it is for someone: it asks no change of that meal. */
const keepsMeal = (x: Record<string, unknown>) => x.kind === "style" && x.style === "person_fine";
/** A swap's dishes as the read gave them: a list, or one dish. */
const swapDishes = (to: unknown): string[] => (Array.isArray(to) ? strs(to) : str(to) ? [str(to)] : []).map((d) => d.charAt(0).toUpperCase() + d.slice(1));
/** A meal changed to the dishes the family named (`note`: said beside it, "already like this" for one asked as it is). */
type Swapped = { date: string; slot: string; dishes: { name: string; note: string | null; for_people?: string[]; not_for?: string[] }[]; note?: string };
const swapLabel = (m: Swapped) => `${weekdayLong(m.date)} ${m.slot}`;
const swapLine = (m: Swapped) => `${swapLabel(m)}: ${m.dishes.map((d) => d.name).join(", ")}`;
/** The meals the family changed by name, as a change's message is made of them. */
const swapChange = (meals: Swapped[], basePath: string): ChangeText => ({ unmet: [], new_dishes: [], link: weekLink(basePath, mondayOf(meals[0].date)),
  meals: meals.map((m) => ({ label: swapLabel(m), skip: null, dishes: m.dishes, ...(m.note ? { note: m.note } : {}) })) });
/** A meal's dishes as saved, for its line: whose each is, so a person's own dish is said as theirs. */
const dishesOf = (d: Pick<SlotDay, "dishes"> | undefined): Swapped["dishes"] => (d?.dishes ?? []).map((y) => ({ name: y.dish, note: y.note ?? null, for_people: y.for_people, not_for: y.not_for }));
const savedDishes = (body: any): Swapped["dishes"] => dishesOf(body?.slot_day);

/** Is a food the family named on a plate already: a dish of its kind (and sub-kind) or one its name says ("dal" beside Moong dal). */
const onPlate = (word: string, dishes: string[], kindOf: (dish: string) => { kind: string | null; sub: string | null }): boolean => {
  const m = matchDish(word);
  return dishes.some((d) => says(word, { name: d, kind: null }) || (!!m && same(kindOf(d).kind ?? "", m.kind) && (!m.sub || same(kindOf(d).sub ?? "", m.sub))));
};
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
/** The dish an add puts on a meal (owner, 28 Nov: "add a side" keeps the meal): the first of the family's choices not on the
 *  plate already, as a named dish of it (namedDishOf). None fits: null. */
export function sideFor(db: Db, day: SlotDay, choices: string[], cuisines: string[], said = ""): string | null {
  const kindOf = kindOfIn(listLibrary(db)), plate = day.dishes.map((x) => x.dish);
  // A dish at another meal that day is no side here unless their words name its food (round 16: "some vegetable" read as the
  // bhindi dinner already had): another dish of its kind.
  const others = day.date ? listSlotDays(db, { from: day.date, to: day.date }).filter((d) => !same(d.slot, day.slot)).flatMap((d) => d.dishes.map((x) => x.dish)) : [];
  const repeats = (n: string) => others.some((o) => sameDish(o, n) || ownFoods(o).some((f) => ownFoods(n).includes(f)));
  const saidWords = ` ${plainWords(said)} `;
  for (const word of choices) {
    if (!matchDish(foodWord(word)) || onPlate(foodWord(word), plate, kindOf)) continue;
    const named = namedDishOf(db, day, word, cuisines, plate);
    if (!named) continue;
    if (!repeats(named) || ownFoods(named).some((f) => saidWords.includes(` ${f} `))) return named;
    const m = matchDish(foodWord(word))!;
    const other = namedDishOf(db, day, m.sub ?? m.kind, cuisines, plate, repeats);
    ruleImpact({ stage: "feedback", rule: "update.sideRepeats", quote: said || word, before: named, after: other, effect: "changed" });
    return other ?? named;
  }
  return null;
}
/** The foods a dish's name says beyond its kind ("Bhindi sabzi": bhindi), its rice or bread aside. */
const ownFoods = (dish: string): string[] => plainWords(dish).split(" ").filter((w) => { const m = matchDish(w); return w.length > 2 && (!m || (m.by === "item" && !catalogKind(m.kind)?.staple)); });
/** A planned meal swapped as the family said it (A1, A4, A5; Ravi, 29 Nov: "just do chapati with dal and a sabji instead" left
 *  "Chapati, Dal, Sabji, Lauki chana dal, Toor dal, Cabbage sabzi"). One dish said: that dish in place of the one swapped. A
 *  plate said (two foods or more): that plate, one dish for each food said, the plate's own dish of that kind kept where it has
 *  one (its Toor dal is the "dal"; one dal means one dal), and its dishes of kinds not said kept as they are. A category word is
 *  always a named dish. */
export function swapPlate(db: Db, day: SlotDay, out: string | string[], into: string[], cuisines: string[], said = ""): string[] {
  const outs = Array.isArray(out) ? out : [out];
  const made = swapPlateOf(db, day, outs, into, cuisines);
  // What the plain swap would have made (the words as dishes in place of the one swapped): recorded when the rules changed it.
  const plain = swappedPlate(day.dishes.map((x) => x.dish).filter((d) => !outs.slice(1).some((o) => dishKey(o) === dishKey(d))), outs[0] ?? "", into.map((w) => foodWord(w)).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)));
  if (JSON.stringify(plain) !== JSON.stringify(made)) ruleImpact({ stage: "feedback", rule: "update.swapPlate", quote: said || into.join(", "), before: plain, after: made, effect: "changed" });
  return made;
}
const uniqDishes = (xs: string[]) => xs.filter((x, i) => xs.findIndex((y) => dishKey(y) === dishKey(x)) === i);
function swapPlateOf(db: Db, day: SlotDay, outs: string[], into: string[], cuisines: string[]): string[] {
  // The family's plate is swapped; each person's own dish there stays theirs, by its own name (round 16: an own dish named in
  // a plate was also made everyone's). Several dishes named (a whole plate): the first gives way to what they said, the rest go.
  const own = ownDishes(day).map((x) => x.dish), out = outs[0] ?? "", isOut = (d: string) => outs.some((o) => dishKey(o) === dishKey(d));
  const plate = familyDishes(day).map((x) => x.dish).filter((d) => dishKey(d) === dishKey(out) || !isOut(d)), rest = plate.filter((d) => !isOut(d));
  const words = into.flatMap(withStaple).map(foodWord).filter((w) => w && !ownNamed(day, w)), kindOf = kindOfIn(listLibrary(db));
  const ofKind = (dish: string, kind: string) => same(kindOf(dish).kind ?? "", kind);
  const dishes: string[] = [], kinds: string[] = [];
  const onPlate = plate.some((d) => dishKey(d) === dishKey(out));
  // One whole dish per plate (T3: "Idli, Dosa" on one breakfast): a second one said is a choice, the first kept.
  const whole = (w: string) => { const m = matchDish(w); return !!m && catalogKind(m.kind)?.part === "complete"; };
  for (const w of words.filter((x, i) => !whole(x) || words.findIndex(whole) === i)) {
    const m = matchDish(w), staple = !!m && !!catalogKind(m.kind)?.staple;
    if (m && !staple) kinds.push(m.kind);
    // The plate's own dish where the word names it: a category word in a plate said, a rice or bread said by its kind ("rice"
    // beside its Steamed rice), a dish said by another of its names ("chawal": its Steamed rice). Never a plain staple in place
    // of the dish the plate has.
    const free = (d: string) => !dishes.includes(d);
    // A food word no dish of the catalog is ("bhindi") is the plate's dish its name says ("Bhindi sabzi"; run exp.3: "Bhindi"
    // beside it, a save refused for one dish twice).
    // The dish they named gone already: a category word is the plate's dish of that kind (run exp.3: "just change it to dal"
    // on a dinner that had its toor dal by then, saved as chana dal).
    const kept = m && !m.item ? (staple ? plate : words.length > 1 || !onPlate ? rest : []).find((d) => free(d) && ofKind(d, m.kind))
      : rest.find((d) => free(d) && (sameDish(d, w) || (!m && says(w, { name: d, kind: null }))));
    const dish = kept ?? namedDishOf(db, day, w, cuisines, [...rest, ...dishes]) ?? cap(w);
    if (!dishes.some((d) => dishKey(d) === dishKey(dish))) dishes.push(dish);
  }
  // The dish they named is no longer on the plate (planned again since they saw it: run 15a, Monday lunch saved as only "Aloo
  // gobi"): the plate's dish of the kind they asked for gives way, else theirs joins the plate; never the plate replaced whole.
  const sameKind = onPlate ? undefined : plate.find((d) => dishes.some((x) => { const k = kindOf(x).kind; return !!k && !catalogKind(k)?.staple && ofKind(d, k); }));
  // Their rice or bread said takes the place of the plate's when theirs joins it.
  const saidBase = dishes.some(isBaseDish);
  const next0 = onPlate || !plate.length ? swappedPlate(plate, out, dishes) : sameKind ? swappedPlate(plate, sameKind, dishes)
    : uniqDishes([...plate.filter((d) => !(saidBase && isBaseDish(d))), ...dishes]);
  // Their rice or bread named takes the place of the plate's of its kind (run exp15d: "rajma chawal" saved as Rajma, Steamed
  // rice, Rice).
  const stapleKind = (d: string) => { const k = kindOf(d).kind; return k && catalogKind(k)?.staple ? k : null; };
  const next = next0.filter((d) => dishes.some((x) => dishKey(x) === dishKey(d)) || !stapleKind(d) || !dishes.some((x) => stapleKind(x) === stapleKind(d)));
  if (!onPlate && plate.length) ruleImpact({ stage: "feedback", rule: "update.swapGone", quote: out, before: plate, after: next, effect: "changed" });
  // A plate said: one dish of each kind it names (one dal means one dal).
  const family = words.length > 1 ? next.filter((d) => dishes.includes(d) || !kinds.some((k) => ofKind(d, k))) : next;
  return [...family, ...own.filter((o) => !family.some((d) => dishKey(d) === dishKey(o)))];
}

/** A feedback item on the meal its own words name (P1: "wednesday dinner, just dosa" read onto Thursday's uttapam): when the
 *  message never names the item's weekday, the one weekday its words say, else the one planned meal of its slot with the dish
 *  it names. Dates only: what the item asks stays. */
export function placedAsSaid(x: Record<string, unknown>, meals: { date: string; meal: string; dishes: string[] }[], today: string, message: string): Record<string, unknown> {
  const date = str(x.date), slot = str(x.slot), dish = str(x.dish);
  if (!DATE.test(date) || !slot || daysOf(dayWordsIn(message)).includes(weekdayOf(date))) return x;
  const ofSlot = meals.filter((m) => same(m.meal, slot) && m.date >= today);
  const days = daysOf(dayWordsIn(str(x.words)));
  const has = (m: { dishes: string[] }) => !!dish && m.dishes.some((y) => same(y, dish));
  const byDay = days.length === 1 && weekdayOf(date) !== days[0] ? ofSlot.filter((m) => weekdayOf(m.date) === days[0]) : [];
  const byDish = !days.length && dish && !ofSlot.some((m) => m.date === date && has(m)) ? ofSlot.filter(has) : [];
  const to = (byDay.find(has) ?? byDay[0] ?? (byDish.length === 1 ? byDish[0] : undefined))?.date;
  if (!to || to === date) return x;
  ruleImpact({ stage: "feedback", rule: "update.placedAsSaid", quote: str(x.words), before: `${date} ${slot}`, after: `${to} ${slot}`, effect: "rescoped" });
  return { ...x, date: to };
}

/** A meal's name in a sentence: "lunch", "Leo's tiffin". */
const mealWord = (slot: string) => (/^(Breakfast|Lunch|Dinner)$/.test(slot) ? slot.toLowerCase() : slot);
/** Two plates of the same dishes, in any order. */
const samePlate = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.some((y) => dishKey(y) === dishKey(x)));
/** The kind a food word says: the dish's, else the kind its last words name ("brinjal sabzi": Sabzi). */
function kindOfWord(db: Db, word: string): string | null {
  const w = foodWord(word), ws = w.split(/\s+/), lib = kindOfIn(listLibrary(db))(w).kind;
  return lib ?? ws.map((_, i) => matchDish(ws.slice(i).join(" "))?.kind).find(Boolean) ?? null;
}
/** Does the meal have a dish for everyone of a kind (not a rice or bread) the words name: the dish they meant gives way to theirs. */
function kindOnPlate(db: Db, day: SlotDay, into: string[]): boolean {
  const kindOf = kindOfIn(listLibrary(db));
  const kinds = into.flatMap(withStaple).map((w) => kindOfWord(db, w)).filter((k): k is string => !!k && !catalogKind(k)?.staple);
  return familyDishes(day).some((d) => kinds.some((k) => same(kindOf(d.dish).kind ?? "", k)));
}
/** The one person at a meal a feedback item names: its person or who, else a name of theirs in its words. */
export function personNamed(db: Db, day: Pick<SlotDay, "people">, x: Record<string, unknown>): string | undefined {
  const names = listPeopleBrief(db).map((p) => p.name).filter((n) => day.people.some((p) => same(p, n)));
  const said = [str(x.person), str(x.who)].filter(Boolean);
  const words = ` ${plainWords(str(x.words))} `;
  const hits = names.filter((n) => said.some((w) => same(w, n)) || words.includes(` ${plainWords(n)} `));
  return hits.length === 1 ? hits[0] : undefined;
}
/** Were these words read before, in a line the update had read (`keys`: its read keys): a message passed on again. */
function readBefore(keys: ReadonlySet<string>, words: string): boolean {
  const w = plainWords(words);
  return !!w && [...keys].some((k) => /^w[uc]:/.test(k) && k.slice(3).includes(w));
}
/** The planned meal that day holding every food the words name ("rajma chawal": its Rajma and Steamed rice), if one does. */
function placedThatDay(db: Db, date: string, into: string[]): SlotDay | undefined {
  if (!DATE.test(date)) return undefined;
  const words = into.flatMap(withStaple).map(foodWord);
  const holds = (d: SlotDay, w: string) => d.dishes.some((y) => sameDish(y.dish, w) || (!matchDish(w)?.item && says(w, { name: y.dish, kind: null })));
  return listSlotDays(db, { from: date, to: date }).find((d) => words.every((w) => holds(d, w)));
}
/** A slot-day's dish as written again, all it holds kept. */
const keptDish = (x: SlotDay["dishes"][number]): SlotDishInput => ({ dish: x.dish, new: x.new, feedback_asked: x.feedback_asked, note: x.note, not_for: x.not_for, for_people: x.for_people,
  ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) });
/** A person's own plate at a meal set as the family said it, the meal for everyone kept: their own dish `out` in place of the
 *  dishes said, or (`out` null: the dish they named is not on the meal) their plate made of the dishes said, a dish of the
 *  meal's they name kept for them and the rest of the meal not theirs that day. Checked before it is written (two of a kind
 *  on their plate, a hard food rule): a plate that fails is asked about, never saved. */
export function setOwnPlate(deps: Pick<UpdateDeps, "db" | "emit">, day: SlotDay, o: { who: string[]; out: string | null }, into: string[], by: string): { day: SlotDay } | { why: string } {
  const { db } = deps, cuisines = houseCuisines(db), kindOf = kindOfIn(listLibrary(db));
  const theirs: string[] = [], stays = new Set<string>();
  for (const w of into.flatMap(withStaple)) {
    const m = matchDish(foodWord(w));
    const fam = familyDishes(day).find((d) => sameDish(d.dish, foodWord(w)) || (!!m && !m.item && same(kindOf(d.dish).kind ?? "", m.kind)));
    if (fam) { stays.add(fam.id); continue; }
    const n = namedDishOf(db, day, w, cuisines, theirs) ?? cap(foodWord(w));
    if (!theirs.some((t) => dishKey(t) === dishKey(n))) theirs.push(n);
  }
  const isThem = (p: string) => o.who.some((w) => same(w, p));
  const family = familyDishes(day).map((d) => { const x = keptDish(d);
    return { ...x, not_for: stays.has(d.id) || o.out ? (x.not_for ?? []).filter((p) => !stays.has(d.id) || !isThem(p)) : uniq([...(x.not_for ?? []), ...o.who]) }; });
  const others = ownDishes(day).flatMap((d) => {
    if (o.out ? dishKey(d.dish) === dishKey(o.out) : false) return [];
    const left = o.out ? d.for_people : d.for_people.filter((p) => !isThem(p));
    return left.length ? [{ ...keptDish(d), for_people: left }] : [];
  });
  const dishes: SlotDishInput[] = [...family, ...others, ...theirs.map((dish) => ({ dish, for_people: o.who, not_for: [], note: null, new: false, ingredients: [] }))];
  const who = o.who.join(" and "), label = `${who}'s ${mealWord(day.slot)} on ${weekdayLong(day.date!)}`;
  const asSet = { ...day, dishes: dishes.map((x, i) => ({ id: `new${i}`, position: i, dish: x.dish, new: !!x.new, feedback_asked: !!x.feedback_asked, note: x.note ?? null,
    not_for: x.not_for ?? [], for_people: x.for_people ?? [], ingredients: [] })) } as SlotDay;
  const problems = [...doublePlatesOf(db, [asSet]), ...hardBreaksOf(db, [asSet])];
  if (problems.length) {
    ruleImpact({ stage: "feedback", rule: "feedback.ownPlateRefused", quote: label, before: into, after: problems, effect: "dropped" });
    return { why: `I couldn't set that for ${label}: it clashes with a food rule there. What else would work?` };
  }
  const meal = { date: day.date!, slot: day.slot };
  commit(db, deps.emit, (tx, ch) => savePlan(tx, { scope: scopeOf("meal", [meal], `${label} set by hand`), put: [{ ...meal, edited: true, dishes }], said: new Set([keyOf(meal)]) }, by, ch));
  ruleImpact({ stage: "feedback", rule: "feedback.ownPlate", quote: label, before: day.dishes.map((x) => x.dish), after: dishes.map((x) => `${x.dish}${x.for_people?.length ? ` (${x.for_people.join("+")})` : ""}`), effect: "changed" });
  return { day: listSlotDays(db, { from: meal.date, to: meal.date }).find((d) => same(d.slot, meal.slot))! };
}
/** A lighter plate for a meal said to be too much work, made of its own dishes first: the plate less a side dish, or less one
 *  of its two or more curries or vegetables (the rice or bread and one kept); else one of the meal's own ways for that day
 *  with fewer dishes than it has, its dishes kept where they fit and a part none fits its own dish or a named one of its kind.
 *  The fewest new dishes, then the fewest dishes. None lighter: null. */
export function lighterPlate(db: Db, day: SlotDay): string[] | null {
  const fam = familyDishes(day).map((x) => x.dish);
  if (fam.length < 2) return null;
  const kindOf = kindOfIn(listLibrary(db)), cuisines = houseCuisines(db);
  const partOf = (d: string) => catalogKind(kindOf(d).kind ?? "");
  const sides = fam.filter((d) => partOf(d)?.part === "side" && !partOf(d)?.staple), mains = fam.filter((d) => partOf(d)?.part === "main");
  const less = (gone: string) => ({ dishes: fam.filter((d) => d !== gone), fresh: 0 });
  const dropped = sides.length ? [less(sides[sides.length - 1])] : mains.length > 1 ? [less(mains[mains.length - 1])] : [];
  const fits = (p: TemplatePart, d: string) => (isItemsPart(p) ? p.items.some((x) => dishKey(x) === dishKey(d))
    : isKindPart(p) && same(kindOf(d).kind ?? "", p.kind) && (!p.sub || same(kindOf(d).sub ?? "", p.sub)));
  const ways = (getSlot(db, day.slot)?.templates ?? []).filter((t) => !t.days?.length || t.days.includes(weekdayOf(day.date!)))
    .map((t) => t.parts.filter((p) => isItemsPart(p) || isKindPart(p))).filter((ps) => ps.length && ps.length < fam.length);
  const fromWays = ways.map((ps) => {
    const used: string[] = [];
    const dishes = ps.map((p) => {
      const have = fam.find((d) => !used.includes(d) && fits(p, d));
      if (have) { used.push(have); return have; }
      if (isItemsPart(p)) return p.items[0] ?? null;
      const k = p as { kind: string; sub?: string; words?: string; dish?: string };
      return k.dish ?? namedDishOf(db, day, k.words ?? k.sub ?? k.kind, cuisines, used);
    });
    return { dishes, fresh: dishes.length - used.length };
  }).filter((x): x is { dishes: string[]; fresh: number } => x.dishes.every(Boolean));
  const options = [...dropped, ...fromWays].sort((a, b) => a.fresh - b.fresh || a.dishes.length - b.dishes.length);
  return options[0]?.dishes ?? null;
}
/** The read key that marks a meal a feedback message changed: a later update of the same words leaves it as the feedback set it. */
const fedKey = (meal: string, words: string) => `fb:${JSON.stringify([meal, plainWords(words)])}`;
/** The meals feedback changed, with its words, as marked (fedKey). */
const fedMeals = (st: UpdateState): { meal: string; words: string }[] => [...readKeys(st)].filter((k) => k.startsWith("fb:")).flatMap((k) => {
  try { const [meal, words] = JSON.parse(k.slice(3)); return typeof meal === "string" && typeof words === "string" ? [{ meal, words }] : []; } catch { return []; }
});

export async function runFeedback(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  useHouseholdCatalog(deps.db);
  try { return await feedbackOnce(deps, b, by, headers); } finally { commit(deps.db, deps.emit, (tx, ch) => migratePlates(tx, by, ch)); }
}
async function feedbackOnce(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const words = str(b.words) || refuse("words is required: what the family said about the plan, in their words");
  const who = str(b.who) || null, today = todayStr(deps.now());
  commit(deps.db, deps.emit, (tx, ch) => restorePlates(tx, by, ch));
  // The week as it stands before their words, for what an edit of one meal does to the others (editEffects.ts).
  const weekBefore = weekScored(deps.db, today), daysBefore = listSlotDays(deps.db, { from: today });
  const planned = listSlotDays(deps.db, { from: addDays(today, -2), to: addDays(today, 13) }).filter((d) => d.dishes.length);
  const meals = planned.map((d) => ({ date: d.date!, day: weekdayLong(d.date!), meal: d.slot, dishes: d.dishes.map((x) => x.dish) }));
  // The read sees each meal's dishes for everyone and each person's own there apart (round 16: an own dish read as everyone's).
  const mealsRead = planned.map((d) => ({ date: d.date!, day: weekdayLong(d.date!), meal: d.slot, ...mealForRead(d) }));
  const task = taskOf(deps.db, await householdOf(deps), today);
  const r = await readJson(deps.model, { tier: "balanced", task, purpose: "update: plan feedback", system: FEEDBACK_SYSTEM, schema: FEEDBACK_SCHEMA,
    user: JSON.stringify({ today, meals: mealsRead, said: words, by: who, people: listPeopleBrief(deps.db).map((p) => p.name), slots: listSlots(deps.db).map((s) => s.name) }) }, deps.readMs ?? READ_MS);
  if (!r.ok) return { ok: true, not_read_yet: true, say: FEEDBACK_NOT_READ_SAY, saved: [], gaps: [], confirm: [], changed: [] };
  // The lines read so far, as they are once this read is back, before its own update read below (run exp.3: an update of the
  // same words, sent beside this, set the meal while this read ran; its words read after this message began).
  const readBeforeUs = readKeys(updateState(getHouse(deps.db)));
  // Every change they asked for is acted on (owner, 28 Nov: one message can hold several).
  const items = isObject(r.json) && Array.isArray(r.json.items) ? r.json.items.filter(isObject).map((x) => placedAsSaid(x, meals, today, words)) : [];
  // Feedback on the setup plan's days confirms it (setupRanges.ts); words about nothing planned go to the update read below.
  const pendingPlan = pendingRange(deps.db, today);
  if (pendingPlan && onRangeDays(pendingPlan, items.flatMap((x) => [str(x.date), str(x.from_date)].filter((d) => DATE.test(d))))) markConfirmed(deps.db, words);
  const post = async (path: string, body: unknown) => {
    const res = await deps.hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { ok: res.ok, body: await res.json().catch(() => null) as any };
  };
  const changed: string[] = [], changes: ChangeText[] = [], replanned: { date: string; slot: string }[] = [], confirm: string[] = [];
  const swapped: Swapped[] = [];
  /** The meals said as they are or asked about this turn: never also said as not changed. */
  const asIs = new Set<string>();
  // The meals they asked to change, as they were before anything this message changed (round 16: the update read beside it set
  // Saturday's lunch first, and the swap's meal was then said as "not changed" and left out of the message): one still the same
  // at the end is said, never claimed as done (A8); one changed is always in the message.
  const plateKey = (d: SlotDay) => JSON.stringify(d.dishes.map((y) => dishKey(y.dish)));
  const askedDay = (x: Record<string, unknown>) => { const date = str(x.date), slot = str(x.slot), dish = str(x.dish);
    return DATE.test(date) ? listSlotDays(deps.db, { from: date, to: date }).find((d) => same(d.slot, slot) || (!!dish && d.dishes.some((y) => same(y.dish, dish)))) : undefined; };
  // A meal said to be fine as it is is none of them. Only a swap or an add asked that meal be changed: a style's meal still the
  // same after its re-plan is not claimed as changed, and never said as "couldn't change" (run exp.3: "rajma twice in a row is a
  // bit much, swap one of them" said both meals could not be changed).
  const askedOf = items.filter((x) => (x.kind === "swap" || x.kind === "add" || x.kind === "style") && !keepsMeal(x)).flatMap((x) => { const d = askedDay(x); return d ? [{ x, d }] : []; });
  const sameMeal = (a: SlotDay, b: SlotDay) => a.date === b.date && same(a.slot, b.slot);
  const asked = askedOf.filter(({ d }, i) => askedOf.findIndex((y) => sameMeal(y.d, d)) === i).map(({ d }) => ({ date: d.date!, slot: d.slot, was: plateKey(d),
    dishes: familyDishes(d).length, ask: askedOf.some((y) => y.x.kind !== "style" && sameMeal(y.d, d)) }));
  // What is no change of a planned meal goes to the update read, started now and read beside the meals' changes (round 12:
  // the two reads at once): a preference, and a swap said as how that meal always is (`way`).
  const prefs = items.filter((x) => !isMealChange(x) && x.kind !== "replan" && (x.kind === "preference" || (x.kind === "swap" && x.way === true)))
    .map((x) => str(x.words) || words);
  // Read and saved before the meals change (round 14, H1: a stay read beside a re-plan was saved after the days were planned,
  // so the visitors were at none of them): what it saves is what the changes plan with.
  const moreRun = prefs.length || !items.length
    ? (deps.update ?? ((x, y, z) => runUpdate(deps, x, y, z)))({ updates: (prefs.length ? prefs : [words]).map((w) => ({ topic: "plan", ...(who ? { who } : {}), words: w })), ...(b.chat !== undefined ? { chat: b.chat } : {}),
      ...(asked.length ? { named: asked.map((t) => ({ date: t.date, slot: t.slot })) } : {}) }, by, headers)
    : null;
  const more = moreRun ? await moreRun : null;
  if (more) commit(deps.db, deps.emit, (tx, ch) => restorePlates(tx, by, ch));

  const styles: ProfileChange[] = [];
  const simpler: { date: string; slot: string }[] = [];
  /** The meals said to be too much work: each gets a lighter plate in this reply. */
  const tooMuch: { date: string; slot: string }[] = [];
  // Every word of it kept (A9: "not too oily" was in no row): each item as said, beside what its own route keeps (a rating, a
  // dish not made, a swap the planner picks for), or the whole message when no item was read.
  const ownRow = (x: Record<string, unknown>) => x.kind === "rating" || x.kind === "not_made" || (x.kind === "swap" && !swapDishes(x.to).length);
  const kept = items.filter((x) => !ownRow(x)).map((x) => ({ date: DATE.test(str(x.date)) ? str(x.date) : null, slot: str(x.slot) || null,
    dish: str(x.dish) || str(x.slot) || "the plan", kind: "said" as const, to: swapDishes(x.to).join(", ") || strs(x.add).join(", ") || null, who, quote: str(x.words) || words }));
  if (!items.length) kept.push({ date: null, slot: null, dish: "the plan", kind: "said", to: null, who, quote: words });
  if (kept.length) commit(deps.db, deps.emit, (tx, ch) => recordFeedback(tx, kept, by, ch));
  // A name corrected, two meals that are one, a meal stopped: done first, so the rest reads the meals and names as they are now.
  const mealChanges = applyMealChanges(deps.db, deps.emit, items, today, by);
  changed.push(...mealChanges.changed);
  confirm.push(...mealChanges.confirm);
  const slots = listSlots(deps.db);
  /** The planned meal an item names: its slot that day, else the slot that day with its dish. */
  const dayOf = (date: string, slot: string, dish: string) => (DATE.test(date) ? listSlotDays(deps.db, { from: date, to: date }).find((d) => same(d.slot, slot) || (!!dish && d.dishes.some((y) => same(y.dish, dish)))) : undefined);
  /** An item that names no planned meal is asked about, never dropped. */
  const unplacedSaid: string[] = [];
  const unplaced = (said: string) => unplacedSaid.push(said);
  /** A meal asked for as it already is: said as it is. */
  const shownAsIs = (d: SlotDay) => {
    asIs.add(keyOf({ date: d.date!, slot: d.slot }));
    // A meal this message changed already has its line.
    if (!replanned.some((t) => t.date === d.date && same(t.slot, d.slot))) swapped.push({ date: d.date!, slot: d.slot, dishes: dishesOf(d), note: ALREADY_NOTE });
  };
  for (const x of items) {
    const date = str(x.date), slot = str(x.slot), dish = str(x.dish), said = str(x.words) || words;
    if (isMealChange(x) || x.kind === "replan") continue;
    if (x.kind === "preference") continue;
    if (x.kind === "style") {
      const c = styleChange({ ...x, words: said }, slots);
      if (c && !styles.some((y) => sameStep(y, c))) styles.push(c);
      if (c && !keepsMeal(x)) simpler.push(...styleMeals(deps.db, x, today));
      if (c && c.change === "too_much_work") tooMuch.push(...styleMeals(deps.db, x, today));
      continue;
    }
    if (x.kind === "rating" && dish) {
      const res = await post("/api/dish-book/ratings", { ...(DATE.test(date) ? { date } : {}), ratings: [{ dish, rating: str(x.rating) || "okay", note: said, ...(who ? { said_by: who } : {}) }] });
      if (res.ok) changed.push(`${dish}: noted`);
      continue;
    }
    if (x.kind === "add") {
      // An add keeps the meal and puts the side beside it (for the one person it is for, when others eat it too).
      const day = dayOf(date, slot, "");
      if (!day) { unplaced(said); continue; }
      const side = sideFor(deps.db, day, strs(x.add), houseCuisines(deps.db), said);
      // What they asked to add is on the meal already: said as it is.
      if (!side) { if (strs(x.add).some((w) => onPlate(foodWord(w), day.dishes.map((y) => y.dish), kindOfIn(listLibrary(deps.db))))) shownAsIs(day); else unplaced(said); continue; }
      const forWhom = str(x.who) && day.people.length > 1 && day.people.some((p) => same(p, str(x.who))) ? `for ${day.people.find((p) => same(p, str(x.who)))}` : null;
      const res = await post("/api/slot-days", { date, slot: day.slot, dishes: [...day.dishes.map((y) => ({ dish: y.dish, ...(y.note ? { note: y.note } : {}) })), { dish: side, ...(forWhom ? { note: forWhom } : {}) }] });
      // Not saved: the meal is said as not changed yet, with a question (never "which day and meal": the meal is known).
      if (!res.ok) continue;
      replanned.push({ date, slot: day.slot });
      // Settled by the plan's loop: its message says every meal it changed.
      if (res.body?.change) changes.push(res.body.change);
      else swapped.push({ date, slot: day.slot, dishes: savedDishes(res.body) });
      continue;
    }
    const day = dayOf(date, slot, dish);
    // A swap swaps what they named; a plate named for a meal with no dish to take out ("parathas for the rest of us" on Saturday
    // breakfast) is a swap of that meal's plate.
    const into = swapDishes(x.to);
    if (!day || (!dish && !(x.kind === "swap" && into.length))) { unplaced(said); continue; }
    if (x.kind === "not_made") {
      const res = await post("/api/slot-days/feedback", { date, slot, dish, made: false, ...(who ? { who } : {}), quote: said });
      if (res.ok) changed.push(`${dish} on ${dateText(date)}: noted as not made`);
      continue;
    }
    // A swap changes that one meal: to what they named, else planned again with something else.
    // The same words read and acted on before (the Butler passing on a message already done): the meal that has what they
    // asked for that day is said as it is, nothing changed again (round 16: rajma set on Monday dinner, then put on lunch too).
    const done = into.length && readBefore(readBeforeUs, said) ? placedThatDay(deps.db, date, into) : undefined;
    if (done) { ruleImpact({ stage: "feedback", rule: "feedback.alreadyDone", quote: said, before: `${date} ${slot}`, after: `${done.date} ${done.slot}`, effect: "dropped" }); shownAsIs(done); continue; }
    // A swap of a dish that is someone's own, or of one not on the meal said with a person's name: that person's own plate.
    // The planned dishes it names: the one dish, or each of a whole plate named (run exp.3: "Steamed rice, Bhindi sabzi").
    const outs = dishesNamed(day, dish), onMeal = outs.length > 0 || day.dishes.some((y) => sameDish(y.dish, dish));
    // The meal they name by its day is the meal meant: acted on, never asked which meal (run exp.3: "I can't find steamed rice
    // with bhindi sabzi on Wednesday dinner" right after the plan showed it).
    const named = daysOf(dayWordsIn(words)).includes(weekdayOf(date));
    const own = into.length && dish ? ownNamed(day, dish) : undefined;
    const person = own ? undefined : into.length && !onMeal ? personNamed(deps.db, day, x) : undefined;
    if (own || person) {
      const r = setOwnPlate(deps, day, own ? { who: own.for_people, out: own.dish } : { who: [person!], out: null }, into, by);
      if ("why" in r) { confirm.push(r.why); continue; }
      replanned.push({ date, slot: day.slot });
      swapped.push({ date, slot: day.slot, dishes: dishesOf(r.day) });
      continue;
    }
    // A dish not on the meal and none of its kind there: which meal they meant is asked, never added to everyone's plate.
    if (into.length && !onMeal && !named && !kindOnPlate(deps.db, day, into)) {
      ruleImpact({ stage: "feedback", rule: "feedback.swapNotOnMeal", quote: said, before: `${date} ${slot}: ${dish}`, after: "asked", effect: "dropped" });
      confirm.push(`I can't find ${dish.toLowerCase()} on ${weekdayLong(date)} ${mealWord(day.slot)}. Which meal did you mean?`);
      asIs.add(keyOf({ date, slot: day.slot }));
      continue;
    }
    // A plate said as the meal's way ("just do chapati with dal and a sabji, keep it consistent with the rest of the week"; the
    // feedback read's `way`) is also how that meal is plated: read as the meal's plate (A1). A swap of one day is not.
    // A swap with nothing named, of a dish planned again since they saw it: the meal's dish of its kind, else asked.
    const kindOf = kindOfIn(listLibrary(deps.db)), gone = !onMeal;
    const instead = !into.length && gone ? familyDishes(day).find((d) => { const k = kindOfWord(deps.db, dish); return !!k && same(kindOf(d.dish).kind ?? "", k); })?.dish : undefined;
    // Nothing named in its place, and the dish already gone from the meal they name: the meal as it is now is said.
    if (!into.length && gone && !instead && named) { shownAsIs(day); continue; }
    if (!into.length && gone && !instead) {
      confirm.push(`I can't find ${dish.toLowerCase()} on ${weekdayLong(date)} ${mealWord(day.slot)}. Which meal did you mean?`);
      asIs.add(keyOf({ date, slot: day.slot }));
      continue;
    }
    // No dish named: the plate they named is that meal's for everyone, each person's own dish there kept; a meal that has it
    // already is said as it is.
    if (!dish && into.flatMap(withStaple).map(foodWord).every((w) => onPlate(w, familyDishes(day).map((y) => y.dish), kindOf))) { shownAsIs(day); continue; }
    const withOwn = (fam: string[]) => [...fam, ...ownDishes(day).map((y) => y.dish).filter((o) => !fam.some((d) => dishKey(d) === dishKey(o)))];
    const plate = !into.length ? [] : dish ? swapPlate(deps.db, day, outs.length ? outs : dish, into, houseCuisines(deps.db), said)
      : withOwn(dayPlateDishes(deps.db, day, into, houseCuisines(deps.db), said));
    // The meal is already as they asked: said as it is (round 16: "I couldn't change it yet" for a meal already so).
    if (into.length && samePlate(plate, day.dishes.map((y) => y.dish))) { shownAsIs(day); continue; }
    const res = into.length
      ? await post("/api/slot-days", { date, slot: day.slot, dishes: plate })
      : await post("/api/slot-days/feedback", { date, slot: day.slot, dish: instead ?? dish, answer: "swap", ...(who ? { who } : {}), quote: said });
    if (!res.ok) continue;
    replanned.push({ date, slot: day.slot });
    if (res.body?.change) changes.push(res.body.change);
    else swapped.push({ date, slot: day.slot, dishes: savedDishes(res.body) });
  }
  // How the plan should feel: each a small checked step of the household's score, logged with their words (design 07); the
  // meals it was said of are planned again with it.
  for (const a of applyProfileChanges(deps.db, deps.emit, styles, by, situationScope(deps.db, today))) changed.push(styleSaid(a));
  // Never a meal this message set already, here or by the update read beside it (run exp.3: Wednesday lunch set to the one sabzi
  // they asked for, then planned again for "too much").
  const again = simpler.filter((t) => ![...replanned, ...(more?.meals ?? [])].some((x) => x.date === t.date && same(x.slot, t.slot)));
  const styled = again.length ? await replan(deps.change, again, { scope: { kind: "meal", why: "how the meals they named should feel" }, onlyChanged: true }) : null;
  if (styled) replanned.push(...styled.replanned);
  const styledAt = styled?.change ? changes.push(styled.change) - 1 : -1;
  // A meal said to be too much work that is still as it was gets a lighter plate in this same reply (round 16: an empty reply,
  // "couldn't change it yet", or only "is 30 minutes OK?"); asked only when nothing lighter is one of its ways.
  let lightened = false;
  const restored = new Set<string>();
  for (const t of tooMuch) {
    // Lighter is fewer dishes for everyone than it had: a re-plan that only changed its dishes is no lighter, and one that
    // made it more is undone.
    const k = keyOf(t), now = dayOf(t.date, t.slot, ""), was = asked.find((a) => a.date === t.date && same(a.slot, t.slot));
    const before = daysBefore.find((d) => d.date === t.date && same(d.slot, t.slot));
    if (!now || !was || asIs.has(k) || familyDishes(now).length < was.dishes) continue;
    const lighter = (familyDishes(now).length > was.dishes ? null : lighterPlate(deps.db, now)) ?? (before ? lighterPlate(deps.db, before) : null);
    const res = lighter ? await post("/api/slot-days", { date: t.date, slot: now.slot, dishes: lighter }) : null;
    if (!res?.ok) {
      const as = before ?? now;
      if (before && plateKey(now) !== was.was && (await post("/api/slot-days", { date: t.date, slot: now.slot, dishes: before.dishes.map((x) => x.dish) })).ok) restored.add(swapLabel({ date: t.date, slot: now.slot, dishes: [] }).toLowerCase());
      confirm.push(`${weekdayLong(t.date)} ${mealWord(now.slot)} is just ${familyDishes(as).map((x) => x.dish.toLowerCase()).join(", ") || "light"} already. What would make it easier?`);
      asIs.add(k);
      continue;
    }
    lightened = true;
    ruleImpact({ stage: "feedback", rule: "feedback.lighterPlate", quote: `${t.date} ${t.slot}`, before: familyDishes(now).map((x) => x.dish), after: lighter, effect: "changed" });
    if (!replanned.some((x) => keyOf(x) === k)) replanned.push({ date: t.date, slot: now.slot });
    // Said after the re-plan's own line for that meal: the lighter plate is the one that stands.
    const set: Swapped = { date: t.date, slot: now.slot, dishes: savedDishes(res.body) };
    changes.push(res.body?.change ?? swapChange([set], deps.change.basePath));
    if (!res.body?.change) changed.push(swapLine(set));
  }
  // A meal put back as it was is not said as changed.
  if (restored.size && styledAt >= 0) changes[styledAt] = { ...changes[styledAt], meals: changes[styledAt].meals.filter((m) => !restored.has(m.label.toLowerCase())) };
  // Its question about the work there is answered by the lighter plate itself.
  if (lightened && styledAt >= 0) changes[styledAt] = { ...changes[styledAt], question: null };
  if (swapped.length) {
    // In the week's order: by day, then by meal.
    const order = (m: Swapped) => slots.find((x) => same(x.name, m.slot))?.order ?? 99;
    swapped.sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b));
    changes.unshift(swapChange(swapped, deps.change.basePath));
    changed.push(...swapped.map(swapLine));
  }
  // Planned days they asked to have planned again ("update Monday to Wednesday too"): planned again with the meals as they are
  // now (what they changed by hand stays), and that plan is the message.
  const redo = replanDays(deps.db, items, today, deps.now());
  const plan = redo ? await post("/api/plan", redo) : null;
  if (redo && plan?.ok && plan.body?.ok !== false) {
    const to = addDays(redo.from, redo.days - 1);
    replanned.push(...listSlotDays(deps.db, { from: redo.from, to }).map((d) => ({ date: d.date!, slot: d.slot })));
  } else if (redo) confirm.push(plan?.body?.say ?? plan?.body?.reason ?? "Those days could not be planned again just now.");
  const planSaid: string | null = redo && plan?.ok ? str(plan.body?.message) || null : null;
  const unchanged = new Set<string>();
  for (const t of asked.filter((a) => !asIs.has(keyOf(a)))) {
    const now = dayOf(t.date, t.slot, "");
    if (now && plateKey(now) === t.was) unchanged.add(`${weekdayLong(t.date)} ${t.slot}`.toLowerCase());
    if (now && plateKey(now) === t.was) ruleImpact({ stage: "feedback", rule: "update.couldNotChange", quote: `${t.date} ${t.slot}`, before: "said as changed", after: "said as not changed", effect: "added" });
    if (now && plateKey(now) === t.was && t.ask) confirm.push(`I couldn't change ${weekdayLong(t.date)} ${mealWord(t.slot)} yet. What would you like there instead?`);
  }
  // The meals this message changed are marked with its words: the update the Butler sends with the same lines leaves them as
  // they are now (round 16: it set them again from its own read, "Steamed rice, ..., Rice").
  const fed = [...changedMeals(daysBefore, listSlotDays(deps.db, { from: today }))].map((k) => fedKey(k, words));
  patchUpdateState(deps.db, getHouse(deps.db).id, (now) => ({ ...now, feedback_rounds: (now.feedback_rounds ?? 0) + 1, ...(fed.length ? { read: markRead(now, fed) } : {}) }), by);
  // Every change of the message said as one (owner, 28 Nov: one block, never one per change).
  // Only what changed is said as changed (W1: "Updated the plan: Monday Lunch: Roti, Paneer bhurji", the same plate).
  const joined = joinChanges([...changes, ...(more?.change ? [more.change] : [])]);
  // An item no planned meal was found for is asked about, unless the update read beside it already placed it on a meal (run
  // exp15d: "which day and meal?" after the change was made).
  for (const said of unplacedSaid) {
    if (more?.change?.meals.length) ruleImpact({ stage: "feedback", rule: "feedback.unplacedPlaced", quote: said, before: "asked which meal", after: more.change.meals.map((m) => m.label), effect: "dropped" });
    else confirm.push(`Which day and meal is that for: "${said}"?`);
  }
  const real0 = joined ? { ...joined, meals: joined.meals.filter((m) => !unchanged.has(m.label.toLowerCase())) } : null;
  // What the edit did to the other meals: never changed for it; one question when it made one meaningfully worse.
  const edited = new Set([...changedMeals(daysBefore, listSlotDays(deps.db, { from: today })), ...asked.map((t) => `${t.date}|${t.slot.toLowerCase()}`)]);
  const effect = edited.size ? editQuestion(weekBefore, weekScored(deps.db, today), edited,
    (k) => { const [date, slot] = k.split("|"); return (dayOf(date, slot, "")?.dishes ?? []).map((x) => x.dish); },
    goalsOf(deps.db)) : null;
  if (effect) ruleImpact({ stage: "feedback", rule: "feedback.editEffect", quote: words, before: [...edited], after: effect, effect: "added" });
  const real = real0 && effect && !real0.question ? { ...real0, question: effect } : real0;
  if (effect && real0?.question) confirm.push(effect);
  const change = real && (real.meals.length || real.unmet.length || real.new_dishes.length || real.question) ? real : null;
  const message = [change ? changeMessage(change) : "", planSaid ?? ""].filter(Boolean).join("\n\n");
  const sendTo = more?.send_to ?? (planSaid && Array.isArray(plan?.body?.send_to) ? plan!.body.send_to as string[] : undefined);
  // Its own questions kept as the update's are, handed out now: the setup is not done while one waits for the family (Y5).
  if (confirm.length) { const asks = uniq(confirm).map((text) => ({ key: askKey("feedback", text), text, kind: "feedback" as const })); recordAsks(deps.db, asks); markAsked(deps.db, asks.map((x) => x.key)); }
  return { ok: true, saved: more?.saved ?? [], gaps: more?.gaps ?? [], confirm: uniq([...confirm, ...(more?.confirm ?? [])]).slice(0, ASK_MAX), changed: [...changed, ...(more?.changed ?? [])],
    meals: [...replanned, ...(more?.meals ?? [])], ...(message ? { message } : {}), ...(change ? { change } : {}), ...(sendTo ? { send_to: sendTo } : {}),
    ...(more?.not_read_yet ? { not_read_yet: true as const, say: more.say } : more?.say ? { say: more.say } : {}) };
}

/** The planned week from today as scored now (empty when it cannot be read). */
const weekScored = (db: Db, today: string) => { try { return scorePlan(db, { from: today, to: addDays(today, SCORE_DAYS_MAX - 1) }, { today }).meals; } catch { return []; } };
/** Each person's goals, theirs and the house's. */
const goalsOf = (db: Db): Map<string, string[]> => { const ps = listProfiles(db), house = ps.find((p) => p.who === HOUSE)?.goals ?? [];
  return new Map(listPeopleBrief(db).map((p) => [p.name, uniq([...(ps.find((x) => same(x.who, p.name))?.goals ?? []), ...house])])); };

/** Who cooks a meal on a weekday and the exception kind there, on its next such day from today: a learned situation's scope
 *  (score/profileStore.ts). */
export function situationScope(db: Db, today: string): (slot: string, day: string) => { cook: string | null; kind: string | null } {
  const slots = listSlots(db), cooks = kitchenCooks(db), exs = listExceptions(db);
  return (slot, day) => {
    const date = Array.from({ length: 7 }, (_, i) => addDays(today, i)).find((d) => weekdayOf(d) === day) ?? today;
    const s = slots.find((x) => same(x.name, slot));
    return { cook: s ? windowBase({ cooks, weekly: null, slots }, date, s).cook ?? null : null, kind: kindAt(exs, date, slot) };
  };
}

/** Two style changes of one message that are one step: the same change of the same meal, day or dish, as the family hears it
 *  back ("Wednesday's tiffin is too much" and "Thursday lunch too": one simpler step, never two). */
const sameStep = (a: ProfileChange, b: ProfileChange): boolean => styleSaid(a) === styleSaid(b);

/** The planned meals a style item is about: its meal on its date, or on its weekday, from today in the planned weeks; never one
 *  the family edited or said was made. None when it names no meal or no day. */
export function styleMeals(db: Db, x: Record<string, unknown>, today: string): { date: string; slot: string }[] {
  const slot = str(x.slot), date = str(x.date), day = str(x.day);
  if (!slot || (!DATE.test(date) && !day)) return [];
  return listSlotDays(db, { from: today }).filter((d) => !d.edited && d.status !== "confirmed" && same(d.slot, slot)
    && (DATE.test(date) ? d.date === date : weekdayOf(d.date!) === day)).map((d) => ({ date: d.date!, slot: d.slot }));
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
