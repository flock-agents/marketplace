// A meal's notes as the chat and the Week page both say them (owner, round 15: the two never differ): its people's
// variations and rules there ("Nana: less rice, no rice"), who usually eats it but is fasting or away, and each packed plate
// on its days ("Sam's tiffin: Rice, Sambar"). Built from the saved plan and the family's rules and exceptions, one function
// for both: make_plan's message and GET /api/weeks/:week_start.
import { asc } from "drizzle-orm";
import { people as people_t } from "./db/schema";
import type { Db } from "./family";
import { dishKey } from "./dishText";
import { asideOf, countedItems, offOf } from "./makePlan";
import { ruleHolds, type Off, type PlanDay } from "./planDays";
import { holdsOn, listExceptions, type Exception } from "./exceptions";
import { packedOn } from "./plates";
import { fastKind } from "./planDays";
import { listLibrary, listRules, listSlots, type Guest, type Rule, type Slot } from "./slotStore";
import { swapsAt, type Week } from "./planChecks";
import { shownRules } from "./judge/notes";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A meal as its notes read it: who is at it, its dishes with who each is for and kept from. */
export type NotedMeal = { date: string; slot: string; people: string[]; guests?: Guest[]; skip: string | null;
  dishes: { dish: string; for_people: string[]; not_for: string[]; note?: string | null }[] };
/** A meal's notes: the aside on its line, who is off it, and its packed plates. */
export type MealNotes = { aside: string | null; off: string | null; packed: { name: string; who: string; dishes: { name: string; note: string | null }[] }[] };
/** What every meal's notes read, once for a run. */
export type NotesContext = { rules: Rule[]; slots: Slot[]; named: { name: string; label: string | null }[]; home: string[]; exceptions: Exception[]; firstOfDay: Map<string, string>;
  /** The saved week as the rule checks read it (a person's swap at a meal). */ week: Week };

const asPlanDay = (m: NotedMeal): PlanDay => ({ date: m.date, slot: m.slot, people: m.people, guests: m.guests ?? [], occasion: null, new_dishes_allowed: null,
  skip: (m.skip as PlanDay["skip"]) ?? null, edited: false, fixed: false, why: [], fasting: [], dishes: m.dishes.map((x) => x.dish), note: null });
const eatsOf = (m: NotedMeal) => (name: string, who: string) => {
  const x = m.dishes.find((y) => dishKey(y.dish) === dishKey(name));
  return !!x && (!x.for_people.length || x.for_people.some((p) => same(p, who))) && !x.not_for.some((p) => same(p, who));
};

/** The context for a run's meals, in date and planning order: a serving note that counts an item is said once a day, on the
 *  first meal with that item on the plate. */
export function notesContext(db: Db, meals: NotedMeal[]): NotesContext {
  const rules = shownRules(listRules(db)), slots = listSlots(db, { all: true });
  const ps = db.select({ name: people_t.name, label: people_t.label, active: people_t.active, home: people_t.usually_home }).from(people_t).orderBy(asc(people_t.created_at)).all();
  const ctx: NotesContext = { rules, slots, named: ps.map(({ name, label }) => ({ name, label })), home: ps.filter((p) => p.active !== 0 && p.home !== 0).map((p) => p.name),
    exceptions: listExceptions(db), firstOfDay: new Map(),
    week: { days: meals.map(asPlanDay), slots: new Map(), rules, library: listLibrary(db), facts: new Map(), done: new Set(), newDishes: new Map() } };
  const order = (m: NotedMeal) => slots.find((s) => same(s.name, m.slot))?.order ?? 99;
  for (const r of rules.filter((x) => countedItems(x).length > 0))
    for (const m of [...meals].sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b)))
      if (!ctx.firstOfDay.has(`${r.id}|${m.date}`) && asideOf(asPlanDay(m), [r], slots, ctx.named, eatsOf(m))) ctx.firstOfDay.set(`${r.id}|${m.date}`, `${m.date}|${m.slot}`);
  return ctx;
}

/** Who usually eats a meal but is off it that day: fasting (a total fast holds) or away (an exception says so). */
function offAt(ctx: NotesContext, m: NotedMeal): Off[] {
  const slot = ctx.slots.find((s) => same(s.name, m.slot));
  if (!slot || m.skip) return [];
  const usual = slot.usual_people.length ? slot.usual_people : ctx.home;
  const out: Off[] = [];
  for (const p of usual.filter((x) => !m.people.some((y) => same(x, y)))) {
    const fasting = ctx.rules.some((r) => r.what === "fasting" && fastKind(r) !== "food" && (!r.who || same(r.who, p)) && ruleHolds(r, m.date, slot, slot.name, ctx.slots, [...m.people, p]));
    const away = ctx.exceptions.some((e) => e.kind === "away" && holdsOn(e, m.date, m.slot) && (!e.who?.length || e.who.some((w) => same(w, p))));
    if (fasting) out.push({ who: p, why: "fasting" });
    else if (away) out.push({ who: p, why: "away" });
  }
  return out;
}

/** One meal's notes (see the head of this file). */
export function mealNotesOf(ctx: NotesContext, m: NotedMeal): MealNotes {
  const d = asPlanDay(m);
  const said = ctx.rules.filter((r) => !countedItems(r).length || !ctx.firstOfDay.has(`${r.id}|${m.date}`) || ctx.firstOfDay.get(`${r.id}|${m.date}`) === `${m.date}|${m.slot}`);
  const aside = asideOf(d, said, ctx.slots, ctx.named, eatsOf(m));
  const off = offOf({ ...d, off: offAt(ctx, m) }, ctx.named);
  const boxOff = (who: string) => ctx.exceptions.some((e) => e.kind === "box_off" && holdsOn(e, m.date, m.slot) && (!e.who?.length || e.who.some((p) => same(p, who))));
  const packed = m.skip ? [] : packedOn(ctx.rules, m.date, m.slot).filter((x) => m.people.some((p) => same(p, x.who)) && !boxOff(x.who)).map((x) => ({ name: x.name, who: x.who,
    dishes: m.dishes.filter((y) => !y.not_for.some((p) => same(p, x.who)) && (!y.for_people.length || y.for_people.some((p) => same(p, x.who)))
      && !swapsAt(ctx.week, d, y.dish).some((w) => same(w.who, x.who)))
      .map((y) => ({ name: y.dish, note: (y.note ?? "").split("; ").filter((t) => t && (t.includes(x.who) || !/ for /.test(t))).join("; ") || null })) }));
  return { aside, off, packed };
}

/** A meal's notes as quiet lines (the Week page): its aside, who is off it, each packed plate with its dishes. The chat says
 *  the same, on the meal's line. */
export function noteLines(n: MealNotes): string[] {
  return [...(n.aside ? [n.aside] : []), ...(n.off ? [n.off] : []),
    ...n.packed.map((p) => `${p.name}: ${p.dishes.map((d) => (d.note ? `${d.name} (${d.note})` : d.name)).join(", ") || "nothing packed"}`)];
}
