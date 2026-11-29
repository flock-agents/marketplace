// Profiles, stays and cooks (design 03, option B: C1 to C5 and the smaller changes). A person's food differences and the
// household's own live in one row each (`profiles`); the rules they mean are derived here by code and saved as rule rows that
// point at their source (`source` "profile:<who>:<field>"), rebuilt whenever a profile changes. A model never writes a rule
// row for a diet, an allergy or a taste. Every saved fact carries `said`: who said it, when, from where, and whether it is
// confirmed (something the Butler knew from memory is not, until the family says it).
import { and, asc, eq, isNull, like } from "drizzle-orm";
import { cooks as cooks_t, house as house_t, library as library_t, people as people_t, profiles as profiles_t, rules as rules_t, slot_days as slot_days_t, slot_dishes as slot_dishes_t, slots as slots_t,
  stays as stays_t } from "./db/schema";
import { ALLERGY_SEVERITIES, DIETS, DIET_FORBIDS, HEALTH, HEALTH_SHOULD, LIGHT_GOALS, NOTE_WORDS_MAX, PLATE_HINTS, PORTION_FORMS, SPICES, type AllergySeverity, type Diet, type SaidSource } from "./db/constants";
import { isOneRelation, isRelationWord, relationPerson } from "./relations";
import { CATALOG } from "./kinds";
import { resolveTarget, resolveTargets, type RuleTarget } from "./targets";
import { addRule, type Change, type RuleInput } from "./slotStore";
import { WEEKDAYS, type Weekday } from "./dates";
import type { Db } from "./family";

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
  // A relation's word ("kid", "spouse") is no one's name: the person it is has their own (relations.ts).
  if (!p.name.trim() || isHouseWord(p.name) || isOneRelation(p.name)) return null;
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

/** The people saved, as relations.ts reads them (the relation rows left out). */
export const namedPeople = (tx: Db) => tx.select().from(people_t).all().filter((p) => p.active !== 0 && !isRelationWord(p.name))
  .map((p) => ({ name: p.name, relationship: p.relationship, group: p.group, age: p.age }));
/** The person a name a read wrote is: a relation's word ("kid") is the one named person it is, else none (null); any other name
 *  as given. */
export function whoIs(tx: Db, name: string): string | null {
  if (!isOneRelation(name)) return name;
  return relationPerson(name, namedPeople(tx));
}

/** A person's name corrected ("Evaani is her name, not Ivani", owner 29 Nov): the one person renamed everywhere their name is
 *  kept (people, profiles, rules, meals of theirs and who they are for, planned meals, stays, roles, the setup's state), never a
 *  second person. A row saved under the new name already (a read that made her twice) is folded into the old one first. Null
 *  when no one has the old name. */
