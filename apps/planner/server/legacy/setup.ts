// The setup's shared pieces (planner 4.5.0-exp.2): reading the model's JSON leniently (days, times, how often, tags), the
// household facts Flock sends, Flock's placeholders and the names they take, the contents read of dishes, and the household
// in plain words (a rule, a cook, a meal's plates, the kitchen). The reading itself is update.ts's one read (readPrompt.ts,
// read.ts); apply_setup goes through it too. Nothing here decides what a family's word means: formats, data and shape only.
import { tierOf } from "./modelTiers";
import { eq } from "drizzle-orm";
import { house, people as peopleTable } from "./db/schema";
import { FREQUENCY_WORDS, GROUPS, SLOT_ORDER, SLOTS, INSTEAD_STEP, type Frequency, type SlotKind } from "./db/constants";
import { WEEKDAYS, clockText, type Weekday } from "./dates";
import { plainWords } from "./dishText";
import { daysSaid, getHouse, isObject, type Db } from "./family";
import { listLibrary, listRules, listSlots, type Change, type LibraryDish, type Rule, type Slot } from "./slotStore";
import { catalogItem, catalogKind, norm, plannerTags, type MealTemplate, isKindPart, type TemplatePart } from "./kinds";
import { targetText } from "./targets";
import { READ_MAX_TOKENS, type ModelCall, type ModelResult, type ModelTask } from "./model";
import { isHouseWord, isOnePersonLabel, isUnnamedPlaceholder, renamePerson } from "./profiles";
import { dishKey } from "./dishText";
import type { OpenAsk } from "./updateState";

export { plainWords };
export const CONTAINS_SYSTEM = `For each dish, say for each tag whether the dish as usually cooked in an Indian home has it: true or false, for every tag asked, for every dish. Answer as { "<dish name as given>": { "<tag>": true | false } }.
Tags: egg (egg in any form) · meat (chicken, mutton or any meat) · fish (fish or seafood) · onion_garlic (onion or garlic) · nuts (any nut, peanuts too) · peanut (peanuts) · sugar (added sugar, jaggery or honey, or a sweet dish) · white_rice (white rice, or a batter, flour or flakes of it: idli, dosa, poha) · dairy (milk, curd, paneer, ghee, butter, cream) · any other tag: its plain meaning ("millet": made of a millet; "root_veg": potato, carrot, beetroot, radish, yam).
Example: dishes ["Masala dosa", "Fruit salad"], tags ["onion_garlic", "white_rice", "sugar"] gives { "Masala dosa": { "onion_garlic": true, "white_rice": true, "sugar": false }, "Fruit salad": { "onion_garlic": false, "white_rice": false, "sugar": false } }.`;

export const CONTAINS_SCHEMA = { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "boolean" } } };

const RETRY_FLOOR_MS = 30_000;

/** At most this many dishes in one contains call. */
export const CONTAINS_BATCH = 40;

const RETRY_CODES: string[] = ["invalid_output", "unavailable", "timeout"];

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

const strs = (v: unknown): string[] => (typeof v === "string" ? v.split(/\s*[,;]\s*/) : arr(v)).map(str).filter(Boolean);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

/** A weekday as the model wrote it ("Mon", "monday", "FRI"), or null. Format only: the model was asked for Mon..Sun. */
const weekdayOf = (v: string): Weekday | null => {
  const w = v.trim().slice(0, 3).toLowerCase();
  return WEEKDAYS.find((d) => d.toLowerCase() === w) ?? null;
};

/** Weekdays from the model's list or string; a range written "Mon-Fri" is its days. */
export function daysOf(v: unknown): Weekday[] {
  const out = new Set<Weekday>();
  for (const part of strs(v).flatMap((x) => x.replace(/\s*[-–]\s*/g, "-").split(/\s+/))) {
    const ends = part.split("-").map(weekdayOf);
    if (ends.length === 2 && ends[0] && ends[1]) {
      for (let i = WEEKDAYS.indexOf(ends[0]); ; i = (i + 1) % 7) { out.add(WEEKDAYS[i]); if (WEEKDAYS[i] === ends[1]) break; }
    } else if (ends.length === 1 && ends[0]) out.add(ends[0]);
  }
  return WEEKDAYS.filter((d) => out.has(d));
}

/** A time as "HH:MM" from how the model wrote it: "7", "7am", "7:30", "6pm", "18:00". */
export function clockOf(v: unknown): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(str(v));
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] ?? 0), ap = (m[3] ?? "").toLowerCase();
  if (ap.startsWith("p") && h < 12) h += 12;
  if (ap.startsWith("a") && h === 12) h = 0;
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

/** The read's count words in a weekly frequency ("once a week", "twice weekly"). Format only: it was asked for "<n>/week". */
const WEEK_COUNTS: Record<string, number> = { once: 1, twice: 2, thrice: 3 };

