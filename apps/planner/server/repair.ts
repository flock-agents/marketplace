// The score drives the plan (owner, round 13): each planned meal is scored, and one that fails a gate or leaves someone below
// their bar is repaired with small changes (a dish swapped for another of its kind, the plate's missing part added, a dish that
// breaks a rule replaced by the closest allowed one, one person given their own dish, a dish that keeps someone's goal), each
// re-scored and kept only when the meal's gates are no worse and the WEEK's overall score under the household's weights goes
// up (never one score chased: more protein that costs more variety than it gives is not kept); then the meal planned anew; and
// what still cannot be made right becomes one plain question for the family. Hard rules stay gates, never traded off. Nothing
// is just dropped. Pure: the plan's own pieces come in as functions.
// Exp.4: the plan's repair is repairByChoice: each failing meal chosen again by the model at its smallest unit (a person's plate,
// the meal, the day), with why, the rest fixed; repairPlan's small changes by formula stay only for a test's fake model that
// never answers.
import { weekdayLong } from "./dates";
import { slotDayKey, type PlanDay } from "./planDays";
import { ruleImpact } from "./ruleImpact";
import type { MealScore } from "./score/types";
import { isHardGate } from "./score/mealScore";
import { sameDayFinding } from "./judge/findings";

/** A change to try on a meal: its dishes, and the one dish given to some people only (their own). `goal`: the person and goal
 *  it is for, when it adds what keeps a goal. */
export type Candidate = { dishes: string[]; own?: { dish: string; who: string[] }; why: string; goal?: { who: string; goal: string; kind: string };
  /** Who each dish is for (by dish key; empty: everyone), when the change says it: a swapped dish stays its person's. */ state?: Record<string, string[]>;
  /** A change for a meal below its Ease bar (a lighter version): kept only when its Ease rises too. */ aim?: "ease";
  /** Other meals changed with it: a dish moved to another day (the two days' plates exchanged). */ also?: { day: PlanDay; dishes: string[]; state?: Record<string, string[]> }[] };
export type RepairDeps = {
  /** The planned meals scored as they are now, by slot-day key (a meal and its add-ons). */ score: () => Map<string, MealScore>;
  /** The lowest score a person may have at a meal (their bar: lower for someone who adjusts, moved by an exception there). */ bar: (person: string, d: PlanDay) => number;
  /** The small changes to try on a meal, closest first. */ candidates: (d: PlanDay, m: MealScore) => Candidate[];
  /** Put a change on a meal (its dishes and their people). */ apply: (d: PlanDay, c: Candidate) => void;
  /** The meal planned anew (its template and items chosen again, its dishes now kept off); null when nothing comes. */ anew: (d: PlanDay) => Candidate | null;
  /** A meal as it is now, as a change that puts it back (its dishes and who each is for). */ snapshot?: (d: PlanDay) => Candidate;
  log: (line: string) => void;
};
/** One meal's loop, as logged (round 16 proof): its score before, each change tried with the score it gave and whether it was
 *  kept, its score after. */
export type LoopTry = { why: string; overall: number; ease: number; week: number; kept: boolean };
export type LoopLog = { date: string; slot: string; before: { overall: number; ease: number; why: string[] }; tries: LoopTry[]; after: { overall: number; ease: number; passes: boolean } };
/** How many small changes a meal is tried with. */
export const REPAIR_TRIES = 12;
/** A trade the weights cannot settle: a goal kept at a cost to the week's overall score smaller than this (of 10). */
export const CLOSE_CALL = 0.15;

const lowOf = (m: MealScore, bar: (p: string) => number) => Object.entries(m.scores.person).filter(([p, v]) => v < bar(p)).map(([p]) => p);
/** The hard gates a meal fails (a food rule, a plate that is no meal, a dish type): never traded away. */
const failed = (m: MealScore) => m.gates.filter((g) => !g.ok && isHardGate(g)).length;
/** Is the meal below its Ease bar (a bar, never a gate: it is repaired, and kept only said or asked). */
export const belowEase = (m: Pick<MealScore, "gates">): boolean => m.gates.some((g) => g.gate === "ease_cutoff" && !g.ok);
/** Below this, the model's answer to what code noticed about a meal (score/atoms.ts noticed) says they matter. */
export const NOTICED_BAR = 5;
/** Does what code noticed about a meal (a dish at another meal that day, one dish twice on a plate...) matter: the model's word
 *  (owner, exp.6: findings to the score, never a verdict); left unknown by the model, it does not; with no answer kept (a test's
 *  fake model), a dish or main food at another meal that day, as before. */
