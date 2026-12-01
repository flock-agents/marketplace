// The plan made to converge (owner, exp.10: "the plan is iterated automatically until a plan that meets all requirements with
// high enough score in all places is ready"). After the range is chosen and scored (round 1), each round reads what fails (a
// plate or a person below their bar, a plate whose dishes do not go together or that breaks a requirement, a cooking session
// over its time, the plan's variety, a requirement not met), puts every failing unit (a person's plate, a meal, a whole cooking
// session, the meals a variety problem or a requirement names) into ONE choice request with every reason, scores again what
// changed with the whole-plan sections, and keeps the round only when the plan comes out better with no requirement that was
// met now broken; a round that does not improve is put back and the loop stops. Up to LOOP_ROUNDS rounds. What still fails is
// diagnosed by the model (which requirements conflict, what is unclear, which failure the family's own words accept) and
// becomes ONE question for the family, never a silent settle. Pure: the plan's own pieces come in as functions.
import { tierOf } from "./modelTiers";
import { weekdayLong } from "./dates";
import type { ModelRequest, ModelResult } from "./model";
import { requirementLines, type Requirement } from "./requirements";
import { isHardGate } from "./score/mealScore";
import { VARIETY_BAR, type PlanVerdict } from "./score/sections";
import type { MealScore } from "./score/types";

/** How many rounds a plan gets, the first choice included. */
export const LOOP_ROUNDS = 4;
/** Below this, the model's answer to what code noticed about a meal says it matters. */
export const NOTICED_BAR = 5;

/** A meal as the loop reads it: its score, and the cooking session it is made in (its date and group). */
export type LoopMeal = MealScore & { session: string; easeBar: number; groupMinutes: number };
export type FailureKind = "plate" | "activity" | "variety" | "requirement";
/** One thing that fails: its kind, the meals it is about (slot-day keys), the person when it is one person's plate, why in plain
 *  words, and the requirement id when it is one. */
export type Failure = { kind: FailureKind; meals: string[]; who?: string; why: string; requirement?: string };
/** The plan as the loop judges it: each planned meal's score by slot-day key, and the whole plan's verdict. */
export type PlanState = { meals: Map<string, LoopMeal>; verdict: PlanVerdict };

/** Is a meal below its Ease bar. */
export const belowEase = (m: Pick<MealScore, "gates">): boolean => m.gates.some((g) => g.gate === "ease_cutoff" && !g.ok);
/** Does what code noticed about a meal matter: the model's word (an unknown never does); with no answer kept (a plan re-scored
 *  after a restart, a test's fake model), a dish or food at another meal that day. */
export const noticedMatters = (m: Pick<MealScore, "noticed" | "sameDay">): boolean =>
  m.noticed === "unknown" ? false : m.noticed ? m.noticed.value < NOTICED_BAR : !!m.sameDay?.length;
const lowOf = (m: MealScore, bar: (p: string) => number) => Object.entries(m.scores.person).filter(([p, v]) => v < bar(p)).map(([p]) => p);
const hardFailed = (m: MealScore) => m.gates.filter((g) => !g.ok && isHardGate(g));
/** Does a meal's plate pass: every hard gate, everyone at or above their bar, every plate's dishes going together, no requirement
 *  broken there, nothing noticed that matters. (Its cooking is the session's.) */
export const platePasses = (m: MealScore, bar: (p: string) => number): boolean =>
  !hardFailed(m).length && !lowOf(m, bar).length && !m.incompatible?.length && !m.breaks?.length && !noticedMatters(m);

