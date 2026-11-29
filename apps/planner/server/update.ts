// The Butler's one write path for what the family says about food (design 03 "Proposed flow", "After setup"): update, and the
// setup's plan and feedback around it. The Butler talks and passes the family's words on; the Meal Planner alone structures,
// stores, checks and plans.
//
//   update { updates?: [{ topic?, who?, words, source?: chat | memory | household }], chat?: [{ id, who, text }], butler? }
//     1. Chat ids already read are skipped (idempotent); lines from a read that failed are kept and read again first.
//     2. After setup (a plan exists), each new line is sorted first: one that touches a must, or is unclear whether it is for a
//        while or for good, is held and answered with one question (never saved silently, never guessed); the family's answer
//        releases it.
//     3. The released lines are read: Shiva's setup reader on the setup chat (meals, plates, dishes, rules; it reads only what is
//        new and never deletes what it did not re-read) and the profile read (people, diet profiles, stays, cooks, dated rules)
//        at once. Code checks every closed value; the rules a profile means are derived by code (profiles.ts).
//     4. Answers { saved, gaps (at most 3, ranked, the status's), confirm, changed } and, after setup, the affected meals only
//        planned again ({ meals, message }). A read that fails or runs out of time answers { not_read_yet: true } and the last
//        good gaps; nothing is lost.
//   plan { from?, days? }: the first plan, 3 days from tomorrow (make_plan from a date).
//   feedback { words, who?, chat? }: plan feedback, ratings, swaps and "we didn't make this", through the same path; a small one
//     changes one meal.
import type { Context, Hono } from "hono";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { house as house_t, library as library_t, people as people_t, rules as rules_t, slot_days } from "./db/schema";
import { addDays, mondayOf, todayStr, weekdayLong, weekdayOf } from "./dates";
import { getHouse, isObject, list, refuse, writeRoutes, type Db, type Emit } from "./family";
import { READ_MAX_TOKENS, type ModelCall, type ModelRequest, type ModelResult, type ModelTask } from "./model";
import { namedIn, placePerson, plainWords, renamePlaceholder, ruleSaid, sameNameSpelt, WHO_ASK, whoAsked, withNamed } from "./setup";
import { done, firstPlanFrom, readSnapshot, setupStatus, FIRST_PLAN_DAYS, type Missing } from "./setupStatus";
import { addRule, commit, getSlot, removeRule, removeSlot, renameSlot, updateRule, listLibrary, listRules, listSlotDays, listSlots, upsertLibrary, upsertSlot, type Change, type LibraryDish, type Rule, type Slot, type SlotDay } from "./slotStore";
import { catalogKind, isItemsPart, isKindPart, matchDish, norm, suggestable, type MealTemplate, type TemplatePart } from "./kinds";
import { dishKey } from "./dishText";
import { houseCuisines } from "./makePlan";
import { says } from "./score/factors";
import { PORTION_WORDS, syncAges, changedFields, checkProfile, getProfile, HOUSE, isHouseWord, listCooks, listProfiles, listStays, MUST_FIELDS, rederive, saveCook, savePerson, saveProfile, saveStay, setNever,
  stayDates, visitsIn, type DietProfile, type Said } from "./profiles";
import { resolveTargets, type RuleTarget } from "./targets";
import { meaningOf, saysNoFood, visitOf } from "./ruleScope";
import { ruleImpact } from "./ruleImpact";
import { MEAL_WAY } from "./mealRead";
import { replan, staleSlotDays, type ChangeDeps, type Replanned } from "./changes";
import { applyMealChanges, isMealChange, recordFeedback, replanDays, swappedPlate } from "./feedback";
import { noteFoods, noteNeeds, noteText } from "./notes";
import { changeMessage, joinChanges, weekLink, type ChangeText } from "./messages";
import { getRoles, rolesOfRead, rolesSaidIn, rolesSaid, saveRoles } from "./roles";
import { askKey, closeAsked, closeAsks, markAsked, openAsks, patchUpdateState, recordAsks, updateState, type ChatLine, type Gap, type Held, type NewAsk, type UpdateState } from "./updateState";
import { PLATE_HINTS, type SaidSource } from "./db/constants";
import { STYLE_PROPS, STYLE_READ, styleChange, styleSaid } from "./score/feedback";
import { applyProfileChanges } from "./score/profileStore";
import type { ProfileChange } from "./score/profile";
import { PLAN_STYLE_READ, PLAN_STYLE_SCHEMA, readPlanStyle } from "./score/setupStyle";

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

const PROFILE_SCHEMA = {
  type: "object", required: ["people", "profiles", "stays", "cooks", "plates", "dated"], properties: {
    people: { type: "array", items: { type: "object", required: ["name", "quote"], properties: { name: { type: "string" }, label: { type: "string" }, household_person: { type: "string" }, was: { type: "string" },
      home: { type: "string", enum: ["usually", "visits"] }, relationship: { type: "string" }, group: { type: "string", enum: ["child", "adult", "elder"] }, age: { type: "number" }, quote: { type: "string" } } } },
    profiles: { type: "array", items: { type: "object", required: ["who", "quote"], properties: { who: { type: "string" },
      diet: { type: "string", enum: ["veg", "veg_egg", "non_veg", "jain", "satvik", "vegan"] }, may: { type: "array", items: { type: "string" } },
      never: { type: "array", items: { type: "string" } },
      allergies: { type: "array", items: { type: "object", required: ["tag", "severity"], properties: { tag: { type: "string" }, severity: { type: "string", enum: ["severe", "mild"] } } } },
      health: { type: "array", items: { type: "string" } }, goals: { type: "array", items: { type: "string" } }, spice: { type: "string", enum: ["mild", "medium", "hot"] },
      likes: { type: "array", items: { type: "string" } }, dislikes: { type: "array", items: { type: "string" } }, separate_plate: { type: "boolean" },
      portion_form: { type: "string", enum: ["puree", "mashed", "soft", "cut_small"] }, words: { type: "string" }, quote: { type: "string" } } } },
    stays: { type: "array", items: { type: "object", required: ["who", "quote"], properties: { who: { type: "array", items: { type: "string" } }, from: { type: "string" },
      to: { type: "string" }, meals: { type: "array", items: { type: "string" } }, quote: { type: "string" } } } },
    cooks: { type: "array", items: { type: "object", required: ["quote"], properties: { name: { type: "string" }, visits: { type: "array", items: { type: "object", properties: {
      days: { type: "array", items: { type: "string", enum: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] } }, at: { type: "string" }, meals: { type: "array", items: { type: "string" } } } } },
      makes: { type: "array", items: { type: "string" } }, words: { type: "string" }, quote: { type: "string" } } } },
    plates: { type: "array", items: { type: "object", required: ["meal", "quote"], properties: { meal: { type: "string" }, add: { type: "array", items: { type: "string" } },
      remove: { type: "array", items: { type: "string" } }, quote: { type: "string" } } } },
    dated: { type: "array", items: { type: "object", required: ["avoid", "quote"], properties: { who: { type: "string" }, avoid: { type: "array", items: { type: "string" } },
      from: { type: "string" }, to: { type: "string" }, occasion: { type: "string" }, quote: { type: "string" } } } },
    answered: { type: "array", items: { type: "object", required: ["id", "quote"], properties: { id: { type: "string" }, quote: { type: "string" } } } },
    roles: { type: "object", properties: { decides: { type: "array", items: { type: "string" } }, shops: { type: "array", items: { type: "string" } }, quote: { type: "string" } } },
    plan_style: PLAN_STYLE_SCHEMA,
  },
};
export const PROFILE_SYSTEM = `You read the new lines of an Indian family's chat with their meal planner and write down, as JSON, only what these lines say about:
- people: who eats at home (home "usually") or visits (home "visits"), with their age in years when said (a baby of 9 months: 0.75); a group named before their names ("Parents", "my in-laws") is one person with that label as name and label. household_people may hold a role in place of a name ("spouse", "kid", "parents"): a name said for that person ("my wife Kavu", the one child named, "my dad" for "parents") gives household_person, the role's entry as listed. A name in a garbled or unclear line, said of no one (a voice note's stray word), is no person: leave it out. was: a name the family corrects ("Tara is her name, not Tera"): the person once, by the right name, with was the wrong one, never a second person.
- profiles: the household's own (who "house") and each person's differences: diet (veg: no meat, fish or eggs; veg_egg: eats eggs, no meat or fish; non_veg; jain; satvik; vegan), may (what a person eats despite the diet, like "egg"), never (foods never on their plate at any meal; the house's: never cooked; a food kept off one meal only, like a nut-free school tiffin, is no never), allergies (each a food with severity severe or mild), health (diabetic, lactose_free, gluten_free, low_salt, low_oil, renal, high_bp, pregnant, breastfeeding), goals (high_protein, low_carb, high_calorie, weight_loss...), spice, likes, dislikes, separate_plate (always cooked for apart), portion_form (puree, mashed, soft, cut_small, for a baby or an elder), words (what fits nothing else).
- stays: visitors at home from a date to a date (YYYY-MM-DD), and the meals, if said.
- cooks: each one who cooks (a name only when said), their visits (days, time HH:MM, meals) and the dishes they make.
- plates: only a clear change to what every usual plate of a meal has ("add dal to every dinner", "no rice at lunch any more"): the meal, the parts to add, the parts to remove, in their words. Something more they eat at a meal ("we also have X", "sometimes Y") is no plate change: another reader adds it as a meal of its own.
- dated: food kept off the plate only on some dates or an occasion ("no meat in Navratri", "no sweets in Lent"): who, avoid (the foods), from and to when said, the occasion's name.
- roles: who decides the meals (decides) and who orders or buys the groceries (shops), each a list of names (the speaker by their own name), only when these lines say it; a role you write replaces the saved one.
${PLAN_STYLE_READ}
- answered: each open question given (open, by id) that these lines answer, with the family's words that answer it, also when the answer has nothing else to write down ("the cook handles everything, maybe we order in on a weekend"; "don't sign in to any shop now, I'll do it later" answers a question about their grocery apps).
Rules: a person's exception is theirs only ("we're veg, eggs okay for our son": house diet veg, the son may egg). Write a field only when these lines say it; a list you write replaces the saved one, so write it whole. quote: the family's own words for each item, copied exactly. Never guess a value: what does not fit goes in words. Today's date is given; write dates from it. The saved state is given so you only write what changes.`;

