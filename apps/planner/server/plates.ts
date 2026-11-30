// Plates (owner, round 15: "a meal is one set of dishes"): a home meal is ONE set of dishes cooked at home that day, and each
// person at it gets a plate made from those dishes: the ones they may eat, with variations (notes), and on some days their
// own dish, which is just one more dish of that meal marked for them. A packed plate (a school tiffin, an office box) is that
// plate with a name, packed on its days. Nothing of a plate is stored per day: only its rules are, as rules of two kinds:
//   - own    { who, slots: [the meal], days?, frequency?, items: its plates (JSON MealTemplate each), words: its name,
//              to: "instead" when it is their whole meal then (their light dinner after a fast, their ragi dosa breakfast),
//              "extras" when it is beside the family's plate (a fruit and soaked almonds with breakfast) }
//   - packed { who, slots: [the meal], days, words: the plate's name ("Leo's tiffin") }
// The plan reads an own rule as a person's own meal of that meal (an in-memory add-on: its share, its days, its plates) and
// folds what it plans into the meal's dishes, for that person; a packed rule only names that person's plate on its days.
// The 4.5 slots (add-ons, boxes, own meals in place of a home meal) are migrated to these (migratePlates), logged, silent.
import { eq } from "drizzle-orm";
import { people as people_t, rules as rules_t, slots as slots_t } from "./db/schema";
import { INSTEAD_STEP } from "./db/constants";
import type { Db } from "./family";
import { weekdayOf, type Weekday } from "./dates";
import { isLinkedPart, type MealTemplate } from "./kinds";
import { savePlan } from "./route/savePoint";
import { scopeOf, type MealRef } from "./route/scope";
import { addRule, listLibrary, listRules, listSlotDays, listSlots, updateRule, type Change, type SlotDayInput, type Rule, type RuleInput, type RuleRefs, type Slot } from "./slotStore";
import { replacedMeal } from "./planDays";
import { mealCategory } from "./score/window";
import { ruleImpact } from "./ruleImpact";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const INSTEAD = "instead";
/** An own rule's `to` when its plate is extras beside the meal they eat with the family (a fruit beside breakfast). */
export const EXTRAS = "extras";

/** A plate rule's plates. */
export function platesOf(r: Pick<Rule, "items">): MealTemplate[] {
  return (r.items ?? []).flatMap((x) => { try { const t = JSON.parse(x); return t && Array.isArray(t.parts) ? [t as MealTemplate] : []; } catch { return []; } });
}
/** A plate rule's plates as its items. */
export const itemsOf = (ts: readonly MealTemplate[]): string[] => ts.map((t) => JSON.stringify(t));
/** The kinds of plate rule; a new kind is added here, and a rule of a kind this version does not know is kept as it is. */
export const PLATE_KINDS = ["own", "packed"] as const;
export type PlateKind = (typeof PLATE_KINDS)[number];
/** A plate rule as a typed record: its kind, its person and meal (names, and ids when known). */
export type PlateRule = { kind: PlateKind; id: string; who: string; whoId: string | null; meal: string; mealId: string | null; days: Weekday[] | null; name: string | null };
export const isPlateRule = (r: Pick<Rule, "what">): boolean => (PLATE_KINDS as readonly string[]).includes(r.what);
/** A rule as a plate rule, or null when it is none (or names no person or meal). */
export function plateRuleOf(r: Rule): PlateRule | null {
  if (!isPlateRule(r) || !r.who || !r.slots?.length) return null;
  return { kind: r.what as PlateKind, id: r.id, who: r.who, whoId: r.refs?.who_id ?? null, meal: r.slots[0], mealId: r.refs?.meal_ids?.[0] ?? null, days: r.days, name: r.words ?? null };
}

/** The home meal a plate rule is of: by its id, else by its name. */
export const mealOfRule = (r: Pick<Rule, "slots" | "refs">, slots: Slot[]): Slot | undefined =>
  slots.find((s) => s.kind === "main" && !!r.refs?.meal_ids?.includes(s.id)) ?? slots.find((s) => s.kind === "main" && !!r.slots?.some((x) => same(x, s.name)));

/** A plate rule's ids for a person and a home meal. */
const refsOf = (tx: Db, who: string, meal: Slot): RuleRefs => ({ who_id: tx.select({ id: people_t.id, name: people_t.name }).from(people_t).all().find((p) => same(p.name, who))?.id ?? null, meal_ids: [meal.id] });

/** The plate rules' names healed from their ids (a person or meal renamed keeps its plates), and ids given to those with none.
 *  Unknown ref keys are kept. Returns how many changed. */