/** Everything that fails in the plan, in plain words. `bar`: a person's bar at a meal. */
export function failuresOf(s: PlanState, bar: (person: string, key: string) => number): Failure[] {
  const out: Failure[] = [];
  for (const [key, m] of s.meals) {
    const b = (p: string) => bar(p, key), low = lowOf(m, b).filter((p) => judgedFor(m, `person ${p} `));
    const whys = [...hardFailed(m).map((g) => g.reason), ...low.map((p) => `${p}'s plate scores ${m.scores.person[p]} of 10, below ${b(p)}${reasonOf(m, p)}`),
      ...(m.incompatible ?? []).map((x) => `${x.who}'s plate: its dishes do not go well together (${x.why})`), ...(m.breaks ?? []).map((id) => `breaks requirement ${id}`),
      ...(noticedMatters(m) && m.noticed && m.noticed !== "unknown" ? [m.noticed.why] : [])];
    if (whys.length) {
      const who = uniq([...low, ...(m.incompatible ?? []).map((x) => x.who), ...hardFailed(m).flatMap((g) => g.who)]);
      const onePlate = who.length === 1 && !m.breaks?.length && !noticedMatters(m) && Object.keys(m.scores.person).length > 1;
      out.push({ kind: "plate", meals: [key], ...(onePlate ? { who: who[0] } : {}), why: whys.join("; ") });
    }
  }
  const sessions = uniq([...s.meals.values()].filter((m) => belowEase(m) && judgedFor(m, "ease ")).map((m) => m.session));
  for (const session of sessions) {
    const at = [...s.meals].filter(([, m]) => m.session === session), m0 = at[0][1];
    out.push({ kind: "activity", meals: at.map(([k]) => k), why: `${at.map(([, m]) => m.slot).join(", ")} on ${weekdayLong(m0.date)}: too much work for the time (ease ${Math.min(...at.map(([, m]) => m.scores.ease))}, about ${m0.groupMinutes} minutes)` });
  }
  const keyOfId = (id: string) => { const [date, slot] = id.split("|"); return `${date}|${(slot ?? "").toLowerCase()}`; };
  if (s.verdict.variety && s.verdict.variety.score < VARIETY_BAR)
    for (const x of s.verdict.variety.issues.filter((i) => i.score < VARIETY_BAR)) out.push({ kind: "variety", meals: x.meals.map(keyOfId), why: `variety: ${x.why}` });
  for (const r of (s.verdict.requirements ?? []).filter((x) => !x.met)) out.push({ kind: "requirement", requirement: r.id, meals: r.meals.map(keyOfId), why: `requirement ${r.id} not met: ${r.why}` });
  return out;
}
/** Did the model judge this part of the meal (a person's plate, its cooking): a score only the formulas gave (no answer) is
 *  never a failure (owner, exp.6: no code verdicts). */
const judgedFor = (m: MealScore, prefix: string) => m.reasons.some((r) => r.startsWith(prefix) && r.includes("judged:"));
const reasonOf = (m: MealScore, p: string) => { const r = m.reasons.find((x) => x.startsWith(`person ${p} `) && x.includes("judged:")); return r ? ` (${r.replace(/^.*judged: /, "")})` : ""; };
const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** One unit chosen again: a meal (by key) with every reason it fails, and the one person whose plate alone is chosen when only
 *  their plate fails there. */
export type LoopUnit = { key: string; fix: string[]; onlyFor?: string };
/** The failures as one round's units, every meal once: a meal whose only failure is one person's plate is that plate; any other
 *  failure (a session, a variety problem, a requirement) chooses the meal again whole. Meals the run may not change are left out. */
export function unitsOf(fs: Failure[], changeable: (key: string) => boolean): LoopUnit[] {
  const by = new Map<string, Failure[]>();
  for (const f of fs) for (const k of f.meals.filter(changeable)) by.set(k, [...(by.get(k) ?? []), f]);
  return [...by].map(([key, xs]) => { const one = xs.every((f) => f.kind === "plate" && !!f.who) && uniq(xs.map((f) => f.who)).length === 1 ? xs[0].who : undefined;
    return { key, fix: uniq(xs.map((f) => f.why)), ...(one ? { onlyFor: one } : {}) }; });
}