const SORT_SCHEMA = {
  type: "object", required: ["lines", "answers"], properties: {
    lines: { type: "array", items: { type: "object", required: ["n", "kind"], properties: { n: { type: "number" },
      kind: { type: "string", enum: ["new", "change", "unclear", "must", "visit", "feedback", "none"] }, ask: { type: "string" },
      stay: { type: "object", required: ["who", "quote"], properties: { who: { type: "array", items: { type: "string" } }, from: { type: "string" }, to: { type: "string" },
        meals: { type: "array", items: { type: "string" } }, quote: { type: "string" } } } } } },
    answers: { type: "array", items: { type: "object", required: ["id", "answer", "n", "quote"], properties: { id: { type: "string" },
      answer: { type: "string", enum: ["yes", "no", "temporary", "permanent"] }, from: { type: "string" }, to: { type: "string" }, n: { type: "number" },
      quote: { type: "string" } } } },
  },
};
export const SORT_SYSTEM = `Sort each new line an Indian family sent their meal planner about food, by its number n: new (something new about food), change (it changes something already saved), unclear (it is not clear whether it is for a while or for good: write one short question in ask), must (it adds or changes an allergy, a strict diet or a health need: write one short question in ask that repeats it plainly to confirm), visit (someone comes to stay), feedback (about a plan or a dish), none (nothing about food). A line that says someone comes to stay on some days, whatever its kind (a visit that also keeps a food off the table is must), also gets stay: who (as people names them, else the family's own words), from and to (YYYY-MM-DD from today's date: "next friday for like 10 days" is that Friday and the nine days after it), the meals when said, and quote (their words for the visit). Questions waiting for an answer are given with their ids: only for one a new line answers, write its answer: yes, no, temporary (with from and to as YYYY-MM-DD when said) or permanent, with n, the line that answers it, and quote, its words that do; a question no line answers is left out. A line that only answers a waiting question is none. Questions: short, plain, friendly, no app words.`;

async function withDeadline(p: Promise<ModelResult>, ms: number): Promise<ModelResult> {
  if (ms <= 0) return { ok: false, code: "timeout", message: "the read took too long" };
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ModelResult>((r) => { t = setTimeout(() => r({ ok: false, code: "timeout", message: "the read took too long" }), ms); });
  try { return await Promise.race([p.catch((e) => ({ ok: false as const, code: "unavailable" as const, message: String(e) })), late]); } finally { clearTimeout(t); }
}
/** A second try starts only with this much of the read's time left. */
const RETRY_FLOOR_MS = 30_000;
/** The setup reader is read again for people just saved only with this much of the read's time left. */
const REREAD_FLOOR_MS = 45_000;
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
const asTranscript = (ls: { q: boolean; who: string | null; text: string }[]) => ls.map((l) => (l.q ? `Q: ${l.text}` : `A: ${l.text}`));

function linesOf(b: Record<string, unknown>): Line[] {
  const butler = str(b.butler).toLowerCase();
  const chat = b.chat === undefined ? [] : Array.isArray(b.chat) ? b.chat : refuse("chat must be a list of { id, who, text }: the setup chat's lines with their message ids");
  const updates = b.updates === undefined ? [] : Array.isArray(b.updates) ? b.updates : refuse("updates must be a list of { topic?, who?, words, source? }");
  const out: Line[] = [];
  for (const [i, c] of chat.entries()) {
    if (!isObject(c) || !str(c.id) || !str(c.text)) refuse(`chat[${i}] must be { id, who, text }`);
    const who = str(c.who) || null;
    const q = !!who && (BUTLERS.includes(who.toLowerCase()) || (!!butler && who.toLowerCase() === butler));
    out.push({ key: str(c.id), q, who: q ? null : who, text: str(c.text), source: "chat", confirmed: true });
  }
  for (const [i, u] of updates.entries()) {
    if (!isObject(u) || !str(u.words)) refuse(`updates[${i}] must be { topic?, who?, words, source? }: words is what the family said, in their words`);
    const source = u.source === undefined ? "chat" : (["chat", "memory", "household"] as unknown[]).includes(u.source) ? u.source as SaidSource
      : refuse(`updates[${i}].source must be chat, memory or household`);
    const who = str(u.who) || null;
    // Facts the Butler knew from elsewhere are kept unconfirmed until the family says them (design 03 "Making failure unlikely").
    // The text is the family's words alone: the Butler's topic and who are no words of theirs to read or quote back.
    out.push({ key: updKey(who, str(u.words)), q: false, who, text: str(u.words), source, confirmed: source === "chat" });
  }
  return out;
}

// ── Saving the profile read ──

type Saving = { saved: string[]; confirm: string[]; held: Held[]; mustsOpen: string[]; changed: string[]; renamed?: string[] };
/** The line an item's quote is from (else the first family line). */
const lineFor = (lines: Line[], quote: string): Line | undefined => {
  const q = plainWords(quote);
  return lines.find((l) => !l.q && q && plainWords(l.text).includes(q)) ?? lines.find((l) => !l.q);
};
const saidFor = (lines: Line[], quote: string): Said => {
  const line = lineFor(lines, quote);
  return { quote: quote || line?.text || "", said_by: line?.source === "chat" ? line.who : null, said_at: new Date().toISOString(),
    source: line?.source ?? "chat", confirmed: line?.confirmed ?? false };
};
const DIET_TEXT: Record<string, string> = { veg: "vegetarian", veg_egg: "vegetarian with eggs", non_veg: "eats meat and fish", jain: "Jain", satvik: "satvik", vegan: "vegan" };
/** A profile's fields in plain words, for the read-back. */
export function profileLine(p: DietProfile): string {
  const who = same(p.who, HOUSE) ? "At home" : p.who;
  const parts = [p.diet ? DIET_TEXT[p.diet] : "", p.may?.length ? `may have ${p.may.join(", ")}` : "", p.never?.length ? `never ${p.never.join(", ")}` : "",
    ...(p.allergies ?? []).map((a) => `${a.severity === "mild" ? "mild " : ""}allergy to ${a.tag.replace(/_/g, " ")}`), ...(p.health ?? []).map((h) => h.replace(/_/g, " ")),
    ...(p.goals ?? []).map((g) => g.replace(/_/g, " ")), p.spice ? `${p.spice} spice` : "", p.likes?.length ? `likes ${p.likes.join(", ")}` : "",
    p.dislikes?.length ? `doesn't like ${p.dislikes.join(", ")}` : "", p.separate_plate ? "cooked for separately" : "", p.portion_form ? PORTION_WORDS[p.portion_form] : ""].filter(Boolean);
  return parts.length ? `${who}: ${parts.join(", ")}` : "";
}
const dateText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Write what the profile read found. After setup a change to a must that the family has not confirmed is held with one question. */
function saveRead(tx: Db, json: unknown, lines: Line[], o: { after: boolean; by: string; changes: Change[]; today: string; chat?: string[] }): Saving {
  const out: Saving = { saved: [], confirm: [], held: [], mustsOpen: [], changed: [] };
  const j = isObject(json) ? json : {};
  const items = (k: string) => (Array.isArray(j[k]) ? (j[k] as unknown[]).filter(isObject) : []);
  // Each name a read writes, placed among the saved people (spec 2026-11-29 B3): a waitlist placeholder takes the name said
  // for it ("spouse" is Ankita), another spelling is the same person, and a name nothing places is asked about, never saved.
  const chat = [...(o.chat ?? []), ...lines.filter((l) => !l.q).map((l) => l.text)];
  const placed = (name: string, info: Record<string, unknown> = {}): { name: string; isNew: boolean } | null => {
    if (isHouseWord(name)) return { name, isNew: false };
    const r = placePerson(tx, { name, household_person: str(info.household_person) || null, relationship: str(info.relationship) || null, group: str(info.group) || null,
      age: typeof info.age === "number" ? info.age : null, label: str(info.label) || null, home: str(info.home) || null }, chat);
    if ("ask" in r) { out.confirm.push(r.ask); return null; }
    if ("none" in r) return null;
    if ("rename" in r && r.rename) { renamePlaceholder(tx, r.rename.from, r.to, o.by, o.changes); out.renamed = [...(out.renamed ?? []), r.to]; }
    return "new" in r ? { name, isNew: true } : { name: r.to, isNew: false };
  };
  for (const p of items("people")) {
    const name0 = str(p.name);
    if (!name0) continue;
    // A name corrected is the one person renamed everywhere, never a second person (owner, 29 Nov: "Evaani is her name, not Ivani").
    if (str(p.was) && renamePlaceholder(tx, str(p.was), name0, o.by, o.changes)) (o.after ? out.changed : out.saved).push(`${str(p.was)} is ${name0}`);
    const at = placed(name0, p);
    if (!at) continue;
    const name = at.name;
    savePerson(tx, { name, label: str(p.label) || null, ...(typeof p.age === "number" ? { age: p.age } : {}), ...(p.home === "usually" || p.home === "visits" ? { home: p.home } : {}),
      ...(str(p.relationship) ? { relationship: str(p.relationship) } : {}), ...(str(p.group) ? { group: str(p.group) } : {}), said: saidFor(lines, str(p.quote)) }, o.by, o.changes);
  }
  for (const p of items("profiles")) {
    const c = checkProfile(p);
    if (!same(c.profile.who, HOUSE)) { const at = placed(c.profile.who); if (!at) continue; c.profile.who = at.name; }
    const said = saidFor(lines, str(p.quote));
    for (const m of c.musts) { out.mustsOpen.push(`${c.profile.who}: ${m}`); out.confirm.push(`${same(c.profile.who, HOUSE) ? "At home" : c.profile.who}, ${m}: which foods does that keep off the plate?`); }
    if (!same(c.profile.who, HOUSE)) savePerson(tx, { name: c.profile.who }, o.by, o.changes);
    const had = getProfile(tx, c.profile.who);
    // A must already saved is never changed silently after setup (design 03): held, with one question, until the family
    // confirms it. A new one is saved and said in `changed` (the sort holds a new allergy or diet with its own question).
    const had0 = (f: string) => { const v = (had as any)?.[f]; return Array.isArray(v) ? v.length > 0 : v != null; };
    const musts = changedFields(had, c.profile).filter((f) => (MUST_FIELDS as readonly string[]).includes(f) && had0(f));
    if (o.after && musts.length && !lineFor(lines, str(p.quote))?.answered) {
      const held: DietProfile = { who: c.profile.who };
      for (const f of musts) { (held as any)[f] = (c.profile as any)[f]; delete (c.profile as any)[f]; }
      const ask = `Just to check: ${profileLine(held).replace(/^At home: /, "everyone at home: ") || "that change"}, from now on?`;
      out.held.push({ id: `h${Date.now().toString(36)}${out.held.length}`, lines: [said.quote], ask, why: "must", source: said.source });
    }
    const left = changedFields(had, c.profile);
    if (!left.length && !c.words.length) continue;
    const saved = saveProfile(tx, { ...c.profile, said }, o.by, o.changes);
    const line = profileLine(saved);
    if (line) (o.after ? out.changed : out.saved).push(line);
  }
  saveStays(tx, items("stays"), lines, out, o);
  for (const c of items("cooks")) {
    const cook = saveCook(tx, { name: str(c.name) || null, visits: visitsIn(c.visits), makes: strs(c.makes), words: str(c.words) || null, said: saidFor(lines, str(c.quote)) }, o.by, o.changes);
    const when = cook.visits.map((v) => [v.meals.join(" and ").toLowerCase(), v.at ?? ""].filter(Boolean).join(" at ")).filter(Boolean).join("; ");
    (o.after ? out.changed : out.saved).push(`${cook.name ?? "The cook"}${when ? `: ${when}` : ""}`);
  }
  for (const x of items("plates")) {
    const slot = getSlot(tx, str(x.meal));
    if (!slot) { out.confirm.push(`Which meal is that for: ${listSlots(tx).map((s) => s.name.toLowerCase()).join(", ")}?`); continue; }
    const line = editPlate(tx, slot, strs(x.add), strs(x.remove), o.by, o.changes);
    if (!line) continue;
    (o.after ? out.changed : out.saved).push(line);
  }
  for (const d of items("dated")) {
    const avoid = strs(d.avoid), occasion = str(d.occasion) || null, from = DATE.test(str(d.from)) ? str(d.from) : null, to = DATE.test(str(d.to)) ? str(d.to) : from;
    if (!avoid.length) continue;
    const at = str(d.who) ? placed(str(d.who)) : null;
    if (str(d.who) && !at) continue;
    const who = (at && savePerson(tx, { name: at.name }, o.by, o.changes)) || null;
    const targets: RuleTarget[] = uniq(avoid.flatMap(resolveTargets).map((t) => JSON.stringify(t))).map((t) => JSON.parse(t));
    const present = presentFor(tx, occasion, from, to);
    if (present.length) {
      // A visit's rule ("no egg dishes when my parents are here"): held while they are here, once, whatever dates it names.
      if (heldWhilePresent(listRules(tx), who, present, targets)) continue;
      addRule(tx, { hard: true, strength: "must", what: "avoid", who, items: avoid, targets, slots: null, days: null, when_present: present,
        quote: str(d.quote) || `no ${avoid.join(", ")}`, said: saidFor(lines, str(d.quote)) } as any, o.by, o.changes);
      (o.after ? out.changed : out.saved).push(`${who ?? "Everyone"}: no ${avoid.join(", ")} while ${present.join(" and ")} ${present.length > 1 ? "are" : "is"} here`);
      continue;
    }
    addRule(tx, { hard: true, strength: "must", what: "avoid", who, items: avoid, targets,
      slots: null, days: null, from_date: from, to_date: to, occasion, quote: str(d.quote) || `no ${avoid.join(", ")}`, said: saidFor(lines, str(d.quote)) } as any, o.by, o.changes);
    if (occasion && !from) out.confirm.push(`When is ${occasion} this time? I'll plan for it on those dates.`);
    (o.after ? out.changed : out.saved).push(`${who ?? "Everyone"}: no ${avoid.join(", ")}${occasion ? ` in ${occasion}` : ""}${from ? ` from ${dateText(from)}${to && to !== from ? ` to ${dateText(to)}` : ""}` : ""}`);
  }
  return out;
}

