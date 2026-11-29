// Profiles, stays and cooks (design 03, option B: C1 to C5 and the smaller changes). A person's food differences and the
// household's own live in one row each (`profiles`); the rules they mean are derived here by code and saved as rule rows that
// point at their source (`source` "profile:<who>:<field>"), rebuilt whenever a profile changes. A model never writes a rule
// row for a diet, an allergy or a taste. Every saved fact carries `said`: who said it, when, from where, and whether it is
// confirmed (something the Butler knew from memory is not, until the family says it).
import { asc, eq, like, sql } from "drizzle-orm";
import { cooks as cooks_t, house as house_t, library as library_t, people as people_t, plan_feedback as plan_feedback_t, profiles as profiles_t, rules as rules_t,
  slot_days as slot_days_t, slot_dishes as slot_dishes_t, stays as stays_t } from "./db/schema";
import { ALLERGY_SEVERITIES, DIETS, FLOCK_LABELS, MANY_LABELS, DIET_FORBIDS, HEALTH, HEALTH_SHOULD, LIGHT_GOALS, NOTE_WORDS_MAX, PLATE_HINTS, PORTION_FORMS, SPICES, type AllergySeverity, type Diet, type SaidSource } from "./db/constants";
import { CATALOG } from "./kinds";
import { resolveTarget, resolveTargets, type RuleTarget } from "./targets";
import { addRule, listRules, listSlots, renameSlot, updateRule, upsertSlot, wordRe, type Change, type RuleInput } from "./slotStore";
import { WEEKDAYS, type Weekday } from "./dates";
import type { Db } from "./family";
import { ruleImpact } from "./ruleImpact";

export type Said = { quote: string; said_by?: string | null; said_at: string; source: SaidSource; confirmed: boolean; history?: Omit<Said, "history">[] };
export type Allergy = { tag: string; severity: AllergySeverity };
export type DietProfile = {
  who: string; diet?: Diet | null; may?: string[]; never?: string[]; allergies?: Allergy[]; health?: string[]; goals?: string[];
  spice?: (typeof SPICES)[number] | null; likes?: string[]; dislikes?: string[]; separate_plate?: boolean;
  portion_form?: (typeof PORTION_FORMS)[number] | null; words?: string | null; said?: Said | null;
};
export type Stay = { id?: string; who: string[]; from: string; to: string; meals: string[] | null; said?: Said | null };
export type CookVisitDays = { days: Weekday[]; at?: string; meals: string[] };
export type Cook = { id?: string; name: string | null; visits: CookVisitDays[]; makes: string[]; words: string | null; said?: Said | null };

export const HOUSE = "house";
/** The words that mean the whole household, never one person (a read once saved "house" as someone at the table). */
const HOUSE_WORDS = new Set(["house", "household", "home", "family", "everyone", "everybody", "all", "all of us", "both of us", "we", "us", "whole family", "whole house"]);
/** Does a name the model or a tool gave mean the whole household ("the family", "everyone", "we"): no person is made of it. */
export const isHouseWord = (name: string): boolean => HOUSE_WORDS.has(name.trim().toLowerCase().replace(/[.!]+$/, "").replace(/^(?:the|our)\s+(?=\S)/, ""));
/** Flock's own labels for someone it knows with no name yet ("spouse", "kid", "parents", "siblings", "friends"), never how a
 *  family calls a person ("dad", "Appa", "my wife" are). Unnamed, such a placeholder is no one at the table (owner, 29 Nov: a
 *  staging Home kept all five at every meal): never planned for, never asked about, kept only to take the name said for it. */
export const isUnnamedPlaceholder = (name: string): boolean => FLOCK_LABELS.has(name.trim().toLowerCase().replace(/^(?:my|our|the)\s+/, ""));
/** A label of one person ("kid", "spouse"): never a name. A label of many ("parents") may be a group the family names (a visit
 *  of "Parents"). */
export const isOnePersonLabel = (name: string): boolean => isUnnamedPlaceholder(name) && !MANY_LABELS.has(name.trim().toLowerCase().replace(/^(?:my|our|the)\s+/, ""));
/** The profile a `who` is: the house's for a household word, else the name as given. */
export const profileWho = (who: string): string => (!who.trim() || isHouseWord(who) ? HOUSE : who.trim());
const PROFILE_LISTS = ["may", "never", "allergies", "health", "goals", "likes", "dislikes"] as const;
const PROFILE_FIELDS = ["diet", ...PROFILE_LISTS, "spice", "separate_plate", "portion_form", "words"] as const;
/** The fields whose change touches a must: never changed silently after setup (update.ts asks first). */
export const MUST_FIELDS = ["diet", "may", "never", "allergies", "health"] as const;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const canon = (t: string) => t.trim().toLowerCase().replace(/^@/, "").replace(/[\s-]+/g, "_");
const arr = <T>(json: string | null | undefined): T[] => { try { const v = json ? JSON.parse(json) : []; return Array.isArray(v) ? v : []; } catch { return []; } };
const obj = <T>(json: string | null | undefined): T | null => { try { return json ? JSON.parse(json) as T : null; } catch { return null; } };
const now = () => new Date().toISOString();