export const noticedMatters = (m: Pick<MealScore, "noticed" | "sameDay">): boolean =>
  m.noticed === "unknown" ? false : m.noticed ? m.noticed.value < NOTICED_BAR : !!m.sameDay?.length;
/** Does a meal pass: every hard gate, its Ease bar, everyone at or above their bar, and nothing noticed that matters. */
export const passes = (m: MealScore, bar: (p: string) => number): boolean => !failed(m) && !belowEase(m) && !lowOf(m, bar).length && !noticedMatters(m);
/** Is meal `a` better than `b` on its own: fewer failed gates, then the overall. (The loop judges by the week's overall.) */
export const better = (a: MealScore, b: MealScore, _bar?: (p: string) => number): boolean => failed(a) < failed(b) || (failed(a) === failed(b) && a.overall > b.overall);
const weekMean = (all: Map<string, MealScore>) => { const xs = [...all.values()].map((m) => m.overall); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0; };

/** A trade left open: a goal of someone's kept only at a cost the weights do not settle, and what it costs. */
export type Trade = { who: string; goal: string; kind: string; costs: "variety" | "ease" };
export type Pending = { day: PlanDay; score: MealScore; trade?: Trade };

/** Every meal that does not pass, repaired, then planned anew; returns the meals still not passing, with their best score and
 *  a trade the weights could not settle. A change is kept when it fails fewer hard gates, or the same and it raises the week's
 *  overall without lowering the meal's own (round 16: the meal and the week both better). Every meal's loop is logged. */