/** A read's visits with their dates as stays (who comes, from, to, the meals): the visitors are named as the family's saved
 *  people are ("my parents" is Parents), so a visit is one person or group, counted at the table on those days. One without
 *  dates is asked. */
function saveStays(tx: Db, stays: Record<string, unknown>[], lines: Line[], out: Pick<Saving, "saved" | "confirm" | "changed">, o: { after: boolean; by: string; changes: Change[] }): void {
  for (const s of stays) {
    const who = uniq(strs(s.who).filter((w) => !isHouseWord(w)).map((w) => savedName(tx, w))), from = str(s.from), to = str(s.to) || str(s.from);
    if (!who.length) continue;
    if (!DATE.test(from) || !DATE.test(to) || to < from) { out.confirm.push(`When ${who.length > 1 || /s$/.test(who[0]) ? "are" : "is"} ${who.join(" and ")} coming, and until when?`); continue; }
    saveStay(tx, { who, from, to, meals: strs(s.meals).length ? strs(s.meals) : null, said: saidFor(lines, str(s.quote)) }, o.by, o.changes);
    (o.after ? out.changed : out.saved).push(`${who.join(" and ")} at home ${dateText(from)}${to !== from ? ` to ${dateText(to)}` : ""}`);
  }
}
/** A person as saved, by their name or label, also inside the family's words ("my parents" is Parents); else the words. */
function savedName(tx: Db, words: string): string {
  const w = plainWords(words);
  return listPeopleBrief(tx).find((p) => [p.name, p.label].some((n) => !!n && (same(n, words) || namedIn(n, [w]))))?.name ?? words.trim();
}

/** The people a dated read's occasion is the visit of ("when my parents visit"): the saved people it names (by name or label)
 *  or the people a saved rule already waits for, when it has no dates or its dates are a stay of theirs. None for a date or
 *  festival of its own ("Navratri", or other dates). */
export function presentFor(tx: Db, occasion: string | null, from: string | null, to: string | null): string[] {
  if (!occasion) return [];
  const words = [plainWords(occasion)];
  const saved = listPeopleBrief(tx).filter((p) => [p.name, p.label].some((n) => !!n && namedIn(n, words))).map((p) => p.name);
  const waited = listRules(tx).flatMap((r) => r.when_present ?? []).filter((n) => namedIn(n, words));
  const people = [...saved, ...waited].filter((n, i, all) => all.findIndex((x) => same(x, n)) === i);
  const theirStay = listStays(tx).some((s) => s.from === from && s.to === to && people.every((n) => s.who.some((w) => same(w, n))));
  return people.length && (!from || theirStay) ? people : [];
}

/** Is a food already kept off while these people are here: a rule for the same person (or the house) that waits for them and
 *  blocks every one of these targets. */
const heldWhilePresent = (rules: Rule[], who: string | null, present: string[], targets: RuleTarget[]): boolean =>
  rules.some((r) => r.what === "avoid" && same(r.who ?? HOUSE, who ?? HOUSE) && present.every((n) => (r.when_present ?? []).some((w) => same(w, n)))
    && targets.every((t) => targetKeys(r).includes(JSON.stringify(t))));

/** One meal's usual plate changed in place (design W9: a small plate fix, no full re-read): each part added to every one of its
 *  templates that lacks it (a catalog kind, sub-kind or dish by its exact words; else the family's own dish), each part named
 *  removed. A part that is a meal of its own there already (the setup read just added "we also have X" as X's meal: design 06)
 *  is no part of the other plates. Its line in plain words; null when nothing changed or the plate would not be one the plan can fill. */
function editPlate(tx: Db, slot: Slot, add: string[], remove: string[], by: string, changes: Change[]): string | null {
  const partOf = (w: string): TemplatePart => {
    const m = matchDish(w);
    return m ? { kind: m.kind, ...(m.by !== "kind" && m.sub ? { sub: m.sub } : {}), ...(m.by === "item" && m.item ? { dish: m.item } : {}), words: w }
      : { items: [w.charAt(0).toUpperCase() + w.slice(1)] };
  };
  const names = (p: TemplatePart): string[] => (isItemsPart(p) ? p.items : isKindPart(p) ? [p.kind, p.sub, p.dish, p.words].filter((x): x is string => !!x) : []);
  const hits = (p: TemplatePart, w: string) => { const m = matchDish(w); return names(p).some((n) => norm(n) === norm(w)) || (!!m && isKindPart(p) && norm(p.kind) === norm(m.kind) && (!m.sub || norm(p.sub ?? "") === norm(m.sub))); };
  const before = JSON.stringify(slot.templates ?? []);
  const ownMeal = (w: string) => (slot.templates ?? []).some((t) => t.parts.length === 1 && hits(t.parts[0], w));
  add = add.filter((w) => !ownMeal(w));
  let templates: MealTemplate[] = (slot.templates?.length ? slot.templates : [{ parts: [] }]).map((t) => ({ ...t, parts: t.parts.filter((p) => !remove.some((w) => hits(p, w))) }));
  for (const w of add) templates = templates.map((t) => (t.parts.some((p) => hits(p, w)) ? t : { ...t, parts: [...t.parts, partOf(w)] }));
  templates = templates.filter((t) => t.parts.length);
  if (JSON.stringify(templates) === before) return null;
  try {
    for (const w of add) { const p = partOf(w); if (isItemsPart(p)) upsertLibrary(tx, { name: p.items[0], slot: slot.name, origin: "family_added" }, by, changes); }
    upsertSlot(tx, { name: slot.name, templates }, by, changes);
  } catch { return null; }
  return `${slot.name}: ${[add.length ? `now with ${add.join(" and ")}` : "", remove.length ? `no ${remove.join(" or ")}` : ""].filter(Boolean).join(", ")}`;
}