/** The catalog's tags, and the planner's families of them: what an allergy or a `may` may name. */
export const KNOWN_TAGS = new Set<string>([...CATALOG.tags.map(canon), "meat", "red_meat", "seafood", "nuts"]);
/** A word as a known tag ("Peanuts" → peanut, "eggs" → egg), else null. */
export function tagOf(word: string): string | null {
  const c = canon(word);
  if (KNOWN_TAGS.has(c)) return c;
  if (c.endsWith("s") && KNOWN_TAGS.has(c.slice(0, -1))) return c.slice(0, -1);
  const t = resolveTarget(word);
  return t.type === "ingredient" && KNOWN_TAGS.has(t.tag) ? t.tag : null;
}

// ── Checking what a write sends ──

export type Checked = { profile: DietProfile; /** values that fit no closed field, kept in words */ words: string[]; /** a must said only in words */ musts: string[] };

/** A profile as sent (a model read or a typed tool), with every closed value checked: one that does not fit is kept in words,
 *  and an allergy or a diet that does not fit is a must in words (`musts`): the update asks for it, it is never guessed. */
export function checkProfile(p: Record<string, unknown>): Checked {
  const words: string[] = [], musts: string[] = [];
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);
  const out: DietProfile = { who: profileWho(String(p.who ?? "")) };
  if (p.diet !== undefined) {
    const d = typeof p.diet === "string" ? canon(p.diet) : null;
    if (d === null || (DIETS as readonly string[]).includes(d)) out.diet = d as Diet | null;
    else musts.push(`diet "${String(p.diet)}"`);
  }
  if (p.may !== undefined) out.may = uniq(strs(p.may).map((w) => tagOf(w) ?? (words.push(`may ${w}`), "")).filter(Boolean));
  if (p.never !== undefined) out.never = uniq(strs(p.never));
  if (p.allergies !== undefined) {
    out.allergies = [];
    for (const a of Array.isArray(p.allergies) ? p.allergies : []) {
      const raw = typeof a === "string" ? a : a && typeof a === "object" ? String((a as any).tag ?? "") : "";
      const sev = a && typeof a === "object" && (ALLERGY_SEVERITIES as readonly string[]).includes((a as any).severity) ? (a as any).severity as AllergySeverity : "severe";
      const tag = raw ? tagOf(raw) : null;
      if (tag) { if (!out.allergies.some((x) => x.tag === tag)) out.allergies.push({ tag, severity: sev }); }
      else if (raw) musts.push(`allergy to ${raw}`);
    }
  }
  if (p.health !== undefined) out.health = uniq(strs(p.health).map(canon)).filter((h) => (h in HEALTH ? true : (words.push(h.replace(/_/g, " ")), false)));
  if (p.goals !== undefined) out.goals = uniq(strs(p.goals));
  if (p.likes !== undefined) out.likes = uniq(strs(p.likes));
  if (p.dislikes !== undefined) out.dislikes = uniq(strs(p.dislikes));
  if (p.spice !== undefined) out.spice = (SPICES as readonly unknown[]).includes(p.spice) ? p.spice as DietProfile["spice"] : null;
  if (p.portion_form !== undefined) out.portion_form = (PORTION_FORMS as readonly unknown[]).includes(p.portion_form) ? p.portion_form as DietProfile["portion_form"] : null;
  if (p.separate_plate !== undefined) out.separate_plate = p.separate_plate === true;
  // Their words in a few words each: a sentence of the chat copied whole is no profile's words (owner, 29 Nov: two replies about
  // how often they have rice and pasta were kept as the house's words).
  const own = typeof p.words === "string" ? p.words.split(/\s*;\s*/).filter((w) => w && w.split(/\s+/).length <= NOTE_WORDS_MAX) : [];
  if (p.words !== undefined || words.length || musts.length) out.words = [...own, ...words, ...musts].join("; ") || null;
  return { profile: out, words, musts };
}

// ── Reading and writing ──

type ProfileRow = typeof profiles_t.$inferSelect;
const profileOf = (r: ProfileRow): DietProfile => ({ who: r.who, diet: (r.diet as Diet | null) ?? null, may: arr(r.may), never: arr(r.never), allergies: arr(r.allergies),
  health: arr(r.health), goals: arr(r.goals), spice: (r.spice as DietProfile["spice"]) ?? null, likes: arr(r.likes), dislikes: arr(r.dislikes),
  separate_plate: !!r.separate_plate, portion_form: (r.portion_form as DietProfile["portion_form"]) ?? null, words: r.words ?? null, said: obj<Said>(r.said) });

export function listProfiles(db: Db): DietProfile[] {
  return db.select().from(profiles_t).orderBy(asc(profiles_t.created_at)).all().map(profileOf);
}
export const getProfile = (db: Db, who: string): DietProfile | null => listProfiles(db).find((p) => same(p.who, who)) ?? null;

