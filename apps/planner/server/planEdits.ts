// Code's half of the family's plan feedback (the model's half: judge/planEdit.ts). Code prepares what the edit read sees (the
// planned meals, each meal's candidates from the plan's own candidate builder, who code noticed a dish may go against a hard
// rule of, the hard rules, the family's words, how often dishes come), then reads every edit the model answers for what code
// notices about it (judge/findings.ts: a meal made already, a dish not listed, a kind of dish named as a dish, one dish twice,
// a dish for no one, someone left with nothing code reads as theirs, a dish against a rule) and saves the edits in ONE write
// through the save point. A finding never stops an edit (owner, exp.6): the caller asks the model once more with the new ones,
// and applies what it answers. Re-scoring and repairing the week around them is the caller's (update.ts runFeedback). What the
// plan of action (judge/feedbackPlan.ts) is made from and checked against is prepared here too: the dates ahead, which meals
// each point names, and the plan as saved for the check.
import { people as people_t } from "./db/schema";
import { addDays, dayLabel, weekdayLong } from "./dates";
import { dishKey } from "./dishText";
import { typesOf } from "./dishType";
import type { Db, Emit } from "./family";
import { listDishFrequencies, listHabits } from "./habits";
import { candidatesOf, choiceDay, mealWords, plateFindings, type Candidate } from "./judge/mealChoice";
import { findingTexts, madeFinding, notAtMealFinding, notPlannedFinding, outOfPlanFinding, ruleFindingsOf, ruleWho, typeFinding, type Finding } from "./judge/findings";
import type { EditMeal, PlanEdit, PlanEditInput } from "./judge/planEdit";
import type { ActionPlanInput, ActionPoint, DoneCheckInput } from "./judge/feedbackPlan";
import { houseCuisines } from "./makePlan";
import { placeOfDish } from "./planChecks";
import { sameDishTwice, weekFor } from "./route/checks";
import { SaveRefused, savePlan } from "./route/savePoint";
import { keyOf, scopeOf, type MealRef } from "./route/scope";
import { keepSwappedOut } from "./changes";
import { commit, listLibrary, listRules, listSlotDays, listSlots, type SlotDay, type SlotDishInput } from "./slotStore";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** The days the edit read sees: two days back (what was just eaten, for a rating or a dish not made) to two weeks on. */
const SEEN_FROM = -2, SEEN_TO = 13;

/** A meal's id in the edit read: its date and meal ("2026-12-02|Lunch"). */
export const mealId = (d: MealRef): string => `${d.date}|${d.slot}`;
/** The meal an id names, as planned; none: undefined. */
export const mealOfId = (meals: ReadonlyMap<string, EditTarget>, id: string): EditTarget | undefined => meals.get(id.trim().toLowerCase());
/** Each person's own dishes at a meal (for_people) and the family's (for everyone). */
const familyOf = (d: Pick<SlotDay, "dishes">) => d.dishes.filter((x) => !x.for_people.length);
const ownOf = (d: Pick<SlotDay, "dishes">) => d.dishes.filter((x) => x.for_people.length > 0);

/** A planned meal the read may change: its slot-day and the candidates of its meal. */
export type EditTarget = { day: SlotDay; candidates: Candidate[]; editable: boolean;
  /** Who the read was shown code noticed a dish may go against a hard rule of there, by dish. */ shownOff: Record<string, string[]> };
export type EditContext = { input: PlanEditInput; meals: Map<string, EditTarget> };