export function repairPlan(meals: PlanDay[], deps: RepairDeps, loops: LoopLog[] = []): Pending[] {
  const pending: Pending[] = [];
  const snap = (d: PlanDay): Candidate => deps.snapshot?.(d) ?? { dishes: [...d.dishes], why: "as filled" };
  for (const d of meals) {
    const key = slotDayKey(d.date, d.slot), bar = (p: string) => deps.bar(p, d);
    const all0 = deps.score(), now = all0.get(key);
    if (!now || passes(now, bar)) continue;
    const start: Candidate = { ...snap(d), why: "as filled" };
    let best = { c: start, s: now, week: weekMean(all0) };
    let trade: Trade | undefined;
    const tries: LoopTry[] = [];
    const tryOne = (c: Candidate) => {
      const back = (c.also ?? []).map((x) => ({ day: x.day, c: snap(x.day) }));
      deps.apply(d, c);
      for (const x of c.also ?? []) deps.apply(x.day, { dishes: x.dishes, state: x.state, why: c.why });
      const all = deps.score(), s = all.get(key), week = weekMean(all);
      let kept = false;
      if (s) {
        // Fewer failed hard gates first (a hard rule, a full plate); then only what raises the week as a whole and keeps the
        // meal at least as good, or brings it to its bars.
        const nowPasses = passes(s, bar) && !passes(best.s, bar);
        kept = failed(s) < failed(best.s) || (failed(s) === failed(best.s) && week > best.week + 1e-9 && (s.overall + 1e-9 >= best.s.overall || nowPasses)
          && (c.aim !== "ease" || s.scores.ease > best.s.scores.ease));
        if (kept) best = { c, s, week };
        else if (c.goal && failed(s) <= failed(best.s) + 1 && !lowOf(s, bar).includes(c.goal.who) && lowOf(best.s, bar).includes(c.goal.who)) {
          // A goal kept at a cost: the meal below its Ease bar (ease), or the week's overall lower by little (variety).
          const ease = belowEase(s) && !belowEase(best.s);
          if (ease || best.week - week < CLOSE_CALL) trade ??= { who: c.goal.who, goal: c.goal.goal, kind: c.goal.kind, costs: ease ? "ease" : "variety" };
        }
      }
      tries.push({ why: c.why, overall: s?.overall ?? 0, ease: s?.scores.ease ?? 0, week: Math.round(week * 100) / 100, kept });
      if (best.c !== c) for (const x of back) deps.apply(x.day, x.c);
      deps.apply(d, best.c);
    };
    for (const c of deps.candidates(d, now).slice(0, REPAIR_TRIES)) { tryOne(c); if (passes(best.s, bar)) break; }
    if (!passes(best.s, bar)) { const c = deps.anew(d); if (c) tryOne(c); }
    deps.apply(d, best.c);
    const label = `${d.date} ${d.slot}`;
    if (best.c !== start) ruleImpact({ stage: "plan", rule: passes(best.s, bar) ? "repair.fixed" : "repair.better", quote: label, before: start.dishes, after: best.c.dishes, effect: "changed" });
    const why = now.reasons.filter((r) => r.startsWith("gate") || /person \S+ \S+ [0-6](\.|:)/.test(r) || /^ease \S+ [0-6](\.|:)/.test(r));
    const loop: LoopLog = { date: d.date, slot: d.slot, before: { overall: now.overall, ease: now.scores.ease, why }, tries, after: { overall: best.s.overall, ease: best.s.scores.ease, passes: passes(best.s, bar) } };
    loops.push(loop);
    ruleImpact({ stage: "plan", rule: "repair.loop", quote: label, before: loop.before, after: { tries: loop.tries, ...loop.after }, effect: best.c !== start ? "changed" : "added" });
    deps.log(`repair ${label}: was ${now.overall} ease ${now.scores.ease} (${why.join("; ").slice(0, 300)}); tried ${tries.length}: ${tries.map((t) => `${t.why} → ${t.overall}/${t.ease}${t.kept ? " kept" : ""}`).join("; ").slice(0, 500)}; now ${best.s.overall} ease ${best.s.scores.ease} ${best.s.gates.filter((g) => !g.ok).map((g) => `${g.gate} FAIL`).join(" ") || "gates ok"}${trade ? `; open: ${trade.goal} for ${trade.who} costs ${trade.costs}` : ""}`);
    if (!passes(best.s, bar)) pending.push({ day: d, score: best.s, ...(trade ? { trade } : {}) });
  }
  return pending;
}

/** The smallest unit a meal is chosen again at (owner, exp.4: "review failures one by one"): one person's plate, the meal, or
 *  the day's meals together (a dish or food at two meals of a day). */
export type UnitKind = "plate" | "meal" | "day";
export type Unit = { kind: UnitKind; days: PlanDay[]; who?: string; fix: string[] };
export type ChoiceRepairDeps = {
  score: () => Map<string, MealScore>; bar: (person: string, d: PlanDay) => number;
  apply: (d: PlanDay, c: Candidate) => void; snapshot: (d: PlanDay) => Candidate; log: (line: string) => void;
  /** The day's other meals the run plans (a day unit's). */ dayOf?: (d: PlanDay) => PlanDay[];
  /** A meal the family set by hand: only a person's plate may change there. */ handFixed?: (d: PlanDay) => boolean;
  /** The unit chosen again by the model and put in place as it answered: "applied"; "silent": no answer. */
  rechoose: (u: Unit) => Promise<"applied" | "silent">;
  /** The unit's meals judged again (their atomic questions). */ rescore: (u: Unit) => Promise<void>;
  /** A unit kept (what it brought may be read behind the repair). */ kept?: (u: Unit) => void;
  /** The last resort for a meal the model never answered for (tests' fakes only): the formula's small changes. */ fallback?: (d: PlanDay) => Pending[];
};

/** Why a meal is not right, in plain words for the model: the gates it fails, who is below their bar, what repeats that day. */
export function whyNotRight(m: MealScore, bar: (p: string) => number): string[] {
  const low = lowOf(m, bar);
  return [...m.gates.filter((g) => !g.ok).map((g) => g.reason),
    ...low.flatMap((p) => [`${p}'s plate scores ${m.scores.person[p]} of 10, below ${bar(p)}`, ...m.reasons.filter((r) => r.includes(p) && /\b[0-6](\.\d)?\b/.test(r)).slice(0, 3)]),
    ...(m.sameDay ?? []).map((x) => sameDayFinding(x, null).text), ...(m.noticed && m.noticed !== "unknown" && noticedMatters(m) ? [m.noticed.why] : [])];
}

