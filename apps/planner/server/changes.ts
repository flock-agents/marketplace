// Later changes (docs/slot-model-spec.md §6) and the answer to the next-day question (§5.7): the operations the agent calls
// when the family changes something after setup, and the Week page's own edits through the same routes. The model reads the
// family's words (the agent, before calling); code checks and writes. A change re-plans only the slot-days it touches, with
// the plan's own steps and checks (makePlan's `only`), and never a slot-day the family edited or said was made. No re-plan
// cap: the app's daily model budget is the guard.
//
//   set_slot        { name, kind?, addon_of?, usual_people?, days?, skip_days?, order?, remove? }
//   set_slot_day    { date, slot, people?, add_people?, remove_people?, guests?, occasion?, new_dishes_allowed?, skip?, dishes? }
//   add_dish        { name, slot, frequency?, days?, quote?, link? }   (nothing read: the next plan reads it with the rest)
//   set_rule        { id?, hard?, what?, who?, slots?, days?, items?, to?, frequency?, per_meal?, fast?, fasting_food?, when_present?, quote?, remove? }
//                   saved and answered at once, no model call: the meals it may change come back as `stale`, planned again
//                   once all of the family's changes are in by make_plan { meals: stale } (POST /api/plan/meals)
//   set_setting     { new_dishes_per_week }
//   record_made     { date, slot, dishes }
//   record_feedback { date, slot, dish, made, liked?, again?, who?, quote? }, or before it is cooked { date, slot, dish, answer: ok | swap | dont_like, who?, quote? },
//                   or to the plan's check question { date, slot, dish, who, answer: fits | not_for }
import type { Requirement } from "./requirements";
import { tierOf } from "./modelTiers";
import type { Context, Hono } from "hono";
import { asc, eq, gte } from "drizzle-orm";
import { people as people_t, slot_dishes, slot_days } from "./db/schema";
import { ALLERGY_SEVERITIES, FAST_KINDS, STRENGTHS, type AllergySeverity, type Strength, NEW_DISHES_CHOICES, RULE_WHATS, SKIPS, SLOT_KINDS, SLOT_ORDER, SLOTS, UNTRIED_MAX_OFFERS, type FeedbackKind, type RuleWhat, type Skip, type SlotKind } from "./db/constants";
import { addDays, mondayOf, todayStr, weekdayLong, weekdayOf, type Weekday } from "./dates";
import { dishKey } from "./dishText";
import { ruleImpact } from "./ruleImpact";
import { dateOf, flag } from "./meals";
import { joinChanges, type ChangeText, replyMessage } from "./messages";
import { homePeople, isObject, name, names, refuse, weekdays, words, writeRoutes, type Db, type Emit } from "./family";
import { READ_MAX_TOKENS, type ModelCall } from "./model";
import { INGREDIENT_SCHEMA, INGREDIENT_SYSTEM, ingredientsFrom, makePlan, OP_BUDGET_MS, type MakePlanResult } from "./makePlan";
import { platformPeers, presentAt, ruleHolds, slotDayKey, type PlanDay } from "./planDays";
import { proposeRule, recordFeedback } from "./feedback";
import { closest } from "./agentOps";
import { isHouseWord } from "./profiles";
import { resolveGives, resolveTarget, targetsFor } from "./targets";
import { isLinkedPart, prepOf, type MealTemplate } from "./kinds";
import { canonTag, checkSlot, forbidden, notFor, readFor, ruleBreaks, ruleUnknowns, slotFacts, type Week } from "./planChecks";
import { containsRead, frequencyOf } from "./setup";
import { markFeedback, markMeal, savePlan } from "./route/savePoint";
import { scopeOf, type MealRef, type ScopeKind } from "./route/scope";
import { addRule, commit, getLibraryDish, getSlot, getSlotDay, listLibrary, listRules, listSlotDays, listSlots, newDishesPerWeek, recent, removeRule,
  removeSlot, slotHistory, updateLibraryByName, updateRule, upsertLibrary, upsertSlot, type Guest, type Rule, type RuleInput, type Slot,
  type Change, type SlotDay, type SlotDishInput } from "./slotStore";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
/** feedback_asked once the family answered the next-day question for a placement (1: asked, not answered). */
export const FEEDBACK_ANSWERED = 2;
/** A contains read made inside an operation: well inside Flock's wait for it. */
const CONTAINS_BUDGET_MS = 90_000;

export type ChangeDeps = { db: Db; emit: Emit; model: ModelCall; basePath: string; now: () => Date; platform?: () => unknown;
  sqlite?: { query: (q: string) => { get: () => unknown } }; log?: (line: string) => void };
/** A meal to plan again; `noted`: what code noticed that made it one (findings for the choice: the model keeps or changes it). */
type Target = { date: string; slot: string; noted?: string[] };
/** A meal a rule change may have changed: it fails a rule now (`fails`), a fast holds or held there (`fast`), or a dish of it
 *  was never read for the rule (`check`: read first, planned again only if it then fails). */
export type Stale = Target & { why: "fails" | "fast" | "check" };
/** What a re-plan answers beside the change: the slot-days planned again, the message to send, its check question (asked), or why it could not. */
export type Replanned = { replanned: Target[]; message?: string; send_to?: string[]; unmet?: string[]; asked?: string[]; planned?: false; say?: string;
  /** The points of the family's message given (`points`), each met or not by the plan as saved. */ points?: { id: string; met: boolean; why: string }[];
  /** What the message is made of, for a caller joining several changes into one message. */ change?: ChangeText };

// ── Re-planning only what a change touches ──

/** The slot-days a re-plan may touch: dated today or later, not edited by the family, not said to be made. */
export const replannable = (d: SlotDay, today: string) => !!d.date && d.date >= today && !d.edited && d.status !== "confirmed";
/** The Mondays of the weeks planned from today on. */
function plannedWeeks(db: Db, today: string): string[] {
  const dates = db.select({ date: slot_days.date }).from(slot_days).where(gte(slot_days.date, today)).all().map((r) => r.date!).filter(Boolean);
  return uniq(dates.map(mondayOf)).sort();
}

/** Plan these slot-days again, week by week, with the plan's steps and checks (makePlan `only`). Nothing to do: nothing asked. */
/** `onlyChanged`: a meal planned again to the very dishes it had is left out of the message (a change the family's words made
 *  elsewhere, owner 29 Nov: say plainly what changed); a change they asked of a meal is always said. */