/** What the edit read sees, and each planned meal it may name (by its id, lower case). */
export function editContext(db: Db, o: { today: string; said: string; by: string | null; chat: string[] }): EditContext {
  const planned = listSlotDays(db, { from: addDays(o.today, SEEN_FROM), to: addDays(o.today, SEEN_TO) }).filter((d) => d.dishes.length && !d.skip);
  const w = weekFor(db, planned), library = listLibrary(db), rules = listRules(db), slots = listSlots(db), cuisines = houseCuisines(db);
  const children = db.select().from(people_t).all().filter((p) => p.active !== 0 && p.group === "child").map((p) => p.name.toLowerCase());
  const freq = listDishFrequencies(db), habits = listHabits(db);
  const howOften = new Map<string, string>();
  for (const r of library) {
    const f = freq.get(r.key), said = uniq([r.frequency ?? "", r.said ?? ""].filter(Boolean));
    if (f || said.length) howOften.set(r.key, [f ? `about ${f.times_per_week} a week${f.meals.length ? ` at ${f.meals.join(", ")}` : ""}` : "", ...said.map((x) => `"${x}"`)].filter(Boolean).join("; "));
  }
  const candidates: Record<string, Candidate[]> = {};
  for (const s of slots.filter((x) => planned.some((d) => same(d.slot, x.name)))) {
    const days = planned.filter((d) => same(d.slot, s.name));
    candidates[s.name] = candidatesOf({ slot: s, library, templates: s.templates ?? [], cuisines, howOften, ownItems: undefined,
      child: days.some((d) => d.people.some((p) => children.includes(p.toLowerCase()))),
      filled: uniq(days.flatMap((d) => familyOf(d).map((x) => x.dish))),
      placeOf: (n) => { const pl = placeOfDish(w, s.name, n); return { kind: pl.kind ?? null, sub: pl.sub ?? null }; } });
  }
  const meals = new Map<string, EditTarget>();
  const shown: EditMeal[] = [];
  for (const d of planned) {
    const cands = candidates[slots.find((s) => same(s.name, d.slot))?.name ?? d.slot] ?? [];
    const editable = d.date! >= o.today && d.status !== "confirmed";
    const target: EditTarget = { day: d, candidates: cands, editable, shownOff: {} };
    meals.set(mealId({ date: d.date!, slot: d.slot }).toLowerCase(), target);
    const own: Record<string, string[]> = {};
    for (const x of ownOf(d)) { const who = x.for_people.join(" and "); own[who] = [...(own[who] ?? []), x.dish]; }
    // The family's rule each person's own dishes come from: an edit holds for that meal; how their plate usually is, the rule.
    const ownRule = Object.fromEntries(d.people.flatMap((p) => { const r = rules.find((x) => (x.what === "own" || x.what === "packed") && !!x.who && same(x.who, p)
      && (!x.slots?.length || x.slots.some((sl) => same(sl, d.slot)))); return r ? [[p, r.quote]] : []; }));
    const all = uniq([...cands.map((c) => c.dish), ...d.dishes.map((x) => x.dish)]);
    const fs = editable && d.people.length ? ruleFindingsOf(w, w.days.find((x) => x.date === d.date && same(x.slot, d.slot))!, all) : [];
    const notFor = Object.fromEntries(all.flatMap((n) => { const who = ruleWho(fs, n); return who.length ? [[n, who]] : []; }));
    target.shownOff = notFor;
    shown.push({ id: mealId({ date: d.date!, slot: d.slot }), weekday: weekdayLong(d.date!), meal: d.slot, people: d.people, dishes: familyOf(d).map((x) => x.dish),
      ...(Object.keys(own).length ? { own } : {}), ...(Object.keys(ownRule).length ? { own_rule: ownRule } : {}), ...(Object.keys(notFor).length ? { not_for: notFor } : {}), ...(editable ? {} : { made: true as const }) });
  }
  const input: PlanEditInput = { today: o.today, said: o.said, by: o.by, chat: o.chat, meals: shown, candidates,
    hard_rules: rules.filter((r) => r.hard).map((r) => `${r.who ?? "Everyone"}: ${r.quote}`),
    words: Object.fromEntries(slots.map((s) => [s.name, mealWords(s, rules.filter((r) => !r.hard))]).filter(([, ws]) => (ws as string[]).length)),
    how_often: [...[...freq].flatMap(([k, f]) => { const r = library.find((x) => x.key === k); return r ? [{ what: r.name, times_per_week: f.times_per_week, meals: f.meals }] : []; }),
      ...[...habits].map(([k, h]) => ({ what: k.replace("|", ": "), times_per_week: h.times_per_week, meals: h.meals }))],
    people: db.select().from(people_t).all().filter((p) => p.active !== 0).map((p) => p.name), slots: slots.map((s) => s.name) };
  return { input, meals };
}

/** An edit as it will be saved: the meal, its family plate, each person's own dishes, who is off each family dish (by dish key:
 *  the model's word when it said, else who code noticed), the people it adds to the meal (an own dish for someone not there),
 *  and what code noticed about it. */