/** A frequency as stored: daily | usually | sometimes | rarely | "<n>/week" (1–7), or null. A count a week as the read may
 *  write it is that "<n>/week": "2", "2x", "2 times a week", "twice a week"; a week with no count ("weekly", "every week") once. */
export function frequencyOf(v: unknown): Frequency | null {
  const t = str(v).toLowerCase();
  if ((FREQUENCY_WORDS as readonly string[]).includes(t)) return t as Frequency;
  if (/^(?:once\s+)?(?:every|each|in|a)\s+(?:two|2)\s+weeks?$|^(?:once\s+)?(?:a|every)\s+fortnight$|^bi-?weekly$/.test(t)) return "fortnightly";
  if (/^(?:once\s+)?(?:a|every|each|per)\s+month$/.test(t)) return "monthly";
  const m = /^(\d+|once|twice|thrice)?\s*(?:times?\s*)?(\/\s*w(?:ee)?k|(?:(?:per|a|every|each)\s+)?week(?:ly)?|x)?$/.exec(t);
  if (!m || (!m[1] && (!m[2] || m[2] === "x"))) return null;
  const n = m[1] ? WEEK_COUNTS[m[1]] ?? Number(m[1]) : 1;
  return n >= 1 && n <= 7 ? `${n}/week` as Frequency : null;
}

/** A rule's tag as stored: lower case, underscores, no "@". */
export const tagOf = (v: string): string => v.trim().toLowerCase().replace(/^@/, "").replace(/[\s-]+/g, "_");

/** One time the cook comes: its clock time when said, the meals it makes when said; never neither (spec §6.3, §9.3: "morning"
 *  is no clock time, and the visit is still hers with its meals). */
export type Visit = { at?: string; meals?: string[] };

/** The paid cook: `name` null when the family never named her (a role is never a name: "your cook"). */
export type Cook = { name: string | null; days: Weekday[]; visits: Visit[]; limits_words: string | null; quote: string };

export type FamilyCook = { person: string; days: Weekday[]; quote: string };

export type WeekdayLunch = { person: string; lunch: "away" | "carries" | "home"; quote: string };

/** The transcript as lines "Q: …" / "A: …": a string of lines, a list of lines, or a list of { q, a }. A setup chat as the Butler
 *  sends it ("Butler: …", "Asha: …", newest last) becomes the same: a line of the Butler's (its name, `butler`, or Butler,
 *  Assistant, Flock) is a Q line, anyone else's an A line, and a line with no speaker goes on the line before it. */
export function transcriptLines(v: unknown, who: { butler?: string; people?: string[] } = {}): string[] {
  const raw = typeof v === "string" ? v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : arr(v).flatMap((x) => (typeof x === "string" ? x.split(/\r?\n/).map((l) => l.trim()) : isObject(x)
      ? [...(str(x.q) ? [`Q: ${str(x.q)}`] : []), ...(str(x.a) ? [`A: ${str(x.a)}`] : [])] : [])).filter(Boolean);
  if (raw.every((l) => /^[QA]\d*:/i.test(l))) return raw;
  const butlers = new Set(["butler", "assistant", "flock", "q", ...(who.butler?.trim() ? [who.butler.trim().toLowerCase()] : [])]);
  // A label is a speaker when it is someone at home (their name or first name) or a word for the person; with no names known,
  // any short label but a meal's or a day's ("Breakfast: idli" inside a reply stays the reply's).
  const names = new Set((who.people ?? []).flatMap((n) => [n, n.split(/\s+/)[0]]).map((n) => n.trim().toLowerCase()).filter(Boolean));
  // A meal's, a box's or a day's name (the app's own slots and weekdays) labels part of a reply, never a speaker.
  const notSpeaker = (k: string) => (SLOTS as readonly string[]).some((x) => same(x, k)) || BOX_WORDS.some((w) => k.split(/\s+/).includes(w)) || daysOf([k]).length > 0;
  const speaker = (label: string): "Q" | "A" | null => {
    const k = label.trim().toLowerCase();
    if (butlers.has(k)) return "Q";
    if (names.has(k) || ["me", "person", "family", "user", "owner", "a"].includes(k)) return "A";
    return !names.size && !notSpeaker(k) && /^[\p{Lu}][\p{L}.'-]*(?: [\p{Lu}][\p{L}.'-]*)?$/u.test(label.trim()) ? "A" : null;
  };
  const out: string[] = [];
  for (const line of raw) {
    const l = line.replace(/^\[[^\]]{1,40}\]\s*/, "");
    if (/^[QA]\d*:/i.test(l)) { out.push(l); continue; }
    const m = /^([^:\n]{1,40}?):\s+(.+)$/.exec(l);
    const by = m ? speaker(m[1]) : null;
    if (m && by) { out.push(`${by}: ${m[2].trim()}`); continue; }
    // A line no one said (an agent's own summary before any speaker) is no reply: never read as the family's (#29).
    if (out.length) out[out.length - 1] = `${out[out.length - 1]} ${l}`;
  }
  return out.length ? out : raw;
}