/** The fields of a profile a newer statement changes (newer wins): only those given. */
export function changedFields(had: DietProfile | null, next: DietProfile): string[] {
  const norm = (f: string, v: unknown) => JSON.stringify(v ?? ((PROFILE_LISTS as readonly string[]).includes(f) ? [] : f === "separate_plate" ? false : null));
  return PROFILE_FIELDS.filter((f) => next[f] !== undefined && norm(f, next[f]) !== norm(f, had?.[f]));
}

/** The said to keep: the newer statement, the one it replaces in its history (at most 5 kept). */
const withHistory = (had: Said | null | undefined, next: Said | null | undefined): Said | null => {
  if (!next) return had ?? null;
  if (!had) return next;
  const { history, ...old } = had;
  return { ...next, history: [old, ...(history ?? [])].slice(0, 5) };
};

/** Save a profile: only the fields given change (newer wins); its earlier said stays in history. The derived rules are rebuilt. */
export function saveProfile(tx: Db, p: DietProfile, by: string, changes: Change[]): DietProfile {
  const had = getProfile(tx, p.who);
  const set: Record<string, unknown> = {};
  for (const f of PROFILE_FIELDS) {
    const v = p[f];
    if (v === undefined) continue;
    set[f] = f === "separate_plate" ? (v ? 1 : 0) : (PROFILE_LISTS as readonly string[]).includes(f) ? JSON.stringify(v ?? []) : v ?? null;
  }
  set.said = JSON.stringify(withHistory(had?.said, p.said ?? null));
  if (had) {
    const row = tx.update(profiles_t).set({ ...set, updated_at: now(), updated_by: by }).where(eq(profiles_t.who, had.who)).returning().get();
    changes.push(["profiles", row.id, "update", by]);
  } else {
    const row = tx.insert(profiles_t).values({ ...set, who: p.who.trim(), updated_by: by }).returning().get();
    changes.push(["profiles", row.id, "insert", by]);
  }
  rederive(tx, by, changes);
  return getProfile(tx, p.who)!;
}

/** A profile's never list set to these foods, nothing else of it changed (the rules it means are derived again by the caller). */
export function setNever(tx: Db, who: string, never: string[], by: string, changes: Change[]): void {
  const row = tx.update(profiles_t).set({ never: JSON.stringify(never), updated_at: now(), updated_by: by }).where(eq(profiles_t.who, who)).returning().get();
  if (row) changes.push(["profiles", row.id, "update", by]);
}

/** A person, found by name or label: added when new (a label like "Parents" is their name until one is known). A household
 *  word ("house", "the family", "we") is no person: nothing is saved and the answer is null. */
export function savePerson(tx: Db, p: { name: string; label?: string | null; home?: "usually" | "visits"; relationship?: string | null; group?: string | null; age?: number | null; said?: Said | null },
  by: string, changes: Change[]): string | null {
  // Flock's label for someone not yet named ("kid", "spouse") is no one's name: the person it is has their own.
  if (!p.name.trim() || isHouseWord(p.name)) return null;
  if (isOnePersonLabel(p.name)) { ruleImpact({ stage: "people", rule: "profiles.isOnePersonLabel", quote: p.name, before: p.name, after: null, effect: "dropped" }); return null; }
  const all = tx.select().from(people_t).all();
  const had = all.find((x) => same(x.name, p.name) || (!!x.label && same(x.label, p.name)) || (!!p.label && (same(x.name, p.label) || (!!x.label && same(x.label, p.label)))));
  const set = Object.fromEntries(Object.entries({ label: p.label, relationship: p.relationship, group: p.group, age: p.age,
    usually_home: p.home === undefined ? undefined : p.home === "usually" ? 1 : 0 }).filter(([, v]) => v !== undefined));
  if (had) {
    const named = had.label && same(had.name, had.label) && !same(p.name, had.label) ? { name: p.name.trim() } : {};
    const row = tx.update(people_t).set({ ...set, ...named, said: JSON.stringify(withHistory(obj<Said>(had.said), p.said ?? null)), active: 1, updated_at: now(), updated_by: by })
      .where(eq(people_t.id, had.id)).returning().get();
    changes.push(["people", row.id, "update", by]);
    // A visitor saved by label who now has a name keeps their profile.
    if (named.name) tx.update(profiles_t).set({ who: named.name }).where(eq(profiles_t.who, had.name)).run();
    rederive(tx, by, changes);
    return row.name;
  }
  const row = tx.insert(people_t).values({ usually_home: 1, ...set, name: p.name.trim(), said: p.said ? JSON.stringify(p.said) : null, updated_by: by }).returning().get();
  changes.push(["people", row.id, "insert", by]);
  rederive(tx, by, changes);
  return row.name;
}

// ── A person renamed ──

/** Edits apart: "Agasti" and "Agastya" are 2. */
function editDistance(a: string, b: string): number {
  const x = a.toLowerCase(), y = b.toLowerCase();
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return row[y.length];
}
/** Two spellings of one name, as a voice note mishears it ("Agasti", "Agastya"): a few letters apart, the start the same. */
export const nearName = (a: string, b: string): boolean => {
  const x = a.trim().toLowerCase(), y = b.trim().toLowerCase();
  if (!x || !y || x === y || x[0] !== y[0]) return false;
  return editDistance(x, y) <= (Math.min(x.length, y.length) >= 5 ? 2 : 1);
};
const CHILD_WORDS = new Set(["son", "daughter", "kid", "child", "boy", "girl"]);