/** A rule that holds every time: no meal, day, date, occasion or person it waits for. */
const always = (r: Rule) => !r.slots?.length && !r.days?.length && !r.from_date && !r.to_date && !r.occasion && !r.when_present?.length;
const targetKeys = (r: Rule) => (r.targets ?? []).map((t) => JSON.stringify(t));
/** The words of a note, less the name it starts with ("Yogesh: low oil" is "low oil"). */
const noteWords = (r: Rule) => plainWords(r.who && r.quote.toLowerCase().startsWith(`${r.who.toLowerCase()}:`) ? r.quote.slice(r.who.length + 1) : r.quote);

/** The reader rows a profile already says (one fact, one home): an avoid that holds every time whose foods a profile's rule for
 *  the same person keeps off already ("No mushrooms" beside the house's never mushrooms), a note whose words are all in that
 *  person's profile note ("low oil" beside "Yogesh: less oil, ..."), a note that only says a need their profile holds, naming
 *  no food ("needs more calories" beside their high calorie; "extra protein like paneer on the side" names one and stays), a
 *  note with no words, and a person's avoid with nothing to avoid. */
export function coveredReaderRows(rules: Rule[], profiles: DietProfile[]): Rule[] {
  const derived = rules.filter((r) => r.source);
  const sameWho = (a: string | null, b: string | null) => same(a ?? HOUSE, b ?? HOUSE);
  const said = (who: string | null) => {
    const p = profiles.find((x) => sameWho(x.who, who));
    const own = (xs?: string[]) => (xs ?? []).flatMap((x) => [x.replace(/_/g, " "), PLATE_HINTS[x]?.hint ?? "", PLATE_HINTS[x]?.noDairy ?? ""]);
    return [...own(p?.health), ...own(p?.goals), p?.spice ? `${p.spice} spice` : "", ...derived.filter((r) => r.what === "note" && sameWho(r.who, who)).flatMap((r) => noteWords(r).split(/\s*,\s*/))]
      .map(plainWords).filter(Boolean);
  };
  // A note of a need the person's profile holds ("less spicy" beside their mild spice), and of no food, is the profile's.
  const needsSaid = (r: Rule) => {
    const p = profiles.find((x) => sameWho(x.who, r.who));
    const held = [p?.spice ? "spice" : "", ...(p?.health ?? []), ...(p?.goals ?? [])];
    return noteNeeds(r.quote).some((n) => held.includes(n)) && !noteFoods(r.quote).length;
  };
  return rules.filter((r) => {
    if (r.source) return false;
    if (r.what === "avoid" && r.who && !r.items?.length && !r.targets?.length) return true;
    if (r.what === "avoid" && always(r) && targetKeys(r).length)
      return derived.some((d) => d.what === "avoid" && always(d) && sameWho(d.who, r.who) && targetKeys(r).every((k) => targetKeys(d).includes(k)));
    if (r.what === "note" && !r.hard) return !noteText(noteWords(r)) || said(r.who).includes(noteWords(r)) || needsSaid(r);
    return false;
  });
}

/** The foods a profile's never holds only because the family said them of one meal ("the school is nut-free" is the tiffin's,
 *  never Agastya's at every meal): a reader avoid kept to meals that person eats, of that food, said in the profile's own words,
 *  with the food named nowhere else in them. */
export function mealOnlyNevers(rules: Rule[], profiles: DietProfile[], slots: Slot[]): { who: string; item: string }[] {
  const eats = (slot: string, who: string) => slots.some((s) => same(s.name, slot) && s.usual_people.some((p) => same(p, who)));
  const quotes = (p: DietProfile) => [p.said?.quote ?? "", ...(p.said?.history ?? []).map((h) => h.quote)].map(plainWords).filter(Boolean);
  const named = (item: string, text: string) => [item, item.replace(/s$/, "")].some((w) => namedIn(w, [text]));
  const sameFood = (r: Rule, item: string) => (r.items ?? []).some((i) => same(i, item))
    || resolveTargets(item).some((t) => targetKeys(r).includes(JSON.stringify(t)));
  return profiles.flatMap((p) => (p.never ?? []).filter((item) => rules.some((r) => {
    if (r.source || r.what !== "avoid" || !r.slots?.length || !sameFood(r, item)) return false;
    if (!(r.who ? same(r.who, p.who) : r.slots.every((s) => eats(s, p.who)))) return false;
    const q = plainWords(r.quote);
    return !!q && quotes(p).some((t) => t.includes(q)) && !quotes(p).some((t) => named(item, t.split(q).join(" ")));
  })).map((item) => ({ who: p.who, item })));
}

/** Words that say a name was no one ("there is no Ekam", "that was a typo"). */
const NO_ONE = /\b(?:no one|nobody|noone|not a person|no such|typo|mistake|ignore (?:it|that)|misheard|there is no|theres no)\b/;
/** The relation words a family says of someone ("my wife", "her husband", "our daughter"). */
const RELATIONS = ["wife", "husband", "daughter", "son", "mother", "father", "mom", "dad", "sister", "brother", "grandmother", "grandfather", "mother in law",
  "father in law", "cook", "maid", "nanny", "niece", "nephew", "aunt", "uncle", "friend", "partner"];
/** The answer to "who is X to you, and is that the right spelling?", from the reply's own words: the name as they spell it now
 *  (a near spelling of it in the reply), the relation they say, then placed among the people known (setup placePerson: a
 *  spelling, a placeholder of that relation) or saved once. Nothing when the reply says it was no one or does not name them. */
export function answerWho(tx: Db, asked: string, lines: string[], by: string, changes: Change[]): string | null {
  const text = lines.map(plainWords).join(" . ");
  if (NO_ONE.test(text)) { ruleImpact({ stage: "update", rule: "update.answerWho", quote: lines.join(" / "), before: asked, after: null, effect: "dropped" }); return null; }
  const words = lines.join(" ").split(/[^\p{L}]+/u).filter(Boolean);
  const rel = RELATIONS.find((r) => new RegExp(`\\b(?:my|our|his|her|their) ${r}\\b`).test(text)) ?? null;
  // Their spelling when the reply has one ("it's Krithika"), else the name as asked when they say who it is ("she's my wife").
  const name = words.find((w) => same(w, asked)) ?? words.find((w) => w.length >= 4 && sameNameSpelt(w, asked)) ?? (rel ? asked : null);
  if (!name) return null;
  const spelt = name.charAt(0).toUpperCase() + name.slice(1);
  const r = placePerson(tx, { name: spelt, relationship: rel }, lines);
  const quote = lines.join(" / ");
  if ("to" in r) {
    if (r.rename) renamePlaceholder(tx, r.rename.from, r.to, by, changes);
    if (!same(r.to, asked) && listPeopleBrief(tx).some((p) => same(p.name, asked))) renamePlaceholder(tx, asked, r.to, by, changes);
    ruleImpact({ stage: "update", rule: "update.answerWho", quote, before: asked, after: r.rename ? `${r.rename.from} is ${r.to}` : r.to, effect: "merged" });
    return r.to;
  }
  if ("none" in r) return null;
  const saved = savePerson(tx, { name: spelt, home: "usually", ...(rel ? { relationship: rel } : {}) }, by, changes);
  ruleImpact({ stage: "update", rule: "update.answerWho", quote, before: asked, after: { name: saved, relationship: rel }, effect: "added" });
  return saved;
}

/** The family's rules as one meaning each (round 10): an avoid of no food goes ("We are vegetarian but we eat eggs" read as
 *  four empty avoids: the diet is the profile's); a house rule said of a visit waits for the visitors, so it holds on their
 *  stay's dates only (ruleScope visitOf); two of one meaning are one, the first kept. Returns the rules let go. */
/** A box named for someone who is no one at home (manual test 30 Nov: "Ivani's breakfast box" beside Evaani's, "Kritika's
 *  tiffin" before Kritika was known): a near spelling of a person is theirs (renamed into theirs: one box); a name no one has
 *  waits, at no meal, until the person is known (a later read writes the box again by their name). */