export type HPerson = { name: string; group: string; age?: number; relationship?: string; nicknames: string[] };

export type WeeklyEntry = { person: string; where: string; weekdays: Weekday[]; lunch: "away" | "carries" | "home" | null };

/** A cook the household facts list (household.help, role "cook"): one entry per visit, with its days, time and meals as sent. */
export type HelpCook = { name: string | null; days: Weekday[]; at: string | null; meals: string[] };

export type Household = { people: HPerson[]; weekly: WeeklyEntry[] | null; speaker: string; cooks?: HelpCook[] };

const fact = (h: unknown, key: string): unknown => (isObject(h) ? h[`household.${key}`] ?? h[key] : undefined);

/** The facts Flock sent, in the planner's shape. `weekly` that is not a list is unknown (null). */
export function householdOf(h: unknown): Household {
  const people = arr(fact(h, "people")).filter(isObject).filter((p) => str(p.name)).map((p): HPerson => ({ name: str(p.name), group: str(p.group).toLowerCase(),
    ...(typeof p.age === "number" ? { age: p.age } : {}), ...(str(p.relation ?? p.relationship) ? { relationship: str(p.relation ?? p.relationship) } : {}),
    nicknames: arr(p.nicknames).map((n) => (isObject(n) ? str(n.name) : str(n))).filter(Boolean) }));
  const w = fact(h, "weekly");
  const weekly = Array.isArray(w) ? w.filter(isObject).filter((x) => str(x.person)).map((x): WeeklyEntry => {
    const lunch = str(x.lunch);
    return { person: str(x.person), where: str(x.where) || "home", weekdays: daysOf(x.weekdays),
      lunch: lunch === "away" || lunch === "carries" || lunch === "home" ? lunch : null };
  }) : null;
  // The speaker is a person (§5.5, contract §10): the one Flock marks "self", else the name it sends.
  const self = people.filter((p) => same(p.relationship ?? "", "self"));
  // The cook's visits as the facts list them ("Mon-Sat", "daily"; "8am", "morning": a clock time only when one is sent).
  const cooks = arr(fact(h, "help")).filter(isObject).filter((x) => same(str(x.role), "cook")).map((x): HelpCook => {
    const days = /\b(?:daily|every ?day|all week)\b/i.test(strs(x.days).join(" ")) ? [...WEEKDAYS] : daysOf(x.days);
    return { name: str(x.name) || null, days, at: strs(x.times).map(clockOf).find((t): t is string => !!t) ?? null, meals: strs(x.meals) };
  });
  return { people, weekly, speaker: self.length === 1 ? self[0].name : str(fact(h, "speaker")), ...(cooks.length ? { cooks } : {}) };
}

/** Flock's facts without its unnamed placeholders: the people the family has named (a placeholder already named reads by its
 *  name: withNamed). */
export function withoutPlaceholders(facts: unknown): unknown {
  if (!isObject(facts)) return facts;
  const out: Record<string, unknown> = { ...facts };
  for (const key of ["household.people", "people"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).filter((p) => !isObject(p) || !isUnnamedPlaceholder(str(p.name)));
  return out;
}

/** Is a saved person a placeholder the waitlist sent in place of a name: their name is a role word. */
export const isPlaceholder = (p: { name: string }): boolean => roleOf(p.name) !== null;

/** A saved person takes the name the chat uses for them (B3: a waitlist placeholder, or another spelling): renamed everywhere,
 *  one person (profiles.ts renamePerson), and a placeholder's role word kept as their relationship ("spouse" is Asha's). */
export function renamePlaceholder(tx: Db, from: string, to: string, by: string, changes: Change[]): boolean {
  const src = tx.select().from(peopleTable).all().find((x) => same(x.name, from));
  const r = renamePerson(tx, from, to, by, changes);
  if (!r) return false;
  // Flock's facts keep the placeholder's word: the name it took is kept beside them, so the facts read by it (withNamed).
  if (roleOf(from)) {
    const h = getHouse(tx);
    let state: Record<string, unknown> = {};
    try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
    const named = isObject(state.named) ? state.named as Record<string, string> : {};
    if (named[from] !== r.to) {
      tx.update(house).set({ setup_state: JSON.stringify({ ...state, named: { ...named, [from]: r.to } }) }).where(eq(house.id, h.id)).run();
      changes.push(["house", h.id, "update", by]);
    }
  }
  // An unnamed placeholder sat at no meal; named, they are someone at home (a read that says they visit says so itself).
  if (src && isUnnamedPlaceholder(from) && src.usually_home === 0) {
    const row = tx.select().from(peopleTable).all().find((x) => same(x.name, r.to));
    if (row) { tx.update(peopleTable).set({ usually_home: 1 }).where(eq(peopleTable.id, row.id)).run(); changes.push(["people", row.id, "update", by]); }
  }
  if (!src || src.relationship || !roleOf(from)) return true;
  const row = tx.select().from(peopleTable).all().find((x) => same(x.name, r.to));
  if (!row || row.relationship) return true;
  tx.update(peopleTable).set({ relationship: src.name, updated_at: new Date().toISOString(), updated_by: by }).where(eq(peopleTable.id, row.id)).run();
  changes.push(["people", row.id, "update", by]);
  return true;
}

/** The names the planner gave Flock's placeholders (profiles.ts renamePerson), by the placeholder. */
export function namedPeople(db: Db): Record<string, string> {
  try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s.named === "object" && s.named ? s.named : {}; } catch { return {}; }
}