/** How good a plan is, for the loop to compare rounds: how many things fail, the requirements met, and the meals' mean. */
export type Standing = { failures: number; met: Set<string>; mean: number };
export const standingOf = (s: PlanState, fs: Failure[]): Standing => {
  const xs = [...s.meals.values()].map((m) => m.overall);
  return { failures: fs.length, met: new Set((s.verdict.requirements ?? []).filter((r) => r.met).map((r) => r.id)), mean: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0 };
};
/** Is `a` better than `b`: no requirement met in `b` broken in `a`, and fewer failures, or as many and a higher mean. */
export function better(a: Standing, b: Standing): boolean {
  if ([...b.met].some((id) => !a.met.has(id))) return false;
  return a.failures < b.failures || (a.failures === b.failures && a.mean > b.mean + 1e-9);
}

/** One round as logged: the failures before and after, the meals chosen again, and whether it was kept. */
export type LoopRound = { round: number; before: string[]; changed: string[]; after: string[]; kept: boolean; stop?: string };
export type LoopDeps = {
  /** The plan as scored now. */ state: () => PlanState;
  /** A person's bar at a meal (by key). */ bar: (person: string, key: string) => number;
  /** May the run change this meal (in its scope, not set by hand beyond someone's plate). */ changeable: (key: string) => boolean;
  /** Every unit chosen again in ONE choice request and put in place: "applied", or "silent" when no answer came. */ rechoose: (units: LoopUnit[]) => Promise<"applied" | "silent">;
  /** The meals chosen again scored, with the whole plan's sections. */ rescore: (keys: string[]) => Promise<void>;
  /** The meals as they are now, and a function that puts them back as they were (their scores are kept by their plates). */ snapshot: (keys: string[]) => () => Promise<void>;
  log: (line: string) => void; rounds?: number };

/** The loop: rounds while something fails, under the cap, each round kept only when better; answers the rounds and what still
 *  fails. Round 1 is the range as chosen. */
export async function converge(deps: LoopDeps): Promise<{ rounds: LoopRound[]; failures: Failure[] }> {
  const cap = deps.rounds ?? LOOP_ROUNDS, rounds: LoopRound[] = [];
  let fs = failuresOf(deps.state(), deps.bar), best = standingOf(deps.state(), fs);
  rounds.push({ round: 1, before: [], changed: [], after: fs.map((f) => f.why), kept: true });
  for (let n = 2; n <= cap && fs.length; n++) {
    const units = unitsOf(fs, deps.changeable);
    if (!units.length) { rounds.push({ round: n, before: fs.map((f) => f.why), changed: [], after: fs.map((f) => f.why), kept: false, stop: "nothing the run may change" }); break; }
    const keys = units.map((u) => u.key), back = deps.snapshot(keys);
    if (await deps.rechoose(units) === "silent") { rounds.push({ round: n, before: fs.map((f) => f.why), changed: keys, after: fs.map((f) => f.why), kept: false, stop: "no answer" }); break; }
    await deps.rescore(keys);
    const now = failuresOf(deps.state(), deps.bar), standing = standingOf(deps.state(), now), kept = better(standing, best);
    rounds.push({ round: n, before: fs.map((f) => f.why), changed: keys, after: now.map((f) => f.why), kept, ...(kept ? {} : { stop: "no improvement" }) });
    deps.log(`loop round ${n}: ${fs.length} failing, ${keys.length} meals chosen again, ${now.length} failing after: ${kept ? "kept" : "put back, stopped"}`);
    if (!kept) { await back(); break; }
    fs = now; best = standing;
  }
  return { rounds, failures: fs };
}

/** The model's word on a plan that does not settle: which requirements conflict, what is unclear, which failures the family's own
 *  words accept (each with their quote), and the one question to ask. */