export function tidyBoxes(tx: Db, by: string, changes: Change[]): void {
  const people = listPeopleBrief(tx).map((p) => p.name);
  for (const s of listSlots(tx).filter((x) => x.kind !== "main")) {
    const m = /^(.+?)['’]s\s+(.+)$/.exec(s.name);
    if (!m || people.some((p) => same(p, m[1])) || isHouseWord(m[1])) continue;
    const near = people.filter((p) => sameNameSpelt(p, m[1]));
    if (near.length === 1) { renameSlot(tx, s.name, `${near[0]}'s ${m[2]}`, by, changes); ruleImpact({ stage: "update", rule: "update.tidyBoxes", quote: s.name, before: s.name, after: `${near[0]}'s ${m[2]}`, effect: "renamed" }); }
    else { removeSlot(tx, s.name, by, changes); ruleImpact({ stage: "update", rule: "update.tidyBoxes", quote: s.name, before: s.name, after: null, effect: "dropped" }); }
  }
}

export function tidyRules(tx: Db, by: string, changes: Change[], today: string): number {
  let gone = 0;
  const stays = listStays(tx).filter((x) => x.to >= today);
  for (const r of listRules(tx).filter((x) => !x.source)) {
    if (saysNoFood(r)) { removeRule(tx, r.id, by, changes); gone++; ruleImpact({ stage: "update", rule: "ruleScope.saysNoFood", quote: r.quote, before: ruleSaid(r), after: null, effect: "dropped" }); continue; }
    const visit = visitOf(r, stays);
    if (visit) { updateRule(tx, r.id, { when_present: visit }, by, changes); ruleImpact({ stage: "update", rule: "ruleScope.visitOf", quote: r.quote, before: { when_present: null }, after: { when_present: visit }, effect: "rescoped" }); }
  }
  const seen = new Set<string>();
  for (const r of listRules(tx).filter((x) => !x.source)) {
    const k = meaningOf(r);
    if (seen.has(k)) { removeRule(tx, r.id, by, changes); gone++; ruleImpact({ stage: "update", rule: "ruleScope.meaningOf", quote: r.quote, before: ruleSaid(r), after: "one rule of that meaning", effect: "merged" }); } else seen.add(k);
  }
  return gone;
}

/** A profile's never keeps no food said of one meal only (mealOnlyNevers): the reader's rule for that meal holds it, and the
 *  rules the profiles mean are derived again. */
function narrowNevers(tx: Db, by: string, changes: Change[]): void {
  const profiles = listProfiles(tx);
  const drop = mealOnlyNevers(listRules(tx), profiles, listSlots(tx));
  if (!drop.length) return;
  for (const p of profiles) {
    const gone = drop.filter((d) => same(d.who, p.who)).map((d) => d.item);
    if (gone.length) setNever(tx, p.who, (p.never ?? []).filter((x) => !gone.includes(x)), by, changes);
  }
  rederive(tx, by, changes);
}

/** The setup reader's diet rows give way to the profiles (one fact, one home): its veg, egg and no_eggs rows go once a profile
 *  says a diet, so do the rows a profile already says (coveredReaderRows), and every row it wrote gets its said: a rule by its
 *  own quote, a dish by its name (`saidOf`: who said those words, and where). */
function tidyReaderRows(tx: Db, by: string, changes: Change[], saidOf: (quote: string) => Said): Rule[] {
  const drop = (r: Rule) => { tx.delete(rules_t).where(eq(rules_t.id, r.id)).run(); changes.push(["rules", r.id, "delete", by]); };
  if (listProfiles(tx).some((p) => p.diet))
    for (const r of listRules(tx).filter((x) => !x.source && ["veg", "egg", "no_eggs"].includes(x.what))) drop(r);
  for (const r of tx.select().from(rules_t).where(and(isNull(rules_t.said), isNull(rules_t.source))).all())
    tx.update(rules_t).set({ said: JSON.stringify(saidOf(r.quote)) }).where(eq(rules_t.id, r.id)).run();
  for (const d of tx.select().from(library_t).where(isNull(library_t.provenance)).all())
    tx.update(library_t).set({ provenance: JSON.stringify(saidOf(d.name)) }).where(eq(library_t.id, d.id)).run();
  rederive(tx, by, changes);
  const covered = coveredReaderRows(listRules(tx), listProfiles(tx));
  for (const r of covered) drop(r);
  return covered;
}

// ── The update ──

type SetupRead = { ok: true; body: any } | { ok: false; reason: string };
export type UpdateDeps = { db: Db; emit: Emit; model: ModelCall; hono: Hono<any>; now: () => Date; household?: () => Promise<unknown>; change: ChangeDeps; readMs?: number;
  /** The setup reader (default: apply_setup's own route); a test may stand in for it. */ setupRead?: (transcript: string[], headers: Record<string, string>, again?: string[]) => Promise<SetupRead> };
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
  return setupStatus(readSnapshot(deps.db, await householdOf(deps)), todayStr(deps.now())).gaps;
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
    return { ...now, read: uniq([...(now.read ?? []), ...keysOf(p.read ?? [])]), chat: [...(now.chat ?? []), ...(p.chat ?? []).map(chatOf).filter((c) => !chatIds.has(c.id))],
      unread: [...unread, ...(p.unread ?? []).filter((l) => !unread.some((x) => x.key === l.key))], held: [...held, ...(p.held?.add ?? []).filter((x) => !held.some((y) => y.id === x.id))],
      ...(p.gaps ? { gaps: p.gaps } : {}), ...(p.musts ? { musts_open: uniq([...(now.musts_open ?? []).filter((m) => !p.musts!.resolved(m)), ...p.musts.add]) } : {}),
      ...(p.answered ? { answered_words: { ...now.answered_words, ...p.answered } } : {}) };
  }, by);
}

/** What a pass may change that re-plans meals: the stays and each meal's ways of being plated, as they were before it. */
type Before = { stays: Set<string>; plates: Map<string, string[]> };
const before = (db: Db): Before => ({ stays: new Set(listStays(db).map((s) => s.id!)),
  plates: new Map(listSlots(db).map((s) => [s.name.toLowerCase(), (s.templates ?? []).map((t) => JSON.stringify(t))])) });
/** After setup: the meals a pass changed, planned again: those a rule fails now, a new stay's days, a meal that lost or changed a
 *  way of being plated (one only added, "or chapati and aloo gobi", leaves the week as planned: owner, 28 Nov); never one the
 *  family edited or said was made. Nothing to plan: null. */
async function replanChanged(deps: UpdateDeps, today: string, was: Before): Promise<Replanned | null> {
  const { db } = deps;
  const open = listSlotDays(db, { from: today }).filter((d) => !d.edited && d.status !== "confirmed");
  const newStays = listStays(db).filter((s) => !was.stays.has(s.id!));
  const stayMeals = open.filter((d) => newStays.some((s) => stayDates(s).includes(d.date!) && (!s.meals?.length || s.meals.some((m) => same(m, d.slot)))));
  const changedSlots = listSlots(db).filter((s) => { const now = new Set((s.templates ?? []).map((t) => JSON.stringify(t)));
    return (was.plates.get(s.name.toLowerCase()) ?? []).some((t) => !now.has(t)); }).map((s) => s.name);
  // A meal whose plates changed is planned again only where its plate is none of them now (A7: one plate said for lemon rice
  // re-planned every lunch, a good rice, sambar and thoran lunch among them).
  const kindOf = kindOfIn(listLibrary(db)), slotsNow = listSlots(db);
  const fitsNow = (d: SlotDay) => (slotsNow.find((s) => same(s.name, d.slot))?.templates ?? []).some((t) => plateHolds(d.dishes.map((x) => x.dish), t, kindOf));
  const slotMeals = open.filter((d) => changedSlots.some((s) => same(s, d.slot)) && !(d.dishes.length && fitsNow(d)));
  for (const d of open.filter((x) => changedSlots.some((s) => same(s, x.slot)) && !slotMeals.includes(x)))
    ruleImpact({ stage: "update", rule: "update.plateHolds", quote: `${d.date} ${d.slot}`, before: "planned again", after: "kept as it was", effect: "dropped" });
  // A meal that has plates only now (a school box first known after the plan, B2) is planned on the days already planned that it
  // is on, never only from the next plan.
  const plannedDates = uniq(listSlotDays(db, { from: today }).map((d) => d.date!));
  const newMeals = slotsNow.filter((s) => s.templates?.length && !(was.plates.get(s.name.toLowerCase()) ?? []).length)
    .flatMap((s) => plannedDates.filter((date) => (!s.days?.length || (s.days as string[]).includes(weekdayOf(date))) && !open.some((d) => d.date === date && same(d.slot, s.name))
      && !listSlotDays(db, { from: date, to: date }).some((d) => same(d.slot, s.name))).map((date) => ({ date, slot: s.name })));
  const meals = [...staleSlotDays(db, today).filter((x) => x.why !== "check").map(({ date, slot }) => ({ date, slot })), ...[...stayMeals, ...slotMeals].map((d) => ({ date: d.date!, slot: d.slot })), ...newMeals]
    .filter((t, i, all) => all.findIndex((x) => x.date === t.date && same(x.slot, t.slot)) === i);
  return meals.length ? replan(deps.change, meals, { onlyChanged: true }) : null;
}
/** A re-plan's part of the answer: the meals planned again, the message and what it is made of, who it goes to, and why not. */
const replanned = (a: UpdateAnswer, r: Replanned | null): UpdateAnswer => (r ? { ...a, meals: r.replanned, ...(r.message ? { message: r.message } : {}), ...(r.change ? { change: r.change } : {}),
  ...(r.say ? { changed: [...a.changed, r.say] } : {}), ...(r.send_to ? { send_to: r.send_to } : {}) } : a);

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
const heldAsk = (x: Held): NewAsk => ({ key: `held:${x.id}`, text: x.ask, kind: "held" });
/** The questions this pass hands out. Every question is kept once (updateState.ts): the held changes, while held; the others
 *  never made again once kept. During setup none go out here: the setup's confirm step asks them (setupStatus.ts, spec
 *  2026-11-29). After setup, the held changes first, then each open question not asked yet, marked asked as it goes. */
function confirmOut(db: Db, o: { during: boolean; held: Held[]; dropped?: string[]; made?: string[] }): string[] {
  recordAsks(db, [...o.held.map(heldAsk), ...(o.made ?? []).map(updateAsk)]);
  if (o.dropped?.length) closeAsks(db, o.dropped.map((id) => `held:${id}`));
  if (o.during) return [];
  const open = openAsks(db);
  const out = [...open.filter((a) => a.kind === "held"), ...open.filter((a) => a.kind !== "held" && !a.asked_at)].slice(0, ASK_MAX);
  markAsked(db, out.filter((a) => a.kind !== "held").map((a) => a.key));
  return uniq(out.map((a) => a.text));
}

