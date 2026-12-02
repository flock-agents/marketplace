// The one read's two halves in code (planner 4.5; prompt in readPrompt.ts): the saved household in short, as the model gets it,
// and the change set it answers, checked for shape and applied to the stores. Nothing here reads the family's words for their
// meaning: a value either fits its closed list or the store's shape, or it is left out (and logged).
import { eq } from "drizzle-orm";
import { cooks as cooks_t, house as house_t, people as people_t } from "./db/schema";
import { appOf, FAST_KINDS, INSTEAD_STEP, RULE_WHATS, SKIPS, SLOTS, type GroceryApp, type RuleWhat, type Skip, type SlotKind } from "./db/constants";
import { saidDates, WEEKDAYS, type Weekday } from "./dates";
import { exceptionIn, exceptionLine, listExceptions, removeExceptions, saveExceptions, type Exception } from "./exceptions";
import { dishKey, plainWords } from "./dishText";
import { getHouse, houseView, isObject, type Db } from "./family";
import { bareDish, catalogItem, catalogKind, checkMealShape, catalogSub, isItemsPart, isLinkedPart, matchDish, PLANNER_READ_TAGS, type MealTemplate, type TemplatePart } from "./kinds";
import { exactCatalogItem } from "./planChecks";
import { resolveGives, targetsOf } from "./targets";
import { replacedMeal } from "./planDays";
import { addRule, getLibraryDish, getSlot, listLibrary, listRules, listSlots, removeLibrary, removeRule, updateRule, upsertLibrary, upsertSlot,
  type Change, type Rule, type RuleInput, type Slot } from "./slotStore";
import { catalogContents, cuisinesOf, daysOf, frequencyOf, groupOf, householdOf, kitchenDishes, mealLine, orderOf, tagOf, type SetupState, type WeekdayLunch, type FamilyCook } from "./setup";
import { getRoles, matchPeople, rolesSaid, saveRoles } from "./roles";
import { isHouseWord, isUnnamedPlaceholder, listCooks, listProfiles, listStays, saveCook, type Cook } from "./profiles";
import { askKey, type AskKind, type NewAsk } from "./updateState";
import { ruleImpact } from "./ruleImpact";
import { mealCategory } from "./score/window";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const items = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
/** The kind word the read gives a food the catalog has no kind for. */
const OWN = "own";

// ── The saved household, in short (what the model reads beside the new lines) ──

/** A template part as the read writes one: { kind, sub, dishes, words } or { from, kind }. */
const partOut = (p: TemplatePart): Record<string, unknown> => isItemsPart(p) ? { kind: OWN, dishes: p.items }
  : isLinkedPart(p) ? { from: p.from, ...(p.kind ? { kind: p.kind } : {}) }
  : { kind: p.kind, ...(p.sub ? { sub: p.sub } : {}), ...(p.dish ? { dishes: [p.dish] } : {}), ...(p.words ? { words: p.words } : {}) };
const compact = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false && !(Array.isArray(v) && !v.length)));

/** What is saved, as the read is given it: people, their food, the meals with their plates numbered, the dishes, the family's
 *  own rules (by id), the cooks, the stays, the exceptions to their week (by id), the roles, the apps. Short: no history, no quotes but a rule's. */
export function savedState(db: Db): Record<string, unknown> {
  const h = getHouse(db), view = houseView(h);
  let state: Partial<SetupState> = {};
  try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
  const slots = listSlots(db);
  return compact({
    people: db.select().from(people_t).all().filter((p) => p.active !== 0).map((p) => compact({ id: p.id, name: p.name, label: p.label, group: p.group, age: p.age,
      relationship: p.relationship, home: p.usually_home === 0 ? "visits" : "usually" })),
    profiles: listProfiles(db).map(({ said: _s, ...p }) => compact(p as Record<string, unknown>)),
    meals: slots.map((s) => compact({ name: s.name, kind: s.kind, addon_of: s.addon_of, usual_people: s.usual_people, days: s.days, skip_days: s.skip_days, extras: s.extras,
      plates: (s.templates ?? []).map((t, i) => compact({ n: i + 1, parts: t.parts.map(partOut), frequency: t.share, often: t.said, days: t.days })) })),
    dishes: listLibrary(db).filter((d) => d.origin !== "planner_suggested" && !d.suggested).map((d) => compact({ name: d.name, meal: d.slot, kind: d.kind, sub: d.sub,
      frequency: d.frequency, days: d.days, often: d.said, disliked: d.disliked })),
    rules: listRules(db).filter((r) => !r.source).map((r) => compact({ id: r.id, hard: r.hard, what: r.what, who: r.who, meals: r.slots, days: r.days, items: r.items, to: r.to,
      frequency: r.frequency, per_meal: r.per_meal, fast: r.fast, fasting_food: r.fasting_food, when_present: r.when_present, from: r.from_date, until: r.to_date,
      occasion: r.occasion, quote: r.quote })),
    cooks: listCooks(db).map(({ said: _s, id: _i, ...c }) => compact(c as Record<string, unknown>)),
    cook_time_limit: h.cook_time_limit,
    family_cooks: (state.family_cooks ?? []).map(({ quote: _q, ...f }) => f),
    weekday_lunch: (state.weekday_lunch ?? []).map(({ quote: _q, ...w }) => w),
    stays: listStays(db).map(({ said: _s, id: _i, ...s }) => compact(s as Record<string, unknown>)),
    exceptions: listExceptions(db).map(({ overrides: _o, ...e }) => compact(e as Record<string, unknown>)),
    roles: compact(getRoles(db) as unknown as Record<string, unknown>),
    apps: compact({ connected: view.connected_apps }),
  });
}

/** The last few chat lines before the new ones, for "he", "that one", "yes" (never read for facts). */
export const RECENT_LINES = 8;
export const recentOf = (chat: { who: string; text: string }[], n = RECENT_LINES): string[] =>
  chat.slice(-n).map((c) => `${c.who === "Q" ? "Q" : "A"}: ${c.text}`);

// ── Checking the change set ──

/** The family's lines a change may quote: the new lines and the waiting ones it releases. */
export type Quotable = { text: string }[];
/** Is a quote the family's: its words inside one of the lines (as plain words), else most of its words in one line (a model
 *  that drops a filler word). Shape only: which line, never what it means. */