/** The units a failing meal is chosen again at, smallest first: a person's plate when only some people at it are below their
 *  bar (its gates kept), then the meal; the day when something repeats at another meal that day. */
export function unitsOf(d: PlanDay, m: MealScore, bar: (p: string) => number, day: PlanDay[], handFixed = false): Unit[] {
  const fix = whyNotRight(m, bar), low = lowOf(m, bar);
  const out: Unit[] = [];
  const someone = !failed(m) && !belowEase(m) && !noticedMatters(m) && low.length > 0 && low.length < d.people.length;
  const gateWho = m.gates.filter((g) => !g.ok && isHardGate(g)).flatMap((g) => g.who);
  const one = someone ? low[0] : gateWho.length && gateWho.every((p) => p === gateWho[0]) && d.people.length > 1 ? gateWho[0] : null;
  if (one) out.push({ kind: "plate", days: [d], who: one, fix });
  if (handFixed) return out;
  if (m.sameDay?.length && day.length > 1) out.push({ kind: "day", days: day, fix });
  else out.push({ kind: "meal", days: [d], fix });
  return out;
}

/** Is a meal chosen again kept, by the model's scores (owner, exp.8: never by counting gates): it now passes where it did not,
 *  or it raises the week without lowering the meal's own overall (a gate the model's answers fail zeroes it: gates.ts). */
export function keptByScores(s: MealScore, best: { s: MealScore; week: number }, week: number, bar: (p: string) => number): boolean {
  return (passes(s, bar) && !passes(best.s, bar)) || (week > best.week + 1e-9 && s.overall + 1e-9 >= best.s.overall);
}

/** The plan's failing meals repaired one by one, in order (owner, exp.4): each at its smallest unit first, chosen again by the
 *  model with why (the rest of the plan fixed), its meals judged again, kept when it passes now or raises the week without
 *  lowering the meal (keptByScores), else put back; then the next unit up. A meal the model never answered for takes the formula's
 *  small changes only where a test allows it (`fallback`). Answers the meals still not right, with their best score. */