export async function runUpdate(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const { db } = deps;
  const today = todayStr(deps.now());
  const log = deps.change.log ?? ((l: string) => console.log(`[planner] update: ${l}`));
  const h = getHouse(db);
  const st: UpdateState = updateState(h);
  const read = new Set(st.read ?? []);
  const given = linesOf(b);
  // Lines a failed read kept come first, then the new ones; a line read before is skipped, by its key or its words (the
  // Butler may send one message as an update and again as a chat line).
  const unread: Line[] = st.unread ?? [];
  const seen = (l: Line) => read.has(l.key) || (!l.q && read.has(wordsKey(l, !isUpdate(l))));
  const fresh = [...unread, ...given].filter((l, i, all) => !seen(l) && all.findIndex((x) => x.key === l.key || sentBothWays(x, l)) === i);
  const household = await householdOf(deps);
  const status0 = setupStatus(readSnapshot(db, household), today);
  // Setup's question rounds (before the first plan): its confirm step asks; once a plan is out, update asks as it always did.
  const during = status0.stage !== "done" && !planned(db);
  if (!fresh.some((l) => !l.q)) {
    // Nothing new from the family: no read, the questions as they are.
    if (fresh.length) savePass(db, h.id, { read: fresh, chat: fresh }, by);
    return { ok: true, saved: [], gaps: await statusGaps(deps), confirm: confirmOut(db, { during, held: st.held ?? [] }), changed: [] };
  }
  // A family reply: every question asked before it is closed, answered or not ("I already told you"): never asked again.
  // The names asked about ("Just to check: who is Kritika to you…?"): this reply is their answer (answerWho, below).
  const whoAnswered = whoAsked(openAsks(db).filter((a) => a.kind === "who" && !!a.asked_at).map((a) => a.text));
  closeAsked(db, new Date().toISOString());
  const after = planned(db);
  const task: ModelTask = during ? "setup" : "update";
  const notRead = async (why: string): Promise<UpdateAnswer> => {
    log(`not read yet (${why}): ${fresh.length} lines kept for the next turn`);
    savePass(db, h.id, { unread: fresh }, by);
    return { ok: true, not_read_yet: true, say: NOT_READ_SAY, saved: [], gaps: st.gaps ?? await statusGaps(deps), confirm: confirmOut(db, { during, held: st.held ?? [] }), changed: [] };
  };
  const was = before(db);

  // 2. After setup: sort first; a must or an unclear line is held with its question; an answer releases what it answers. A
  // visit with its dates is saved at once, also from a line held for its must: who is at the table is no must.
  let held = [...(st.held ?? [])];
  let release = fresh.filter((l) => !l.q);
  const visits: Pick<Saving, "saved" | "confirm" | "changed"> = { saved: [], confirm: [], changed: [] };
  if (after) {
    const family = release;
    const r = await readJson(deps.model, { tier: "balanced", task, purpose: "update: sort the new lines", system: SORT_SYSTEM, schema: SORT_SCHEMA,
      user: JSON.stringify({ today, people: listPeopleBrief(db).map((p) => p.name), lines: family.map((l, n) => ({ n, text: l.text })),
        waiting: held.map((x) => ({ id: x.id, ask: x.ask, lines: x.lines })) }) }, deps.readMs ?? READ_MS);
    if (!r.ok) return notRead(`sort: ${r.code}`);
    const j = isObject(r.json) ? r.json : {};
    const answers = Array.isArray(j.answers) ? j.answers.filter(isObject) : [];
    const released: Line[] = [];
    // A question is answered only by a new line's own words (live run 27 Nov: a held aloo gobi line came out with a message
    // about grocery apps and milk, and re-planned every dinner).
    const answeredBy = (a: Record<string, unknown>) => { const line = family[Number(a.n)], q = plainWords(str(a.quote)); return !!line && !!q && plainWords(line.text).includes(q); };
    for (const a of answers) {
      const x = held.find((y) => y.id === str(a.id));
      if (!x || !answeredBy(a)) continue;
      held = held.filter((y) => y !== x);
      if (a.answer === "no") continue;
      const dates = a.answer === "temporary" && DATE.test(str(a.from)) ? ` (only from ${str(a.from)} to ${DATE.test(str(a.to)) ? str(a.to) : str(a.from)})` : "";
      for (const t of x.lines) released.push({ key: `${x.id}:${t}`, q: false, who: x.by ?? null, text: `${t}${dates}`, source: "chat", confirmed: true, answered: true });
    }
    const kinds = Array.isArray(j.lines) ? j.lines.filter(isObject) : [];
    const hold = new Set<number>();
    for (const k of kinds) {
      const n = Number(k.n), line = family[n];
      if (!line || !(k.kind === "must" || k.kind === "unclear")) continue;
      hold.add(n);
      held.push({ id: `h${Date.now().toString(36)}${n}`, lines: [line.text], ask: str(k.ask) || "Is that for a while, or from now on?", why: k.kind === "must" ? "must" : "unclear", by: line.who, source: line.source });
    }
    const stays = kinds.flatMap((k) => (isObject(k.stay) && family[Number(k.n)] ? [k.stay] : []));
    if (stays.length) commit(db, deps.emit, (tx, ch) => saveStays(tx, stays, family, visits, { after, by, changes: ch }));
    release = [...family.filter((_, n) => !hold.has(n)), ...released];
  }
  const heldNow = () => ({ add: held.filter((x) => !(st.held ?? []).includes(x)), drop: (st.held ?? []).filter((x) => !held.includes(x)).map((x) => x.id) });
  const toChat = [...fresh.filter((l) => l.q), ...release];
  if (!release.length) {
    savePass(db, h.id, { read: fresh, chat: fresh.filter((l) => l.q), consumed: fresh, held: heldNow() }, by);
    const answer: UpdateAnswer = { ok: true, saved: [], gaps: await statusGaps(deps), changed: visits.changed,
      confirm: confirmOut(db, { during, held, dropped: heldNow().drop, made: visits.confirm }) };
    return replanned(answer, visits.changed.length ? await replanChanged(deps, today, was) : null);
  }

  // 3. The two reads at once: the setup reader on the whole setup chat (it reads only what is new), the profile read on the new lines.
  const transcript = asTranscript([...(st.chat ?? []).map((c) => ({ q: c.who === "Q", who: null, text: c.text })), ...toChat.filter((l) => !(st.chat ?? []).some((c) => c.id === l.key))]);
  const saved0 = { people: listPeopleBrief(db), profiles: listProfiles(db).map(({ said: _s, ...p }) => p), stays: listStays(db).map(({ said: _s, id: _i, ...s }) => s),
    cooks: listCooks(db).map(({ said: _s, id: _i, ...c }) => c), roles: getRoles(db) };
  const readUntil = Date.now() + (deps.readMs ?? READ_MS);
  const setupRead = (again?: string[]) => (deps.setupRead ? deps.setupRead(transcript, headers, again) : readSetup(deps.hono, transcript, headers, readUntil - Date.now(), again));
  let [setup, profile] = await Promise.all([
    setupRead(),
    readJson(deps.model, { tier: "balanced", task, purpose: "update: people, profiles, stays and cooks", system: PROFILE_SYSTEM, schema: PROFILE_SCHEMA,
      user: JSON.stringify({ today, household_people: householdNames(household), saved: saved0, open: status0.missing.map((m) => ({ id: m.id, ask: m.ask })),
        lines: release.map((l) => (l.who ? `${l.who}: ${l.text}` : l.text)) }) }, deps.readMs ?? READ_MS),
  ]);
  if (!profile.ok) return notRead(`profile: ${profile.code}`);
  if (!setup.ok) return notRead(`setup reader: ${setup.reason}`);

  // 4. Saved, checked, and only the affected meals planned again.
  const saving = commit(db, deps.emit, (tx, ch) => {
    const out = saveRead(tx, profile.json, release, { after, by, changes: ch, today, chat: (st.chat ?? []).filter((c) => c.who !== "Q").map((c) => c.text) });
    syncAges(tx, household);
    return { ...out, covered: tidyReaderRows(tx, by, ch, (quote) => saidFor(release, quote)) };
  });
  // The people these lines named were saved by the profile read only now: what the setup reader dropped for them ("Appa is not
  // someone at home") is read once more with them known, while the read's time lasts; else the first read stands.
  const known = listPeopleBrief(db).map((p) => p.name);
  // So too when a waitlist placeholder took a name just now ("kid" is Agastya): the setup read knew only the placeholder.
  if ((whoAsked(strs(setup.body.asks)).some((n) => known.some((k) => same(k, n))) || saving.renamed?.length) && readUntil - Date.now() >= REREAD_FLOOR_MS) {
    log("setup reader: read again with the people just saved");
    const again = await setupRead(release.map((l) => l.text));
    if (again.ok) {
      setup = again;
      // Its rows are tidied as the first read's were: a row a profile says already leaves.
      saving.covered.push(...commit(db, deps.emit, (tx, ch) => tidyReaderRows(tx, by, ch, (quote) => saidFor(release, quote))));
    }
    else log(`setup reader again: ${again.reason}`);
  }
  // A name asked about and answered is one person: merged into one known (a spelling, a placeholder of their relation), else
  // saved once, with the relation and spelling the answer gives (owner, 30 Nov). Whatever the reads made of it.
  if (whoAnswered.length) commit(db, deps.emit, (tx, ch) => { for (const n of whoAnswered) answerWho(tx, n, release.filter((l) => !l.q).map((l) => l.text), by, ch); });
  // Once both reads stand: a food said of one meal is no person's never.
  commit(db, deps.emit, (tx, ch) => { narrowNevers(tx, by, ch); tidyRules(tx, by, ch, today); tidyBoxes(tx, by, ch); });
  const rolesGiven = rolesOfRead(isObject(profile.json) ? profile.json.roles : null, listPeopleBrief(db).map((p) => p.name));
  const rolesRead = rolesGiven ? rolesSaidIn(rolesGiven, release.filter((l) => !l.q).map((l) => ({ who: l.who, text: l.text }))) : null;
  if (rolesGiven && JSON.stringify(rolesGiven) !== JSON.stringify(rolesRead ?? {}))
    ruleImpact({ stage: "update", rule: "roles.rolesSaidIn", quote: release.filter((l) => !l.q).map((l) => l.text).join(" / "), before: rolesGiven, after: rolesRead, effect: "dropped" });
  const rolesLine = rolesRead ? rolesSaid(commit(db, deps.emit, (tx, ch) => saveRoles(tx, rolesRead, by, ch))) : "";
  // How the plan should feel (design 07): the household's score profile, each change a checked step logged with their words.
  const styleLines = applyProfileChanges(db, deps.emit, readPlanStyle(isObject(profile.json) ? profile.json.plan_style : null, listSlots(db), known), by).map(styleSaid);
  const answered = closeAnswered(db, deps.emit, profile.json, status0.missing, household, by);
  held = [...held, ...saving.held];
  // `saved` is only what the family said (the setup's facts, never its defaults); a question goes in `confirm`, never `saved`.
  // The setup reader's questions are kept by apply_setup itself; update's own here.
  const confirm = confirmOut(db, { during, held, dropped: (st.held ?? []).filter((x) => !held.includes(x)).map((x) => x.id), made: [...visits.confirm, ...saving.confirm] });
  // A reader row a profile says already left (tidyReaderRows): its line is never said as saved.
  const gone = saving.covered.map((r) => `${r.who ?? "Everyone"}: ${ruleSaid(r)}`);
  const setupSaid = (setup.body.correction ? (setup.body.changed ?? []) : (setup.body.facts ?? []).flatMap((l: unknown) => String(l).split("\n")))
    .map(str).filter((l: string) => l && !setup.body.asks?.includes(l) && !gone.some((g) => l.includes(g)));
  let answer: UpdateAnswer = { ok: true, saved: after ? [] : uniq([...saving.saved, ...setupSaid, ...(rolesLine ? [rolesLine] : []), ...styleLines]), gaps: [], confirm,
    changed: after ? uniq([...visits.changed, ...saving.changed, ...strs(setup.body.changed).filter((l) => !gone.some((g) => l.includes(g))), ...(rolesLine ? [rolesLine] : []), ...styleLines]) : [] };
  if (after) answer = replanned(answer, await replanChanged(deps, today, was));
  answer.gaps = await statusGaps(deps);
  savePass(db, h.id, { read: fresh, chat: toChat, consumed: fresh, held: heldNow(), gaps: answer.gaps, musts: { add: saving.mustsOpen, resolved: (m) => resolvedMust(db, m) },
    answered }, by);
  return answer;
}