export function quoted(quote: string, lines: Quotable): boolean {
  const q = plainWords(quote);
  if (!q) return false;
  const ls = lines.map((l) => plainWords(l.text));
  if (ls.some((l) => ` ${l} `.includes(` ${q} `))) return true;
  const ws = q.split(" ");
  return ls.some((l) => { const lw = new Set(l.split(" ")); return ws.filter((w) => lw.has(w)).length >= Math.ceil(ws.length * 0.75); });
}
/** The items of a list the read gave, each with a quote of the family's: one without is left out and logged. */
export function quotedItems(v: unknown, lines: Quotable, what: string): Record<string, unknown>[] {
  return items(v).filter((x) => {
    if (quoted(str(x.quote), lines)) return true;
    ruleImpact({ stage: "read", rule: "read.unquoted", quote: str(x.quote), before: { [what]: x }, after: null, effect: "dropped" });
    return false;
  });
}

/** The weekday words of a sentence, as daysOf reads them ("thursdays", "weekends", "Mon-Fri"): format only. */
const WEEKEND = /\bweek ?ends?\b/i;
export const dayWordsIn = (quote: string): string[] => [...plainWords(quote).split(" ").filter((w) => /^(mon|tue|wed|thu|fri|sat|sun)/.test(w)).map((w) => w.slice(0, 3)),
  ...(WEEKEND.test(quote) ? ["Sat", "Sun"] : []), ...(/\bweek ?days?\b/i.test(quote) ? ["Mon-Fri"] : [])];
/** A person as saved, by the name, label or one of the nicknames Flock's facts list for them; else the word as written.
 *  Data only: the names the family and Flock gave, never a guess. */
export function personIn(tx: Db, word: string, household: unknown): string {
  const w = word.trim();
  const rows = tx.select().from(people_t).all().filter((p) => p.active !== 0);
  const saved = rows.find((p) => same(p.name, w) || (!!p.label && same(p.label, w)));
  if (saved) return saved.name;
  const nick = householdOf(household).people.filter((p) => p.nicknames.some((n) => same(n, w)) && rows.some((r) => same(r.name, p.name)));
  return nick.length === 1 ? nick[0].name : w;
}
const peopleIn = (tx: Db, v: unknown, household: unknown): string[] => uniq(strs(v).filter((p) => !isHouseWord(p)).map((p) => personIn(tx, p, household)));

/** Is a name someone saved (by name or label). */
const known = (tx: Db, name: string) => tx.select().from(people_t).all().some((p) => p.active !== 0 && (same(p.name, name) || (!!p.label && same(p.label, name))));
/** The one who-question about a person, keyed by them. */
export const whoAskOf = (name: string): NewAsk => ({ key: askKey("who", whoSubject(name)), text: `Just to check: who is ${name} to you, and is that the right spelling?`, kind: "who" });

/** A meal named as saved (whatever its capitals), else the name as written. */
const slotName = (db: Db, name: string): string => getSlot(db, name)?.name ?? name.trim();
const weekdays = (v: unknown): Weekday[] => daysOf(v);

/** One plate the read wrote as a template: each catalog kind a kind part (its sub-kind when the catalog has it; its first named
 *  dish unless it is a staple); a food of no kind the family's own dishes; another meal's dish a linked part. Null: no part. */
export function templateIn(x: Record<string, unknown>, from: string[]): MealTemplate | null {
  const parts = items(x.parts).flatMap((p): TemplatePart[] => {
    const dishes = strs(p.dishes).map(cap), words = str(p.words), kindWord = str(p.kind);
    if (str(p.from)) {
      const meal = from.find((m) => same(m, str(p.from)));
      if (!meal) return [];
      const k = kindWord ? catalogKind(kindWord) : null;
      return [{ from: meal, ...(k ? { kind: k.name } : {}), ...(k && str(p.sub) && catalogSub(k.name, str(p.sub)) ? { sub: catalogSub(k.name, str(p.sub))! } : {}) }];
    }
    const named = dishes.map((d) => matchDish(d)).find((m) => m?.by === "item");
    // A dish the catalog has is of its own kind, whatever kind the read gave it (Q2/Q8: "bisi bele bath" read as a Khichdi).
    const k = named && !same(named.kind, kindWord) ? catalogKind(named.kind) : kindWord && !same(kindWord, OWN) ? catalogKind(kindWord) : null;
    if (!k) { const own = dishes.length ? dishes : words ? [cap(words)] : kindWord && !same(kindWord, OWN) ? [cap(kindWord)] : []; return own.length ? [{ items: own }] : []; }
    const sub = k.subs.length > 1 ? (named && same(named.kind, k.name) && named.sub ? named.sub : catalogSub(k.name, str(p.sub))) : null;
    const dish = k.staple ? null : dishes.find((d) => !categoryName(d)) ?? null;
    // Their words for the part, kept for the messages: as said, else its dishes, else the kind.
    const said = (words || dishes.join(" or ") || k.name).toLowerCase();
    return [{ kind: k.name, ...(sub ? { sub } : {}), words: said, ...(dish ? { dish } : {}) }];
  });
  if (!parts.length) return null;
  // One day's example comes now and then (rarely), never pinned.
  const days = weekdays(x.days), share = frequencyOf(str(x.frequency) === "one_day" ? "rarely" : x.frequency);
  // `said`: their own words for how often, only when they said them (a one-day example's "rarely" is no words of theirs).
  return { parts, share, said: share || days.length ? str(x.often) || null : null, ...(days.length ? { days } : {}) };
}
/** A dish's name that is only a category's (a catalog kind or sub-kind with no one dish it means: "Upma", "Sabzi"): the part's
 *  words, never a library row (§5.3). Catalog data only. */
export function categoryName(name: string): boolean {
  const m = matchDish(name);
  return !!m && m.by !== "item" && !catalogKind(m.kind)?.staple && !bareDish(m.kind, m.sub);
}
/** The catalog item a dish's own name is: an item by its name, the one dish a kind's bare word means ("Dosa": Plain dosa), a
 *  staple's everyday item ("Rice"). Catalog data only; null for the family's own dish. */