export type CheckedEdit = { ref: MealRef; before: SlotDay; family: string[]; own: { who: string[]; dishes: string[] }[]; off: Map<string, string[]>; join: string[];
  words: string; findings: Finding[] };
/** Edits the save point refused (its scope), with why: asked about once, then said. */
export type Refused = { meal: string; dishes: string[]; why: string[] };
/** An edit of no planned meal: nothing to put it on, asked about once. */
export type Unplaced = { meal: string; dishes: string[]; findings: string[] };

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** Each edit read for what code notices about it (owner, exp.6: findings, never a refusal): a meal made already, a dish not
 *  listed, a kind of dish named as a dish, one dish twice, a dish for no one, someone left with nothing code reads as theirs, a
 *  person's own dish against their rules, an own dish for someone not at the meal. The edits to save (`same`: already as asked,
 *  nothing to change) and those of no planned meal. */
export function readEdits(db: Db, ctx: EditContext, edits: PlanEdit[]): { ok: CheckedEdit[]; same: CheckedEdit[]; unplaced: Unplaced[] } {
  const ok: CheckedEdit[] = [], sameAs: CheckedEdit[] = [], unplaced: Unplaced[] = [];
  const types = typesOf(listSlots(db, { all: true }), listLibrary(db));
  for (const e of edits) {
    const t = mealOfId(ctx.meals, e.meal);
    if (!t) { unplaced.push({ meal: e.meal, dishes: e.dishes, findings: [notPlannedFinding(e.meal).text] }); continue; }
    const d = t.day, ref = { date: d.date!, slot: d.slot }, fs: Finding[] = t.editable ? [] : [madeFinding()];
    const onMeal = d.dishes.map((x) => x.dish);
    const listed = new Map([...t.candidates.map((c) => c.dish), ...onMeal].map((n) => [dishKey(n), n]));
    // A dish of the list or the meal by its listed name, else as the read named it.
    const resolve = (n: string): string => listed.get(dishKey(n)) ?? cap(n);
    const family = uniq(e.dishes.map(resolve));
    // Each person's own dishes: as asked of them, else as they are on the meal. Someone not at the meal joins it with theirs.
    const join: string[] = [];
    const asOwn = e.own.map((o) => { const who = d.people.find((p) => same(p, o.who));
      if (!who) { fs.push(notAtMealFinding(o.who)); join.push(o.who); }
      return { who: [who ?? o.who], dishes: uniq(o.dishes.map(resolve)) }; });
    const kept = ownOf(d).map((x) => ({ who: x.for_people.filter((p) => !asOwn.some((o) => o.who.some((w) => same(w, p)))), dishes: [x.dish] })).filter((o) => o.who.length);
    // An own dish the family's plate now has (their rice beside the family's rice) is theirs from the family's plate: never twice.
    const w = weekFor(db, [d]), pd = w.days[0];
    const onFamily = (n: string) => family.some((f) => sameDishTwice(w, d.slot, f, n));
    for (const o of [...kept, ...asOwn]) o.dishes = o.dishes.filter((n) => !onFamily(n));
    // One row a dish: an own dish two people have is theirs together.
    const byDish = new Map<string, { who: string[]; dishes: string[] }>();
    for (const o of [...kept, ...asOwn]) for (const n of o.dishes) { const g = byDish.get(dishKey(n)) ?? { who: [], dishes: [n] }; g.who = uniq([...g.who, ...o.who]); byDish.set(dishKey(n), g); }
    const own = [...byDish.values()];
    const people = [...d.people, ...join];
    const hasOwn = (p: string) => own.some((o) => o.who.some((w) => same(w, p)) && o.dishes.length);
    for (const n of uniq([...e.dishes, ...e.own.flatMap((o) => o.dishes)])) if (!listed.has(dishKey(n)) && types.isType(n)) fs.push(typeFinding(n));
    // Read as a plan choice: the candidates with the meal's own and the family's named dishes beside them; someone with their
    // own dishes has something to eat already.
    const cands: Candidate[] = [...t.candidates, ...family.filter((n) => !t.candidates.some((c) => dishKey(c.dish) === dishKey(n)))
      .map((n) => { const pl = placeOfDish(w, d.slot, n); return { dish: n, kind: pl.kind ?? null, sub: pl.sub ?? null, yours: true }; })];
    const choice = choiceDay(w, { ...pd, people: people.filter((p) => !hasOwn(p)) }, cands, { needsOf: () => [], cookAt: () => null });
    const notFor = e.not_for ? new Map(e.not_for.map((x) => [dishKey(resolve(x.dish)), x.who])) : null;
    fs.push(...plateFindings(w, cands, choice, { dishes: family, notFor, own: [] }).filter((f) => f.kind !== "empty" || !own.length));
    for (const o of asOwn) for (const n of o.dishes) fs.push(...ruleFindingsOf(w, { ...pd, people: o.who }, [n]));
    const noticed = ruleFindingsOf(w, { ...pd, people }, family);
    const off = new Map(family.map((n) => [dishKey(n), notFor ? notFor.get(dishKey(n)) ?? [] : ruleWho(noticed, n)] as const));
    const c: CheckedEdit = { ref, before: d, family, own, off, join, words: e.words, findings: fs.filter((f, i) => fs.findIndex((x) => x.text === f.text) === i) };
    const plate = (fam: string[], ow: { who: string[]; dishes: string[] }[]) => JSON.stringify([fam.map(dishKey).sort(), ow.flatMap((o) => o.dishes.map((n) => `${dishKey(n)}:${o.who.map((x) => x.toLowerCase()).sort()}`)).sort()]);
    const ownBefore = ownOf(d).map((x) => ({ who: x.for_people, dishes: [x.dish] }));
    (plate(family, own) === plate(familyOf(d).map((x) => x.dish), ownBefore) && !join.length ? sameAs : ok).push(c);
  }
  return { ok, same: sameAs, unplaced };
}

