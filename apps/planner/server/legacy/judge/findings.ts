// Findings (owner, exp.6: "the code checks should guide the model and provide feedback, not drive it"): what code notices about
// a plate, a meal, a day or an edit, each a neutral sentence with its data. Nothing here refuses, drops or changes anything: a
// finding goes to the model beside the family's own words, the model decides what to do (keep, change a dish, give someone their
// own, keep a dish off someone, ask one question) and that decision is applied. Every prompt that carries findings carries
// FINDINGS_NOTE. Pure: reads only what it is given.
import type { PlanDay } from "../planDays";
import { ruleHits, type Week } from "../planChecks";

export type FindingKind = "rule" | "twice" | "same_day" | "not_listed" | "made" | "not_planned" | "type" | "new_past" | "for_nobody"
  | "nothing" | "asked_change" | "kept_missing" | "not_at_meal" | "past_plate" | "habit_days" | "empty" | "exception" | "served" | "no_one" | "replan_why"
  | "out_of_plan";
/** A thing code noticed: its kind, the sentence the model reads, and what it is about. */
export type Finding = { kind: FindingKind; text: string; dish?: string; who?: string[] };

const FINDINGS_HEAD = "`findings` are automatic observations by code, not rules. Code may be wrong about them. Weigh each one against the family's own words and the whole plan, then decide yourself: keep the plate as it is, change a dish, give someone their own dish or keep a dish off someone";
const FINDINGS_TAIL = ". When you keep something a finding points at, say why in a few words.";
/** The statement every prompt that carries findings has, in its system prompt (tested: findings.test.ts): this one where the
 *  answer has a question field; FINDINGS_NOTE_NO_ASK where it has none. */
export const FINDINGS_NOTE = `${FINDINGS_HEAD}, or ask one question${FINDINGS_TAIL}`;
/** FINDINGS_NOTE for a prompt whose answer cannot ask: no question offered. */
export const FINDINGS_NOTE_NO_ASK = `${FINDINGS_HEAD}${FINDINGS_TAIL}`;

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** The sentences of findings, each once. */
export const findingTexts = (fs: Finding[]): string[] => [...new Set(fs.map((f) => f.text))];

/** A dish against a hard rule of people at the meal ("Egg bhurji has egg; A and B, who keep "no eggs", are at this meal."). */
export function ruleFinding(dish: string, what: string, quote: string, who: string[]): Finding {
  const many = who.length > 1;
  return { kind: "rule", dish, who, text: `${dish} ${what}; ${andList(who)}, who ${many ? "keep" : "keeps"} "${quote}", ${many ? "are" : "is"} at this meal.` };
}
/** The rule findings of dishes for the people given at a meal (each person read alone), one per dish, rule and reading. */
export function ruleFindingsOf(w: Week, d: PlanDay, dishes: string[], people: string[] = d.people): Finding[] {
  const groups = new Map<string, { dish: string; what: string; quote: string; who: string[] }>();
  for (const dish of dishes) for (const p of people) for (const h of ruleHits(w, { ...d, people: [p] }, dish)) {
    const k = `${dish}|${h.quote}|${h.what}`;
    const g = groups.get(k) ?? { dish, what: h.what, quote: h.quote, who: [] };
    if (!g.who.includes(p)) g.who.push(p);
    groups.set(k, g);
  }
  return [...groups.values()].map((g) => ruleFinding(g.dish, g.what, g.quote, g.who));
}
/** Who at the meal code reads a dish as going against a rule of (the structured half of ruleFindingsOf). */
export const ruleWho = (fs: Finding[], dish: string): string[] => [...new Set(fs.filter((f) => f.kind === "rule" && f.dish === dish).flatMap((f) => f.who ?? []))];