const chatOf = (l: Line): ChatLine => ({ id: l.key, who: l.q ? "Q" : l.who ?? "A", text: l.text });
const listPeopleBrief = (db: Db) => db.select().from(people_t).all().filter((p) => p.active !== 0)
  .map((p) => ({ name: p.name, label: p.label, home: p.usually_home === 0 ? "visits" : "usually" }));
const householdNames = (h: unknown): string[] => {
  const ps = isObject(h) ? (h["household.people"] ?? h.people) : null;
  return Array.isArray(ps) ? ps.filter(isObject).map((p) => str(p.name)).filter(Boolean) : [];
};
/** A must said in words is resolved once that person's (or the house's) allergies or diet are saved. */
const resolvedMust = (db: Db, m: string): boolean => {
  const who = m.split(":")[0];
  const p = getProfile(db, who);
  return !!p && (!!p.diet || !!p.allergies?.length);
};

/** The setup reader through its own route (apply_setup), with the setup chat as Q / A lines. */
async function readSetup(hono: Hono<any>, transcript: string[], headers: Record<string, string>, ms: number, again?: string[]): Promise<SetupRead> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; reason: string }>((r) => { t = setTimeout(() => r({ ok: false, reason: "timeout" }), ms); });
  const call = (async () => {
    const res = await hono.request("/api/family/setup", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ transcript, ...(again ? { again } : {}) }) });
    const body = await res.json().catch(() => null) as any;
    if (!res.ok || !body || body.ok === false) return { ok: false as const, reason: body?.reason ?? `refused (${res.status})` };
    return { ok: true as const, body };
  })();
  try { return await Promise.race([call.catch((e) => ({ ok: false as const, reason: String(e) })), late]); } finally { clearTimeout(t); }
}

// ── Feedback on the plan ──

const FEEDBACK_SCHEMA = {
  type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["kind", "words"], properties: {
    kind: { type: "string", enum: ["swap", "add", "not_made", "rating", "preference", "style", "rename", "merge", "remove", "replan"] }, date: { type: "string" }, slot: { type: "string" }, dish: { type: "string" },
    person: { type: "string" }, name: { type: "string" }, meals: { type: "array", items: { type: "string" } }, from_date: { type: "string" }, to_date: { type: "string" },
    to: { type: "array", items: { type: "string" } }, add: { type: "array", items: { type: "string" } }, who: { type: "string" },
    rating: { type: "string", enum: ["good", "okay", "didnt_work"] }, words: { type: "string" }, ...STYLE_PROPS } } } },
};
export const FEEDBACK_SYSTEM = `An Indian family said something about their meal plan. The planned meals are given (date, meal, dishes). Write every thing they said as its own item, however many there are in one message: swap (they want a planned dish changed: its date, meal and dish exactly as planned; to: the dishes they want instead, each its own ("sambar and rice": ["sambar", "rice"]), only when they said them; what they say about the swap itself, like how often they have it, is the swap's words, never a preference), add (they want something more on a planned meal, the meal kept: its date and meal exactly as planned; add: what they want added, each choice its own, as the food ("add some paneer or maybe a side of curd": ["paneer", "curd"]); who: the person it is for, when said; "that one too" or "same as tuesday" said of another meal is an add of its own for that meal), not_made (they did not make a planned dish: date, meal, dish), rating (how a dish they ate went: good, okay or didnt_work, with the dish), preference (anything about what they eat in general: a like, a dislike, a rule, someone's diet, a visit; and anything else they tell the planner: who shops, their grocery apps, signing in to a shop now or later), ${STYLE_READ}, rename (a person's name corrected, "Son's name is Aarav (not Arav)": person: their name as in people, when you can tell which; name: the right name, as they spell it), merge (two meals they say are the same one, "you are repeating two lunch boxes, make one box for Aarav": meals: their names exactly as in slots; who: the person the one kept is for, when said), remove (a meal they no longer want planned at all, "no need for the kid's tiffin": slot: its name exactly as in slots), replan (they ask for planned days to be planned again, "update Monday to Wednesday too", "redo the plan with this": from_date and to_date, YYYY-MM-DD, the days they name; none named: leave them out). One thing said can be a swap and a style ("Monday breakfast was too much work, something simpler"). A style said of some planned meals ("Wednesday and Friday tiffin is a bit much") is one item for each meal they name, with its date and meal exactly as planned. words: their own words for the item, copied exactly. Never guess a dish or a date they did not mean.`;

/** A swap's dishes as the read gave them: a list, or one dish. */
const swapDishes = (to: unknown): string[] => (Array.isArray(to) ? strs(to) : str(to) ? [str(to)] : []).map((d) => d.charAt(0).toUpperCase() + d.slice(1));
/** A meal changed to the dishes the family named. */
type Swapped = { date: string; slot: string; dishes: { name: string; note: string | null }[] };
const swapLabel = (m: Swapped) => `${weekdayLong(m.date)} ${m.slot}`;
const swapLine = (m: Swapped) => `${swapLabel(m)}: ${m.dishes.map((d) => d.name).join(", ")}`;
/** The meals the family changed by name, as a change's message is made of them. */
const swapChange = (meals: Swapped[], basePath: string): ChangeText => ({ unmet: [], new_dishes: [], link: weekLink(basePath, mondayOf(meals[0].date)),
  meals: meals.map((m) => ({ label: swapLabel(m), skip: null, dishes: m.dishes })) });
/** A meal's dishes as saved, for its line. */
const savedDishes = (body: any): Swapped["dishes"] => (body?.slot_day?.dishes ?? []).map((y: { dish: string; note?: string | null }) => ({ name: y.dish, note: y.note ?? null }));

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
/** A named dish for a category word at a meal ("sabji" at dinner: Bhindi), never the word itself as a dish (A4: "Sabji" planned):
 *  the family's own dish of that kind at that meal, else an everyday catalog dish of it in their cuisine, the one planned least
 *  that week and not on the plate. A word that names a dish ("aloo gobi", "chapati", "rice") is that dish. Null: no food. */
function namedDishOf(db: Db, day: SlotDay, word: string, cuisines: string[], plate: readonly string[] = []): string | null {
  const w = foodWord(word), m = matchDish(w);
  if (!m) return null;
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
    .filter((n) => !plate.some((p) => dishKey(p) === dishKey(n)));
  return [...pool].sort((a, b) => planned(a) - planned(b))[0] ?? null;
}
/** The dish an add puts on a meal (owner, 28 Nov: "add a side" keeps the meal): the first of the family's choices not on the
 *  plate already, as a named dish of it (namedDishOf). None fits: null. */
export function sideFor(db: Db, day: SlotDay, choices: string[], cuisines: string[]): string | null {
  const kindOf = kindOfIn(listLibrary(db)), plate = day.dishes.map((x) => x.dish);
  for (const word of choices) {
    if (!matchDish(foodWord(word)) || onPlate(foodWord(word), plate, kindOf)) continue;
    const named = namedDishOf(db, day, word, cuisines, plate);
    if (named) return named;
  }
  return null;
}
/** A planned meal swapped as the family said it (A1, A4, A5; Shiva, 29 Nov: "just do chapati with dal and a sabji instead" left
 *  "Chapati, Dal, Sabji, Lauki chana dal, Toor dal, Cabbage sabzi"). One dish said: that dish in place of the one swapped. A
 *  plate said (two foods or more): that plate, one dish for each food said, the plate's own dish of that kind kept where it has
 *  one (its Toor dal is the "dal"; one dal means one dal), and its dishes of kinds not said kept as they are. A category word is
 *  always a named dish. */
export function swapPlate(db: Db, day: SlotDay, out: string, into: string[], cuisines: string[], said = ""): string[] {
  const made = swapPlateOf(db, day, out, into, cuisines);
  // What the plain swap would have made (the words as dishes in place of the one swapped): recorded when the rules changed it.
  const plain = swappedPlate(day.dishes.map((x) => x.dish), out, into.map((w) => foodWord(w)).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)));
  if (JSON.stringify(plain) !== JSON.stringify(made)) ruleImpact({ stage: "feedback", rule: "update.swapPlate", quote: said || into.join(", "), before: plain, after: made, effect: "changed" });
  return made;
}
function swapPlateOf(db: Db, day: SlotDay, out: string, into: string[], cuisines: string[]): string[] {
  const plate = day.dishes.map((x) => x.dish), rest = plate.filter((d) => dishKey(d) !== dishKey(out));
  const words = into.map(foodWord).filter(Boolean), kindOf = kindOfIn(listLibrary(db));
  const ofKind = (dish: string, kind: string) => same(kindOf(dish).kind ?? "", kind);
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const dishes: string[] = [], kinds: string[] = [];
  for (const w of words) {
    const m = matchDish(w), staple = !!m && !!catalogKind(m.kind)?.staple;
    if (m && !staple) kinds.push(m.kind);
    // In a plate said, a category word is the plate's own dish of that kind where it has one.
    const own = words.length > 1 && m && !m.item && !staple ? rest.find((d) => ofKind(d, m.kind) && !dishes.includes(d)) : undefined;
    const dish = own ?? namedDishOf(db, day, w, cuisines, [...rest, ...dishes]) ?? cap(w);
    if (!dishes.some((d) => dishKey(d) === dishKey(dish))) dishes.push(dish);
  }
  const next = swappedPlate(plate, out, dishes);
  // A plate said: one dish of each kind it names (one dal means one dal).
  return words.length > 1 ? next.filter((d) => dishes.includes(d) || !kinds.some((k) => ofKind(d, k))) : next;
}