/** Flock's household facts with each placeholder the planner has named read by that name (its relation, group and age kept);
 *  their weekly entries and the speaker too. */
export function withNamed(facts: unknown, db: Db): unknown {
  const named = namedPeople(db);
  if (!Object.keys(named).length || !isObject(facts)) return facts;
  const to = (n: string) => Object.entries(named).find(([k]) => same(k, n))?.[1] ?? n;
  const out: Record<string, unknown> = { ...facts };
  for (const key of ["household.people", "people"]) if (Array.isArray(facts[key])) {
    const ps = (facts[key] as unknown[]).filter(isObject).map((p) => ({ ...p, name: to(str(p.name)) }));
    out[key] = ps.filter((p, i) => ps.findIndex((x) => same(str(x.name), str(p.name))) === i);
  }
  for (const key of ["household.weekly", "weekly"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).map((w) => (isObject(w) ? { ...w, person: to(str(w.person)) } : w));
  for (const key of ["household.speaker", "speaker"]) if (typeof facts[key] === "string") out[key] = to(facts[key] as string);
  return out;
}

/** Flock's household facts with the planner's own people at home added (name, group, age, relationship), none twice by name:
 *  the reader then knows everyone the family named to the planner, not only the people Flock's facts list (a run dropped a
 *  child's needs as "Tara is not someone at home" and kept asking "Who is Nisha?"). Visitors stay with their stays. */
export function withPlannerPeople(facts0: unknown, db: Db): unknown {
  const facts = withNamed(facts0, db);
  const listed = arr(fact(facts, "people")).filter(isObject);
  const has = (name: string) => listed.some((p) => same(str(p.name), name) || arr(p.nicknames).some((n) => same(isObject(n) ? str(n.name) : str(n), name)));
  const own = db.select().from(peopleTable).all().filter((p) => p.active !== 0 && p.usually_home !== 0 && !isHouseWord(p.name) && !has(p.name))
    .map((p) => ({ name: p.name, ...(p.group ? { group: p.group } : {}), ...(typeof p.age === "number" ? { age: p.age } : {}), ...(p.relationship ? { relationship: p.relationship } : {}) }));
  if (!own.length) return facts;
  const base = isObject(facts) ? facts : {};
  const key = isObject(facts) && !("household.people" in facts) && "people" in facts ? "people" : "household.people";
  return { ...base, [key]: [...listed, ...own] };
}

/** The question the read-back asks about a name it does not know, and the names a list of asks asks about. */
/** The one confirm for a name the family used that matches no one known (owner, 30 Nov: to keep one person once): who they are
 *  and how the name is spelt; never a relation guessed. Its answer saves the person, or merges them into one already known. */
export const whoAsk = (name: string): string => `Just to check: who is ${name} to you, and is that the right spelling?`;

export const WHO_ASK = /^Just to check: who is (.+) to you, and is that the right spelling\?$/;

export const whoAsked = (asks: string[]): string[] => asks.flatMap((a) => { const m = WHO_ASK.exec(a); return m ? [m[1]] : []; });

/** The words a family names a packed meal by. */
const BOX_WORDS = ["tiffin", "box", "lunchbox", "dabba", "tiffinbox"];

/** A model call that answers by `ms` or is a timeout (the call itself is not stopped: the SDK takes no signal). */
async function withDeadline(call: Promise<ModelResult>, ms: number): Promise<ModelResult> {
  if (ms <= 0) return { ok: false, code: "timeout", message: "no time left for the setup" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ModelResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, code: "timeout", message: `no answer in ${Math.round(ms / 1000)} s` }), ms); });
  try { return await Promise.race([call, late]); } finally { clearTimeout(timer); }
}

/** One call, tried once more on a failure worth retrying while RETRY_FLOOR_MS is left. */
async function askOnce(model: ModelCall, req: Parameters<ModelCall>[0], until: number, log: (l: string) => void, ok: (r: ModelResult) => ModelResult = (r) => r): Promise<ModelResult> {
  const ask = async () => ok(await withDeadline(model(req), until - Date.now()));
  let r = await ask();
  if (!r.ok && RETRY_CODES.includes(r.code) && until - Date.now() >= RETRY_FLOOR_MS) {
    log(`${req.purpose}: model ${r.code}: ${r.message.slice(0, 300)}; asking once more`);
    r = await ask();
  }
  return r;
}