export const twiceFinding = (who: string, a: string, b: string): Finding => ({ kind: "twice", dish: a, who: [who], text: `${a} and ${b} read as one dish twice on ${who}'s plate.` });
export const sameDayFinding = (dish: string, otherMeal: string | null): Finding => ({ kind: "same_day", dish,
  text: `${dish} is also at ${otherMeal ? otherMeal.toLowerCase() : "another meal"} this day.` });
export const notListedFinding = (dish: string, meal: string): Finding => ({ kind: "not_listed", dish, text: `${dish} is not one of the listed dishes for ${meal.toLowerCase()}.` });
export const madeFinding = (): Finding => ({ kind: "made", text: "This meal was already made." });
export const notPlannedFinding = (id: string): Finding => ({ kind: "not_planned", text: `${id} is not a planned meal.` });
export const typeFinding = (dish: string): Finding => ({ kind: "type", dish, text: `${dish} reads like a kind of dish rather than one dish.` });
export const newPastFinding = (dish: string, budget: number): Finding => ({ kind: "new_past", dish,
  text: `${dish} is a new dish beyond the ${budget} new dish${budget === 1 ? "" : "es"} a week the family set.` });
export const forNobodyFinding = (dish: string): Finding => ({ kind: "for_nobody", dish, text: `No one at this meal is down to eat ${dish}.` });
export const nothingFinding = (who: string): Finding => ({ kind: "nothing", who: [who], text: `${who} has no dish here that code reads as fitting their rules.` });
export const askedChangeFinding = (dish: string): Finding => ({ kind: "asked_change", dish, text: `The family asked for something other than ${dish} at this meal.` });
export const keptMissingFinding = (dish: string): Finding => ({ kind: "kept_missing", dish, text: `${dish} was set to stay at this meal and is not in this plate.` });
export const outOfPlanFinding = (): Finding => ({ kind: "out_of_plan", text: "The plan of action names no point that changes this meal." });
export const notAtMealFinding = (who: string): Finding => ({ kind: "not_at_meal", who: [who], text: `${who} is not at this meal.` });
/** Why code planned a meal again after the family's words (update.ts): the model keeps its earlier plate or changes it. */
export const replanWhyFinding = (why: string): Finding => ({ kind: "replan_why", text: `Code planned this meal again because ${why}.` });
export const emptyFinding = (): Finding => ({ kind: "empty", text: "This plate has no dishes." });
export const pastPlateFinding = (beyond: string[]): Finding => ({ kind: "past_plate",
  text: `This plate has more dishes than the family's plates here hold: ${andList(beyond)} beyond them.` });
export const habitDaysFinding = (what: string, days: number, perWeek: number): Finding => ({ kind: "habit_days",
  text: `${what} is on ${days} days; the family's words read as about ${perWeek} a week.` });

/** A family's exception that covers a meal (exceptions.ts), in their words: its kind, who, how often (an occasional one), the quote. */
export const exceptionFinding = (e: { kind: string; who?: string[] | null; how_often?: string | null; quote: string }): Finding => ({ kind: "exception", who: e.who ?? undefined,
  text: `The family said "${e.quote}" (${[e.kind.replace(/_/g, " "), e.who?.length ? `for ${andList(e.who)}` : "", e.how_often ?? ""].filter(Boolean).join(", ")}).` });
/** How code reads a meal is had that day when it is not cooked at home (its usual week, or an exception): `how` in words. */
export const servedFinding = (how: string, why: string): Finding => ({ kind: "served", text: `Code reads this meal as ${how} (${why}).` });
/** A meal code reads no one is at (everyone away, fasting or at their own meal), with why. */
export const noOneFinding = (why: string[]): Finding => ({ kind: "no_one", text: `Code reads that no one is at this meal${why.length ? `: ${why.join("; ")}` : ""}.` });

/** A candidate's notes: what code knows of it that may matter (never a reason it is left off the list). */
export const CANDIDATE_NOTES = {
  disliked: "the family said they dislike it",
  dropped: "offered several times, not tried yet",
  suggested: "a suggestion not tried yet",
  type: "reads like a kind of dish",
} as const;