/** `scope`: what the change is (route/scope.ts) and why; its meals are the targets, week by week. */
export async function replan(deps: ChangeDeps, targets: Target[], opts: { scope: { kind: ScopeKind; why: string }; onlyChanged?: boolean; without?: Map<string, string[]>; settle?: boolean | "whole";
  /** Meals of the targets kept as saved unless the plan's loop finds them failing (makePlan check). */ check?: Target[];
  /** What the family's message asks, point by point: requirements of this re-plan (makePlan points). */ points?: Requirement[] }): Promise<Replanned> {
  // The meals only checked are in the scope too (kept unless they fail).
  targets = [...targets, ...(opts.check ?? [])];
  // Only days the plan holds already (Q5: a meal changed re-planned the week after the plan's last day too): a day with no
  // meal saved is planned with its week, never by a change.
  const dates = targets.map((t) => t.date).sort();
  const planned = new Set(dates.length ? listSlotDays(deps.db, { from: dates[0], to: dates[dates.length - 1] }).map((d) => d.date) : []);
  const list = targets.filter((t, i) => planned.has(t.date) && targets.findIndex((x) => x.date === t.date && same(x.slot, t.slot)) === i).map(({ date, slot }) => ({ date, slot }));
  if (targets.some((t) => !planned.has(t.date))) ruleImpact({ stage: "update", rule: "changes.replanPlannedOnly", quote: "", before: uniq(targets.map((t) => t.date)), after: uniq(list.map((t) => t.date)), effect: "rescoped" });
  if (!list.length) return { replanned: [] };
  const today = todayStr(deps.now());
  const out: Replanned = { replanned: [] };
  const changes: ChangeText[] = [], unmet: string[] = [], asked: string[] = [];
  let sendTo: string[] = [];
  for (const week of uniq(list.map((t) => mondayOf(t.date))).sort()) {
    const only = list.filter((t) => mondayOf(t.date) === week);
    const plateOf = (date: string, slot: string) => JSON.stringify(listSlotDays(deps.db, { from: date, to: date }).find((d) => same(d.slot, slot))?.dishes.map((x) => x.dish) ?? []);
    const was = new Map(only.map((t) => [`${weekdayLong(t.date)} ${t.slot}`.toLowerCase(), plateOf(t.date, t.slot)]));
    const whys = new Map(only.map((t) => [slotDayKey(t.date, t.slot), uniq(targets.filter((x) => x.date === t.date && same(x.slot, t.slot)).flatMap((x) => x.noted ?? []))] as const).filter(([, w]) => w.length));
    const r: MakePlanResult = await makePlan({ db: deps.db, emit: deps.emit, model: deps.model, weekStart: week, today, basePath: deps.basePath, ...(whys.size ? { why: whys } : {}),
      budgetMs: OP_BUDGET_MS, scope: scopeOf(opts.scope.kind, only, opts.scope.why), without: opts.without, settle: opts.settle,
      ...(opts.check?.length ? { check: new Set(opts.check.map((t) => slotDayKey(t.date, t.slot))) } : {}), ...(opts.points?.length ? { points: opts.points } : {}), peers: deps.platform ? platformPeers(deps.platform()) : undefined, sqlite: deps.sqlite, log: deps.log });
    // No one eats there now (a fast took the meal's one person off): its slot-day went, nothing else to plan in that week.
    if (!r.ok && r.reason === "no_meals") { out.replanned.push(...only); continue; }
    if (!r.ok) return { ...out, planned: false, say: r.say };
    out.replanned.push(...only);
    if (r.points) out.points = [...(out.points ?? []), ...r.points];
    if (r.change) {
      const meals = r.change.meals.filter((m) => !opts.onlyChanged || was.get(m.label.toLowerCase()) !== JSON.stringify(m.dishes.map((x) => x.name)));
      if (meals.length || r.change.unmet.length || r.change.new_dishes.length || r.change.question) changes.push({ ...r.change, meals });
    }
    sendTo = r.send_to;
    unmet.push(...(r.unmet ?? []));
    asked.push(...(r.asked ?? []));
  }
  // The weeks' changes said as one message.
  const change = joinChanges(changes);
  return { ...out, ...(change ? { message: replyMessage({ kind: "change", text: change }), change } : {}), send_to: sendTo, ...(unmet.length ? { unmet: uniq(unmet) } : {}), ...(asked.length ? { asked } : {}) };
}

/** The dishes the family swapped out of a meal for theirs, kept as feedback (with their words, when said); a dish the planner
 *  suggested is not suggested again (round 12: shahi paneer swapped on Thursday came back on Sunday). Answers the question a
 *  dish turned down often enough raises (proposeRule). */
export function keepSwappedOut(tx: Db, o: { date: string; slot: string; out: string[]; to: string | null; who?: string | null; quote?: string | null }, by: string, ch: Change[]): ReturnType<typeof proposeRule> {
  recordFeedback(tx, o.out.map((dish) => ({ date: o.date, slot: o.slot, dish, kind: "swapped" as const, to: o.to, who: o.who ?? null, quote: o.quote ?? null })), by, ch);
  for (const dish of o.out) if (listLibrary(tx, { names: [dish] }).some((r) => r.origin === "planner_suggested" || r.suggested))
    updateLibraryByName(tx, dish, { untried: 1, offers: UNTRIED_MAX_OFFERS }, by, ch);
  return proposeRule(tx, o.out, by, ch);
}

// ── What was sent, checked ──

/** The names a list gives, less a household word ("everyone", "the family"): that is the whole house, no one person. */
const personWords = (v: unknown, what: string): string[] => names(v, what).filter((n) => !isHouseWord(n));
const people = (db: Db): string[] => db.select().from(people_t).orderBy(asc(people_t.created_at)).all().filter((p) => p.active !== 0).map((p) => p.name);
/** Names of people at home, as saved (any capitals); `others`: a visitor's name may be anything. */
function personNames(db: Db, v: unknown, what: string, others = false): string[] {
  const all = people(db);
  return personWords(v, what).map((n) => all.find((p) => same(p, n)) ?? (others ? n : refuse(`${what}: ${n} is not one of the people at home (${all.join(", ") || "none saved"})`)));
}
function slotNamed(db: Db, v: unknown, what = "slot"): Slot {
  const n = name(v, what);
  const s = getSlot(db, n);
  if (!s || !s.active) refuse(`${what}: ${n} is not one of the meals (${listSlots(db).map((x) => x.name).join(", ") || "none saved"})`);
  return s!;
}
const skipOf = (v: unknown, what: string): Skip | null => (v === null ? null : (SKIPS as readonly unknown[]).includes(v) ? v as Skip : refuse(`${what} must be one of: ${SKIPS.join(", ")}, or null`));
function guestsOf(v: unknown): Guest[] {
  const shape = "guests must be a list of { count, rules?, as? }: unnamed guests for this meal, rules their food rules in words, as the people of the family they count as";
  if (!Array.isArray(v)) return refuse(shape);
  return v.map((g) => {
    if (!isObject(g) || typeof g.count !== "number" || !Number.isInteger(g.count) || g.count < 1) return refuse(shape);
    return { count: g.count, ...(g.rules !== undefined ? { rules: names(g.rules, "guests' rules") } : {}), ...(g.as !== undefined ? { as: names(g.as, "guests' as") } : {}) };
  });
}
/** Dishes as sent: names, or { dish, note?, ingredients? }. */
function dishesOf(v: unknown, what: string): (SlotDishInput & { given: boolean })[] {
  if (!Array.isArray(v)) return refuse(`${what} must be a list of dish names`);
  return v.map((d, i) => {
    if (typeof d === "string" && d.trim()) return { dish: d.trim(), given: false };
    if (!isObject(d)) return refuse(`${what}[${i}] must be a dish name or { dish, note?, ingredients? }`);
    const dish = name(d.dish, `${what}[${i}].dish`);
    const ingredients = d.ingredients === undefined ? undefined : Array.isArray(d.ingredients) ? d.ingredients.map((x, j) => {
      if (!isObject(x)) return refuse(`${dish}: ingredient ${j + 1} must be { item, amount?, unit? }`);
      const amount = x.amount == null ? null : typeof x.amount === "number" && x.amount > 0 ? x.amount : refuse(`${dish}: the amount of ${String(x.item)} must be above 0, or left out`);
      return { item: name(x.item, `${dish}: ingredient ${j + 1} item`), amount, unit: words(x.unit ?? null, `${dish}: unit`) };
    }) : refuse(`${dish}: ingredients must be a list`);
    return { dish, note: d.note === undefined ? null : words(d.note, `${dish}: note`), ...(ingredients ? { ingredients } : {}), given: !!ingredients };
  });
}

/** A meal the family named dishes for: its date, meal, how many eat and the dishes. */
export type NamedMeal = { date: string; slot: string; count: number; dishes: (SlotDishInput & { given: boolean })[] };