/** The contains read (fast, ≤CONTAINS_BATCH dishes a call, the calls at once): for each dish, the tags asked that it has and
 *  has not. A dish or tag the answer leaves out stays unread (unknown: the plan fails closed on it). */
export async function containsRead(model: ModelCall, ask: Map<string, { name: string; tags: Set<string> }>, until: number, log: (l: string) => void,
  task: ModelTask = "setup"): Promise<Map<string, Record<string, boolean>>> {
  const out = new Map<string, Record<string, boolean>>();
  const items = [...ask.values()];
  const batches: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += CONTAINS_BATCH) batches.push(items.slice(i, i + CONTAINS_BATCH));
  await Promise.all(batches.map(async (b, i) => {
    const tags = [...new Set(b.flatMap((d) => [...d.tags]))].sort();
    const r = await askOnce(model, { tier: tierOf(`${task === "setup" ? "setup" : "meal plan"}: contains`), task, purpose: `${task === "setup" ? "setup" : "meal plan"}: contains ${i + 1}/${batches.length}`, system: CONTAINS_SYSTEM,
      user: JSON.stringify({ dishes: b.map((d) => d.name), tags }), schema: CONTAINS_SCHEMA, maxTokens: READ_MAX_TOKENS }, until, log);
    if (!r.ok || !isObject(r.json)) { log(`contains ${i + 1}: ${r.ok ? "no answer" : `${r.code}: ${r.message.slice(0, 200)}`}`); return; }
    const byKey = new Map(Object.entries(r.json).map(([k, v]) => [dishKey(k), v]));
    for (const d of b) {
      const v = byKey.get(dishKey(d.name));
      if (!isObject(v)) continue;
      const read: Record<string, boolean> = {};
      for (const t of d.tags) if (typeof v[t] === "boolean") read[t] = v[t] as boolean;
      out.set(dishKey(d.name), read);
    }
  }));
  return out;
}

/** What the read keeps beside the rows, on the house (house.setup_state). */
export type SetupState = { family_cooks: FamilyCook[]; weekday_lunch: WeekdayLunch[];
  /** The questions for the family, each kept once by its key (updateState.ts OpenAsk): asked at the setup's confirm step. */ asks: OpenAsk[];
  /** Each meal's plates in the family's words, as last read back ("rice, sambar, a poriyal and curd; or ..."). */
  meals?: Record<string, string>;
  /** The names the waitlist's placeholders took in the chat ("kid" is Leo: renamePlaceholder), by the placeholder. */
  named?: Record<string, string>;
  /** The regional kitchens the read heard them name ("we're South Indian": south), for the cuisines beside their dishes'. */
  kitchen?: string[] };

/** A meal as the read writes it, for its place in the day. */
export type SlotPlace = { kind: SlotKind; name: string; instead_of?: string | null; after?: string | null };
export const orderOf = (s: SlotPlace, i: number): number => s.kind === "main" ? SLOT_ORDER[s.name as (typeof SLOTS)[number]]
  : s.kind === "addon" ? SLOT_ORDER.addon + i : s.instead_of ? SLOT_ORDER[s.instead_of as (typeof SLOTS)[number]] + INSTEAD_STEP
  : s.after === "Breakfast" ? SLOT_ORDER.tiffin : s.after === "Dinner" ? SLOT_ORDER.Dinner + INSTEAD_STEP : SLOT_ORDER.snack;

export const groupOf = (p: HPerson): string => (GROUPS as readonly string[]).includes(p.group) ? p.group
  : p.age !== undefined ? (p.age < 18 ? "child" : p.age >= 60 ? "elder" : "adult") : "adult";

const andWords = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

const mealWord = (slot: string) => ((SLOTS as readonly string[]).includes(slot) ? slot.toLowerCase() : slot);

const tagWords = (t: string) => t.replace(/_/g, " ");

const daysPart = (days: readonly string[] | null | undefined) => (days?.length && days.length < 7 ? ` ${daysSaid(days)}` : "");

/** How often, in words. */
/** How often a template kept to days comes on them, in the family's sense: "sometimes on Saturdays", "most Saturdays", "now
 *  and then on Saturdays", "once a week, Mon and Thu". */
export const keptOften = (f: Frequency, days: readonly string[]): string => {
  const on = daysSaid(days);
  return f === "sometimes" ? `sometimes ${on}` : f === "usually" ? (on.startsWith("on ") ? `most ${on.slice(3)}` : `most weeks, ${on}`)
    : f === "rarely" ? `now and then ${on}` : `${frequencyText(f)}, ${on}`;
};

export function frequencyText(f: Frequency | null | undefined): string {
  if (!f) return "";
  if (f === "daily") return "every day";
  if (f === "usually") return "most days";
  // Words of theirs, never a count they did not say (owner, 29 Nov).
  if (f === "sometimes") return "sometimes";
  if (f === "rarely") return "now and then";
  if (f === "fortnightly") return "once every two weeks";
  if (f === "monthly") return "once a month";
  const n = Number(f.split("/")[0]);
  return n === 1 ? "once a week" : n === 2 ? "twice a week" : `${n} times a week`;
}