export function healPlateRefs(tx: Db, by: string, changes: Change[]): number {
  const ps = tx.select({ id: people_t.id, name: people_t.name }).from(people_t).all(), slots = listSlots(tx, { all: true });
  let n = 0;
  for (const r of listRules(tx).filter((x) => isPlateRule(x) && !!x.who)) {
    const meal = mealOfRule(r, slots);
    const person = (r.refs?.who_id && ps.find((p) => p.id === r.refs!.who_id)) || ps.find((p) => same(p.name, r.who!));
    if (!meal) continue;
    const refs: RuleRefs = { ...(r.refs ?? {}), who_id: person?.id ?? r.refs?.who_id ?? null, meal_ids: [meal.id] };
    const who = person?.name ?? r.who!;
    if (JSON.stringify(refs) === JSON.stringify(r.refs ?? null) && who === r.who && same(r.slots?.[0] ?? "", meal.name)) continue;
    updateRule(tx, r.id, { refs, who, slots: [meal.name] }, by, changes);
    n++;
  }
  return n;
}

/** The own meals the plan works with, in memory only: an add-on of the home meal for each own rule (a custom meal in its place
 *  when it is their whole meal on its days), its people, its days, its plates with the rule's how often. Never saved. */
export function ownSlots(rules: Rule[], slots: Slot[]): Slot[] {
  return rules.filter((r) => r.what === "own" && !!r.who).flatMap((r): Slot[] => {
    const main = mealOfRule(r, slots), ts = platesOf(r);
    if (!main || !ts.length) return [];
    const instead = r.to === INSTEAD;
    const name = r.words?.trim() || `${r.who}'s ${main.name.toLowerCase()}`;
    return [{ id: `own:${r.id}`, name, kind: instead ? "custom" : "addon", addon_of: instead ? null : main.name, usual_people: [r.who!], days: r.days ?? [], skip_days: [],
      order: main.order + (instead ? INSTEAD_STEP : 1), active: true, extras: r.to === EXTRAS, templates: ts.map((t) => (r.frequency && !t.share ? { ...t, share: r.frequency } : t)) }];
  });
}
/** Is a slot one of the plan's in-memory own meals. */
export const isOwnSlot = (s: Pick<Slot, "id">): boolean => s.id.startsWith("own:");

/** The packed plates on a date at a home meal: who, and the plate's name. */
export function packedOn(rules: Rule[], date: string, meal: string): { who: string; name: string }[] {
  return rules.filter((r) => r.what === "packed" && !!r.who && !!r.slots?.some((x) => same(x, meal)) && (!r.days?.length || r.days.includes(weekdayOf(date))))
    .map((r) => ({ who: r.who!, name: r.words?.trim() || `${r.who}'s box` }));
}

// ── The 4.5 -> 4.6 migration ──

/** What a migration did, for its log line: counts before and after. */
export type MigrationLog = { slots: number; ownRules: number; packedRules: number; movedDays: number; movedDishes: number; movedRows: number; movedRules: number; healed: number; kept: string[] };

/** The 4.5 slots for a person beside or in place of a home meal, as plate rules (owner, round 15): an add-on is their own
 *  dish of that meal; an own meal in its place their whole meal on its days; a box their packed plate on its days (its own
 *  plates, when it has any, their own dish then). Their dishes, the rules kept to them, and their planned days move to the home
 *  meal (the dishes marked for them); nothing is dropped. A shared box of several people with plates of its own, and a meal of
 *  its own (an evening snack), stay meals. Idempotent; silent (logs only). */
