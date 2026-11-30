// The score drives the plan (owner, round 13): each planned meal is scored, and one that fails a gate or leaves someone below
// their bar is repaired with small changes (a dish swapped for another of its kind, the plate's missing part added, a dish that
// breaks a rule replaced by the closest allowed one, one person given their own dish, a dish that keeps someone's goal), each
// re-scored and kept only when the meal's gates are no worse and the WEEK's overall score under the household's weights goes
// up (never one score chased: more protein that costs more variety than it gives is not kept); then the meal planned anew; and
// what still cannot be made right becomes one plain question for the family. Hard rules stay gates, never traded off. Nothing
// is just dropped. Pure: the plan's own pieces come in as functions.
import { weekdayLong } from "./dates";
import { slotDayKey, type PlanDay } from "./planDays";
import { ruleImpact } from "./ruleImpact";
import type { MealScore } from "./score/types";

/** A change to try on a meal: its dishes, and the one dish given to some people only (their own). `goal`: the person and goal
 *  it is for, when it adds what keeps a goal. */
export type Candidate = { dishes: string[]; own?: { dish: string; who: string[] }; why: string; goal?: { who: string; goal: string; kind: string };
  /** Other meals changed with it: a dish moved to another day (the two days' plates exchanged), or someone's own add-on folded
   *  into the family's meal. */ also?: { day: PlanDay; dishes: string[] }[] };
export type RepairDeps = {
  /** The planned meals scored as they are now, by slot-day key (a meal and its add-ons). */ score: () => Map<string, MealScore>;
  /** The lowest score a person may have at a meal (their bar: lower for someone who adjusts, moved by an exception there). */ bar: (person: string, d: PlanDay) => number;
  /** The small changes to try on a meal, closest first. */ candidates: (d: PlanDay, m: MealScore) => Candidate[];
  /** Put a change on a meal (its dishes and their people). */ apply: (d: PlanDay, c: Candidate) => void;
  /** The meal planned anew (its template and items chosen again, its dishes now kept off); null when nothing comes. */ anew: (d: PlanDay) => Candidate | null;
  log: (line: string) => void;
};
/** How many small changes a meal is tried with. */
export const REPAIR_TRIES = 12;
/** A trade the weights cannot settle: a goal kept at a cost to the week's overall score smaller than this (of 10). */
export const CLOSE_CALL = 0.15;

const lowOf = (m: MealScore, bar: (p: string) => number) => Object.entries(m.scores.person).filter(([p, v]) => v < bar(p)).map(([p]) => p);
const failed = (m: MealScore) => m.gates.filter((g) => !g.ok).length;
/** Does a meal pass: every gate, everyone at or above their bar. */
export const passes = (m: MealScore, bar: (p: string) => number): boolean => !failed(m) && !lowOf(m, bar).length;
/** Is meal `a` better than `b` on its own: fewer failed gates, then the overall. (The loop judges by the week's overall.) */
export const better = (a: MealScore, b: MealScore, _bar?: (p: string) => number): boolean => failed(a) < failed(b) || (failed(a) === failed(b) && a.overall > b.overall);
const weekMean = (all: Map<string, MealScore>) => { const xs = [...all.values()].map((m) => m.overall); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; };

/** A trade left open: a goal of someone's kept only at a cost the weights do not settle, and what it costs. */
export type Trade = { who: string; goal: string; kind: string; costs: "variety" | "ease" };
export type Pending = { day: PlanDay; score: MealScore; trade?: Trade };

/** Every meal that does not pass, repaired, then planned anew; returns the meals still not passing, with their best score and
 *  a trade the weights could not settle. */
export function repairPlan(meals: PlanDay[], deps: RepairDeps): Pending[] {
  const pending: Pending[] = [];
  for (const d of meals) {
    const key = slotDayKey(d.date, d.slot), bar = (p: string) => deps.bar(p, d);
    const all0 = deps.score(), now = all0.get(key);
    if (!now || passes(now, bar)) continue;
    const start: Candidate = { dishes: [...d.dishes], why: "as filled" };
    let best = { c: start, s: now, week: weekMean(all0) };
    let trade: Trade | undefined;
    const tryOne = (c: Candidate) => {
      const back = (c.also ?? []).map((x) => ({ day: x.day, dishes: [...x.day.dishes] }));
      deps.apply(d, c);
      for (const x of c.also ?? []) deps.apply(x.day, { dishes: x.dishes, why: c.why });
      const all = deps.score(), s = all.get(key), week = weekMean(all);
      if (s) {
        // Fewer failed gates first (a hard rule, a full plate, the cook's time); then only what raises the week as a whole.
        const keep = failed(s) < failed(best.s) || (failed(s) === failed(best.s) && week > best.week + 1e-9);
        if (keep) best = { c, s, week };
        else if (c.goal && failed(s) <= failed(best.s) + 1 && !lowOf(s, bar).includes(c.goal.who) && lowOf(best.s, bar).includes(c.goal.who)) {
          // A goal kept at a cost: a cook's limit broken (ease), or the week's overall lower by little (variety).
          const ease = s.gates.some((g) => g.gate === "ease_cutoff" && !g.ok) && !best.s.gates.some((g) => g.gate === "ease_cutoff" && !g.ok);
          if (ease || best.week - week < CLOSE_CALL) trade ??= { who: c.goal.who, goal: c.goal.goal, kind: c.goal.kind, costs: ease ? "ease" : "variety" };
        }
      }
      if (best.c !== c) for (const x of back) deps.apply(x.day, { dishes: x.dishes, why: "back" });
      deps.apply(d, best.c);
    };
    for (const c of deps.candidates(d, now).slice(0, REPAIR_TRIES)) { tryOne(c); if (passes(best.s, bar)) break; }
    if (!passes(best.s, bar)) { const c = deps.anew(d); if (c) tryOne(c); }
    deps.apply(d, best.c);
    const label = `${d.date} ${d.slot}`;
    if (best.c !== start) ruleImpact({ stage: "plan", rule: passes(best.s, bar) ? "repair.fixed" : "repair.better", quote: label, before: start.dishes, after: best.c.dishes, effect: "changed" });
    deps.log(`repair ${label}: was ${now.overall} (${now.reasons.filter((r) => r.startsWith("gate") || /person \S+ \S+ [0-6](\.|:)/.test(r)).join("; ").slice(0, 300)}); ${best.c.why}; ${best.s.overall} ${best.s.gates.filter((g) => !g.ok).map((g) => `${g.gate} FAIL`).join(" ") || "gates ok"}${trade ? `; open: ${trade.goal} for ${trade.who} costs ${trade.costs}` : ""}`);
    if (!passes(best.s, bar)) pending.push({ day: d, score: best.s, ...(trade ? { trade } : {}) });
  }
  return pending;
}