export function renamePerson(tx: Db, from: string, to: string, by: string, changes: Change[]): string | null {
  const all = tx.select().from(people_t).all();
  const had = all.find((x) => same(x.name, from) && x.active !== 0);
  if (!had || same(from, to)) return null;
  const twin = all.find((x) => x !== had && same(x.name, to));
  if (twin) { tx.delete(people_t).where(eq(people_t.id, twin.id)).run(); changes.push(["people", twin.id, "delete", by]); }
  const name = to.trim();
  const swap = (xs: unknown) => (Array.isArray(xs) ? xs.map((x) => (typeof x === "string" && same(x, from) ? name : x)) : xs);
  const swapJson = (json: string | null) => { const v = obj<unknown>(json); return Array.isArray(v) ? JSON.stringify(swap(v)) : json; };
  /** "Ivani's dinner" is "Evaani's dinner". */
  const owned = (slot: string) => (["'s ", "’s "].some((x) => slot.toLowerCase().startsWith(`${from.toLowerCase()}${x}`)) ? `${name}${slot.slice(from.length)}` : slot);
  tx.update(people_t).set({ name, updated_at: now(), updated_by: by }).where(eq(people_t.id, had.id)).run();
  changes.push(["people", had.id, "update", by]);
  if (twin) tx.delete(profiles_t).where(eq(profiles_t.who, name)).run();
  tx.update(profiles_t).set({ who: name }).where(eq(profiles_t.who, had.name)).run();
  for (const r of tx.select().from(rules_t).all()) {
    const set = { who: r.who && same(r.who, from) ? name : r.who, when_present: swapJson(r.when_present),
      slots: (() => { const v = obj<string[]>(r.slots); return Array.isArray(v) ? JSON.stringify(v.map(owned)) : r.slots; })() };
    if (set.who !== r.who || set.when_present !== r.when_present || set.slots !== r.slots) { tx.update(rules_t).set(set).where(eq(rules_t.id, r.id)).run(); changes.push(["rules", r.id, "update", by]); }
  }
  for (const s of tx.select().from(slots_t).all()) {
    const set = { name: owned(s.name), usual_people: swapJson(s.usual_people) };
    if (set.name === s.name && set.usual_people === s.usual_people) continue;
    tx.update(slots_t).set(set).where(eq(slots_t.id, s.id)).run();
    changes.push(["slots", s.id, "update", by]);
    if (set.name !== s.name) {
      tx.update(slot_days_t).set({ slot: set.name }).where(eq(slot_days_t.slot, s.name)).run();
      tx.update(library_t).set({ slot: set.name }).where(eq(library_t.slot, s.name)).run();
    }
  }
  for (const d of tx.select().from(slot_days_t).all()) {
    const people = swapJson(d.people);
    if (people !== d.people) tx.update(slot_days_t).set({ people }).where(eq(slot_days_t.id, d.id)).run();
  }
  for (const x of tx.select().from(slot_dishes_t).all()) {
    const set = { not_for: swapJson(x.not_for), for_people: swapJson(x.for_people) };
    if (set.not_for !== x.not_for || set.for_people !== x.for_people) tx.update(slot_dishes_t).set(set).where(eq(slot_dishes_t.id, x.id)).run();
  }
  for (const st of tx.select().from(stays_t).all()) {
    const who = swapJson(st.who);
    if (who && who !== st.who) tx.update(stays_t).set({ who }).where(eq(stays_t.id, st.id)).run();
  }
  for (const h of tx.select().from(house_t).all()) {
    const roles = obj<Record<string, unknown>>(h.roles), state = obj<Record<string, unknown>>(h.setup_state);
    const person = (xs: unknown) => (Array.isArray(xs) ? xs.map((x) => (x && typeof x === "object" && typeof (x as any).person === "string" && same((x as any).person, from) ? { ...x, person: name } : x)) : xs);
    const set: Record<string, string> = {};
    if (roles) set.roles = JSON.stringify(Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, swap(v)])));
    if (state) set.setup_state = JSON.stringify({ ...state, weekday_lunch: person(state.weekday_lunch), family_cooks: person(state.family_cooks), lunch_unclear: swap(state.lunch_unclear) });
    if (Object.keys(set).length) tx.update(house_t).set(set).where(eq(house_t.id, h.id)).run();
  }
  rederive(tx, by, changes);
  return name;
}

/** The planner's people saved from a relation's word of the household facts before such rows were known for what they are (a
 *  staging Home kept "spouse", "kid", "parents", "siblings" and "friends" at every meal): each leaves, silently (owner, 29 Nov:
 *  a cleanup tells the family nothing), its profile and rules going to the person it is when one is clear. The names left. */
export function foldRelations(tx: Db, by: string, changes: Change[]): string[] {
  // Flock's rows only: a relation's word as both name and relationship, no label (a visit of "Parents" the family named stays).
  const rows = tx.select().from(people_t).all().filter((p) => p.active !== 0 && !p.label && isRelationWord(p.name) && !!p.relationship && same(p.relationship, p.name));
  if (!rows.length) return [];
  for (const r of rows) {
    const to = relationPerson(r.name, namedPeople(tx));
    if (to) {
      if (!getProfile(tx, to)) tx.update(profiles_t).set({ who: to }).where(eq(profiles_t.who, r.name)).run();
      if (typeof r.age === "number") tx.update(people_t).set({ age: r.age }).where(and(eq(people_t.name, to), isNull(people_t.age))).run();
      for (const x of tx.select().from(rules_t).where(eq(rules_t.who, r.name)).all()) tx.update(rules_t).set({ who: to }).where(eq(rules_t.id, x.id)).run();
    }
    tx.delete(profiles_t).where(eq(profiles_t.who, r.name)).run();
    for (const x of tx.delete(rules_t).where(and(eq(rules_t.who, r.name), isNull(rules_t.source))).returning().all()) changes.push(["rules", x.id, "delete", by]);
    tx.update(people_t).set({ active: 0, updated_at: now(), updated_by: by }).where(eq(people_t.id, r.id)).run();
    changes.push(["people", r.id, "update", by]);
  }
  rederive(tx, by, changes);
  return rows.map((r) => r.name);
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