/** The person the family means to rename, as saved: by the old name or label they said; else by the relation they said
 *  ("son's name is…": the one son, or the one child); else the one person whose name is a near spelling of the new name (or
 *  of the old name said). Null when no one, or more than one, fits. */
export function personToRename(db: Db, from: string | null, to: string): string | null {
  const ps = db.select().from(people_t).orderBy(asc(people_t.created_at)).all().filter((p) => p.active !== 0);
  const said = from?.trim() ?? "";
  const one = (xs: typeof ps) => (xs.length === 1 ? xs[0].name : null);
  if (said) {
    const named = ps.find((p) => same(p.name, said) || (!!p.label && same(p.label, said)));
    if (named) return named.name;
    const word = said.toLowerCase().replace(/^(?:my|our|the)\s+/, "");
    const others = ps.filter((p) => !same(p.name, to));
    const byRelation = one(others.filter((p) => !!p.relationship && same(p.relationship, word)))
      ?? (CHILD_WORDS.has(word) ? one(others.filter((p) => (!!p.relationship && CHILD_WORDS.has(p.relationship.toLowerCase())) || p.group === "child")) : null);
    if (byRelation) return byRelation;
  }
  const others = ps.filter((p) => !same(p.name, to));
  for (const name of [to, said].filter(Boolean)) {
    const near = one(others.filter((p) => nearName(p.name, name)));
    if (near) return near;
  }
  return null;
}

/** The setup's own memory after a rename (its people already swapped): the name kept so Flock's household facts read the new
 *  name for the old (setup.ts withNamed), the meals it keeps by name ("kid's tiffin" is "Agastya's tiffin"), and a question
 *  about them not yet asked is about them by their name now (one question, asked once, whatever they are called). */