export function itemOf(name: string, kind: string | null): string | null {
  const hit = catalogItem(name);
  if (hit) return !kind || same(hit.kind.name, kind) ? hit.item.name : null;
  const m = matchDish(name);
  if (!m || (kind && !same(m.kind, kind))) return null;
  return bareDish(m.kind, m.sub) ?? exactCatalogItem(undefined, name);
}
/** The dishes a plate names, each with its catalog place: one library row each at the meal (a category's word is none). */
function plateDishes(x: Record<string, unknown>): { name: string; kind: string | null; sub: string | null }[] {
  return items(x.parts).filter((p) => !str(p.from)).flatMap((p) => {
    const k = str(p.kind) && !same(str(p.kind), OWN) ? catalogKind(str(p.kind)) : null;
    const sub = k && k.subs.length > 1 ? catalogSub(k.name, str(p.sub)) : null;
    // A dish the catalog has is of its own kind (as templateIn: "bisi bele bath" read as a Khichdi is a Flavoured rice).
    return strs(p.dishes).map(cap).filter((d) => !k || !categoryName(d)).map((d) => {
      const m = matchDish(d);
      return m?.by === "item" && k && !same(m.kind, k.name) ? { name: d, kind: catalogKind(m.kind)?.name ?? m.kind, sub: m.sub ?? null } : { name: d, kind: k?.name ?? null, sub };
    });
  });
}

/** A rule as the read wrote it, in the store's shape; null when its kind is none of the store's. Format only. */
export function ruleIn(x: Record<string, unknown>, slots: string[]): RuleInput | null {
  const what = str(x.what) as RuleWhat;
  if (!(RULE_WHATS as readonly string[]).includes(what)) return null;
  // An avoid or a require of no food says nothing (a diet line is the profile's, never empty avoids per person).
  if ((what === "avoid" || what === "require" || what === "only") && !strs(x.items).length) return null;
  const list = (v: unknown) => (strs(v).length ? strs(v) : null);
  const meals = list(x.meals)?.map((m) => slots.find((s) => same(s, m)) ?? m) ?? null;
  const n = typeof x.per_meal === "number" ? Math.round(x.per_meal) : Number(str(x.per_meal)) || null;
  const hard = what !== "note" && x.hard !== false;
  const foods = list(x.items)?.map(tagOf) ?? null, to = str(x.to) || null, targets = targetsOf({ what, items: foods, targets: null });
  return { hard, what, targets: targets.length ? targets : null, gives: what === "swap" && hard && to ? resolveGives(to) : null, quote: str(x.quote), who: str(x.who) && !isHouseWord(str(x.who)) ? str(x.who) : null, slots: meals, days: weekdays(x.days).length ? weekdays(x.days) : null,
    items: foods, to, frequency: hard ? null : frequencyOf(x.frequency), per_meal: n && n > 0 ? n : null,
    fasting_food: Array.isArray(x.fasting_food) ? strs(x.fasting_food) : null, ...((FAST_KINDS as readonly unknown[]).includes(x.fast) ? { fast: x.fast as RuleInput["fast"] } : {}),
    ...(list(x.when_present) ? { when_present: list(x.when_present) } : {}),
    ...(DATE.test(str(x.from)) ? { from_date: str(x.from), to_date: DATE.test(str(x.until)) ? str(x.until) : str(x.from) } : {}),
    ...(str(x.occasion) ? { occasion: str(x.occasion) } : {}), ...(str(x.words) ? { words: str(x.words) } : {}),
    ...(strs(x.keeps).length ? { keeps: strs(x.keeps) } : {}) } as RuleInput;
}

// ── Applying it ──

/** A new dish's contents as the read gave them: its tags, and the goals it keeps. */
type Contents = { tags: string[]; keeps: string[] };

export type Applied = { saved: string[]; changed: string[]; asks: NewAsk[];
  /** The plates asked for on one planned day ("rajma chawal on Friday lunch"): planned there by update.ts. */ dayPlates: { date: string; meal: string; dishes: string[]; quote: string }[];
  /** A change of something saved (a correction): the Butler acknowledges it in a few words. */ corrected: boolean;
  /** The exceptions saved this pass: their planned days are planned again. */ exceptions?: Exception[];
  /** Dishes new at a meal that no catalog item answers and the read gave no contents for: read for them next. */ unread: { name: string; slot: string }[];
  apps?: { main: GroceryApp; fallback: GroceryApp | null }; subscriptions: { item: string; source: string; amount: number | null; unit: string | null; every_days: number | null }[] };
export type ApplyCtx = { by: string; changes: Change[]; lines: Quotable; household: unknown; after: boolean; first: boolean; saidOf: (quote: string) => unknown;
  /** Today (YYYY-MM-DD): a rule wholly in the past is no rule. */ today?: string };

/** The people Flock's household lists, saved when not yet (names only; an unnamed placeholder never eats at home); and the three
 *  main meals, there from the start. Structure only. */
export function seedHome(tx: Db, household: unknown, by: string, changes: Change[]): void {
  const all = tx.select().from(people_t).all();
  for (const p of householdOf(household).people.filter((x) => !isHouseWord(x.name))) {
    if (all.some((x) => same(x.name, p.name) || (!!x.label && same(x.label, p.name)))) continue;
    const row = tx.insert(people_t).values({ name: p.name, group: groupOf(p), active: 1, ...(p.relationship ? { relationship: p.relationship } : {}),
      ...(p.age !== undefined ? { age: p.age } : {}), ...(isUnnamedPlaceholder(p.name) ? { usually_home: 0 } : {}), updated_by: by }).returning().get();
    changes.push(["people", row.id, "insert", by]);
  }
  for (const name of SLOTS) if (!getSlot(tx, name)) upsertSlot(tx, { name, kind: "main", order: orderOf({ kind: "main", name, instead_of: null, after: null }, 0), active: true }, by, changes);
}