/** The findings of an edit the read had not seen in front of it (the meal's `not_for` and `made`): asked about once. */
export function newFindings(ctx: EditContext, e: CheckedEdit): string[] {
  const t = mealOfId(ctx.meals, mealId(e.ref));
  return findingTexts(e.findings.filter((f) => !(f.kind === "made" && t && !t.editable) && !(f.kind === "rule" && !!t && (t.shownOff[f.dish ?? ""] ?? []).length > 0
    && (f.who ?? []).every((p) => (t.shownOff[f.dish ?? ""] ?? []).includes(p)))));
}

/** The days ahead the plan of action resolves the family's days against. */
const CALENDAR_DAYS = 28;
/** What the plan of action is made from: the edit read's input without the candidates, today's weekday and the dates ahead. */
export function actionPlanInput(input: PlanEditInput): ActionPlanInput {
  const { candidates: _c, findings: _f, action_plan: _a, not_done: _n, ...rest } = input;
  return { ...rest, weekday: weekdayLong(input.today), calendar: Array.from({ length: CALENDAR_DAYS }, (_, i) => addDays(input.today, i)).map((date) => ({ date, weekday: weekdayLong(date) })) };
}

/** The meals the plan of action has an edit of: the point's own when the edit names one the plan holds, else every point's. */
const plannedMeals = (points: ActionPoint[], point: string | undefined): string[] => {
  const own = points.find((p) => p.id === point);
  return (own ? [own] : points).flatMap((p) => p.meals).map((m) => m.trim().toLowerCase());
};
/** An edit of a meal the plan of action names for no point that changes it (a finding, asked about once; no plan: none). */
export function planScopeFindings(points: ActionPoint[], e: CheckedEdit, point: string | undefined): string[] {
  return points.length && !plannedMeals(points, point).includes(mealId(e.ref).toLowerCase()) ? [outOfPlanFinding().text] : [];
}
/** The planned meals a point names, as refs. */
export const pointMeals = (ctx: EditContext, p: ActionPoint): MealRef[] =>
  p.meals.flatMap((id) => { const t = mealOfId(ctx.meals, id); return t ? [{ date: t.day.date!, slot: t.day.slot }] : []; });

/** A point's dates said in words ("Friday 11 Dec to Sunday 20 Dec"; a few apart, each). */
export function datesText(dates: string[]): string {
  const ds = uniq(dates).sort();
  if (!ds.length) return "";
  const run = ds.every((d, i) => i === 0 || addDays(ds[i - 1], 1) === d);
  return run && ds.length > 2 ? `${dayLabelLong(ds[0])} to ${dayLabelLong(ds[ds.length - 1])}` : ds.map(dayLabelLong).join(", ");
}
const dayLabelLong = (d: string) => `${weekdayLong(d)} ${dayLabel(d).split(" ").slice(1).join(" ")}`;