/** One call for the ingredients of the dishes the family named at some meals (as make_plan asks them): a dish of one meal asked
 *  once, for the people at its first day, and shared out by the people eating at its other days; what it cannot read stays empty. */
export async function fillIngredients(deps: Pick<ChangeDeps, "model">, meals: NamedMeal[]): Promise<void> {
  const need = meals.flatMap((m) => m.dishes.filter((d) => !d.given).map((d) => ({ m, d })));
  if (!need.length) return;
  const sameDish = (x: (typeof need)[number], y: (typeof need)[number]) => same(x.m.slot, y.m.slot) && same(x.d.dish, y.d.dish);
  const asks = need.filter((x, i) => need.findIndex((y) => sameDish(x, y)) === i);
  const date = meals.map((m) => m.date).sort()[0];
  const r = await deps.model({ tier: tierOf("meal plan: a day's ingredients"), task: "plan", purpose: "meal plan: a day's ingredients", system: INGREDIENT_SYSTEM, schema: INGREDIENT_SCHEMA, maxTokens: Math.min(READ_MAX_TOKENS, 2000 * meals.length),
    user: JSON.stringify({ date, day: weekdayOf(date), dishes: asks.map(({ m, d }) => ({ slot: m.slot, name: d.dish, people: Math.max(1, m.count) })) }) });
  if (!r.ok) return;
  for (const x of ingredientsFrom(r.json)) {
    const a = asks.find(({ m, d }) => same(m.slot, x.slot) && same(d.dish, x.name)) ?? asks.find(({ d }) => same(d.dish, x.name));
    if (!a) continue;
    for (const { m, d } of need.filter((y) => sameDish(y, a))) {
      const share = Math.max(1, m.count) / Math.max(1, a.m.count);
      d.ingredients = x.ingredients.map(({ item, amount, unit }) => ({ item, amount: amount == null ? null : amount * share, unit }));
    }
  }
}

/** Who eats at a meal before a change: those saved there, else its usual people, else everyone at home. */
export const peopleAt = (db: Db, had: SlotDay | null | undefined, slot: Slot): string[] =>
  had?.people.length ? had.people : slot.usual_people.length ? slot.usual_people : homePeople(db);

/** The tags not yet read for these library dishes, read now (setup's contains read) and written. */
async function readContains(deps: ChangeDeps, dishes: { name: string; slot: string }[], tags: string[]): Promise<void> {
  const ask = new Map<string, { name: string; tags: Set<string> }>();
  for (const d of dishes) {
    const row = getLibraryDish(deps.db, d.name, d.slot);
    if (!row) continue;
    const missing = tags.filter((t) => !row.contains_read.map(canonTag).includes(t));
    if (!missing.length) continue;
    const had = ask.get(row.key) ?? { name: row.name, tags: new Set<string>() };
    missing.forEach((t) => had.tags.add(t));
    ask.set(row.key, had);
  }
  if (!ask.size) return;
  const log = deps.log ?? ((l: string) => console.log(`[planner] ${l}`));
  const got = await containsRead(deps.model, ask, Date.now() + CONTAINS_BUDGET_MS, log, "plan");
  commit(deps.db, deps.emit, (tx, ch) => {
    for (const row of listLibrary(tx, { names: dishes.map((d) => d.name) })) {
      const r = got.get(row.key);
      if (!r) continue;
      const read = Object.keys(r).map(canonTag);
      upsertLibrary(tx, { name: row.name, slot: row.slot, contains_read: uniq([...row.contains_read, ...read]),
        contains: uniq([...row.contains.filter((t) => r[t] !== false), ...read.filter((t) => r[t])]) }, "app", ch);
    }
  });
}

// ── The re-check of saved slot-days against the rules (set_rule) ──

/** The saved slot-days from `today` on that the rules as they are now fail (`fails`): a person left with nothing to eat, a
 *  required item missing, a soft rule kept too often (planChecks' own checks), or a dish nobody at the slot-day may eat; and
 *  (`check`) the others with a dish never read for a hard rule of someone there. Only slot-days a re-plan may touch. */
export function staleSlotDays(db: Db, today: string): Stale[] {
  const out: Stale[] = [];
  const rules = listRules(db), library = listLibrary(db), slots = listSlots(db, { all: true });
  for (const week of plannedWeeks(db, today)) {
    const saved = listSlotDays(db, { from: week, to: addDays(week, 6) });
    const days: PlanDay[] = saved.map((d) => ({ date: d.date!, slot: d.slot, people: d.people, guests: d.guests, occasion: d.occasion, new_dishes_allowed: d.new_dishes_allowed,
      skip: d.skip, edited: d.edited, fixed: !replannable(d, today), why: [], fasting: [], dishes: d.dishes.map((x) => x.dish), note: d.note }));
    const w: Week = { days, slots: new Map(), rules, library, facts: new Map(), done: new Set(), newDishes: new Map() };
    for (const s of slots) {
      const history = slotHistory(db, s.name, week);
      w.slots.set(s.name.toLowerCase(), slotFacts(s, library, history, recent(history, week, 3)));
      w.done.add(s.name.toLowerCase());
    }
    for (const s of uniq(days.filter((d) => !d.fixed).map((d) => d.slot))) {
      if (!w.slots.has(s.toLowerCase())) continue;
      const mine = days.filter((d) => same(d.slot, s) && !d.fixed && !d.skip);
      const p = { days: new Map(mine.map((d) => [d.date, d.dishes])), newNames: new Map() };
      const problems = checkSlot(w, s, p);
      for (const d of mine) {
        const bad = (problems.get(d.date) ?? []).some((x) => !x.soft && (x.kind === "rule" || x.kind === "soft_over"))
          || (d.people.length > 0 && d.dishes.some((x) => notFor(w, d, x).length === d.people.length));
        if (bad) out.push({ date: d.date, slot: d.slot, why: "fails" });
        else if (d.dishes.some((x) => ruleUnknowns(w, d, x).length)) out.push({ date: d.date, slot: d.slot, why: "check" });
      }
    }
  }
  return out;
}
/** Why these dishes cannot go to a saved slot-day's people now (the hard rules as the plan checks them, ruleBreaks: "Masala
 *  omelette has egg: against Parents's rule ..."), and the open days of the same meal that week, from `today`, where they all can.
 *  Empty reasons: they can. R1: a family's request never beats a hard rule. */
export function dishBreaksAt(db: Db, date: string, slot: string, dishes: string[], today: string): { why: string[]; rules: string[]; instead: string[] } {
  const rules = listRules(db), library = listLibrary(db), slots = listSlots(db, { all: true }), week = mondayOf(date);
  const saved = listSlotDays(db, { from: week, to: addDays(week, 6) });
  const days: PlanDay[] = saved.map((d) => ({ date: d.date!, slot: d.slot, people: d.people, guests: d.guests, occasion: d.occasion, new_dishes_allowed: d.new_dishes_allowed,
    skip: d.skip, edited: d.edited, fixed: true, why: [], fasting: [], dishes: d.dishes.map((x) => x.dish), note: d.note }));
  const w: Week = { days, slots: new Map(), rules, library, facts: new Map(), done: new Set(), newDishes: new Map() };
  for (const s of slots) { const history = slotHistory(db, s.name, week); w.slots.set(s.name.toLowerCase(), slotFacts(s, library, history, recent(history, week, 3))); }
  const at = (d: PlanDay) => uniq(dishes.flatMap((x) => ruleBreaks(w, d, x)));
  const here = days.find((d) => d.date === date && same(d.slot, slot));
  const why = here ? at(here) : [];
  const quotes = uniq(why.map((x) => /rule "(.+)"$/.exec(x)?.[1] ?? "").filter(Boolean));
  const instead = why.length ? days.filter((d) => same(d.slot, slot) && d.date >= today && d.date !== date && !d.skip && !d.edited && !at(d).length).map((d) => d.date) : [];
  return { why, rules: quotes, instead };
}

