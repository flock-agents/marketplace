// A live run replayed (round 16): the family's own lines sent through the planner's operations, with a fake model that answers
// each update read as the run's read log shows it did (data/read-log.jsonl) and each feedback edit read with the answer given, and
// every other call plainly (nothing in a dish, a pinch of salt). After each step the plan's loop is checked against what was
// saved and sent: re-scoring the saved plan gives the loop's final scores, no meal is below its bar unless it was asked about or
// said, and every meal the step changed is in the step's message.
import { weekdayLong } from "./dates";
import type { Db } from "./family";
import { changedMeals, loopsOf } from "./makePlan";
import type { ModelRequest, ModelResult } from "./model";
import { slotDayKey } from "./planDays";
import { scorePlan } from "./score/scorePlan";
import { listLibrary, listSlotDays, type SlotDay } from "./slotStore";
import { catalogDishId, catalogKind } from "./kinds";
import { placeOfDish, type Week } from "./planChecks";

export type LoggedRead = { at: string; lines: string[]; answer: Record<string, unknown> };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** A line's words, without its number and who said it. */
const textOf = (line: string) => line.replace(/^\d+\.\s*/, "").replace(/^[^:]{1,40}:\s+/, "").trim().toLowerCase();
const family = (lines: string[]) => lines.filter((l) => !l.startsWith("Q:")).map(textOf).filter(Boolean);

/** The fake model of a run: each update read answered by the first logged read (not used yet) one of whose lines is one of the
 *  new lines; a feedback edit read by `feedback[words]` (judge/planEdit.ts's answer; a function of the read's input when it needs
 *  the plan as it is then); none given: nothing to change. A feedback plan of action by `plans[words]` (none given: one point
 *  about every meal); the check of it: every point done. */