/** The meals the read adds, changes or removes. A new meal takes its place in the day (orderOf); a main meal is never removed. */
function applyMeals(tx: Db, v: unknown, ctx: ApplyCtx, out: Applied, carries: string[] = []): void {
  let addons = listSlots(tx, { all: true }).filter((s) => s.kind === "addon").length;
  for (const x of quotedItems(v, ctx.lines, "meal")) {
    const name = str(x.name), op = str(x.op), had = getSlot(tx, name);
    if (!name) continue;
    if (op === "remove") {
      if (!had || had.kind === "main") continue;
      // A box said to carry the meal made at home ("leo takes the same lunch we make at home") is that box as the meal, never
      // gone (Ravi round 10: the school tiffin removed, Leo counted at the home lunch).
      const main = replacedMeal(had, listSlots(tx));
      if (main && had.usual_people.length && had.usual_people.every((p) => carries.some((c) => same(c, p)))) {
        upsertSlot(tx, { name: had.name, templates: [{ parts: [{ from: main.name }], share: null, said: null }] }, ctx.by, ctx.changes);
        ruleImpact({ stage: "read", rule: "read.boxKept", quote: str(x.quote), before: "removed", after: `${main.name} as made`, effect: "changed" });
        continue;
      }
      upsertSlot(tx, { name: had.name, active: false }, ctx.by, ctx.changes);
      out.changed.push(`Removed ${had.name}.`);
      continue;
    }
    const kind: SlotKind = had?.kind === "main" ? "main" : x.kind === "addon" || x.kind === "custom" ? x.kind : had?.kind ?? "custom";
    const instead = SLOTS.find((m) => same(m, str(x.instead_of))) ?? null, after = SLOTS.find((m) => same(m, str(x.after))) ?? null;
    const skip = items(x.skip_days).flatMap((d) => (SKIPS as readonly string[]).includes(str(d.skip)) ? weekdays(d.day).map((day) => ({ day, skip: str(d.skip) as Skip })) : []);
    const order = !had ? orderOf({ kind, name, instead_of: instead, after }, kind === "addon" ? addons++ : 0) : instead ? orderOf({ kind, name, instead_of: instead, after }, 0) : undefined;
    try {
      upsertSlot(tx, { name: had?.name ?? name, kind, active: true,
        ...(kind === "addon" ? { addon_of: SLOTS.find((m) => same(m, str(x.addon_of))) ?? had?.addon_of ?? null } : {}),
        ...(x.usual_people !== undefined ? { usual_people: peopleIn(tx, x.usual_people, ctx.household) } : {}),
        ...(x.days !== undefined ? { days: weekdays(x.days) } : {}), ...(x.skip_days !== undefined ? { skip_days: skip } : {}),
        ...(x.extras !== undefined ? { extras: x.extras === true } : {}), ...(order === undefined ? {} : { order }) }, ctx.by, ctx.changes);
      (ctx.after ? out.changed : out.saved).push(had ? `${had.name} changed.` : `Added ${name}.`);
    } catch (e) { ruleImpact({ stage: "read", rule: "read.mealShape", quote: str(x.quote), before: x, after: String(e), effect: "dropped" }); }
  }
}

/** The plates the read adds, changes (by number) or removes, with each named dish a library row of its meal, placed. */
function applyPlates(tx: Db, v: unknown, contents: Map<string, Contents>, ctx: ApplyCtx, out: Applied): void {
  const byMeal = new Map<string, Record<string, unknown>[]>();
  for (const x of quotedItems(v, ctx.lines, "plate")) {
    const slot = getSlot(tx, str(x.meal));
    if (!slot) { ruleImpact({ stage: "read", rule: "read.noSuchMeal", quote: str(x.quote), before: x, after: null, effect: "dropped" }); continue; }
    byMeal.set(slot.name, [...(byMeal.get(slot.name) ?? []), x]);
  }
  const meals = listSlots(tx, { all: true }).map((s) => s.name);
  for (const [name, xs] of byMeal) {
    const slot = getSlot(tx, name)!;
    let templates: (MealTemplate | null)[] = [...(slot.templates ?? [])];
    const added: MealTemplate[] = [];
    for (const x of xs) {
      const n = Math.round(Number(x.n)) - 1, op = str(x.op);
      const t = op === "remove" ? null : templateIn(x, meals.filter((m) => !same(m, name)));
      if (op !== "remove" && !t) continue;
      if ((op === "change" || op === "remove") && n >= 0 && n < templates.length) templates[n] = t;
      else if (t) added.push(t);
      if (t) for (const d of plateDishes(x)) placeDish(tx, d, name, contents, ctx, out);
    }
    const next = [...templates.filter((t): t is MealTemplate => !!t), ...added];
    if (JSON.stringify(next) === JSON.stringify(slot.templates ?? [])) continue;
    // One plate the catalog cannot hold is dropped alone; the meal's other plates are kept (Q2/Q8: a whole lunch lost to one).
    const shapeOk = (t: MealTemplate) => !checkMealShape([t], { slot: name, slots: meals }).length;
    const kept = next.filter(shapeOk);
    if (kept.length < next.length) ruleImpact({ stage: "read", rule: "read.mealShape", quote: xs.map((x) => str(x.quote)).join(" / "), before: next.filter((t) => !shapeOk(t)),
      after: checkMealShape(next, { slot: name, slots: meals }).join("; "), effect: "dropped" });
    if (!kept.length || JSON.stringify(kept) === JSON.stringify(slot.templates ?? [])) continue;
    try {
      upsertSlot(tx, { name, templates: kept }, ctx.by, ctx.changes);
      (ctx.after ? out.changed : out.saved).push(`${name}: ${mealLine(kept)}.`);
    } catch (e) { ruleImpact({ stage: "read", rule: "read.mealShape", quote: xs.map((x) => str(x.quote)).join(" / "), before: kept, after: String(e), effect: "dropped" }); }
  }
}

/** A dish named on a plate, as a library row of its meal: its kind and sub-kind, the catalog item its name is, and its contents
 *  (the catalog's, else the read's; neither: read next). */
function placeDish(tx: Db, d: { name: string; kind: string | null; sub: string | null }, slot: string, contents: Map<string, Contents>, ctx: ApplyCtx, out: Applied): void {
  const had = getLibraryDish(tx, d.name, slot);
  const item = itemOf(d.name, d.kind), hit = item ? catalogItem(item) : null;
  const row = upsertLibrary(tx, { name: d.name, slot, kind: d.kind ?? had?.kind ?? hit?.kind.name ?? null, sub: d.sub ?? had?.sub ?? hit?.item.sub ?? null,
    catalog_item: item, ...(had ? {} : { origin: ctx.first ? "setup_named" as const : "family_added" as const, untried: false }) }, ctx.by, ctx.changes);
  const fromCatalog = catalogContents(row, item);
  const read = contents.get(dishKey(d.name));
  if (read?.keeps.length && !item) upsertLibrary(tx, { name: row.name, slot, keeps: read.keeps }, ctx.by, ctx.changes);
  if (fromCatalog) upsertLibrary(tx, { name: row.name, slot, ...fromCatalog }, ctx.by, ctx.changes);
  else if (read) upsertLibrary(tx, { name: row.name, slot, contains: uniq([...row.contains, ...read.tags]), contains_read: uniq([...row.contains_read, ...PLANNER_READ_TAGS]) }, ctx.by, ctx.changes);
  else if (!row.contains_read.length) out.unread.push({ name: row.name, slot });
}