export async function repairByChoice(meals: PlanDay[], deps: ChoiceRepairDeps, loops: LoopLog[] = []): Promise<Pending[]> {
  const pending: Pending[] = [];
  /** The days whose meals were chosen again together already: never asked twice in a run. */
  const daysTried = new Set<string>();
  for (const d of meals) {
    const key = slotDayKey(d.date, d.slot), bar = (p: string) => deps.bar(p, d);
    const all0 = deps.score(), now = all0.get(key);
    if (!now || passes(now, bar)) continue;
    let best = { s: now, week: weekMean(all0) };
    const tries: LoopTry[] = [];
    let heard = false;
    const day = deps.dayOf?.(d) ?? [d];
    for (const u of unitsOf(d, now, bar, day, deps.handFixed?.(d))) {
      if (u.kind === "day" && daysTried.has(d.date)) { heard = true; continue; }
      if (u.kind === "day") daysTried.add(d.date);
      const back = u.days.map((x) => ({ day: x, c: deps.snapshot(x) }));
      const outcome = await deps.rechoose(u);
      if (outcome !== "silent") heard = true;
      if (outcome !== "applied") { tries.push({ why: `${u.kind} chosen again: ${outcome}`, overall: best.s.overall, ease: best.s.scores.ease, week: Math.round(best.week * 100) / 100, kept: false }); continue; }
      await deps.rescore(u);
      const all = deps.score(), s = all.get(key), week = weekMean(all);
      const kept = !!s && keptByScores(s, best, week, bar);
      tries.push({ why: `${u.kind} chosen again${u.who ? ` for ${u.who}` : ""}`, overall: s?.overall ?? 0, ease: s?.scores.ease ?? 0, week: Math.round(week * 100) / 100, kept });
      if (kept) { best = { s: s!, week }; deps.kept?.(u); }
      else for (const x of back) deps.apply(x.day, x.c);
      if (passes(best.s, bar)) break;
    }
    if (!heard && !passes(best.s, bar) && deps.fallback) { pending.push(...deps.fallback(d)); continue; }
    const label = `${d.date} ${d.slot}`;
    const why = now.reasons.filter((r) => r.startsWith("gate") || /person \S+ \S+ [0-6](\.|:)/.test(r) || /^ease \S+ [0-6](\.|:)/.test(r));
    const loop: LoopLog = { date: d.date, slot: d.slot, before: { overall: now.overall, ease: now.scores.ease, why }, tries, after: { overall: best.s.overall, ease: best.s.scores.ease, passes: passes(best.s, bar) } };
    loops.push(loop);
    const changed = tries.some((t) => t.kept);
    if (changed) ruleImpact({ stage: "plan", rule: passes(best.s, bar) ? "repair.fixed" : "repair.better", quote: label, before: now.overall, after: best.s.overall, effect: "changed" });
    ruleImpact({ stage: "plan", rule: "repair.loop", quote: label, before: loop.before, after: { tries: loop.tries, ...loop.after }, effect: changed ? "changed" : "added" });
    deps.log(`repair ${label}: was ${now.overall} ease ${now.scores.ease}; ${tries.map((t) => `${t.why} → ${t.overall}/${t.ease}${t.kept ? " kept" : ""}`).join("; ").slice(0, 500)}; now ${best.s.overall} ease ${best.s.scores.ease} ${best.s.gates.filter((g) => !g.ok).map((g) => `${g.gate} FAIL`).join(" ") || "gates ok"}`);
    if (!passes(best.s, bar)) pending.push({ day: d, score: best.s });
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
  // A meal that still fails a hard gate after every repair and a fresh plan is never just sent (J1, round 15): it is the question.
  return p.score.gates.some((g) => !g.ok && isHardGate(g));
}

/** How far below its Ease bar a meal kept as it is may be and only be said (a light note); further, it is asked once (round 16:
 *  "never silently send a meal far below the bar"). */
export const EASE_ASK_BELOW = 1.5;
/** A meal kept below its Ease bar after every change tried: asked (far below and not asked before for its situation), said in a
 *  light note, or nothing (not below). */
export function easeVerdict(m: Pick<MealScore, "scores" | "gates">, bar: number, askedBefore: boolean): "ask" | "note" | null {
  if (!belowEase(m) || m.gates.some((g) => !g.ok && isHardGate(g))) return null;
  return bar - m.scores.ease >= EASE_ASK_BELOW && !askedBefore ? "ask" : "note";
}
/** Minutes in plain words: "45 minutes", "1 hour", "1h45". */
export function minutesSaid(n: number): string {
  const m = Math.round(n / 5) * 5;
  if (m < 60) return `${m} minutes`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h${String(r).padStart(2, "0")}` : `${h} hour${h > 1 ? "s" : ""}`;
}
/** The light note on a meal kept harder than its bar: on its line, plain. */
export const easeNote = (minutes: number): string => `A bigger cook today, about ${minutesSaid(minutes)}`;
/** The one question about a meal kept far below its bar. */
export function easeAsk(date: string, slot: string, minutes: number): string {
  const when = `${weekdayLong(date)} ${mealWords(slot)}`;
  return `${when.charAt(0).toUpperCase()}${when.slice(1)} needs about ${minutesSaid(minutes)} of cooking. Is that OK, or should I keep it simpler?`;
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
  if (ease) return { key: `ease:${d.date}|${d.slot.toLowerCase()}`, why: ease.reason, text: easeAsk(d.date, d.slot, minutes ?? 0) };
  const low = Object.entries(m.scores.person).filter(([n, v]) => v < bar(n)).map(([n]) => n);
  return { key: `score:${d.slot.toLowerCase()}|${low.join("+").toLowerCase()}`, why: m.reasons.filter((r) => low.some((n) => r.includes(n))).join("; "),
    text: `Is ${when} (${dishes}) all right for ${andList(low)}, or should I change something for them?` };
}