/** What the check reads: the points, the planned meals as saved now (from today), and the meals this message changed. */
export function doneCheckInput(db: Db, o: { today: string; points: ActionPoint[]; before: SlotDay[]; remembered: string[]; asked: string[] }): DoneCheckInput {
  const now = editContext(db, { today: o.today, said: "", by: null, chat: [] }).input.meals.filter((m) => m.id >= o.today);
  const plate = (d: Pick<SlotDay, "dishes">) => d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join(" and ")})` : ""}`);
  const after = new Map(listSlotDays(db, { from: o.today }).map((d) => [mealId({ date: d.date!, slot: d.slot }), d]));
  const changed = o.before.flatMap((d) => { const id = mealId({ date: d.date!, slot: d.slot }), a = after.get(id);
    const was = plate(d), is = a ? plate(a) : [];
    return JSON.stringify(was) === JSON.stringify(is) ? [] : [{ id, before: was, after: is }]; });
  return { today: o.today, points: o.points.map(({ people: _p, ...p }) => p), meals: now, changed, remembered: o.remembered, asked: o.asked };
}

/** A dish as saved again, all it holds kept. */
const keptDish = (x: SlotDay["dishes"][number]): SlotDishInput => ({ dish: x.dish, new: x.new, feedback_asked: x.feedback_asked, note: x.note, not_for: x.not_for, for_people: x.for_people,
  ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) });

/** The edits saved in one write through the save point, each meal set by the family (edited): each family dish off for whoever
 *  the edit says (the model's word, else who code noticed), each person's own dishes theirs, someone given an own dish there
 *  at the meal. The
 *  dishes swapped out are kept as feedback, with their words. A write the save point refuses is tried meal by meal: the meals
 *  it refuses come back with its reasons, nothing of them saved. */
export function saveEdits(db: Db, emit: Emit, edits: CheckedEdit[], by: string, who: string | null): Refused[] {
  if (!edits.length) return [];
  try { writeEdits(db, emit, edits, by, who); return []; } catch (e) {
    if (!(e instanceof SaveRefused)) throw e;
    if (edits.length === 1) return [{ meal: mealId(edits[0].ref), dishes: edits[0].family, why: e.problems }];
  }
  return edits.flatMap((e) => refusedAt(db, emit, e, by, who));
}
function refusedAt(db: Db, emit: Emit, e: CheckedEdit, by: string, who: string | null): Refused[] {
  try { writeEdits(db, emit, [e], by, who); return []; } catch (x) {
    if (!(x instanceof SaveRefused)) throw x;
    return [{ meal: mealId(e.ref), dishes: e.family, why: x.problems }];
  }
}
function writeEdits(db: Db, emit: Emit, edits: CheckedEdit[], by: string, who: string | null): void {
  commit(db, emit, (tx, ch) => {
    const put = edits.map((e) => {
      const was = (n: string, forPeople: string[]) => e.before.dishes.find((x) => dishKey(x.dish) === dishKey(n) && JSON.stringify([...x.for_people].sort()) === JSON.stringify([...forPeople].sort()));
      const family = e.family.map((n) => { const x = was(n, []); return { ...(x ? keptDish(x) : { dish: n }), not_for: e.off.get(dishKey(n)) ?? [] }; });
      const own = e.own.flatMap((o) => o.dishes.map((n) => { const x = was(n, o.who); return x ? keptDish(x) : { dish: n, for_people: o.who, not_for: [] }; }));
      return { date: e.ref.date, slot: e.ref.slot, edited: true, ...(e.join.length ? { people: uniq([...e.before.people, ...e.join]) } : {}), dishes: [...family, ...own] };
    });
    savePlan(tx, { scope: scopeOf("meal", edits.map((e) => e.ref), "the family's feedback on the plan"), put, said: new Set(edits.map((e) => keyOf(e.ref))) }, by, ch);
    for (const e of edits) {
      const now = [...e.family, ...e.own.flatMap((o) => o.dishes)];
      const out = e.before.dishes.map((x) => x.dish).filter((n) => !now.some((y) => dishKey(y) === dishKey(n)));
      keepSwappedOut(tx, { date: e.ref.date, slot: e.ref.slot, out, to: now.join(", "), who, quote: e.words || null }, by, ch);
    }
  });
}