/** Frequencies of now and then: a person's meal had only so is beside the family's meal, never in its place every day. */
const OCCASIONAL: readonly string[] = ["sometimes", "rarely", "fortnightly", "monthly", "1/week", "2/week", "3/week"];
/** The meals of one or a few people shaped by their plates, by structure only (Z3):
 *  - one in place of a main meal whose every plate is had only now and then ("curd rice when he's tired": sometimes) is an
 *    add-on of that meal: its days come from its shares and on the others they eat the family's meal;
 *  - one in place of a main meal with no plate of its own said is that meal as made (a box "similar to lunch"), never a meal
 *    with nothing to plan. */
function shapeOwnMeals(tx: Db, ctx: ApplyCtx, out: Applied): void {
  const slots = listSlots(tx);
  for (const s of slots.filter((x) => x.kind === "custom" && x.usual_people.length)) {
    const main = replacedMeal(s, slots);
    if (!main) continue;
    const ts = s.templates ?? [];
    // A box kept to its days (the school days) is had every one of them, whatever its options' shares; a meal of one phrase
    // said now and then ("when he's tired": sometimes), with no days of its own, is had only then.
    const phrases = new Set(ts.map((t) => `${t.share}|${plainWords(t.said ?? "")}`));
    if (!s.days.length && ts.length && ts.every((t) => !!t.share && OCCASIONAL.includes(t.share)) && phrases.size === 1) {
      upsertSlot(tx, { name: s.name, kind: "addon", addon_of: main.name, order: orderOf({ kind: "addon", name: s.name }, slots.filter((x) => x.kind === "addon").length) }, ctx.by, ctx.changes);
      ruleImpact({ stage: "read", rule: "read.occasionalOwnMeal", quote: s.name, before: { kind: "custom", instead_of: main.name }, after: { kind: "addon", addon_of: main.name }, effect: "changed" });
      continue;
    }
    if (ts.length) continue;
    // A box is the meal as made (a tiffin "similar to lunch"). A person's own meal at home in place of the family's exists
    // because it differs (V3: Thursday's "light dinner" after a fast): the meal's own bread or rice and its most usual side,
    // filled on its own, never a copy of the family's plate.
    const own = mealCategory(s, slots) === "tiffin" ? null : plainOwnPlate(main);
    const parts = own ?? [{ from: main.name }];
    out.saved.push(own ? `${s.name}: ${mealLine([{ parts }])}.` : `${s.name}: ${main.name.toLowerCase()} as made.`);
    upsertSlot(tx, { name: s.name, templates: [{ parts, share: null, said: null }] }, ctx.by, ctx.changes);
    ruleImpact({ stage: "read", rule: own ? "read.ownMealPlain" : "read.boxAsMade", quote: s.name, before: null, after: own ? parts : `${main.name} as made`, effect: "added" });
  }
}

/** A person's own plain plate of a meal: its bread or rice, from that meal, and the kind its plates have most beside it (a dal
 *  for a chapati-dal-or-sabzi dinner). Null when the meal has neither. Structure only. */
export function plainOwnPlate(main: Slot): TemplatePart[] | null {
  const kindParts = (main.templates ?? []).flatMap((t) => t.parts).filter((p): p is TemplatePart & { kind: string } => !isItemsPart(p) && !isLinkedPart(p) && !!(p as { kind?: string }).kind);
  const staple = kindParts.find((p) => catalogKind(p.kind)?.staple)?.kind ?? null;
  const counts = new Map<string, number>();
  for (const p of kindParts.filter((x) => !catalogKind(x.kind)?.staple)) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const side = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const parts: TemplatePart[] = [...(staple ? [{ from: main.name, kind: staple }] : []), ...(side ? [{ kind: side, words: side.toLowerCase() }] : [])];
  return parts.length ? parts : null;
}

/** A dish of theirs at a meal in its category, on no plate as its own (one day's example: never pinned); how often one dish comes;
 *  a dish gone from a meal. */
function applyDishes(tx: Db, v: unknown, contents: Map<string, Contents>, ctx: ApplyCtx, out: Applied): void {
  for (const x of quotedItems(v, ctx.lines, "dish")) {
    const slot = getSlot(tx, str(x.meal)), name = cap(str(x.name));
    if (!slot || !name) continue;
    if (str(x.op) === "remove") { if (removeLibrary(tx, name, slot.name, ctx.by, ctx.changes)) out.changed.push(`Removed ${name} at ${slot.name.toLowerCase()}.`); continue; }
    if (str(x.op) === "add") {
      const k = str(x.kind) && !same(str(x.kind), OWN) ? catalogKind(str(x.kind)) : null;
      if (!k || !categoryName(name)) placeDish(tx, { name, kind: k?.name ?? null, sub: k && k.subs.length > 1 ? catalogSub(k.name, str(x.sub)) : null }, slot.name, contents, ctx, out);
    }
    const days = weekdays(x.days), frequency = frequencyOf(x.frequency);
    if (!frequency && !days.length) continue;
    upsertLibrary(tx, { name: getLibraryDish(tx, name, slot.name)?.name ?? cap(name), slot: slot.name, frequency, days: days.length ? days : null, said: str(x.often) || str(x.quote) },
      ctx.by, ctx.changes);
    (ctx.after ? out.changed : out.saved).push(`${cap(name)} at ${slot.name.toLowerCase()}: ${str(x.often) || str(x.quote)}`);
  }
}

/** A new avoid held on some dates or an occasion ("no meat in Navratri"): the people's half saves it (update.ts saveRead), with
 *  the visitors it may wait for; every other rule is the household's. Shape only. */
export function splitDated(rules: Record<string, unknown>[]): { dated: Record<string, unknown>[]; rest: Record<string, unknown>[] } {
  const isDated = (x: Record<string, unknown>) => str(x.op) === "add" && !str(x.id) && str(x.what) === "avoid" && (DATE.test(str(x.from)) || !!str(x.occasion));
  return { dated: rules.filter(isDated).map((x) => ({ who: str(x.who) || null, avoid: strs(x.items), from: str(x.from), to: str(x.until), occasion: str(x.occasion), quote: str(x.quote) })),
    rest: rules.filter((x) => !isDated(x)) };
}