function setupStateRenamed(raw: string | null, from: string, to: string): string | null {
  if (!raw) return raw;
  let state: Record<string, unknown>;
  try { const v = JSON.parse(raw); if (!v || typeof v !== "object" || Array.isArray(v)) return raw; state = v; } catch { return raw; }
  const inWords = (t: string) => t.replace(wordRe(from, "giu"), to);
  const plain = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const named = state.named && typeof state.named === "object" && !Array.isArray(state.named) ? { ...(state.named as Record<string, string>) } : {};
  named[from] = to;
  const next: Record<string, unknown> = { ...state, named };
  if (state.meals && typeof state.meals === "object" && !Array.isArray(state.meals))
    next.meals = Object.fromEntries(Object.entries(state.meals).map(([k, v]) => [inWords(k), v]));
  if (Array.isArray(state.links))
    next.links = state.links.map((l) => (l && typeof l === "object" && typeof (l as { slot?: unknown }).slot === "string" ? { ...l, slot: inWords((l as { slot: string }).slot) } : l));
  if (Array.isArray(state.asks)) {
    const keyWord = new RegExp(`\\b${plain(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
    const asks = state.asks.map((a) => (a && typeof a === "object" && typeof a.key === "string" && typeof a.text === "string" && !a.asked_at && !a.closed_at
      ? { ...a, text: inWords(a.text), key: a.key.replace(keyWord, plain(to)) } : a));
    next.asks = asks.filter((a, i) => !(a && typeof a === "object" && typeof a.key === "string") || asks.findIndex((x) => x && typeof x === "object" && x.key === a.key) === i);
  }
  return JSON.stringify(next);
}

/** A person renamed everywhere the planner names them ("Son's name is Agastya (not Agasti)"): their row, their profile, the
 *  rules that are theirs or hold when they are there, the meals that are theirs (their people, and the meal's name:
 *  "Agasti's lunch box" → "Agastya's lunch box"), the planned days and dishes, their stays, a cook of that name, the house's
 *  roles and setup state. When the new name is someone saved already (a later read made a second person), the two are one:
 *  what each had stays, under the new name, and the old row goes. The derived rules are rebuilt. Null when `from` is no one,
 *  or `to` is no name. */
export function renamePerson(tx: Db, from: string, to: string, by: string, changes: Change[]): { from: string; to: string; merged: boolean } | null {
  const name = to.trim();
  if (!name || isHouseWord(name)) return null;
  const all = tx.select().from(people_t).all();
  const src = all.find((p) => same(p.name, from)) ?? all.find((p) => !!p.label && same(p.label, from));
  if (!src || src.name === name) return null;
  const old = src.name;
  const dst = all.find((p) => p.id !== src.id && same(p.name, name));
  const to_ = dst?.name ?? name;
  if (dst) {
    // One person: what the new row lacks comes from the old one.
    const fill = Object.fromEntries((["relationship", "group", "portions", "diet", "allergies", "dislikes", "targets", "note", "age"] as const)
      .filter((f) => dst[f] == null && src[f] != null).map((f) => [f, src[f]]));
    tx.update(people_t).set({ ...fill, ...(src.usually_home !== 0 ? { usually_home: 1 } : {}), active: 1, updated_at: now(), updated_by: by }).where(eq(people_t.id, dst.id)).run();
    changes.push(["people", dst.id, "update", by]);
    tx.delete(people_t).where(eq(people_t.id, src.id)).run();
    changes.push(["people", src.id, "delete", by]);
  } else {
    tx.update(people_t).set({ name, ...(src.label && same(src.label, from) ? { label: null } : {}), updated_at: now(), updated_by: by }).where(eq(people_t.id, src.id)).run();
    changes.push(["people", src.id, "update", by]);
  }
  // The profile: one, the new name's; lists joined, the new name's own values first.
  const sp = tx.select().from(profiles_t).where(eq(profiles_t.who, old)).get();
  const dp = sp && dst ? tx.select().from(profiles_t).where(eq(profiles_t.who, to_)).get() : undefined;
  if (sp && dp) {
    const set: Record<string, unknown> = {};
    for (const f of PROFILE_FIELDS) {
      if ((PROFILE_LISTS as readonly string[]).includes(f)) {
        const both = [...arr<unknown>(dp[f] as string | null), ...arr<unknown>(sp[f] as string | null)];
        set[f] = JSON.stringify(both.filter((v, i) => both.findIndex((w) => JSON.stringify(w) === JSON.stringify(v)) === i));
      } else if (dp[f] == null || (f === "separate_plate" && !dp[f])) set[f] = sp[f];
    }
    tx.update(profiles_t).set({ ...set, updated_at: now(), updated_by: by }).where(eq(profiles_t.id, dp.id)).run();
    changes.push(["profiles", dp.id, "update", by]);
    tx.delete(profiles_t).where(eq(profiles_t.id, sp.id)).run();
    changes.push(["profiles", sp.id, "delete", by]);
  } else if (sp) {
    tx.update(profiles_t).set({ who: to_, updated_at: now(), updated_by: by }).where(eq(profiles_t.id, sp.id)).run();
    changes.push(["profiles", sp.id, "update", by]);
  }
  const swap = (xs: string[]) => xs.map((x) => (same(x, old) ? to_ : x)).filter((x, i, ys) => ys.findIndex((y) => same(y, x)) === i);
  const has = (xs: string[] | null | undefined) => !!xs?.some((x) => same(x, old));
  const inWords = (text: string) => text.replace(wordRe(old, "giu"), to_);
  // The meals: a meal named for them takes the new name (or is one with the meal already of that name), then their people.
  for (const s of listSlots(tx, { all: true })) if (wordRe(old).test(s.name)) renameSlot(tx, s.name, inWords(s.name), by, changes);
  for (const s of listSlots(tx, { all: true })) if (has(s.usual_people)) upsertSlot(tx, { name: s.name, usual_people: swap(s.usual_people) }, by, changes);
  // The family's own rules (the derived ones are rebuilt below).
  for (const r of listRules(tx)) {
    if (r.source?.startsWith("profile:")) continue;
    const who = !!r.who && same(r.who, old), present = has(r.when_present);
    if (who || present) updateRule(tx, r.id, { ...(who ? { who: to_ } : {}), ...(present ? { when_present: swap(r.when_present!) } : {}) }, by, changes);
  }
  // The planned days and their dishes.
  for (const d of tx.select().from(slot_days_t).all()) if (has(arr<string>(d.people))) {
    tx.update(slot_days_t).set({ people: JSON.stringify(swap(arr<string>(d.people))), updated_at: now(), updated_by: by }).where(eq(slot_days_t.id, d.id)).run();
    changes.push(["slot_days", d.id, "update", by]);
  }
  for (const x of tx.select().from(slot_dishes_t).all()) {
    const notFor = arr<string>(x.not_for), forPeople = arr<string>(x.for_people), note = x.note && wordRe(old).test(x.note) ? inWords(x.note) : null;
    if (!has(notFor) && !has(forPeople) && !note) continue;
    tx.update(slot_dishes_t).set({ ...(has(notFor) ? { not_for: JSON.stringify(swap(notFor)) } : {}), ...(has(forPeople) ? { for_people: JSON.stringify(swap(forPeople)) } : {}),
      ...(note ? { note } : {}), updated_at: now(), updated_by: by }).where(eq(slot_dishes_t.id, x.id)).run();
    changes.push(["slot_dishes", x.id, "update", by]);
  }
  // Their stays, a cook of that name, what they said of dishes, the house's roles and setup state.
  for (const s of tx.select().from(stays_t).all()) if (has(arr<string>(s.who))) {
    tx.update(stays_t).set({ who: JSON.stringify(swap(arr<string>(s.who))), updated_at: now(), updated_by: by }).where(eq(stays_t.id, s.id)).run();
    changes.push(["stays", s.id, "update", by]);
  }
  for (const c of tx.select().from(cooks_t).all()) if (c.name && same(c.name, old)) {
    tx.update(cooks_t).set({ name: to_, updated_at: now(), updated_by: by }).where(eq(cooks_t.id, c.id)).run();
    changes.push(["cooks", c.id, "update", by]);
  }
  tx.update(plan_feedback_t).set({ who: to_ }).where(sql`lower(trim(${plan_feedback_t.who})) = ${old.toLowerCase()}`).run();
  tx.update(library_t).set({ rated_by: to_ }).where(sql`lower(trim(${library_t.rated_by})) = ${old.toLowerCase()}`).run();
  for (const h of tx.select().from(house_t).all()) {
    const deep = (v: unknown): unknown => (typeof v === "string" ? (same(v, old) ? to_ : v) : Array.isArray(v) ? swapList(v.map(deep))
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, w]) => [k, deep(w)])) : v);
    const swapList = (xs: unknown[]) => xs.filter((x, i) => typeof x !== "string" || xs.findIndex((y) => typeof y === "string" && same(y, x)) === i);
    const json = (s: string | null) => { if (!s) return s; try { return JSON.stringify(deep(JSON.parse(s))); } catch { return s; } };
    const set = { roles: json(h.roles), setup_state: setupStateRenamed(json(h.setup_state), old, to_), cook_name: h.cook_name && same(h.cook_name, old) ? to_ : h.cook_name };
    if (set.roles === h.roles && set.setup_state === h.setup_state && set.cook_name === h.cook_name) continue;
    tx.update(house_t).set({ ...set, updated_at: now(), updated_by: by }).where(eq(house_t.id, h.id)).run();
    changes.push(["house", h.id, "update", by]);
  }
  rederive(tx, by, changes);
  return { from: old, to: to_, merged: !!dst };
}

// ── Stays ──

const stayOf = (r: typeof stays_t.$inferSelect): Stay => ({ id: r.id, who: arr(r.who), from: r.from_date, to: r.to_date, meals: r.meals ? arr(r.meals) : null, said: obj<Said>(r.said) });
export const listStays = (db: Db): Stay[] => db.select().from(stays_t).orderBy(asc(stays_t.from_date)).all().map(stayOf);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Save a stay (the same people over dates that meet is the same stay, changed: a visit read twice, "for like 10 days" read to
 *  the 13th and then the 14th, is one visit); the visitors become people who visit. */
export function saveStay(tx: Db, s: Stay, by: string, changes: Change[]): Stay {
  if (!DATE.test(s.from) || !DATE.test(s.to) || s.to < s.from) throw new Error("a stay needs from and to as YYYY-MM-DD, to on or after from");
  const who = s.who.flatMap((w) => savePerson(tx, { name: w, home: tx.select().from(people_t).all().some((x) => same(x.name, w) && x.usually_home !== 0) ? undefined : "visits", said: s.said }, by, changes) ?? []);
  const had = listStays(tx).find((x) => x.from <= s.to && s.from <= x.to && x.who.length === who.length && x.who.every((w) => who.some((y) => same(y, w))));
  const set = { who: JSON.stringify(who), from_date: s.from, to_date: s.to, meals: s.meals?.length ? JSON.stringify(s.meals) : null, said: s.said ? JSON.stringify(s.said) : null };
  const row = had
    ? tx.update(stays_t).set({ ...set, updated_at: now(), updated_by: by }).where(eq(stays_t.id, had.id!)).returning().get()
    : tx.insert(stays_t).values({ ...set, updated_by: by }).returning().get();
  changes.push(["stays", row.id, had ? "update" : "insert", by]);
  return stayOf(row);
}
/** The dates of a stay, from to to. */
export function stayDates(s: Pick<Stay, "from" | "to">): string[] {
  const out: string[] = [];
  for (let d = s.from; d <= s.to && out.length < 366; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) out.push(d);
  return out;
}

// ── Cooks ──

const cookOf = (r: typeof cooks_t.$inferSelect): Cook => ({ id: r.id, name: r.name ?? null, visits: arr(r.visits), makes: arr(r.makes), words: r.words ?? null, said: obj<Said>(r.said) });
export const listCooks = (db: Db): Cook[] => db.select().from(cooks_t).orderBy(asc(cooks_t.created_at)).all().map(cookOf);
const VISIT_DAYS = (v: unknown): Weekday[] => (Array.isArray(v) ? v.filter((d): d is Weekday => (WEEKDAYS as readonly unknown[]).includes(d)) : []);
/** A cook's visits as sent: each { days, at?, meals }, the days weekdays ([] or none: every day). */
export function visitsIn(v: unknown): CookVisitDays[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => x && typeof x === "object").map((x: any) => ({ days: VISIT_DAYS(x.days), ...(typeof x.at === "string" && /^\d{2}:\d{2}$/.test(x.at) ? { at: x.at } : {}),
    meals: Array.isArray(x.meals) ? x.meals.filter((m: unknown): m is string => typeof m === "string" && !!m.trim()) : [] }));
}
/** Save a cook: by name when named; an unnamed cook is the one unnamed cook (a house with one cook says "the cook"). */
export function saveCook(tx: Db, c: Cook, by: string, changes: Change[]): Cook {
  const all = listCooks(tx);
  // A name given to the one unnamed cook names her ("the cook is Lakshmi"), unless it comes with visits of its own: a second cook.
  const unnamed = all.length === 1 && !all[0].name && (!c.visits.length || JSON.stringify(c.visits) === JSON.stringify(all[0].visits)) ? all[0] : undefined;
  const had = c.id ? all.find((x) => x.id === c.id)
    : c.name ? all.find((x) => x.name && same(x.name, c.name!)) ?? unnamed : all.find((x) => !x.name) ?? (all.length === 1 ? all[0] : undefined);
  const set = { name: c.id ? c.name : c.name ?? had?.name ?? null, visits: JSON.stringify(c.visits.length ? c.visits : had?.visits ?? []),
    makes: JSON.stringify(c.makes.length ? c.makes : had?.makes ?? []), words: c.words ?? had?.words ?? null, said: JSON.stringify(withHistory(had?.said, c.said ?? null)) };
  const row = had
    ? tx.update(cooks_t).set({ ...set, updated_at: now(), updated_by: by }).where(eq(cooks_t.id, had.id!)).returning().get()
    : tx.insert(cooks_t).values({ ...set, updated_by: by }).returning().get();
  changes.push(["cooks", row.id, had ? "update" : "insert", by]);
  return cookOf(row);
}

// ── The rules a profile means (code only) ──

const ing = (tags: string[]): RuleTarget[] => tags.map((tag) => ({ type: "ingredient", tag }));
const quoteOf = (p: DietProfile, fallback: string) => p.said?.quote?.trim() || fallback;
const DIET_WORDS: Record<Diet, string> = { veg: "vegetarian", veg_egg: "vegetarian, eats eggs", non_veg: "eats meat and fish", jain: "Jain", satvik: "satvik", vegan: "vegan" };

/** The rule rows the profiles mean, each pointing at its source. A diet is per person (their own, else the house's, less what
 *  they `may` have), so an exception for one never restricts the others; the house's never-cooked foods and allergies hold for
 *  everyone. Dislikes are a soft avoid (should), likes a ranking weight (prefer). Health needs, goals, spice, a separate plate
 *  and a portion form that no tag says are one note for the plan. `people`: everyone the plan may cook for, visitors too. */
/** The portion form an age means when the family said none: a baby's food pureed, a one-year-old's mashed, a toddler's cut
 *  small. An elder's food is soft only when the family says so: never from age alone. */
export function portionForAge(age: number | null | undefined): DietProfile["portion_form"] {
  if (age == null || !Number.isFinite(age)) return null;
  return age < 1 ? "puree" : age < 2 ? "mashed" : age < 4 ? "cut_small" : null;
}
/** A portion form in plain words, for the plan's note and the read-back. */
export const PORTION_WORDS: Record<NonNullable<DietProfile["portion_form"]>, string> = { puree: "pureed food", mashed: "mashed food", soft: "soft food", cut_small: "food cut small" };
type Eater = string | { name: string; age?: number | null };

export function deriveRules(profiles: DietProfile[], eaters: Eater[]): RuleInput[] {
  const people = eaters.map((e) => (typeof e === "string" ? e : e.name));
  const ageOf = (n: string) => { const e = eaters.find((x) => typeof x !== "string" && same(x.name, n)); return typeof e === "string" ? null : e?.age ?? null; };
  // A person with an age that sets a portion form, and no profile saying one, has it as their own note.
  profiles = [...profiles.map((p) => (!same(p.who, HOUSE) && !p.portion_form && portionForAge(ageOf(p.who)) ? { ...p, portion_form: portionForAge(ageOf(p.who)) } : p)),
    ...people.filter((n) => !profiles.some((p) => same(p.who, n)) && portionForAge(ageOf(n))).map((n) => ({ who: n, portion_form: portionForAge(ageOf(n)) }))];
  const house = profiles.find((p) => same(p.who, HOUSE)) ?? { who: HOUSE };
  const own = (n: string) => profiles.find((p) => same(p.who, n));
  const out: RuleInput[] = [];
  const base = (who: string | null, p: DietProfile, field: string): Pick<RuleInput, "who" | "slots" | "days" | "items" | "to" | "frequency" | "per_meal" | "fasting_food"> & { source: string; said: Said | null } =>
    ({ who, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null, fasting_food: null, source: `profile:${p.who}:${field}`, said: p.said ?? null });
  // Diets, per person.
  for (const name of people) {
    const me = own(name);
    const from = me?.diet ? me : house.diet ? house : null;
    if (!from?.diet) continue;
    const may = new Set([...(me?.may ?? []), ...(me?.diet ? [] : house.may ?? [])]);
    const tags = DIET_FORBIDS[from.diet].filter((t) => !may.has(t));
    if (!tags.length) continue;
    out.push({ ...base(name, from, "diet"), hard: true, strength: "must", what: "avoid", targets: ing(tags), quote: quoteOf(from, DIET_WORDS[from.diet]) } as RuleInput);
  }
  for (const p of profiles) {
    const who = same(p.who, HOUSE) ? null : p.who;
    if (who && !people.some((n) => same(n, who))) continue;
    for (const a of p.allergies ?? []) out.push({ ...base(who, p, `allergy:${a.tag}`), hard: true, strength: "must", what: "avoid", allergy: a.severity, targets: ing([a.tag]),
      quote: quoteOf(p, `allergic to ${a.tag.replace(/_/g, " ")}`) } as RuleInput);
    const healthTags = uniq((p.health ?? []).flatMap((h) => HEALTH[h] ?? []));
    if (healthTags.length) out.push({ ...base(who, p, "health"), hard: true, strength: "must", what: "avoid", targets: ing(healthTags), quote: quoteOf(p, (p.health ?? []).join(", ").replace(/_/g, " ")) } as RuleInput);
    const lessTags = uniq((p.health ?? []).flatMap((h) => HEALTH_SHOULD[h] ?? [])).filter((t) => !healthTags.includes(t));
    if (lessTags.length) out.push({ ...base(who, p, "health_should"), hard: false, strength: "should", what: "avoid", targets: ing(lessTags), quote: quoteOf(p, (p.health ?? []).join(", ").replace(/_/g, " ")) } as RuleInput);
    if (p.never?.length) out.push({ ...base(who, p, "never"), hard: true, strength: "must", what: "avoid", items: p.never, targets: dedupe(p.never.flatMap(resolveTargets)), quote: quoteOf(p, `never ${p.never.join(", ")}`) } as RuleInput);
    if (p.dislikes?.length) out.push({ ...base(who, p, "dislikes"), hard: false, strength: "should", what: "avoid", items: p.dislikes, targets: dedupe(p.dislikes.flatMap(resolveTargets)), quote: quoteOf(p, `doesn't like ${p.dislikes.join(", ")}`) } as RuleInput);
    if (p.likes?.length) out.push({ ...base(who, p, "likes"), hard: false, strength: "prefer", what: "require", items: p.likes, targets: dedupe(p.likes.map(resolveTarget)), quote: quoteOf(p, `likes ${p.likes.join(", ")}`) } as RuleInput);
    const noDairy = DIET_FORBIDS[(p.diet ?? (who ? house.diet : null)) ?? "non_veg"].includes("dairy") || (p.health ?? []).some((h) => HEALTH[h]?.includes("dairy"))
      || (p.allergies ?? []).some((a) => a.tag === "dairy");
    const hint = (x: string) => { const h = PLATE_HINTS[x]; return h ? (noDairy && h.noDairy) || h.hint : x.replace(/_/g, " "); };
    // What to keep down before what to add ("less oil, extra protein").
    const goals = [...(p.goals ?? [])].sort((a, b) => Number(!LIGHT_GOALS.includes(a)) - Number(!LIGHT_GOALS.includes(b)));
    const note = uniq([...(p.health ?? []).filter((h) => !(HEALTH[h] ?? []).length).map(hint), ...goals.map(hint),
      p.spice ? `${p.spice} spice` : "", p.separate_plate ? "cooked for separately" : "", p.portion_form ? PORTION_WORDS[p.portion_form] : ""].filter(Boolean));
    if (note.length) out.push({ ...base(who, p, "notes"), hard: false, strength: "should", what: "note", quote: `${who ?? "Everyone"}: ${note.join(", ")}` } as RuleInput);
  }
  return out;
}
const dedupe = (ts: RuleTarget[]): RuleTarget[] => { const seen = new Set<string>(); return ts.filter((t) => { const k = JSON.stringify(t); return seen.has(k) ? false : (seen.add(k), true); }); };

/** Everyone the plan may cook for: the people saved, visitors too. */
const everyone = (tx: Db): { name: string; age: number | null }[] => tx.select().from(people_t).orderBy(asc(people_t.created_at)).all()
  .filter((p) => p.active !== 0).map((p) => ({ name: p.name, age: p.age ?? null }));

/** The ages Flock's household facts give, on the people of the same name (a number, or "6"): read by code, no model. */
export function syncAges(tx: Db, household: unknown): void {
  const h = household && typeof household === "object" ? household as Record<string, unknown> : {};
  const list = h["household.people"] ?? h.people;
  for (const x of Array.isArray(list) ? list : []) {
    const name = typeof x?.name === "string" ? x.name.trim() : "", age = Number(x?.age);
    if (!name || x?.age == null || !Number.isFinite(age)) continue;
    tx.update(people_t).set({ age }).where(eq(people_t.name, name)).run();
  }
}

/** Rebuild the derived rules from the profiles: the old derived rows go, the new ones come; the family's own rules stay. */
export function rederive(tx: Db, by: string, changes: Change[]): void {
  for (const r of tx.delete(rules_t).where(like(rules_t.source, "profile:%")).returning().all()) changes.push(["rules", r.id, "delete", by]);
  for (const r of deriveRules(listProfiles(tx), everyone(tx))) addRule(tx, r, by, changes);
}