/** A slot in words: its days and who it is for. */
export function slotText(s: Pick<Slot, "kind" | "addon_of" | "usual_people" | "days">): string {
  const days = s.days.length && s.days.length < 7 ? daysSaid(s.days) : "every day";
  const who = s.usual_people.length ? ` for ${andWords(s.usual_people)}` : " for everyone";
  return `${days}${who}${s.kind === "addon" && s.addon_of ? `, beside ${s.addon_of.toLowerCase()}` : ""}`;
}

/** The morning, midday or evening visit a cook's cap is on, by its meals. */
const visitLabel = (slots: readonly string[]): string | null => {
  const has = (m: string) => slots.some((x) => same(x, m));
  return has("Breakfast") ? "morning" : has("Lunch") ? "midday" : has("Dinner") ? "evening" : null;
};

/** One rule in words, without its person: built from its typed targets when it has them (§6.4: "no egg, no salad", "Pancakes
 *  when it's upma"), else from its words. */
export function ruleSaid(r: Pick<Rule, "what" | "items" | "to" | "slots" | "days" | "frequency" | "per_meal" | "fasting_food" | "quote"> & Partial<Pick<Rule, "targets" | "gives" | "when_present" | "fast">>): string {
  const said = ruleSaidAlways(r);
  return r.when_present?.length ? `${said} while ${andWords(r.when_present)} ${r.when_present.length > 1 ? "are" : "is"} here` : said;
}

function ruleSaidAlways(r: Parameters<typeof ruleSaid>[0]): string {
  const targets = r.targets?.length ? r.targets : null;
  const said = (t: NonNullable<Rule["targets"]>[number]) => targetText(t).toLowerCase();
  const items = targets ? andWords(targets.map(said)) : andWords((r.items ?? []).map(tagWords));
  const at = `${r.slots?.length ? ` at ${andWords(r.slots.map(mealWord))}` : ""}${daysPart(r.days)}`;
  const often = r.frequency ? `, ${frequencyText(r.frequency)}` : "";
  switch (r.what) {
    case "veg": return `vegetarian${at}`;
    case "egg": return `eggs but no meat${at}`;
    case "no_eggs": return `no eggs${at}`;
    case "avoid": return targets ? `${targets.map((t) => `no ${said(t)}`).join(", ")}${at}` : `no ${items}${at}`;
    case "only": return `only ${items}${at}`;
    case "swap": return r.gives && targets ? `${targetText(r.gives)} when it's ${targets.map(said).join(" or ")}${at}${often}` : `${r.to} in place of ${items}${at}${often}`;
    case "require": return `${items}${at}${often}`;
    case "fasting": return `fasts${daysPart(r.days)}${r.slots?.length ? ` at ${andWords(r.slots.map(mealWord))}` : ""}${r.fast === "total" ? " (nothing to eat)" : r.fasting_food?.length ? ` (${andWords(r.fasting_food)} allowed)` : ""}`;
    case "cap": {
      if (r.items?.length) return `${r.per_meal === 1 ? "one" : `at most ${r.per_meal}`} ${andWords(r.items.map(tagWords))}${at}`;
      const v = r.slots?.length ? visitLabel(r.slots) : null; return v ? `at most ${r.per_meal} dishes in the ${v} visit` : `at most ${r.per_meal} dishes a meal${at}`; }
    default: return `${r.quote}${often}`;
  }
}

export function cookLine(c: Pick<Cook, "name" | "days" | "visits" | "limits_words">): string {
  const visits = c.visits.map((v) => [v.meals?.length ? andWords(v.meals.map(mealWord)) : "", v.at ? `at ${clockText(v.at)}` : ""].filter(Boolean).join(" "));
  // Visits said by their meals alone are told apart by a comma: "breakfast and lunch, and dinner".
  const said = visits.length > 1 && c.visits.some((v) => !v.at) ? `${visits.slice(0, -1).join(", ")}, and ${visits[visits.length - 1]}` : andWords(visits);
  // A role is never a name (spec §6.3): a cook the family never named is "your cook".
  return `${c.name ?? "Your cook"} cooks ${daysSaid(c.days)}${visits.length ? `: ${said}` : ""}${c.limits_words ? ` (${c.limits_words})` : ""}.`;
}

/** The meal a slot is, as the catalog says meals: a main meal's own, an add-on its main meal's, a tiffin or box "tiffin", any
 *  other meal of the family's "snack". */
export function mealOf(s: Pick<Slot, "name" | "kind" | "addon_of" | "order">): string {
  if (s.kind === "main") return s.name.toLowerCase();
  if (s.kind === "addon") return (s.addon_of ?? "dinner").toLowerCase();
  // A person's own meal in place of a main meal sits just after it: that meal.
  const own = SLOTS.find((m) => s.order === SLOT_ORDER[m] + INSTEAD_STEP);
  return s.order === SLOT_ORDER.tiffin ? "tiffin" : own ? own.toLowerCase() : "snack";
}