/** The saved slot-days from `today` on where a fasting rule holds for someone there (its people change with it). */
function fastingSlotDays(db: Db, today: string, r: Rule): Stale[] {
  if (r.what !== "fasting") return [];
  const slots = listSlots(db, { all: true });
  return listSlotDays(db, { from: today }).filter((d) => replannable(d, today) && ruleHolds(r, d.date!, slots.find((s) => same(s.name, d.slot)), d.slot, slots, presentAt(d))
    && (!r.who || d.people.some((p) => same(p, r.who!)) || getSlot(db, d.slot)?.usual_people.length === 0)).map((d) => ({ date: d.date!, slot: d.slot, why: "fast" as const }));
}

// ── The routes ──

export function mountChangeRoutes(hono: Hono<any>, deps: Omit<ChangeDeps, "now"> & { now?: () => Date; appToken?: string | null }) {
  const write = writeRoutes(hono);
  const d: ChangeDeps = { ...deps, now: deps.now ?? (() => new Date()) };
  const { db, emit } = d;
  const today = () => todayStr(d.now());

  // Typed tools work before any setup read (owner, "Setup progress and early saves"): a person a rule or a meal names who is not
  // saved yet is added (an adult; set_person changes it), unless the name is close to one already saved (a typo: refused with
  // the name meant); a main meal (Breakfast, Lunch, Dinner) a dish or a rule names is added as a main slot.
  const ensurePeople = (v: unknown, what: string, by: string): void => {
    if (v === undefined || v === null) return;
    const all = people(db);
    for (const n of personWords(v, what)) {
      if (all.some((p) => same(p, n))) continue;
      const near = closest(n, all);
      if (near) refuse(`${what}: ${n} is not one of the people at home; did you mean ${near}? (${all.join(", ")})`);
      const row = db.insert(people_t).values({ name: n, group: "adult", active: 1, updated_by: by }).returning().get();
      emit("people", row.id, "insert", by);
      all.push(n);
    }
  };
  const ensureMainSlot = (v: unknown, by: string): void => {
    const main = typeof v === "string" ? SLOTS.find((x) => same(x, v)) : undefined;
    if (!main || getSlot(db, main)?.active) return;
    commit(db, emit, (tx, ch) => upsertSlot(tx, { name: main, kind: "main", active: true, order: SLOT_ORDER[main] }, by, ch));
  };

  // set_slot: a meal slot added, changed or taken away; this week's (and next, when planned) slot-days of it planned again.
  write("/api/slots", async (b, by) => {
    const n = name(b.name, "name");
    ensurePeople(b.usual_people, "usual_people", by);
    const had = getSlot(db, n);
    if (b.remove === true) {
      if (!had) return { status: 404, body: { reason: `${n} is not one of the meals` } };
      const gone = commit(db, emit, (tx, ch) => {
        removeSlot(tx, had.name, by, ch);
        // Its slot-days from today on go with it, the family's own edits kept.
        const left: MealRef[] = listSlotDays(tx, { from: today(), slot: had.name }).filter((x) => replannable(x, today())).map((x) => ({ date: x.date!, slot: x.slot }));
        if (left.length) savePlan(tx, { scope: scopeOf("correction", left, `${had.name} taken away`), drop: left, said: "answer" }, by, ch);
        return left.length;
      });
      return { body: { ok: true, removed: had.name, slot_days_removed: gone } };
    }
    const kind = b.kind === undefined ? undefined : (SLOT_KINDS as readonly unknown[]).includes(b.kind) ? b.kind as SlotKind : refuse(`kind must be one of: ${SLOT_KINDS.join(", ")}`);
    if (!had && !kind) refuse(`${n} is a new meal: send its kind (${SLOT_KINDS.join(", ")})`);
    const k = kind ?? had!.kind;
    const addon_of = b.addon_of === undefined ? undefined : b.addon_of === null ? null : slotNamed(db, b.addon_of, "addon_of").name;
    if (k === "addon" && !(addon_of ?? had?.addon_of)) refuse("an addon slot needs addon_of: the main meal it adds to");
    const order = b.order === undefined ? undefined : typeof b.order === "number" && Number.isInteger(b.order) ? b.order : refuse("order must be a whole number");
    const skip_days = b.skip_days === undefined ? undefined : Array.isArray(b.skip_days) ? b.skip_days.map((x) => {
      if (!isObject(x)) return refuse("skip_days must be a list of { day, skip: eaten_out | ordered_in | leftovers }");
      return { day: weekdays([x.day], "skip_days day")[0], skip: skipOf(x.skip, "skip_days skip") ?? refuse("skip_days skip must be eaten_out, ordered_in or leftovers") };
    }) : refuse("skip_days must be a list of { day, skip: eaten_out | ordered_in }");
    const input = { name: had?.name ?? n, kind, addon_of, usual_people: b.usual_people === undefined ? undefined : personNames(db, b.usual_people, "usual_people"),
      days: b.days === undefined ? undefined : weekdays(b.days, "days") as Weekday[], skip_days, active: true,
      order: order ?? (had ? undefined : k === "addon" ? SLOT_ORDER.addon : k === "main" ? SLOT_ORDER[n as "Breakfast" | "Lunch" | "Dinner"] ?? refuse(`${n}: send its order (Breakfast 10, Lunch 30, Dinner 50)`) : SLOT_ORDER.snack) };
    const slot = commit(db, emit, (tx, ch) => upsertSlot(tx, input, by, ch));
    // This slot's slot-days in the planned weeks: the ones it has, and the days it now has none on.
    const targets: Target[] = [];
    for (const week of plannedWeeks(db, today())) for (let i = 0; i < 7; i++) {
      const date = addDays(week, i);
      if (date < today()) continue;
      const at = getSlotDay(db, date, slot.name);
      if (at && !replannable(at, today())) continue;
      if (slot.days.length && !slot.days.includes(weekdayOf(date))) {
        if (at) commit(db, emit, (tx, ch) => savePlan(tx, { scope: scopeOf("correction", [{ date, slot: slot.name }], `${slot.name} not on ${weekdayOf(date)} now`), drop: [{ date, slot: slot.name }], said: "answer" }, by, ch));
        continue;
      }
      targets.push({ date, slot: slot.name });
    }
    return { body: { ok: true, slot, ...(await replan(d, targets, { scope: { kind: "correction", why: `${slot.name} changed` } })) } };
  });

  // set_slot_day: a one-off change to one slot on one day. Marked edited (never planned over); its dishes planned again for
  // the change unless the family named them, or it is eaten out or ordered in.
  write("/api/slot-days", async (b, by) => {
    const date = dateOf(b.date, "date");
    const slot = slotNamed(db, b.slot);
    const had = getSlotDay(db, date, slot.name);
    if (had?.status === "confirmed") return { status: 409, body: { reason: `${slot.name} on ${date} is already recorded as made: record_made changes what was made` } };
    let ppl = peopleAt(db, had, slot);
    if (b.people !== undefined) ppl = personNames(db, b.people, "people", true);
    if (b.add_people !== undefined) ppl = uniq([...ppl, ...personNames(db, b.add_people, "add_people", true)]);
    if (b.remove_people !== undefined) { const gone = personNames(db, b.remove_people, "remove_people", true); ppl = ppl.filter((p) => !gone.some((g) => same(g, p))); }
    const guests = b.guests === undefined ? undefined : guestsOf(b.guests);
    const occasion = b.occasion === undefined ? undefined : words(b.occasion, "occasion");
    const nda = b.new_dishes_allowed === undefined ? undefined : b.new_dishes_allowed === null ? null
      : typeof b.new_dishes_allowed === "number" && Number.isInteger(b.new_dishes_allowed) && b.new_dishes_allowed >= 0 ? b.new_dishes_allowed : refuse("new_dishes_allowed must be a whole number, 0 or more, or null");
    const skip = b.skip === undefined ? undefined : skipOf(b.skip, "skip");
    const given = b.dishes === undefined ? undefined : dishesOf(b.dishes, "dishes");
    // Category words set by hand are named dishes of their kind (Q6: "Rice, Sambar, Sabji").
    const named = given ? (await import("./update")).namedPlate(db, date, slot.name, given.map((x) => x.dish)) : [];
    // A dish kept from the meal as it was stays whose it was (round 16: a swap posts the plate by name; someone's own curd rice
    // came back as everyone's).
    const whose = (dish: string) => { const was = had?.dishes.find((y) => dishKey(y.dish) === dishKey(dish)); return was?.for_people.length ? { for_people: was.for_people } : {}; };
    const dishes = given?.map((x, i) => ({ ...whose(named[i] ?? x.dish), ...x, dish: named[i] ?? x.dish })).filter((x, i, all) => all.findIndex((y) => dishKey(y.dish) === dishKey(x.dish)) === i);
    if (skip && dishes?.length) refuse("a meal eaten out or ordered in has no dishes: send skip or dishes, not both");
    const attendance = ["people", "add_people", "remove_people"].some((k) => b[k] !== undefined);
    if (!attendance && guests === undefined && occasion === undefined && nda === undefined && skip === undefined && dishes === undefined)
      refuse("nothing to change: send people, add_people, remove_people, guests, occasion, new_dishes_allowed, skip or dishes");
    const count = ppl.length + (guests ?? had?.guests ?? []).reduce((n, g) => n + g.count, 0);
    if (dishes) await fillIngredients(d, [{ date, slot: slot.name, count, dishes }]);
    // The dishes the family swapped out for theirs are kept as feedback (a dish swapped out twice is asked about once).
    const swappedOut = dishes?.length && had ? had.dishes.map((x) => x.dish).filter((x) => !dishes.some((y) => dishKey(y.dish) === dishKey(x))) : [];
    // Who is at the meal changed (someone joins): the dishes as they are. A dish set by hand that goes against someone's hard
    // rule as code reads it is a finding for the model (owner, exp.6): the meal is settled by the plan's own loop, never marked
    // off by code here.
    const kept = !dishes && !skip && attendance && had?.dishes.length ? had.dishes.map((x) => ({ dish: x.dish, new: x.new, note: x.note, not_for: x.not_for, for_people: x.for_people,
      ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) })) : undefined;
    const handDishes = dishes?.map(({ given: _g, ...x }) => x) ?? kept;
    // The boxes that are this meal as made that day (a tiffin "similar to lunch") follow it (S8-1: the tiffin kept Wednesday's
    // old curd rice after lunch became rice, sambar and aloo gobi). Never one the family set by hand.
    const asMade = (ts: MealTemplate[] | null) => { const p = ts?.length === 1 && ts[0].parts.length === 1 ? ts[0].parts[0] : null; return !!p && isLinkedPart(p) && !p.kind && same(p.from, slot.name); };
    const boxes = dishes ? listSlots(db).filter((x) => asMade(x.templates)).map((x) => getSlotDay(db, date, x.name)).filter((x): x is SlotDay => !!x && !x.edited && x.status !== "confirmed") : [];
    const meal = { date, slot: slot.name };
    const { saved, proposal } = commit(db, emit, (tx, ch) => {
      // One write through the save point, its scope the meal and the boxes that follow it; the answer is the saved meal.
      savePlan(tx, { scope: scopeOf("meal", [meal, ...boxes.map((x) => ({ date, slot: x.slot }))], `${slot.name} on ${date} set by hand`), said: "answer",
        put: [{ date, slot: slot.name, people: ppl, guests, occasion, new_dishes_allowed: nda, edited: true,
          ...(skip !== undefined ? { skip } : {}), ...(skip ? { dishes: [] } : {}), ...(handDishes ? { dishes: handDishes } : {}) },
          ...(dishes ? boxes.map((x) => ({ date, slot: x.slot, dishes: handDishes! })) : [])] }, by, ch);
      const saved = getSlotDay(tx, date, slot.name)!;
      return { saved, proposal: keepSwappedOut(tx, { date, slot: slot.name, out: swappedOut, to: dishes?.map((x) => x.dish).join(", ") ?? null }, by, ch) };
    });
    // Planned again only in a week that has a plan; else the week is planned with it later.
    const weekPlanned = listSlotDays(db, { from: mondayOf(date), to: addDays(mondayOf(date), 6) }).some((x) => x.id !== saved.id);
    const again = !dishes && !skip && date >= today() && (weekPlanned || saved.dishes.length > 0);
    // Dishes set by hand in a planned week go through the plan's own loop (round 16: one pipeline for every write): their
    // dishes kept, the meal scored as it will be sent and repaired around them, saved, and every meal it changed said.
    // `settle: false` (an update's several plates, update.ts): the caller settles it with its other meals, in one re-plan.
    const settle = !!dishes?.length && !skip && date >= today() && weekPlanned, later = settle && b.settle === false;
    const edit = { kind: "meal" as const, why: `${slot.name} on ${date} set by hand` };
    const r = again ? await replan(d, [meal], { scope: edit }) : settle && !later ? await replan(d, [meal], { scope: edit, settle: true }) : { replanned: [] };
    // A dish set by hand for today that needs the night before (soaked, fermented, marinated) is kept, and said plainly once.
    const prep = date <= today() ? (dishes ?? []).filter((x) => prepOf({ name: x.dish, ...(getLibraryDish(db, x.dish, slot.name) ?? {}) })).map((x) => x.dish) : [];
    return { body: { ok: true, slot_day: getSlotDay(db, date, slot.name), ...r, ...proposal, ...(later ? { to_settle: meal } : {}),
      ...(prep.length ? { needs_prep: `${prep.join(" and ")} usually ${prep.length > 1 ? "need" : "needs"} getting ready the night before. Fine to keep it for today?` } : {}) } };
  });

  // add_dish: a dish the family has, added to a slot's library, what it contains read before it answers. From a reel or
  // recipe link they sent: not eaten yet (untried), the link kept as its video.
  write("/api/library", async (b, by) => {
    const dish = name(b.name, "name");
    ensureMainSlot(b.slot, by);
    const slot = slotNamed(db, b.slot);
    const frequency = b.frequency === undefined || b.frequency === null ? b.frequency as null | undefined
      : frequencyOf(b.frequency) ?? refuse('frequency must be daily, usually, sometimes, rarely, fortnightly, monthly or "<n>/week"');
    const days = b.days === undefined || b.days === null ? b.days as null | undefined : weekdays(b.days, "days") as Weekday[];
    const link = b.link === undefined || b.link === null ? null : typeof b.link === "string" && /^https?:\/\//i.test(b.link.trim()) ? b.link.trim() : refuse("link must be the reel's or recipe's http(s) link");
    if (b.quote !== undefined) words(b.quote, "quote");
    const had = getLibraryDish(db, dish, slot.name);
    // How often or the days changed: the family's words for them are the quote given, else none (old words would be wrong).
    const said = frequency === undefined && days === undefined ? undefined : (frequency || days?.length) && typeof b.quote === "string" ? b.quote.trim() || null : null;
    const row = commit(db, emit, (tx, ch) => upsertLibrary(tx, { name: had?.name ?? dish, slot: slot.name, frequency, days, said,
      // The family's own dish now, not a suggestion; one named in setup keeps its origin.
      ...(had?.origin === "setup_named" ? {} : { origin: "family_added" as const }), suggested: false,
      ...(link ? { video_url: link, ...(had && !had.untried ? {} : { untried: true }) } : had ? {} : { untried: false }) }, by, ch));
    // What it contains is read by the next plan, with every other dish not read yet, in one batch (perf, 27 Nov).
    return { body: { ok: true, dish: getLibraryDish(db, row.name, row.slot) } };
  });

  /** What a rule change answers about the plan: the meals it may change, each once, and how to plan them again. */
  const staleAnswer = (targets: Stale[]) => {
    const rank = { fast: 0, fails: 1, check: 2 } as const;
    const by = new Map<string, Stale>();
    for (const t of targets) { const k = `${t.date}|${t.slot.toLowerCase()}`, had = by.get(k); if (!had || rank[t.why] < rank[had.why]) by.set(k, t); }
    const stale = [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (!stale.length) return { replanned: [] };
    return { replanned: [], stale, replan: "Plan these meals again once the family's changes are all saved: one make_plan { meals: stale } for every change's stale meals together, then send its message." };
  };

  // set_rule: a food rule added, changed (by its id) or taken away: saved at once, no model call (perf, 27 Nov: a rule took
  // 19 s); the meals it may change are answered as stale, for make_plan { meals } after all of the family's changes.
  write("/api/rules", async (b, by) => {
    const id = b.id === undefined ? null : name(b.id, "id");
    const before = id ? listRules(db).find((r) => r.id === id) ?? null : null;
    if (id && !before) return { status: 404, body: { reason: `no rule ${id}: read the rules (GET rules) for their ids` } };
    if (b.remove === true) {
      if (!before) refuse("remove needs the rule's id");
      commit(db, emit, (tx, ch) => removeRule(tx, before!.id, by, ch));
      return { body: { ok: true, removed: before, ...staleAnswer(fastingSlotDays(db, today(), before!)) } };
    }
    const input: Partial<RuleInput> = {};
    if (b.hard !== undefined) input.hard = flag(b.hard, "hard");
    if (b.what !== undefined) input.what = (RULE_WHATS as readonly unknown[]).includes(b.what) ? b.what as RuleWhat : refuse(`what must be one of: ${RULE_WHATS.join(", ")}`);
    // when (C4): { meals?, days?, from?, to?, occasion?, while_home? }, the same as slots, days, the dates and when_present.
    if (b.when !== undefined && b.when !== null) {
      const w = isObject(b.when) ? b.when : refuse("when must be { meals?, days?, from?, to?, occasion?, while_home? }");
      if (w.meals !== undefined) b.slots = w.meals;
      if (w.days !== undefined) b.days = w.days;
      if (w.while_home !== undefined) b.when_present = w.while_home;
      if (w.from !== undefined) input.from_date = w.from === null ? null : dateOf(w.from, "when.from");
      if (w.to !== undefined) input.to_date = w.to === null ? null : dateOf(w.to, "when.to");
      if (w.occasion !== undefined) input.occasion = words(w.occasion, "when.occasion");
    }
    // who as a list (design, smaller changes): one row each, said in the same words.
    const whoList = Array.isArray(b.who) ? names(b.who, "who") : null;
    if (whoList && id) refuse("who: one person when changing a rule by its id");
    if (whoList?.length) ensurePeople(whoList, "who", by);
    else if (b.who !== undefined && b.who !== null) ensurePeople([b.who], "who", by);
    if (Array.isArray(b.slots)) for (const x of b.slots) ensureMainSlot(x, by);
    if (b.who !== undefined) input.who = b.who === null || (whoList && !whoList.length) ? null : personNames(db, whoList ?? [b.who], "who")[0] ?? null;
    // How strongly it holds (C3): must is a hard rule; should and prefer are soft (prefer only weighs the plan's choices).
    if (b.strength !== undefined) {
      input.strength = (STRENGTHS as readonly unknown[]).includes(b.strength) ? b.strength as Strength : refuse(`strength must be one of: ${STRENGTHS.join(", ")}`);
      if (b.hard === undefined) input.hard = input.strength === "must";
      else if (flag(b.hard, "hard") !== (input.strength === "must")) refuse("strength must is a hard rule; should and prefer are not: send one of them");
    }
    if (b.allergy !== undefined) input.allergy = b.allergy === null ? null : (ALLERGY_SEVERITIES as readonly unknown[]).includes(b.allergy) ? b.allergy as AllergySeverity : refuse(`allergy must be one of: ${ALLERGY_SEVERITIES.join(", ")}, or null`);
    if (b.slots !== undefined) input.slots = b.slots === null ? null : names(b.slots, "slots").map((s) => slotNamed(db, s, "slots").name);
    if (b.days !== undefined) input.days = b.days === null ? null : weekdays(b.days, "days");
    if (b.items !== undefined) {
      const said = b.items === null ? null : names(b.items, "items");
      input.items = said && said.map(canonTag);
      // Resolved once, here, as targetsOf would derive them (targets.ts targetsFor): what the rule is about is typed from now on.
      const what = input.what ?? before?.what;
      input.targets = said && (what ? targetsFor({ what, items: said }) : said.flatMap((w) => [resolveTarget(w)]));
    }
    if (b.to !== undefined) input.to = words(b.to, "to");
    if (b.frequency !== undefined) input.frequency = b.frequency === null ? null : frequencyOf(b.frequency) ?? refuse('frequency must be usually, sometimes, rarely, fortnightly, monthly or "<n>/week"');
    // A swap's item: a soft swap with a frequency ("millets sometimes") stays its own kind, so it gives nothing typed.
    if (b.to !== undefined || b.frequency !== undefined) {
      const to = input.to ?? before?.to ?? null, freq = input.frequency !== undefined ? input.frequency : before?.frequency ?? null;
      input.gives = to && !freq ? resolveGives(to) : null;
    }
    if (b.per_meal !== undefined) input.per_meal = b.per_meal === null ? null : typeof b.per_meal === "number" && Number.isInteger(b.per_meal) && b.per_meal > 0 ? b.per_meal : refuse("per_meal must be a whole number above 0");
    if (b.fasting_food !== undefined) input.fasting_food = b.fasting_food === null ? null : names(b.fasting_food, "fasting_food");
    if (b.fast !== undefined) input.fast = b.fast === null ? null : (FAST_KINDS as readonly unknown[]).includes(b.fast) ? b.fast as Rule["fast"] : refuse(`fast must be one of: ${FAST_KINDS.join(", ")}, or null`);
    // Kept to when someone is there ("no eggs when my parents are here"): a person of the family or a visitor's name.
    if (b.when_present !== undefined) input.when_present = b.when_present === null ? null : personNames(db, b.when_present, "when_present", true);
    if (b.quote !== undefined) input.quote = name(b.quote, "quote");
    const merged = { ...(before ?? {}), ...input } as Partial<Rule>;
    if (!before) {
      if (merged.hard === undefined || !merged.what || !merged.quote) refuse("a new rule needs hard, what and quote (the family's own words)");
    }
    if (merged.hard && merged.frequency) refuse("a hard rule has no frequency: it always holds (send hard: false for one kept some times a week)");
    if (merged.what === "swap" && !merged.to) refuse("a swap needs to: what goes in place of its items");
    if (["avoid", "only", "swap", "require"].includes(merged.what!) && !merged.items?.length) refuse(`a ${merged.what} rule needs items: the tags it names`);
    // Saved only when the plan can keep it (W10): an "only" needs the days or meals it holds at, a cap per meal its meals.
    if (merged.what === "only" && !merged.days?.length && !merged.slots?.length) refuse("an only rule needs days or meals (when.days or when.meals): the plan keeps it only there");
    if (merged.what === "cap" && merged.per_meal && !merged.slots?.length) refuse("a cap per meal needs the meals it holds at (when.meals)");
    if (merged.from_date && merged.to_date && merged.to_date < merged.from_date) refuse("when.to is before when.from");
    if (b.strength === undefined && input.hard !== undefined && !before) input.strength = input.hard ? "must" : "should";
    const more = whoList && whoList.length > 1 ? personNames(db, whoList.slice(1), "who") : [];
    const rules = commit(db, emit, (tx, ch) => before ? [updateRule(tx, before.id, input, by, ch)!]
      : [input.who ?? null, ...more].map((who) => addRule(tx, { ...input, who } as RuleInput, by, ch)));
    const rule = rules[0];
    return { body: { ok: true, rule, ...(rules.length > 1 ? { rules } : {}), ...staleAnswer([...staleSlotDays(db, today()), ...rules.flatMap((r) => fastingSlotDays(db, today(), r)), ...(before ? fastingSlotDays(db, today(), before) : [])]) } };
  });

  // make_plan { meals: [{ date, slot, why? }] }: those meals planned again (a rule change's stale ones), every other kept. Their
  // dishes never read for a hard rule are read first, in one batch; a meal only to `check` is planned again only if it then fails.
  write("/api/plan/meals", async (b) => {
    if (!Array.isArray(b.meals) || !b.meals.length) refuse("meals must be a list of { date, slot }: the stale meals a change answered");
    const given = (b.meals as unknown[]).map((m, i) => {
      if (!isObject(m)) return refuse(`meals[${i}] must be { date, slot }`);
      return { date: dateOf(m.date, `meals[${i}].date`), slot: slotNamed(db, m.slot, `meals[${i}].slot`).name, check: m.why === "check" };
    }).filter((t) => t.date >= today());
    const tags = uniq(listRules(db).filter((r) => r.hard).flatMap(forbidden).map(canonTag));
    const dishes = given.flatMap((t) => (getSlotDay(db, t.date, t.slot)?.dishes ?? []).map((x) => ({ name: x.dish, slot: t.slot })));
    if (tags.length && dishes.length) await readContains(d, dishes, tags);
    const failing = given.some((t) => t.check) ? new Set(staleSlotDays(db, today()).filter((x) => x.why === "fails").map((x) => `${x.date}|${x.slot.toLowerCase()}`)) : new Set<string>();
    const targets = given.filter((t) => !t.check || failing.has(`${t.date}|${t.slot.toLowerCase()}`)).map(({ date, slot }) => ({ date, slot }));
    return { body: { ok: true, ...(await replan(d, targets, { scope: { kind: "rule", why: "the meals a change made wrong" } })) } };
  });

  // set_setting { new_dishes_per_week }: through the kit's settings route, with its check and change log.
  write("/api/planner-settings", async (b, _by, c: Context) => {
    const v = b.new_dishes_per_week;
    if (!(NEW_DISHES_CHOICES as readonly unknown[]).includes(v)) refuse(`new_dishes_per_week must be one of: ${NEW_DISHES_CHOICES.join(", ")} (none, 1–2, 3–4, surprise me)`);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (deps.appToken) headers.Authorization = `Bearer ${deps.appToken}`;
    for (const h of ["x-flock-agent", "x-flock-user"]) { const x = c.req.header(h); if (x) headers[h] = x; }
    const res = await hono.request("/api/_app/settings", { method: "PATCH", headers, body: JSON.stringify({ new_dishes_per_week: v }) });
    if (!res.ok) refuse(`the setting was not saved: ${(await res.json().catch(() => null) as any)?.message ?? res.status}`);
    return { body: { ok: true, new_dishes_per_week: newDishesPerWeek(db) } };
  });

  // record_made: the family said what was made at a meal ("we made khichdi instead"): its dishes replaced, confirmed.
  write("/api/slot-days/made", async (b, by) => {
    const date = dateOf(b.date, "date");
    if (date > today()) refuse(`${date} is still to come: record_made is for what was made; set_slot_day changes a planned meal`);
    const slot = name(b.slot, "slot");
    const known = getSlot(db, slot)?.name ?? getSlotDay(db, date, slot)?.slot ?? slotNamed(db, slot).name;
    const dishes = dishesOf(b.dishes, "dishes");
    if (!dishes.length) refuse("dishes: what was made (a meal eaten out or ordered in is set_slot_day skip)");
    const day = commit(db, emit, (tx, ch) => { savePlan(tx, { scope: scopeOf("meal", [{ date, slot: known }], "what was made"), said: "answer",
      put: [{ date, slot: known, status: "confirmed", edited: true, skip: null, dishes: dishes.map(({ given: _g, ...x }) => x) }] }, by, ch); return getSlotDay(tx, date, known); });
    return { body: { ok: true, slot_day: day } };
  });

  // record_feedback: the answer to the next-day question about a dish the family had not eaten before (spec §5.7), or
  // (`answer`) to "OK to try / make it, or swap?" about a brand-new dish before it is cooked (owner, 25 Nov): ok makes it
  // theirs; swap plans that slot-day again with nothing new; dont_like marks it disliked and, on a day to come, plans that
  // slot-day again too.
  write("/api/slot-days/feedback", async (b, by) => {
    const date = dateOf(b.date, "date");
    const dishName = name(b.dish, "dish");
    if (b.answer !== undefined) {
      if (b.made !== undefined || b.liked !== undefined || b.again !== undefined) refuse("send answer (before it is cooked) or made (after), not both");
      if ((CHECK_ANSWERS as readonly unknown[]).includes(b.answer)) {
        if (typeof b.who !== "string" || !b.who.trim()) refuse("who is required with answer fits or not_for");
        return checkAnswer(date, dishName, typeof b.slot === "string" ? b.slot : "", personNames(db, [b.who], "who")[0], b.answer as CheckAnswer, by);
      }
      if (!(NEW_DISH_ANSWERS as readonly unknown[]).includes(b.answer)) refuse(`answer must be one of: ${[...NEW_DISH_ANSWERS, ...CHECK_ANSWERS].join(", ")}`);
      return newDishAnswer(date, dishName, typeof b.slot === "string" ? b.slot : "", b.answer as NewDishAnswer, by, saidBy(b));
    }
    if (b.made === undefined) refuse("made or answer is needed: made (true or false) after the day, answer (ok, swap, dont_like) before it is cooked");
    const made = flag(b.made, "made");
    const liked = b.liked === undefined || b.liked === null ? null : flag(b.liked, "liked");
    const again = b.again === undefined || b.again === null ? null : flag(b.again, "again");
    if (made && liked === null) refuse("liked is needed when made is true: did they like it?", "NEEDS_ANSWER");
    if (made && liked && again === null) refuse("again is needed when they made it and liked it: should it be suggested again?", "NEEDS_ANSWER");
    // The placement: at that slot that day, else the one dish of that name that day.
    const onDay = listSlotDays(db, { from: date, to: date });
    const slotName = typeof b.slot === "string" ? b.slot : "";
    const at = onDay.filter((x) => (!slotName || same(x.slot, slotName)) && x.dishes.some((y) => dishKey(y.dish) === dishKey(dishName)));
    const day = at.length ? at[0] : onDay.filter((x) => x.dishes.some((y) => dishKey(y.dish) === dishKey(dishName)))[0];
    if (!day) return { status: 404, body: { reason: `${dishName} was not on the plan on ${date}` } };
    const placed = day.dishes.find((y) => dishKey(y.dish) === dishKey(dishName))!;
    const rows = listLibrary(db, { names: [dishName] });
    if (!rows.length) return { status: 404, body: { reason: `${dishName} is not in the library` } };
    const outcome = !made ? "not_made" : !liked ? "disliked" : again ? "kept" : "not_again";
    const kind = FEEDBACK_OF_OUTCOME[outcome];
    const proposal = commit(db, emit, (tx, ch) => {
      // The table of §5.7, the same for a planner suggestion and a reel's dish.
      if (outcome === "kept") updateLibraryByName(tx, dishName, { untried: 0, suggested: 0 }, by, ch);
      else if (outcome === "disliked") updateLibraryByName(tx, dishName, { disliked: 1 }, by, ch);
      else if (outcome === "not_again") updateLibraryByName(tx, dishName, { offers: Math.max(UNTRIED_MAX_OFFERS, ...rows.map((r) => r.offers)) }, by, ch);
      if (made) markMeal(tx, { date, slot: day.slot }, { status: "confirmed" }, by, ch);
      markFeedback(tx, placed.id, FEEDBACK_ANSWERED, by, ch);
      if (!kind) return {};
      recordFeedback(tx, [{ date, slot: day.slot, dish: placed.dish, kind, ...saidBy(b) }], by, ch);
      return proposeRule(tx, [placed.dish], by, ch);
    });
    return { body: { ok: true, dish: dishName, outcome, library: listLibrary(db, { names: [dishName] }), ...proposal } };
  });

  /** The answer to the plan's check question, "Is the Kadhi OK for Grandpa, no egg?" (spec §9.1), saved as the dish's read
   *  for the person's hard rules' ingredient tags it was not read for (T), so it is never asked again for them: fits, the dish
   *  is read as without T; not_for, read as having T, and that slot-day planned again (the person gets an item they can eat). */
  async function checkAnswer(date: string, dishName: string, slotName: string, who: string, answer: CheckAnswer, by: string) {
    const onDay = listSlotDays(db, { from: date, to: date }).filter((x) => x.dishes.some((y) => dishKey(y.dish) === dishKey(dishName)));
    const day = onDay.find((x) => !slotName || same(x.slot, slotName)) ?? onDay[0];
    if (!day) return { status: 404 as const, body: { reason: `${dishName} was not on the plan on ${date}` } };
    const row = getLibraryDish(db, dishName, day.slot) ?? listLibrary(db, { names: [dishName] })[0];
    if (!row) return { status: 404 as const, body: { reason: `${dishName} is not in the library` } };
    const read = new Set(row.contains_read.map(canonTag));
    const tags = uniq(listRules(db).filter((r) => r.hard && (!r.who || same(r.who, who))).flatMap(forbidden)).filter((t) => !readFor(read, t));
    const again = answer === "not_for" && date >= today() && day.status !== "confirmed";
    commit(db, emit, (tx, ch) => {
      if (!tags.length) return;
      upsertLibrary(tx, answer === "fits"
        ? { name: row.name, slot: row.slot, contains_read: uniq([...row.contains_read, ...tags]), contains: row.contains.filter((t) => !tags.includes(canonTag(t))) }
        : { name: row.name, slot: row.slot, contains_read: uniq([...row.contains_read, ...tags]), contains: uniq([...row.contains, ...tags]) }, by, ch);
    });
    const r = again ? await replan(d, [{ date, slot: day.slot }], { scope: { kind: "meal", why: `${dishName} not for ${who}` } }) : { replanned: [] };
    return { body: { ok: true, dish: row.name, who, outcome: answer, tags, library: listLibrary(db, { names: [row.name] }), ...r } };
  }

  /** The answer to "OK to try it, or should I swap it?" (the week's message) or "OK to make it, or swap?" (the evening before). */
  async function newDishAnswer(date: string, dishName: string, slotName: string, answer: NewDishAnswer, by: string, said: Said) {
    const onDay = listSlotDays(db, { from: date, to: date }).filter((x) => x.dishes.some((y) => dishKey(y.dish) === dishKey(dishName)));
    const day = onDay.find((x) => !slotName || same(x.slot, slotName)) ?? onDay[0];
    if (!day) return { status: 404 as const, body: { reason: `${dishName} was not on the plan on ${date}` } };
    const placed = day.dishes.find((y) => dishKey(y.dish) === dishKey(dishName))!;
    if (!listLibrary(db, { names: [dishName] }).length) return { status: 404 as const, body: { reason: `${dishName} is not in the library` } };
    const again = answer === "swap" || (answer === "dont_like" && date >= today());
    if (answer === "swap" && date < today()) refuse(`${date} has passed: a dish already cooked or not is answered with made`);
    if (again && day.status === "confirmed") return { status: 409 as const, body: { reason: `${day.slot} on ${date} is already recorded as made` } };
    const proposal = commit(db, emit, (tx, ch) => {
      if (answer === "ok") updateLibraryByName(tx, dishName, { untried: 0, suggested: 0 }, by, ch);
      if (answer === "dont_like") updateLibraryByName(tx, dishName, { disliked: 1 }, by, ch);
      if (answer !== "swap") markFeedback(tx, placed.id, FEEDBACK_ANSWERED, by, ch);
      // Planned again with nothing new that day (set_slot_day's new_dishes_allowed 0), kept as the family's change.
      if (again) markMeal(tx, { date, slot: day.slot }, { new_dishes_allowed: 0, edited: true }, by, ch);
      if (answer === "ok") return {};
      recordFeedback(tx, [{ date, slot: day.slot, dish: placed.dish, kind: answer === "swap" ? "swapped" : "disliked", ...said }], by, ch);
      return proposeRule(tx, [placed.dish], by, ch);
    });
    // The dish they asked to change never comes back on that meal (W3: Monday's paneer bhurji re-planned to itself).
    const r = again ? await replan(d, [{ date, slot: day.slot }], { scope: { kind: "meal", why: `${dishName} answered ${answer}` }, without: new Map([[slotDayKey(date, day.slot), [placed.dish]]]) }) : { replanned: [] };
    const outcome = answer === "ok" ? "accepted" : answer === "swap" ? "swapped" : "disliked";
    return { body: { ok: true, dish: dishName, outcome, library: listLibrary(db, { names: [dishName] }), ...r, ...proposal } };
  }
}

/** Who said a piece of feedback and their words, as record_feedback takes them. */
type Said = { who: string | null; quote: string | null };
const saidBy = (b: Record<string, unknown>): Said => ({ who: b.who == null ? null : words(b.who, "who"), quote: b.quote == null ? null : words(b.quote, "quote") });
/** What the next-day answer keeps in plan_feedback: nothing for a dish not made (it says nothing of the dish). */
const FEEDBACK_OF_OUTCOME: Record<"not_made" | "disliked" | "kept" | "not_again", FeedbackKind | null> = { not_made: null, disliked: "disliked", kept: "liked", not_again: "again_no" };

/** The answers to the question about a brand-new dish before it is cooked. */
export const NEW_DISH_ANSWERS = ["ok", "swap", "dont_like"] as const;
type NewDishAnswer = (typeof NEW_DISH_ANSWERS)[number];
/** The answers to the plan's check question about a dish and a person's rule ("Is the Kadhi OK for Grandpa, no egg?"). */
export const CHECK_ANSWERS = ["fits", "not_for"] as const;
type CheckAnswer = (typeof CHECK_ANSWERS)[number];