/** The family's own rules the read adds, changes (by id) or removes (by id). */
function applyRules(tx: Db, v: unknown, ctx: ApplyCtx, out: Applied): void {
  const slots = listSlots(tx, { all: true }).map((s) => s.name), saved = listRules(tx).filter((r) => !r.source);
  for (const x of quotedItems(v, ctx.lines, "rule")) {
    const op = str(x.op), had = str(x.id) ? saved.find((r) => r.id === str(x.id)) : undefined;
    if (op === "remove") { if (had && removeRule(tx, had.id, ctx.by, ctx.changes)) out.changed.push(`Removed: ${had.quote}.`); continue; }
    const r0 = ruleIn(x.starts && ctx.today ? { ...x, ...(({ from, to }) => ({ from, until: to }))(saidDates(x, ctx.today)) } : x, slots);
    if (!r0) continue;
    // A rule's days are only the days its own words say (Z4: "no rice at night" saved for Saturday, from the sentence after it).
    // A fast with no day, date or occasion is never every day (round 15 audit: "somvar ka vrat" lost its day): it waits as a
    // note, its day asked once. Days come from the read's field, never a word list.
    if (r0.what === "fasting" && !r0.days?.length && !r0.from_date && !r0.occasion) {
      ruleImpact({ stage: "read", rule: "read.fastNoDay", quote: r0.quote, before: "fasting every day", after: "a note, its day asked", effect: "changed" });
      out.asks.push({ key: askKey("fast", `${r0.who ?? "house"} day`), text: `Which day is ${r0.who ? `${r0.who}'s` : "the"} fast?`, kind: "fast" });
      Object.assign(r0, { what: "note", hard: false, fast: undefined, words: r0.words ?? "keeps a fast" });
    }
    // A dated rule wholly past is none (W2: Karva Chauth saved for a date already gone).
    if (ctx.today && r0.to_date && r0.to_date < ctx.today) { ruleImpact({ stage: "read", rule: "read.pastDate", quote: r0.quote, before: { from: r0.from_date, to: r0.to_date }, after: null, effect: "dropped" }); continue; }
    // A fast of an occasion with no date said (a yearly Karva Chauth) is a note of it, never a fasting rule with no day.
    if (r0.what === "fasting" && r0.occasion && !r0.from_date) {
      ruleImpact({ stage: "read", rule: "read.occasionFastNote", quote: r0.quote, before: "fasting", after: "note", effect: "changed" });
      Object.assign(r0, { what: "note", hard: false, slots: null, days: null, fast: undefined, fasting_food: null, words: r0.words ?? `fasts on ${r0.occasion}` });
    }
    const r = { ...r0, who: r0.who ? personIn(tx, r0.who, ctx.household) : null, ...(r0.when_present ? { when_present: peopleIn(tx, r0.when_present, ctx.household) } : {}) };
    // A rule of someone not saved is never dropped (X1) and makes no person: it is the house's, their word kept in its words,
    // and who they are is asked once only when it is a must (a hard rule kept from everyone).
    if (r.who && !known(tx, r.who)) unknownWho(r, out);
    if (had) updateRule(tx, had.id, { ...r, said: ctx.saidOf(r.quote) } as Partial<RuleInput>, ctx.by, ctx.changes);
    else addRule(tx, { ...r, said: ctx.saidOf(r.quote) } as RuleInput, ctx.by, ctx.changes);
    (ctx.after ? out.changed : out.saved).push(`${r.who ?? "Everyone"}: ${r.quote}`);
  }
}

/** A rule whose `who` is no one saved, as the house's: its words say who it is for. Logged; a hard one asks who they are once. */
function unknownWho(r: RuleInput, out: Applied): void {
  const who = r.who!;
  ruleImpact({ stage: "read", rule: "read.ruleWhoUnknown", quote: r.quote, before: who, after: "house", effect: "changed" });
  Object.assign(r, { who: null, words: `${r.words ?? r.quote} (for ${who})` });
  if (r.hard) out.asks.push(whoAskOf(who));
}

/** The exceptions to their week the read adds, changes (by id) or removes (by id), their dates worked out from today; someone
 *  sick has a light-food note those days (a should, never a hard rule). Each is reported; the ones touched (before and after a
 *  change) have their planned days planned again. */
function applyExceptions(tx: Db, v: unknown, ctx: ApplyCtx & { today: string }, out: Applied): void {
  const saved = listExceptions(tx), touched: Exception[] = [], put: Exception[] = [];
  quotedItems(v, ctx.lines, "exception").forEach((x, i) => {
    const op = str(x.op) || "add", had = str(x.id) ? saved.find((e) => e.id === str(x.id)) : undefined;
    if (op === "remove") { touched.push(...removeExceptions(tx, had ? [had.id] : [], ctx.by, ctx.changes as never)); if (had) out.changed.push(`Removed: ${exceptionLine(had)}.`); return; }
    const e = exceptionIn(x, saidDates(x, ctx.today), had?.id ?? `ex-${Date.now()}-${i}`);
    if (!e) { ruleImpact({ stage: "read", rule: "read.exceptionShape", quote: str(x.quote), before: x, after: null, effect: "dropped" }); return; }
    put.push({ ...e, who: e.who ? e.who.map((p) => personIn(tx, p, ctx.household)) : null });
    if (had) touched.push(had);
  });
  const now = saveExceptions(tx, put, ctx.by, ctx.changes as never);
  for (const e of now) (ctx.after ? out.changed : out.saved).push(`${exceptionLine(e)}.`);
  for (const e of now.filter((x) => x.kind === "sick" && x.who?.length)) for (const who of e.who!)
    addRule(tx, { hard: false, what: "note", who, words: "light food", slots: e.meals, from_date: e.from ?? null, to_date: e.to ?? null, days: e.days ?? null, quote: e.quote } as RuleInput, ctx.by, ctx.changes);
  out.exceptions = [...touched, ...now];
}

/** The cooks the read adds, changes or removes; the house's one cook kept beside the list (the status and older readers). */
function applyCooks(tx: Db, v: unknown, ctx: ApplyCtx, out: Applied): void {
  const xs = quotedItems(v, ctx.lines, "cook");
  if (!xs.length) return;
  for (const x of xs) {
    const all = listCooks(tx), name = str(x.name) || null;
    const had = name ? all.find((c) => !!c.name && same(c.name, name)) ?? (all.length === 1 && !all[0].name ? all[0] : undefined) : all.length === 1 ? all[0] : undefined;
    if (str(x.op) === "remove") {
      if (!had?.id) continue;
      tx.delete(cooks_t).where(eq(cooks_t.id, had.id)).run();
      ctx.changes.push(["cooks", had.id, "delete", ctx.by]);
      out.changed.push(`${had.name ?? "The cook"}: no longer cooks.`);
      continue;
    }
    const visits = items(x.visits).map((y) => ({ days: weekdays(y.days), ...(/^\d{2}:\d{2}$/.test(str(y.at)) ? { at: str(y.at) } : {}), meals: strs(y.meals).map((m) => slotName(tx, m)) }));
    const cook: Cook = { ...(had?.id ? { id: had.id } : {}), name: name ?? had?.name ?? null, visits, makes: strs(x.makes), words: str(x.words) || null, said: ctx.saidOf(str(x.quote)) as Cook["said"] };
    const c = saveCook(tx, cook, ctx.by, ctx.changes);
    (ctx.after ? out.changed : out.saved).push(`${c.name ?? "The cook"}${c.visits.length ? `: ${c.visits.map((y) => [y.meals.join(" and ").toLowerCase(), y.at ?? ""].filter(Boolean).join(" at ")).filter(Boolean).join("; ")}` : ""}`);
    if (str(x.time_limit)) tx.update(house_t).set({ cook_time_limit: str(x.time_limit) }).where(eq(house_t.id, getHouse(tx).id)).run();
  }
  syncHouseCook(tx, ctx);
}
/** The house's one cook (name, days, visits) as the cooks list says it now: the first cook's. */
function syncHouseCook(tx: Db, ctx: ApplyCtx): void {
  const c = listCooks(tx)[0], h = getHouse(tx);
  const days = c ? uniq(c.visits.flatMap((v) => v.days)) : [];
  const visits = c?.visits.map((v) => ({ ...(v.at ? { at: v.at } : {}), ...(v.meals.length ? { meals: v.meals } : {}) })).filter((v) => v.at || v.meals) ?? [];
  tx.update(house_t).set({ cook_name: c?.name ?? null, cook_days: c ? JSON.stringify(days.length ? WEEKDAYS.filter((d) => days.includes(d)) : [...WEEKDAYS]) : null,
    cook_arrival: visits.length ? JSON.stringify(visits) : null, ...(c ? {} : { cook_time_limit: null }), updated_at: new Date().toISOString(), updated_by: ctx.by }).where(eq(house_t.id, h.id)).run();
  ctx.changes.push(["house", h.id, "update", ctx.by]);
}

/** What the setup state keeps beside the rows: who of the family cooks on the cook's days off, where each one away has lunch, and
 *  each meal's plates in words (the status reads these). */
function applyState(tx: Db, json: Record<string, unknown>, ctx: ApplyCtx, out: Applied): void {
  const h = getHouse(tx);
  let state: Partial<SetupState> = {};
  try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
  const fc: FamilyCook[] = quotedItems(json.family_cooks, ctx.lines, "family_cook").filter((x) => str(x.person)).map((x) => ({ person: personIn(tx, str(x.person), ctx.household), days: weekdays(x.days), quote: str(x.quote) }));
  const wl: WeekdayLunch[] = quotedItems(json.weekday_lunch, ctx.lines, "weekday_lunch").flatMap((x) => ["away", "carries", "home"].includes(str(x.lunch)) && str(x.person)
    ? [{ person: personIn(tx, str(x.person), ctx.household), lunch: str(x.lunch) as WeekdayLunch["lunch"], quote: str(x.quote) }] : []);
  for (const f of fc) (ctx.after ? out.changed : out.saved).push(`${f.person} cooks ${f.days.join(", ") || "some days"}.`);
  // A child who carries the home lunch (to school) has their box (invariant (b), round 14: "she's at school but her lunch is
  // packed from home" made no box and she was counted at the home lunch): the lunch as made, on weekdays.
  for (const w of wl.filter((x) => x.lunch === "carries")) ensureBox(tx, w.person, ctx, out);
  const meals = Object.fromEntries(listSlots(tx).filter((s) => s.templates?.length).map((s) => [s.name, mealLine(s.templates!)]));
  const kitchen = uniq([...(state.kitchen ?? []), ...strs(json.kitchen).map((c) => c.toLowerCase())]);
  const next = { ...state, kitchen, family_cooks: [...(state.family_cooks ?? []).filter((x) => !fc.some((y) => same(y.person, x.person))), ...fc],
    weekday_lunch: [...(state.weekday_lunch ?? []).filter((x) => !wl.some((y) => same(y.person, x.person))), ...wl], meals, asks: state.asks ?? [] };
  tx.update(house_t).set({ setup_state: JSON.stringify(next), cuisines: JSON.stringify(cuisinesOf(kitchenDishes(tx), kitchen)), updated_at: new Date().toISOString(), updated_by: ctx.by })
    .where(eq(house_t.id, h.id)).run();
  ctx.changes.push(["house", h.id, "update", ctx.by]);
}

/** A child's box of the home lunch, when they have none: `<name>'s lunch box`, in place of Lunch on weekdays, the lunch as made.
 *  An adult who carries the home lunch stays counted at it (it is cooked for them). Logged. */
export function ensureBox(tx: Db, person: string, ctx: Pick<ApplyCtx, "by" | "changes" | "after">, out: Pick<Applied, "saved" | "changed">): void {
  const row = tx.select().from(people_t).all().find((p) => same(p.name, person));
  if (!row || row.group !== "child") return;
  const slots = listSlots(tx), lunch = slots.find((s) => s.kind === "main" && same(s.name, "Lunch"));
  if (!lunch || slots.some((s) => s.kind === "custom" && s.usual_people.some((p) => same(p, person)) && replacedMeal(s, slots) === lunch)) return;
  const name = `${row.name}'s lunch box`;
  upsertSlot(tx, { name, kind: "custom", order: lunch.order + INSTEAD_STEP, usual_people: [row.name], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], active: true,
    templates: [{ parts: [{ from: lunch.name }], share: null, said: null }] }, ctx.by, ctx.changes);
  (ctx.after ? out.changed : out.saved).push(`Added ${name}.`);
  ruleImpact({ stage: "read", rule: "invariant.box", quote: person, before: "carries the home lunch, no box", after: name, effect: "added" });
}

/** The kinds of question the read may ask during setup: what blocks the first plan (a plate: only the base of a meal told
 *  without one, as the prompt allows). */
export const SETUP_ASK_KINDS: readonly AskKind[] = ["who", "box", "allergy", "fast", "health", "plate"];
/** A who-question's subject: the person, never its wording ("nana's name", "your nana": nana), so one person is one question. */
export const whoSubject = (about: string): string => plainWords(about).replace(/^(?:your|my|our|the) /, "").replace(/s? name$/, "").replace(/ s$/, "").trim();
/** The read's questions as kept: each by its kind and what it is about, so one question is asked once, whatever its words. */
export function readAsks(v: unknown): NewAsk[] {
  const kinds: AskKind[] = ["who", "box", "word", "plate", "fast", "allergy", "health", "visit", "fallback"];
  return items(v).flatMap((x) => {
    const kind = kinds.find((k) => k === str(x.kind)) ?? "fallback", text = str(x.text), about = str(x.about) || text;
    return text ? [{ key: askKey(kind, kind === "who" ? whoSubject(about) : about), text, kind }] : [];
  });
}

/** The questions code finds from what is saved, not from words: a fast with nothing said of its food (not total), and an allergy
 *  kept to one person that the house has not taken on. Each by its key (asked once). */
export function storeAsks(db: Db): NewAsk[] {
  const out: NewAsk[] = [];
  const house = listProfiles(db).find((p) => same(p.who, "house"));
  for (const r of listRules(db)) if (r.what === "fasting" && r.who && r.fast !== "total" && !r.fasting_food?.length) {
    const when = r.days?.length && r.days.length < 7 ? `the ${r.days.join(", ")} fast` : "a fasting day";
    out.push({ key: askKey("fast", `${r.who} ${r.days?.join(" ") ?? ""}`), text: `What does ${r.who} eat on ${when}?`, kind: "fast" });
  }
  // A note of an occasion (a yearly fast) waits for its day to be said; it is never asked about (W2).
  for (const r of listRules(db)) if (r.occasion && !r.from_date && !r.when_present?.length && r.what !== "note")
    out.push({ key: askKey("visit", r.occasion), text: `When is ${r.occasion} this time? I'll plan for it on those dates.`, kind: "visit" });
  for (const p of listProfiles(db)) if (!same(p.who, "house")) for (const a of p.allergies ?? []) {
    if (house?.allergies?.some((x) => x.tag === a.tag)) continue;
    const food = a.tag.replace(/_/g, " ");
    out.push({ key: askKey("allergy", `${p.who} ${food}`), text: `Do you cook everything without ${food}, or only ${p.who}'s food?`, kind: "allergy" });
  }
  return out;
}

/** The read's household half (meals, plates, dishes, rules, cooks, the state's lists) applied inside the update's transaction,
 *  after the people's half (update.ts saveRead: people, profiles, stays, dated rules). Returns what changed and what is left to
 *  do outside the transaction (contents to read, apps and subscriptions to save through their routes). */
export function applyHousehold(tx: Db, json: Record<string, unknown>, ctx: ApplyCtx): Applied {
  const out: Applied = { saved: [], changed: [], asks: [], unread: [], subscriptions: [], dayPlates: [], corrected: false };
  const contents = new Map<string, Contents>(items(json.contains).map((c) => [dishKey(str(c.dish)), { tags: strs(c.tags).map(tagOf), keeps: strs(c.keeps) }]));
  applyMeals(tx, json.meals, ctx, out, items(json.weekday_lunch).filter((w) => str(w.lunch) === "carries").map((w) => str(w.person)));
  applyPlates(tx, json.plates, contents, ctx, out);
  shapeOwnMeals(tx, ctx, out);
  applyDishes(tx, json.dishes, contents, ctx, out);
  applyRules(tx, json.rules, ctx, out);
  applyCooks(tx, json.cooks, ctx, out);
  applyState(tx, json, ctx, out);
  const apps = isObject(json.apps) && quoted(str(json.apps.quote) || str(json.apps.main), ctx.lines) ? json.apps : null;
  const main = apps ? appOf(str(apps.main)) : null, fallback = apps ? appOf(str(apps.fallback)) : null;
  if (main) out.apps = { main, fallback: fallback && fallback !== main ? fallback : null };
  const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : null);
  out.subscriptions = quotedItems(json.subscriptions, ctx.lines, "subscription").map((s) => ({ item: str(s.item), source: str(s.source), amount: num(s.amount), unit: str(s.unit) || null,
    every_days: num(s.every_days) })).filter((s) => s.item);
  if (ctx.today) applyExceptions(tx, json.exceptions, { ...ctx, today: ctx.today }, out);
  out.dayPlates = quotedItems(json.day_plates, ctx.lines, "day_plate").filter((x) => DATE.test(str(x.date)) && getSlot(tx, str(x.meal)) && strs(x.dishes).length)
    .map((x) => ({ date: str(x.date), meal: getSlot(tx, str(x.meal))!.name, dishes: strs(x.dishes), quote: str(x.quote) }));
  out.corrected = ["meals", "plates", "dishes", "rules", "cooks", "people", "exceptions"].some((k) => items(json[k]).some((x) => (str(x.op) === "change" || str(x.op) === "remove" || !!str(x.was)) && quoted(str(x.quote), ctx.lines)));
  if (isObject(json.roles) && quoted(str(json.roles.quote), ctx.lines)) {
    const known = tx.select().from(people_t).all().filter((p) => p.active !== 0).map((p) => p.name);
    const given = { ...(strs(json.roles.decides).length ? { decides: matchPeople(strs(json.roles.decides).filter((n) => !isHouseWord(n)), known) } : {}),
      ...(strs(json.roles.shops).length ? { shops: matchPeople(strs(json.roles.shops).filter((n) => !isHouseWord(n)), known) } : {}) };
    if (Object.keys(given).length) (ctx.after ? out.changed : out.saved).push(rolesSaid(saveRoles(tx, given, ctx.by, ctx.changes)));
  }
  // During setup only what blocks the plan is asked (who someone is, a box, an allergy, a health need, a fast, a meal's missing
  // base); a dish or word is settled through the plan's feedback (owner, X3).
  // After setup a visit's dates too; a dish or word question never (the plan and its feedback settle those: Y3).
  out.asks = [...out.asks, ...readAsks(json.asks).filter((a) => SETUP_ASK_KINDS.includes(a.kind) || (ctx.after && a.kind === "visit"))];
  return out;
}

export type { Rule, Slot };