/** A part in the family's words, for the read-back. */
const partWords = (p: TemplatePart): string => isKindPart(p) ? p.words ?? p.kind.toLowerCase() : "items" in p ? p.items.join(" or ").toLowerCase()
  : p.kind ? `the ${mealWord(p.from)} ${p.kind.toLowerCase()}` : `the ${mealWord(p.from)} as the family has it`;

/** How often a meal comes, in words, only as the family said it: a share of code's own (one day's meal: ONE_DAY_SHARE) is unsaid. */
const howOftenText = (t: MealTemplate): string => { const share = t.said ? t.share : null;
  return share && t.days ? ` (${keptOften(share, t.days)})` : share ? ` (${frequencyText(share)})` : t.days ? ` (${daysSaid(t.days)})` : ""; };

/** A meal's line in the family's words: "dosa or uttapam; or poha; or roti and sabji (most days)". */
export const mealLine = (templates: readonly MealTemplate[]): string => templates.map((t) => `${andWords(t.parts.map(partWords))}${howOftenText(t)}`).join("; or ");

const BROAD = ["south", "north", "west", "east", "central", "northeast"];

/** A narrow cuisine's broad region: a Tamil kitchen is a South Indian one too. */
const REGION_OF: Record<string, string> = { tamil: "south", kerala: "south", karnataka: "south", andhra: "south", maharashtra: "west", gujarat: "west",
  goa: "west", parsi: "west", sindhi: "west", rajasthan: "north", punjab: "north", kashmir: "north", bengal: "east", odisha: "east", assam: "northeast" };

/** A cuisine in words, for the read-back. */
export const CUISINE_NAMES: Record<string, string> = { tamil: "Tamil", kerala: "Kerala", karnataka: "Karnataka", andhra: "Andhra", maharashtra: "Maharashtrian",
  gujarat: "Gujarati", goa: "Goan", parsi: "Parsi", sindhi: "Sindhi", rajasthan: "Rajasthani", punjab: "Punjabi", kashmir: "Kashmiri", bengal: "Bengali",
  odisha: "Odia", assam: "Assamese", northeast: "North-East Indian", south: "South Indian", north: "North Indian", west: "West Indian", east: "East Indian",
  central: "Central Indian", continental: "Continental", indo_chinese: "Indo-Chinese" };

/** The cuisines a placed dish tells of: its item's (else its sub-kind's, else its kind's) narrow cuisines with their regions, or
 *  the one broad region a list names alone (sambar is South Indian). A list of several broad regions (dal, roti) tells nothing,
 *  nor a sub-kind's or kind's that mixes regions and states (a wide family of dishes). */
export function cuisinesOfPlace(p: Pick<Place, "kind" | "sub" | "item" | "own">): string[] {
  if (!p.kind || p.own) return [];
  const k = catalogKind(p.kind);
  if (!k) return [];
  const it = p.item ? k.items.find((i) => norm(i.name) === norm(p.item!)) : null;
  const sb = p.sub ? k.subs.find((s) => norm(s.name) === norm(p.sub!)) : null;
  const fromItem = !!it?.cuisines?.length;
  const list = fromItem ? it!.cuisines! : sb?.cuisines.length ? sb.cuisines : k.cuisines;
  const narrow = list.filter((c) => !BROAD.includes(c));
  if (!narrow.length) return list.length === 1 ? [...list] : [];
  if (narrow.length < list.length && !fromItem) return [];
  return uniq([...narrow, ...narrow.flatMap((c) => (REGION_OF[c] ? [REGION_OF[c]] : []))]);
}

/** The dishes that tell the family's kitchen: the family's own, at a meal more than one of them eats; never a row the planner
 *  added (a suggestion, a swap's item), nor one person's own meal ("oats" for one is no Continental kitchen). A catalog item
 *  tells its cuisine only when the family's own name names it, else the dish's sub-kind or kind does. */
export function kitchenDishes(db: Db): Pick<Place, "kind" | "sub" | "item" | "own">[] {
  const several = db.select().from(peopleTable).where(eq(peopleTable.active, 1)).all().length > 1;
  const ownMeals = new Set(listSlots(db).filter((s) => several && s.usual_people.length === 1).map((s) => norm(s.name)));
  const swapItems = new Set(listRules(db).flatMap((r) => (r.what === "swap" && r.gives?.type === "item" ? [norm(r.gives.item)] : [])));
  const named = (d: LibraryDish) => { const it = d.catalog_item && catalogItem(d.catalog_item)?.item;
    return !!it && [it.name, ...(it.aka ?? [])].some((w) => norm(w) === norm(d.name)); };
  return listLibrary(db).filter((d) => d.origin !== "planner_suggested" && !ownMeals.has(norm(d.slot)) && !swapItems.has(norm(d.name)))
    .map((d) => ({ kind: d.kind, sub: d.sub, item: named(d) ? d.catalog_item : null, own: false }));
}