export type Diagnosis = { conflicts: { requirements: string[]; why: string }[]; unclear: string | null; accepted: { failure: number; quote: string }[]; question: string | null };
export const DIAGNOSE_PURPOSE = "meal plan: why the plan does not settle";
export const DIAGNOSE_SYSTEM = [
  "A household's meal plan was chosen and scored several times and some things still fail. You find out why, from the family's own words.",
  "You get the requirements (each the family's quote), what still fails (numbered, with the meals and why) and the meals involved.",
  "conflicts: requirements that cannot all be kept at those meals, with why. unclear: what the family's words leave open that decides it (null when nothing is).",
  "accepted: a failure the family's own words already accept (they said a bigger cook is fine that day, they asked for that plate), with the quote that says so; only where a quote clearly does.",
  "question: ONE short, friendly question to the family that settles the rest, naming the meal and both sides in their own words (null only when every failure is accepted). Never a plate whose dishes do not go together, or one that leaves someone without a full meal, without asking.",
  "Answer {conflicts:[{requirements:[ids], why}], unclear, accepted:[{failure, quote}], question}.",
].join("\n");
const DIAGNOSE_SCHEMA = { type: "object", required: ["question"], properties: {
  conflicts: { type: "array", items: { type: "object", required: ["requirements", "why"], properties: { requirements: { type: "array", items: { type: "string" } }, why: { type: "string" } } } },
  unclear: { type: ["string", "null"] }, accepted: { type: "array", items: { type: "object", required: ["failure", "quote"], properties: { failure: { type: "number" }, quote: { type: "string" } } } },
  question: { type: ["string", "null"] } } };

export const diagnoseRequest = (rs: Requirement[], fs: Failure[], meals: Record<string, string[]>): ModelRequest => ({ tier: tierOf(DIAGNOSE_PURPOSE), task: "plan", purpose: DIAGNOSE_PURPOSE,
  system: DIAGNOSE_SYSTEM, schema: DIAGNOSE_SCHEMA, maxTokens: 2000,
  user: JSON.stringify({ requirements: requirementLines(rs), failing: fs.map((f, i) => ({ n: i, kind: f.kind, meals: f.meals, why: f.why, ...(f.who ? { who: f.who } : {}) })), meals }) });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The diagnosis's shape checked; an accepted failure needs a quote and a failure number given. null: no answer. */
export function readDiagnosis(r: ModelResult, fs: Failure[]): Diagnosis | null {
  if (!r.ok || !isObj(r.json)) return null;
  const j = r.json, str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const conflicts = (Array.isArray(j.conflicts) ? j.conflicts.filter(isObj) : []).map((x) => ({ requirements: Array.isArray(x.requirements) ? x.requirements.filter((y): y is string => typeof y === "string") : [], why: str(x.why) ?? "" }));
  const accepted = (Array.isArray(j.accepted) ? j.accepted.filter(isObj) : []).flatMap((x) => (typeof x.failure === "number" && fs[x.failure] && str(x.quote) ? [{ failure: x.failure, quote: str(x.quote)! }] : []));
  const question = str(j.question);
  if (!question && accepted.length < fs.length) return null;
  return { conflicts, unclear: str(j.unclear), accepted, question };
}

/** The one question when the model gives none: the first failure in plain words, the meal named. */
export function fallbackQuestion(f: Failure, meals: Map<string, LoopMeal>): string {
  const m = meals.get(f.meals[0] ?? ""), when = m ? `${weekdayLong(m.date)} ${/^(Breakfast|Lunch|Dinner)$/.test(m.slot) ? m.slot.toLowerCase() : m.slot}` : "that meal";
  const When = `${when.charAt(0).toUpperCase()}${when.slice(1)}`;
  if (f.kind === "activity") return `${When} needs about ${minutesSaid(m?.groupMinutes ?? 0)} of cooking. Is that OK, or should I keep it simpler?`;
  if (f.who) return `Is ${when} all right for ${f.who}, or should I change something for them?`;
  return `I couldn't get ${when} quite right (${f.why.replace(/^requirement \S+ not met: |^variety: /, "")}). What would you like there?`;
}
/** Minutes in plain words: "45 minutes", "1 hour", "1h45". */
export function minutesSaid(n: number): string {
  const m = Math.round(n / 5) * 5;
  if (m < 60) return `${m} minutes`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h${String(r).padStart(2, "0")}` : `${h} hour${h > 1 ? "s" : ""}`;
}
/** The light note on a meal whose bigger cook the family's words accept: on its line, plain. */
export const easeNote = (minutes: number): string => `A bigger cook today, about ${minutesSaid(minutes)}`;