export async function runFeedback(deps: UpdateDeps, b: Record<string, unknown>, by: string, headers: Record<string, string>): Promise<UpdateAnswer> {
  const words = str(b.words) || refuse("words is required: what the family said about the plan, in their words");
  const who = str(b.who) || null, today = todayStr(deps.now());
  const meals = listSlotDays(deps.db, { from: addDays(today, -2), to: addDays(today, 13) }).filter((d) => d.dishes.length)
    .map((d) => ({ date: d.date, meal: d.slot, dishes: d.dishes.map((x) => x.dish) }));
  const task = taskOf(deps.db, await householdOf(deps), today);
  const r = await readJson(deps.model, { tier: "balanced", task, purpose: "update: plan feedback", system: FEEDBACK_SYSTEM, schema: FEEDBACK_SCHEMA,
    user: JSON.stringify({ today, meals, said: words, by: who, people: listPeopleBrief(deps.db).map((p) => p.name), slots: listSlots(deps.db).map((s) => s.name) }) }, deps.readMs ?? READ_MS);
  if (!r.ok) return { ok: true, not_read_yet: true, say: FEEDBACK_NOT_READ_SAY, saved: [], gaps: [], confirm: [], changed: [] };
  // Every change they asked for is acted on (owner, 28 Nov: one message can hold several).
  const items = isObject(r.json) && Array.isArray(r.json.items) ? r.json.items.filter(isObject) : [];
  const post = async (path: string, body: unknown) => {
    const res = await deps.hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { ok: res.ok, body: await res.json().catch(() => null) as any };
  };
  const changed: string[] = [], changes: ChangeText[] = [], replanned: { date: string; slot: string }[] = [], confirm: string[] = [];
  const swapped: Swapped[] = [];
  const prefs: string[] = [];
  const styles: ProfileChange[] = [];
  const simpler: { date: string; slot: string }[] = [];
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
  // The meals they asked to change, as they were: one still the same at the end is said, never claimed as done (A8).
  const plateKey = (d: SlotDay) => JSON.stringify(d.dishes.map((y) => dishKey(y.dish)));
  const asked = items.filter((x) => x.kind === "swap" || x.kind === "add" || x.kind === "style").flatMap((x) => { const d = dayOf(str(x.date), str(x.slot), str(x.dish)); return d ? [{ date: d.date!, slot: d.slot, was: plateKey(d) }] : []; })
    .filter((t, i, all) => all.findIndex((y) => y.date === t.date && same(y.slot, t.slot)) === i);
  /** An item that names no planned meal is asked about, never dropped. */
  const unplaced = (said: string) => confirm.push(`Which day and meal is that for: "${said}"?`);
  for (const x of items) {
    const date = str(x.date), slot = str(x.slot), dish = str(x.dish), said = str(x.words) || words;
    if (isMealChange(x) || x.kind === "replan") continue;
    if (x.kind === "preference") { prefs.push(said); continue; }
    if (x.kind === "style") {
      const c = styleChange({ ...x, words: said }, slots);
      if (c && !styles.some((y) => sameStep(y, c))) styles.push(c);
      if (c) simpler.push(...styleMeals(deps.db, x, today));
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
      const side = day ? sideFor(deps.db, day, strs(x.add), houseCuisines(deps.db)) : null;
      if (!day || !side) { unplaced(said); continue; }
      const forWhom = str(x.who) && day.people.length > 1 && day.people.some((p) => same(p, str(x.who))) ? `for ${day.people.find((p) => same(p, str(x.who)))}` : null;
      const res = await post("/api/slot-days", { date, slot: day.slot, dishes: [...day.dishes.map((y) => ({ dish: y.dish, ...(y.note ? { note: y.note } : {}) })), { dish: side, ...(forWhom ? { note: forWhom } : {}) }] });
      if (!res.ok) { unplaced(said); continue; }
      replanned.push({ date, slot: day.slot });
      swapped.push({ date, slot: day.slot, dishes: savedDishes(res.body) });
      continue;
    }
    const day = dayOf(date, slot, dish);
    if (!day || !dish) { unplaced(said); continue; }
    if (x.kind === "not_made") {
      const res = await post("/api/slot-days/feedback", { date, slot, dish, made: false, ...(who ? { who } : {}), quote: said });
      if (res.ok) changed.push(`${dish} on ${dateText(date)}: noted as not made`);
      continue;
    }
    // A swap changes that one meal: to what they named, else planned again with something else.
    const into = swapDishes(x.to);
    // A whole plate said as the meal's way ("just do chapati with dal and a sabji, keep it consistent with the rest of the week")
    // is also how that meal is plated: read as the meal's plate (A1). A swap of one day ("sambar and rice on Saturday") is not.
    if (into.length > 1 && MEAL_WAY.test(plainWords(said))) { prefs.push(said); ruleImpact({ stage: "feedback", rule: "mealRead.MEAL_WAY", quote: said, before: "this day's swap", after: "also the meal's plate", effect: "added" }); }
    const res = into.length
      ? await post("/api/slot-days", { date, slot: day.slot, dishes: swapPlate(deps.db, day, dish, into, houseCuisines(deps.db), said) })
      : await post("/api/slot-days/feedback", { date, slot: day.slot, dish, answer: "swap", ...(who ? { who } : {}), quote: said });
    if (!res.ok) { unplaced(said); continue; }
    replanned.push({ date, slot: day.slot });
    if (res.body?.change) changes.push(res.body.change);
    else swapped.push({ date, slot: day.slot, dishes: savedDishes(res.body) });
  }
  // How the plan should feel: each a small checked step of the household's score, logged with their words (design 07); the
  // meals it was said of are planned again with it.
  for (const a of applyProfileChanges(deps.db, deps.emit, styles, by)) changed.push(styleSaid(a));
  const again = simpler.filter((t) => !replanned.some((x) => x.date === t.date && same(x.slot, t.slot)));
  if (again.length) {
    const r = await replan(deps.change, again);
    replanned.push(...r.replanned);
    if (r.change) changes.push(r.change);
  }
  if (swapped.length) {
    // In the week's order: by day, then by meal.
    const order = (m: Swapped) => slots.find((x) => same(x.name, m.slot))?.order ?? 99;
    swapped.sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b));
    changes.unshift(swapChange(swapped, deps.change.basePath));
    changed.push(...swapped.map(swapLine));
  }
  // Planned days they asked to have planned again ("update Monday to Wednesday too"): planned again with the meals as they are
  // now (what they changed by hand stays), and that plan is the message.
  const redo = replanDays(deps.db, items, today);
  const plan = redo ? await post("/api/plan", redo) : null;
  if (redo && plan?.ok && plan.body?.ok !== false) {
    const to = addDays(redo.from, redo.days - 1);
    replanned.push(...listSlotDays(deps.db, { from: redo.from, to }).map((d) => ({ date: d.date!, slot: d.slot })));
  } else if (redo) confirm.push(plan?.body?.say ?? plan?.body?.reason ?? "Those days could not be planned again just now.");
  const planSaid: string | null = redo && plan?.ok ? str(plan.body?.message) || null : null;
  for (const t of asked) {
    const now = dayOf(t.date, t.slot, "");
    if (now && plateKey(now) === t.was) ruleImpact({ stage: "feedback", rule: "update.couldNotChange", quote: `${t.date} ${t.slot}`, before: "said as changed", after: "said as not changed", effect: "added" });
    if (now && plateKey(now) === t.was) confirm.push(`I couldn't change ${weekdayLong(t.date)} ${/^(Breakfast|Lunch|Dinner)$/.test(t.slot) ? t.slot.toLowerCase() : t.slot} yet. What would you like there instead?`);
  }
  patchUpdateState(deps.db, getHouse(deps.db).id, (now) => ({ ...now, feedback_rounds: (now.feedback_rounds ?? 0) + 1 }), by);
  const more = prefs.length || !items.length
    ? await runUpdate(deps, { updates: (prefs.length ? prefs : [words]).map((w) => ({ topic: "plan", ...(who ? { who } : {}), words: w })), ...(b.chat !== undefined ? { chat: b.chat } : {}) }, by, headers)
    : null;
  // Every change of the message said as one (owner, 28 Nov: one block, never one per change).
  const change = joinChanges([...changes, ...(more?.change ? [more.change] : [])]);
  const message = [change ? changeMessage(change) : "", planSaid ?? ""].filter(Boolean).join("\n\n");
  const sendTo = more?.send_to ?? (planSaid && Array.isArray(plan?.body?.send_to) ? plan!.body.send_to as string[] : undefined);
  return { ok: true, saved: more?.saved ?? [], gaps: more?.gaps ?? [], confirm: uniq([...confirm, ...(more?.confirm ?? [])]).slice(0, ASK_MAX), changed: [...changed, ...(more?.changed ?? [])],
    meals: [...replanned, ...(more?.meals ?? [])], ...(message ? { message } : {}), ...(change ? { change } : {}), ...(sendTo ? { send_to: sendTo } : {}),
    ...(more?.not_read_yet ? { not_read_yet: true as const, say: more.say } : {}) };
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

export function mountUpdateRoutes(hono: Hono<any>, deps: Omit<UpdateDeps, "hono">) {
  const write = writeRoutes(hono);
  const d: UpdateDeps = { ...deps, hono };
  write("/api/setup/update", async (b, by, c) => ({ body: sent(await runUpdate(d, b, by, forwarded(c))) }));
  write("/api/setup/feedback", async (b, by, c) => ({ body: sent(await runFeedback(d, b, by, forwarded(c))) }));
  // plan { from?, days? }: the first plan of the setup, 3 days from tomorrow (today when the day has barely begun) unless said.
  write("/api/setup/plan", async (b, _by, c) => {
    const from = b.from === undefined ? firstPlanFrom(todayStr(d.now()), d.now()) : str(b.from);
    const days = b.days === undefined ? FIRST_PLAN_DAYS : b.days;
    const res = await hono.request("/api/plan", { method: "POST", headers: { "Content-Type": "application/json", ...forwarded(c) }, body: JSON.stringify({ from, days }) });
    const body = await res.json().catch(() => null) as any;
    if (!res.ok) refuse(body?.reason ?? `the plan was not made (${res.status})`);
    return { body };
  });
}