const mealWords = (slot: string) => (/^(Breakfast|Lunch|Dinner)$/.test(slot) ? slot.toLowerCase() : slot);
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const GOAL_WORDS: Record<string, string> = { high_protein: "protein", high_calorie: "energy", high_fibre: "fibre", low_carb: "fewer carbs" };
/** The one question a meal that could not be made right asks, from why it fails, in plain words, with its asked-once key:
 *  a rule no dish of the meal keeps (a conflict), a plate the family has not described, a meal too much work for the time, a
 *  goal the weights cannot trade against variety or the cook's time, or someone whose meal stays low. `minutes`: its cooking. */
export function pendingAsk(p: Pending, bar: (person: string) => number, minutes?: number): { key: string; text: string; why: string } {
  return askOf(p, bar, minutes);
}
/** Is a meal left not right worth a question (owner, round 13: infer first, ask last): a hard rule or a health need at risk (no
 *  dish of the meal keeps it), or two of the family's own words that no plan keeps both (their "too much work" against a meal
 *  they plate as it is). Anything else is settled by the defaults and logged, never asked. */
export function needsAsking(p: Pending, _workSaid: boolean): boolean {
  // A meal that still fails a gate after every repair and a fresh plan is never just sent (J1, round 15): it is the question.
  return p.score.gates.some((g) => !g.ok);
}
function askOf(p: Pending, bar: (person: string) => number, minutes?: number): { key: string; text: string; why: string } {
  const { day: d, score: m } = p, when = `${weekdayLong(d.date)} ${mealWords(d.slot)}`, dishes = andList(d.dishes.map((x) => x.toLowerCase()));
  const critical = m.gates.find((g) => g.gate === "critical" && !g.ok);
  if (critical) {
    const hit = /against (.+?)'s (?:rule|fast) "(.+?)"/.exec(critical.reason);
    const who = hit?.[1] ?? critical.who[0] ?? "someone";
    return { key: `conflict:${d.date}|${d.slot.toLowerCase()}|${who.toLowerCase()}`, why: critical.reason,
      text: hit ? `${who} keeps "${hit[2]}", and nothing I know for ${when} fits it. What should ${who} have then?` : `What should ${who} have for ${when}?` };
  }
  const full = m.gates.find((g) => g.gate === "full_plate" && !g.ok);
  if (full) return { key: `plate:${d.slot.toLowerCase()}|${d.dishes.join("+").toLowerCase()}`, why: full.reason, text: `What do you usually have with the ${dishes} for ${when}?` };
  if (p.trade) {
    const g = GOAL_WORDS[p.trade.goal] ?? p.trade.goal.replace(/_/g, " "), kind = p.trade.kind.toLowerCase(), meal = mealWords(d.slot);
    return p.trade.costs === "ease"
      ? { key: `trade:ease|${p.trade.who.toLowerCase()}|${p.trade.goal}|${d.slot.toLowerCase()}`, why: `${p.trade.goal} for ${p.trade.who} adds a dish to the cooking`,
          text: `Adding ${g} at ${meal} needs a ${kind}, which adds a dish to the morning cooking. Shall I keep ${meal} as it is and add the ${g} at the other meals instead?` }
      : { key: `trade:variety|${p.trade.who.toLowerCase()}|${p.trade.goal}`, why: `${p.trade.goal} for ${p.trade.who} costs variety`,
          text: `More ${g} for ${p.trade.who} means ${kind} more often in the week. Would you rather have more ${g} or more variety?` };
  }
  const ease = m.gates.find((g) => g.gate === "ease_cutoff" && !g.ok);
  if (ease) {
    const n = d.dishes.length, W = when.charAt(0).toUpperCase() + when.slice(1);
    return { key: `ease:${d.date}|${d.slot.toLowerCase()}`, why: ease.reason, text: `${W} is ${n} dish${n === 1 ? "" : "es"}${minutes ? `, about ${minutes} minutes of cooking` : ""}. Shall I keep it simpler?` };
  }
  const low = Object.entries(m.scores.person).filter(([n, v]) => v < bar(n)).map(([n]) => n);
  return { key: `score:${d.slot.toLowerCase()}|${low.join("+").toLowerCase()}`, why: m.reasons.filter((r) => low.some((n) => r.includes(n))).join("; "),
    text: `Is ${when} (${dishes}) all right for ${andList(low)}, or should I change something for them?` };
}