export type FeedbackAnswers = Record<string, Record<string, unknown> | ((user: any) => Record<string, unknown>)>;
export function replayModel(reads: LoggedRead[], feedback: FeedbackAnswers, plans: Record<string, unknown> = {}) {
  const used = new Set<number>();
  const calls: { purpose: string; read?: number }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (p === "update: read the new lines") {
      const now = family(user.new ?? []);
      const i = reads.findIndex((r, n) => !used.has(n) && family(r.lines).some((t) => now.some((x) => x === t || x.includes(t) || t.includes(x))));
      calls.push({ purpose: p, ...(i >= 0 ? { read: i } : {}) });
      if (i < 0) return ok({});
      used.add(i);
      return ok(reads[i].answer);
    }
    calls.push({ purpose: p });
    if (p.includes("feedback action plan")) return ok(plans[user.said] ?? onePoint(user));
    if (p.includes("feedback done check")) return ok({ points: (user.points ?? []).map((x: { id: string }) => ({ id: x.id, done: true })) });
    if (p.includes("plan feedback")) { const a = feedback[user.said]; return ok(typeof a === "function" ? a(user) : a ?? { edits: [], remember: [], no_change: [] }); }
    if (p.includes("how dishes are made")) return ok(fakeBlocks(user));
    if (p.includes("how often habits come")) return ok(fakeHabits(user));
    if (p.includes("how often dishes come")) return ok(fakeDishFrequencies(user));
    if (p.includes("cooking time per visit")) return ok(fakeVisits(user));
    if (p.includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (p.includes("guests")) return ok({ rules: [] });
    if (p.includes("calendar")) return ok({ changes: [] });
    if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
  return { model, calls, used };
}

/** The fake plan of action of a feedback message with none given (test data): the whole message one point, about every planned
 *  meal, any action. */
const onePoint = (user: { said?: string; meals?: { id: string }[] }) => ({ points: [{ id: "p1", quote: user.said ?? "", means: user.said ?? "",
  meals: (user.meals ?? []).map((m) => m.id), actions: ["edit", "remember", "fact", "no_change"] }] });

/** The fake judgement of how dishes are made, as a cook would say it (test data, never the planner's): breads from one atta
 *  dough on the tawa, rice dishes from one pot of cooked rice, dosa and uttapam from one batter, pastas from the sauce their name
 *  says; garlic bread and jeera aloo their own process. A dish it does not know: nothing said (the usual estimate). */
type Fake = { base: { name: string; foods: string[]; minutes: number } | null; finish_minutes: number; ingredients: string[]; utensils: string[] };
const FAKE_WORK: [RegExp, Fake][] = [
  [/roti|chapati|phulka/i, { base: { name: "atta dough", foods: ["atta"], minutes: 10 }, finish_minutes: 8, ingredients: ["atta"], utensils: ["tawa"] }],
  [/paratha/i, { base: { name: "atta dough", foods: ["atta"], minutes: 10 }, finish_minutes: 15, ingredients: ["atta"], utensils: ["tawa"] }],
  [/curd rice/i, { base: { name: "cooked rice", foods: ["rice"], minutes: 15 }, finish_minutes: 5, ingredients: ["rice", "curd"], utensils: ["pressure cooker"] }],
  [/^(?:steamed |plain )?rice$|chawal/i, { base: { name: "cooked rice", foods: ["rice"], minutes: 15 }, finish_minutes: 2, ingredients: ["rice"], utensils: ["pressure cooker"] }],
  [/dosa|uttapam/i, { base: { name: "dosa batter", foods: ["rice", "urad dal"], minutes: 5 }, finish_minutes: 15, ingredients: ["onion"], utensils: ["tawa"] }],
  [/arrabbiata/i, { base: { name: "arrabbiata sauce", foods: ["tomato"], minutes: 15 }, finish_minutes: 10, ingredients: ["tomato", "garlic", "pasta"], utensils: ["pot", "pan"] }],
  [/garlic bread/i, { base: null, finish_minutes: 12, ingredients: ["bread", "garlic", "butter"], utensils: ["oven"] }],
  [/jeera aloo/i, { base: null, finish_minutes: 20, ingredients: ["potato", "cumin", "coriander"], utensils: ["kadai"] }]];
export function fakeBlocks(user: { dishes?: string[] }): { dishes: unknown[] } {
  return { dishes: (user.dishes ?? []).map((dish) => { const f = FAKE_WORK.find(([re]) => re.test(dish))?.[1]; return f ? { dish, ...f } : { dish }; }) };
}

/** The fake estimate of a cook's session (test data): the dishes' work, things in parallel, about two thirds of their sum, at
 *  least 20 minutes. */
export function fakeVisits(user: { visits?: { key: string; meals: { dishes: { name: string; work_minutes?: number }[] }[] }[] }): { visits: unknown[] } {
  return { visits: (user.visits ?? []).map((v) => { const sum = v.meals.flatMap((m) => m.dishes).reduce((n, d) => n + (d.work_minutes ?? 20), 0);
    return { key: v.key, minutes: Math.max(20, Math.round((sum * 2) / 3)), why: "rice and dal in the cooker while the sabzi cooks" }; }) };
}

/** The fake judgement of a family dish's frequency (test data): a count said ("2/week") is that many; else twice a week; at the
 *  meals it is in. */
export function fakeDishFrequencies(user: { dishes?: { dish: string; at: string[]; how_often: string | null }[] }): { dishes: unknown[] } {
  return { dishes: (user.dishes ?? []).map((d) => ({ dish: d.dish, times_per_week: Number(/^(\d)\/week/.exec(d.how_often ?? "")?.[1] ?? 2), meals: d.at, why: "as they said" })) };
}

/** The fake judgement of a habit (test data): said as usual, most days; else once or twice a week, at dinner when it was said
 *  there. */
export function fakeHabits(user: { habits?: { key: string; meals_said: string[]; dishes: string[] }[] }): { habits: unknown[] } {
  return { habits: (user.habits ?? []).map((h) => ({ key: h.key, times_per_week: (h as { words?: string[] }).words?.some((w) => /usually|mostly/i.test(w)) ? 6 : 1.5, meals: h.meals_said.some((m) => /dinner/i.test(m)) ? h.meals_said.filter((m) => /dinner/i.test(m)) : h.meals_said.slice(0, 1),
    why: "now and then" })) };
}

/** The update op's body for a logged read's family lines, as the Butler sends a message. */
export const linesOf = (r: LoggedRead, who: string, id: string) => ({ butler: "Butler",
  chat: r.lines.filter((l) => !l.startsWith("Q:")).map((l, i) => ({ id: `${id}.${i}`, who, text: l.replace(/^\d+\.\s*/, "").replace(/^[^:]{1,40}:\s+/, "") })) });

/** What a step left wrong, in words (empty: right): a saved meal re-scored differently from the loop's final score, a meal below
 *  its bar neither asked about nor said, a meal the step changed that its message does not name. */
export function stepProblems(db: Db, o: { runsBefore: number; before: SlotDay[]; message: string | undefined; household?: unknown }): string[] {
  const out: string[] = [];
  const runs = loopsOf(db).slice(o.runsBefore);
  // A meal a later run of the step planned is that run's; one a later run planned near (the same week: repeats and the day's
  // cooking are read across it) is re-scored by that run's loop, which judged the week with it: equality is the last word's.
  const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 7 * 86_400_000;
  const later = (i: number, key: string, date: string) => runs.slice(i + 1).some((r) => r.meals.some((m) => slotDayKey(m.date, m.slot) === key || near(m.date, date)));
  for (const [i, r] of runs.entries()) {
    const saved = new Map(scorePlan(db, { from: r.from, to: r.to }, { today: r.today, household: o.household }).meals.map((m) => [slotDayKey(m.date, m.slot), m]));
    for (const m of r.meals) {
      const key = slotDayKey(m.date, m.slot);
      if (later(i, key, m.date)) continue;
      const s = saved.get(key);
      if (!s) { out.push(`${key}: planned but not in the saved plan's score`); continue; }
      if (Math.abs(s.overall - m.overall) > 0.05 || Math.abs(s.scores.ease - m.ease) > 0.05) out.push(`${key}: loop ${m.overall}/${m.ease}, saved ${s.overall}/${s.scores.ease}${process.env.REPLAY_WHY ? ` loop-only [${m.reasons.filter((x) => !s.reasons.includes(x)).join(" | ")}] saved-only [${s.reasons.filter((x) => !m.reasons.includes(x)).join(" | ")}]` : ""}`);
      const said = r.asked.includes(key) || r.noted.includes(key);
      if ((m.ease < m.easeBar || m.hardFailed.length) && !said) out.push(`${key}: below its bar (ease ${m.ease} < ${m.easeBar}${m.hardFailed.length ? `, ${m.hardFailed.join(", ")}` : ""}) and not said`);
    }
  }
  const after = listSlotDays(db, {});
  const msg = (o.message ?? "").toLowerCase();
  for (const key of changedMeals(o.before, after)) {
    const [date, slot] = key.split("|");
    const day = weekdayLong(date).toLowerCase();
    const named = msg.includes(`${day} ${slot}`) || ((msg.includes(`*${day}*`) || msg.includes(`_${day}_`)) && msg.includes(slot));
    if (!named) out.push(`${key}: changed, not in the message`);
  }
  return out;
}

/** Who eats what at a meal: each person's plate (the dishes for everyone they are not off, and their own). */
export const plateOf = (d: SlotDay, who: string) => d.dishes.filter((x) => (x.for_people.length ? x.for_people.includes(who) : d.people.includes(who) && !x.not_for.includes(who)));
const kindOfDish = (db: Db, slot: string, n: string) => placeOfDish({ library: listLibrary(db), slots: new Map(), rules: [], days: [], facts: new Map(), done: new Set(), newDishes: new Map() } as unknown as Week, slot, n).kind;
/** The people with two dishes of one catalog kind on their plate at a meal (two breads, two sabzis: a double plate). */
export function doublePlates(db: Db, week: SlotDay[]): string[] {
  return week.filter((d) => d.dishes.length).flatMap((d) => d.people.flatMap((p) => {
    const kinds = plateOf(d, p).map((x) => kindOfDish(db, d.slot, x.dish)).filter((k): k is string => !!k && catalogKind(k)?.part !== "side");
    const twice = kinds.filter((k, i) => kinds.indexOf(k) !== i);
    return twice.length ? [`${d.date} ${d.slot} ${p}: ${twice.join(", ")}`] : [];
  }));
}
/** A catalog dish (by its id, whatever its name) at two home meals of one day. */
export function sameDayRepeats(db: Db, week: SlotDay[]): string[] {
  return [...new Set(week.map((d) => d.date!))].flatMap((date) => {
    const ids = week.filter((d) => d.date === date && d.dishes.length).flatMap((d) => [...new Set(d.dishes.filter((x) => !catalogKind(kindOfDish(db, d.slot, x.dish) ?? "")?.staple && catalogKind(kindOfDish(db, d.slot, x.dish) ?? "")?.part !== "side").map((x) => catalogDishId(x.dish)))]);
    const twice = ids.filter((x, i) => ids.indexOf(x) !== i);
    return twice.length ? [`${date}: ${twice.join(", ")}`] : [];
  });
}