export function migratePlates(tx: Db, by: string, changes: Change[]): MigrationLog {
  const log: MigrationLog = { slots: 0, ownRules: 0, packedRules: 0, movedDays: 0, movedDishes: 0, movedRows: 0, movedRules: 0, healed: 0, kept: [] };
  const all = listSlots(tx, { all: true });
  for (const s of all.filter((x) => x.kind !== "main")) {
    const box = mealCategory(s, all) === "tiffin";
    const main = s.kind === "addon" ? all.find((x) => x.kind === "main" && same(x.name, s.addon_of ?? "")) : replacedMeal(s, all);
    if (!main || !s.usual_people.length) { if (s.active) log.kept.push(s.name); continue; }
    const ts = s.templates ?? [];
    const asMade = ts.length > 0 && ts.every((t) => t.parts.length === 1 && isLinkedPart(t.parts[0]) && !t.parts[0].kind);
    if (s.usual_people.length > 1 && (!box || !asMade)) { if (s.active) log.kept.push(s.name); continue; }
    if (s.active) {
      for (const who of s.usual_people) {
        if (box) { addRule(tx, { hard: false, what: "packed", who, slots: [main.name], days: s.days.length ? s.days : null, words: s.name, quote: s.name, refs: refsOf(tx, who, main) } as RuleInput, by, changes); log.packedRules++; }
        // An own meal with no plate said is the home meal's plate made for them (their Sunday dinner at home when the family
        // eats out): never dropped.
        const own = !box ? (ts.length ? ts : [{ parts: [{ from: main.name }], share: null, said: null } as MealTemplate]) : ts.filter((t) => !t.parts.every((p) => isLinkedPart(p) && !p.kind));
        if (own.length) {
          addRule(tx, { hard: false, what: "own", who, slots: [main.name], days: s.days.length ? s.days : null, items: itemsOf(own), words: s.name,
            ...(s.kind === "custom" && !box ? { to: INSTEAD } : s.extras ? { to: EXTRAS } : {}), quote: s.name, refs: refsOf(tx, who, main) } as RuleInput, by, changes);
          log.ownRules++;
        }
      }
      // Their dishes stay theirs (the library rows of their own meal's name: the plan's own meal of the rule reads them); the
      // rules kept to them hold at the home meal, on their days.
      log.movedRows += listLibrary(tx).filter((r) => same(r.slot, s.name)).length;
      for (const r of listRules(tx).filter((x) => x.slots?.some((y) => same(y, s.name)))) {
        const slotsNow = [...new Set(r.slots!.map((y) => (same(y, s.name) ? main.name : y)))];
        updateRule(tx, r.id, { slots: slotsNow, ...(!r.days?.length && s.days.length ? { days: s.days } : {}), ...(!r.who && s.usual_people.length === 1 ? { who: s.usual_people[0] } : {}) }, by, changes);
        log.movedRules++;
      }
    }
    // Their planned days: the dishes go to the home meal's day, marked for them; the day of the old meal goes (one write
    // through the save point, silent: a migration).
    const put: (SlotDayInput & { date: string })[] = [], drop: MealRef[] = [];
    for (const d of listSlotDays(tx, { slot: s.name })) {
      if (!d.date) continue;
      const home = listSlotDays(tx, { from: d.date, to: d.date }).find((x) => same(x.slot, main.name));
      const theirs = d.dishes.map((x) => ({ dish: x.dish, new: x.new, note: x.note, not_for: x.not_for, for_people: x.for_people.length ? x.for_people : s.usual_people,
        ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) }));
      const kept = (home?.dishes ?? []).map((x) => ({ dish: x.dish, new: x.new, note: x.note, not_for: x.not_for, for_people: x.for_people,
        ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) }));
      // A box planned apart from its meal (an older plan) keeps its dishes, theirs on that day: nothing planned is dropped.
      const add = theirs.filter((x) => !kept.some((y) => same(y.dish, x.dish)));
      const people = [...new Set([...(home?.people ?? []), ...d.people])];
      put.push({ date: d.date, slot: main.name, people, ...(home ? {} : { status: d.status }), dishes: [...kept, ...add] });
      drop.push({ date: d.date, slot: d.slot });
      log.movedDishes += add.length;
      log.movedDays++;
    }
    if (put.length) savePlan(tx, { scope: scopeOf("correction", [...put, ...drop], `${s.name} made a plate rule`), put, drop, said: "answer", migration: true }, by, changes);
    tx.delete(slots_t).where(eq(slots_t.id, s.id)).run();
    changes.push(["slots", s.id, "delete", by]);
    log.slots++;
  }
  log.healed = healPlateRefs(tx, by, changes);
  if (log.slots) ruleImpact({ stage: "boot", rule: "migratePlates", quote: "4.5 -> 4.6", before: { slots: log.slots }, after: log, effect: "changed" });
  return log;
}

/** The plate rules as the 4.5 meals they were (an own dish as an add-on, a whole own meal as a meal in place of the home
 *  one, a packed plate as a box of the home meal as made), in memory: what the read and the family's words about meals see,
 *  so "Leo's tiffin" and "dad's breakfast" are still named as they say them. */
export function plateMeals(rules: Rule[], slots: Slot[]): Slot[] {
  const packed = rules.filter((r) => r.what === "packed" && !!r.who).flatMap((r): Slot[] => {
    const main = mealOfRule(r, slots);
    const name = r.words?.trim() || `${r.who}'s box`;
    const ownOf = rules.find((x) => x.what === "own" && same(x.words ?? "", name));
    return main ? [{ id: `packed:${r.id}`, name, kind: "custom", addon_of: null, usual_people: [r.who!], days: r.days ?? [], skip_days: [],
      order: main.order + INSTEAD_STEP, active: true, extras: false, templates: ownOf ? platesOf(ownOf) : [{ parts: [{ from: main.name }], share: null, said: null }] }] : [];
  });
  return [...ownSlots(rules, slots).filter((o) => !packed.some((p) => same(p.name, o.name))), ...packed];
}

/** The plate rules made the 4.5 meals again, saved, for an operation that works with meals by their names (the read, the
 *  family's words about a meal); the plan makes them plate rules again (migratePlates). Their dishes stay on the home meal. */
export function restorePlates(tx: Db, by: string, changes: Change[]): number {
  const rules = listRules(tx), slots = listSlots(tx, { all: true });
  const meals = plateMeals(rules, slots);
  for (const m of meals) {
    if (slots.some((s) => same(s.name, m.name))) continue;
    tx.insert(slots_t).values({ name: m.name, kind: m.kind, addon_of: m.addon_of, usual_people: JSON.stringify(m.usual_people), days: JSON.stringify(m.days), skip_days: "[]",
      order: m.order, active: 1, extras: m.extras ? 1 : 0, templates: JSON.stringify(m.templates), updated_by: by }).run();
    changes.push(["slots", m.id, "insert", by]);
  }
  for (const r of rules.filter((x) => x.what === "own" || x.what === "packed")) { tx.delete(rules_t).where(eq(rules_t.id, r.id)).run(); changes.push(["rules", r.id, "delete", by]); }
  return meals.length;
}
