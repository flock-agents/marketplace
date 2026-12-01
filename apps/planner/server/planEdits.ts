// Code's half of the family's plan feedback (the model's half: judge/planEdit.ts). Code prepares what the edit read sees (the
// planned meals, each meal's candidates from the plan's own candidate builder, the hard rules, the family's words, how often
// dishes come), then checks every edit the read answers like a plan choice (only listed or family-named dishes, never a kind of
// dish as a dish, no dish twice, no dish for no one, everyone at the table keeps something, a person's own dishes kept to their
// rules) and saves the edits that check out in ONE write through the save point. Re-scoring and repairing the week around them
// is the caller's (update.ts runFeedback), through the plan's own loop.
import { people as people_t } from "./db/schema";
import { addDays, weekdayLong } from "./dates";
import { dishKey } from "./dishText";
import { typesOf } from "./dishType";
import type { Db, Emit } from "./family";
import { listDishFrequencies, listHabits } from "./habits";
import { candidatesOf, choiceDay, choiceProblems, mealWords, type Candidate } from "./judge/mealChoice";
import type { EditMeal, PlanEdit, PlanEditInput } from "./judge/planEdit";
import { houseCuisines } from "./makePlan";
import { placeOfDish, ruleBreaks } from "./planChecks";
import { offByRules, sameDishTwice, weekFor } from "./route/checks";
import { SaveRefused, savePlan } from "./route/savePoint";
import { keyOf, scopeOf, type MealRef } from "./route/scope";
import { keepSwappedOut } from "./changes";
import { commit, listLibrary, listRules, listSlotDays, listSlots, newDishesPerWeek, type SlotDay, type SlotDishInput } from "./slotStore";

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
export type EditTarget = { day: SlotDay; candidates: Candidate[]; editable: boolean };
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
  const newAllowed = newDishesPerWeek(db) > 0;
  const candidates: Record<string, Candidate[]> = {};
  for (const s of slots.filter((x) => planned.some((d) => same(d.slot, x.name)))) {
    const days = planned.filter((d) => same(d.slot, s.name));
    candidates[s.name] = candidatesOf({ slot: s, library, templates: s.templates ?? [], cuisines, newAllowed, howOften, ownItems: undefined,
      child: days.some((d) => d.people.some((p) => children.includes(p.toLowerCase()))),
      filled: uniq(days.flatMap((d) => familyOf(d).map((x) => x.dish))),
      placeOf: (n) => { const pl = placeOfDish(w, s.name, n); return { kind: pl.kind ?? null, sub: pl.sub ?? null }; } });
  }
  const meals = new Map<string, EditTarget>();
  const shown: EditMeal[] = [];
  for (const d of planned) {
    const cands = candidates[slots.find((s) => same(s.name, d.slot))?.name ?? d.slot] ?? [];
    const editable = d.date! >= o.today && d.status !== "confirmed";
    meals.set(mealId({ date: d.date!, slot: d.slot }).toLowerCase(), { day: d, candidates: cands, editable });
    const own: Record<string, string[]> = {};
    for (const x of ownOf(d)) { const who = x.for_people.join(" and "); own[who] = [...(own[who] ?? []), x.dish]; }
    // The family's rule each person's own dishes come from: an edit holds for that meal; how their plate usually is, the rule.
    const ownRule = Object.fromEntries(d.people.flatMap((p) => { const r = rules.find((x) => (x.what === "own" || x.what === "packed") && !!x.who && same(x.who, p)
      && (!x.slots?.length || x.slots.some((sl) => same(sl, d.slot)))); return r ? [[p, r.quote]] : []; }));
    const off = editable ? offByRules(db, d, uniq([...cands.map((c) => c.dish), ...d.dishes.map((x) => x.dish)])) : new Map<string, string[]>();
    const names = new Map([...cands.map((c) => c.dish), ...d.dishes.map((x) => x.dish)].map((n) => [dishKey(n), n]));
    const notFor = Object.fromEntries([...off].map(([k, ps]) => [names.get(k) ?? k, ps]));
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

/** An edit that checks out: the meal, its family plate and each person's own dishes (kept or asked) as they will be saved. */
export type CheckedEdit = { ref: MealRef; before: SlotDay; family: string[]; own: { who: string[]; dishes: string[] }[]; why: string; words: string };
export type Refused = { meal: string; dishes: string[]; why: string[] };

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** Each edit checked for what makes a plate wrong, never for being off a meal's usual list (owner, exp.5: that is the model's
 *  judgement and the score's): a kind of dish named as a dish, one dish twice, a dish no one at the table may have, someone
 *  left with nothing, a person's own dish against their rules. The edits that check out (`same`: already as asked, nothing to
 *  change) and those refused with why. */