/** A catalog item's contents laid on a dish's row: the catalog answers its tags (what it does not list, the item does not have),
 *  the rest stay as read. Null when the dish is no catalog item. */
export function catalogContents(d: Pick<LibraryDish, "contains" | "contains_read">, item: string | null): { contains: string[]; contains_read: string[] } | null {
  const t = item ? plannerTags(item) : null;
  if (!t) return null;
  return { contains: uniq([...d.contains.filter((x) => !t.read.includes(x)), ...t.contains]), contains_read: uniq([...d.contains_read, ...t.read]) };
}
// ── Flock's placeholders (spec 2026-11-29 B3): the words Flock sends for someone it knows with no name yet ──

/** The role a Flock placeholder stands for ("kid" is a child), or null when the word is none of Flock's own (a name, or a
 *  family's word: the read says who that is). Data only: Flock's own labels. */
const FLOCK_ROLES: Record<string, string> = { spouse: "spouse", partner: "spouse", kid: "child", kids: "child", child: "child", children: "child", parent: "parent",
  parents: "parent", sibling: "sibling", siblings: "sibling", friend: "friend", friends: "friend" };
export function roleOf(word: string | null | undefined): string | null {
  return FLOCK_ROLES[plainWords(word ?? "").replace(/^(?:my|our|the) /, "")] ?? null;
}
/** The one named person saved in a placeholder's place before: the one whose relationship is that placeholder's word. */
function namedOfRole(rows: { name: string; relationship: string | null; active: number | null }[], placeholder: string): string | null {
  const fit = rows.filter((x) => x.active !== 0 && !isPlaceholder(x) && !!x.relationship && same(x.relationship, placeholder));
  return fit.length === 1 ? fit[0].name : null;
}

/** Who a name the read wrote is, among the saved people: the same name or label; the Flock placeholder the read says it is
 *  (`household_person`: renamed into this name); a placeholder word itself is no one; a name the read placed (a relationship, a
 *  group, an age, a visit) is someone new; any other is asked about, never saved. Names only: no spelling or word is matched. */
export type Placed = { to: string; rename?: { from: string } } | { ask: string } | { new: true } | { none: true };
export function placePerson(db: Db, p: { name: string; household_person?: string | null; relationship?: string | null; group?: string | null; age?: number | null;
  label?: string | null; home?: string | null }): Placed {
  const name = p.name.trim();
  const rows = db.select().from(peopleTable).all().filter((x) => x.active !== 0);
  const exact = rows.find((x) => same(x.name, name) || (!!x.label && same(x.label, name)));
  if (exact) return { to: exact.name };
  const holder = p.household_person ? rows.find((x) => isPlaceholder(x) && same(x.name, p.household_person!)) : undefined;
  if (holder) return { to: name, rename: { from: holder.name } };
  if (isOnePersonLabel(name)) return { none: true };
  if (p.relationship || p.group || p.label || p.home === "visits" || typeof p.age === "number") return { new: true };
  return { ask: whoAsk(name) };
}

/** The placeholders saved before an unnamed one was known for what it is: one a named person was already saved in place of
 *  (their relationship is its word) is that person; any other sits at no meal until named. Silent (owner, 29 Nov: a cleanup
 *  tells the family nothing). The placeholders folded or set aside. */
export function foldPlaceholders(tx: Db, by: string, changes: Change[]): string[] {
  const rows = tx.select().from(peopleTable).all();
  const left = rows.filter((p) => p.active !== 0 && p.usually_home !== 0 && !p.label && isUnnamedPlaceholder(p.name));
  for (const p of left) {
    const to = namedOfRole(tx.select().from(peopleTable).all(), p.name);
    if (to && renamePlaceholder(tx, p.name, to, by, changes)) continue;
    tx.update(peopleTable).set({ usually_home: 0, updated_at: new Date().toISOString(), updated_by: by }).where(eq(peopleTable.id, p.id)).run();
    changes.push(["people", p.id, "update", by]);
  }
  return left.map((p) => p.name);
}

/** A dish's place in the catalog, as the cuisines read it. */
export type Place = { kind: string | null; sub: string | null; item: string | null; own: boolean };
/** The family's cuisine profile: what their dishes tell, and the kitchens the read heard them name (`said`). Narrow ones first. */
export function cuisinesOf(places: Pick<Place, "kind" | "sub" | "item" | "own">[], said: readonly string[] = []): string[] {
  const out = new Set(places.flatMap(cuisinesOfPlace));
  for (const c of said) if (c in CUISINE_NAMES) { out.add(c); if (REGION_OF[c]) out.add(REGION_OF[c]); }
  const order = Object.keys(CUISINE_NAMES);
  return [...out].sort((a, b) => (BROAD.includes(a) ? 1 : 0) - (BROAD.includes(b) ? 1 : 0) || order.indexOf(a) - order.indexOf(b));
}