export function checkEdits(db: Db, ctx: EditContext, edits: PlanEdit[]): { ok: CheckedEdit[]; same: CheckedEdit[]; refused: Refused[] } {
  const ok: CheckedEdit[] = [], sameAs: CheckedEdit[] = [], refused: Refused[] = [];
  const types = typesOf(listSlots(db, { all: true }), listLibrary(db));
  for (const e of edits) {
    const t = mealOfId(ctx.meals, e.meal);
    if (!t) { refused.push({ meal: e.meal, dishes: e.dishes, why: [`${e.meal} is not a planned meal`] }); continue; }
    if (!t.editable) { refused.push({ meal: e.meal, dishes: e.dishes, why: ["that meal is made already"] }); continue; }
    const d = t.day, ref = { date: d.date!, slot: d.slot }, why: string[] = [];
    const onMeal = d.dishes.map((x) => x.dish);
    const listed = new Map([...t.candidates.map((c) => c.dish), ...onMeal].map((n) => [dishKey(n), n]));
    // A dish of the list or the meal by its listed name, else as the read named it.
    const resolve = (n: string): string => listed.get(dishKey(n)) ?? cap(n);
    for (const n of uniq([...e.dishes, ...e.own.flatMap((o) => o.dishes)])) if (!listed.has(dishKey(n)) && types.isType(n)) why.push(`${n} is a kind of dish, not a dish: name one dish`);
    if (why.length) { refused.push({ meal: e.meal, dishes: e.dishes, why }); continue; }
    const family = uniq(e.dishes.map(resolve));
    // Each person's own dishes: as asked of them, else as they are on the meal.
    for (const o of e.own) if (!d.people.some((p) => same(p, o.who))) why.push(`${o.who} is not at that meal`);
    const asOwn = e.own.flatMap((o) => { const who = d.people.find((p) => same(p, o.who)); return who ? [{ who: [who], dishes: uniq(o.dishes.map(resolve)) }] : []; });
    const kept = ownOf(d).map((x) => ({ who: x.for_people.filter((p) => !asOwn.some((o) => o.who.some((w) => same(w, p)))), dishes: [x.dish] })).filter((o) => o.who.length);
    // An own dish the family's plate now has (their rice beside the family's rice) is theirs from the family's plate: never twice.
    const w = weekFor(db, [d]), pd = w.days[0];
    const onFamily = (n: string) => family.some((f) => sameDishTwice(w, d.slot, f, n));
    for (const o of [...kept, ...asOwn]) o.dishes = o.dishes.filter((n) => !onFamily(n));
    const own = [...kept, ...asOwn].filter((o) => o.dishes.length);
    const hasOwn = (p: string) => own.some((o) => o.who.some((w) => same(w, p)) && o.dishes.length);
    // Checked as a plan choice: the candidates with the meal's own and the family's named dishes beside them; someone with
    // their own dishes has something to eat already.
    const cands: Candidate[] = [...t.candidates, ...family.filter((n) => !t.candidates.some((c) => dishKey(c.dish) === dishKey(n)))
      .map((n) => { const pl = placeOfDish(w, d.slot, n); return { dish: n, kind: pl.kind ?? null, sub: pl.sub ?? null, yours: true }; })];
    const choice = choiceDay(w, { ...pd, people: d.people.filter((p) => !hasOwn(p)) }, cands, { needsOf: () => [], cookAt: () => null });
    why.push(...(family.length ? choiceProblems(w, cands, choice, family) : choice.people.length ? ["no dishes for everyone"] : []));
    for (const o of own.filter((x) => asOwn.includes(x))) for (const n of o.dishes) for (const p of o.who) why.push(...ruleBreaks(w, { ...pd, people: [p] }, n));
    if (why.length) { refused.push({ meal: e.meal, dishes: e.dishes, why: uniq(why) }); continue; }
    const c: CheckedEdit = { ref, before: d, family, own, why: e.why, words: e.words };
    const plate = (fam: string[], ow: { who: string[]; dishes: string[] }[]) => JSON.stringify([fam.map(dishKey).sort(), ow.flatMap((o) => o.dishes.map((n) => `${dishKey(n)}:${o.who.map((x) => x.toLowerCase()).sort()}`)).sort()]);
    const ownBefore = ownOf(d).map((x) => ({ who: x.for_people, dishes: [x.dish] }));
    (plate(family, own) === plate(familyOf(d).map((x) => x.dish), ownBefore) ? sameAs : ok).push(c);
  }
  return { ok, same: sameAs, refused };
}

/** A dish as saved again, all it holds kept. */
const keptDish = (x: SlotDay["dishes"][number]): SlotDishInput => ({ dish: x.dish, new: x.new, feedback_asked: x.feedback_asked, note: x.note, not_for: x.not_for, for_people: x.for_people,
  ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) });

/** The checked edits saved in one write through the save point, each meal set by the family (edited): the family's dishes off
 *  for whoever a hard rule keeps off them (the plan's loop then gives them their own), each person's own dishes theirs. The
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
      const off = offByRules(tx, e.before, e.family);
      const family = e.family.map((n) => { const x = was(n, []); return { ...(x ? keptDish(x) : { dish: n }), not_for: off.get(dishKey(n)) ?? [] }; });
      const own = e.own.flatMap((o) => o.dishes.map((n) => { const x = was(n, o.who); return x ? keptDish(x) : { dish: n, for_people: o.who, not_for: [] }; }));
      return { date: e.ref.date, slot: e.ref.slot, edited: true, dishes: [...family, ...own] };
    });
    savePlan(tx, { scope: scopeOf("meal", edits.map((e) => e.ref), "the family's feedback on the plan"), put, said: new Set(edits.map((e) => keyOf(e.ref))) }, by, ch);
    for (const e of edits) {
      const now = [...e.family, ...e.own.flatMap((o) => o.dishes)];
      const out = e.before.dishes.map((x) => x.dish).filter((n) => !now.some((y) => dishKey(y) === dishKey(n)));
      keepSwappedOut(tx, { date: e.ref.date, slot: e.ref.slot, out, to: now.join(", "), who, quote: e.words || null }, by, ch);
    }
  });
}
