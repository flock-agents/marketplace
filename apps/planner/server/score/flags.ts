// A planned meal no candidate could make valid (design 07): the least bad is kept, said in the plan in plain words, and asked
// about (a gap the Butler asks). Pure.
import { weekdayLong, weekdayOf } from "../dates";
import type { GateResult, MealScore } from "./types";

/** A question for the family about one meal, in the setup's gap shape. */
export type MealGap = { id: string; ask: string; why: string; topic: "meals" };
export type MealFlag = { date: string; slot: string; line: string; gap: MealGap };

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const mealWords = (slot: string) => (/^(Breakfast|Lunch|Dinner)$/.test(slot) ? slot.toLowerCase() : slot);

/** What the plan says about the first gate a meal fails, and what it asks. */
function wordsOf(g: GateResult, when: string): { line: string; ask: string } {
  const who = andList(g.who);
  if (g.gate === "critical") return { line: `not right for ${who}'s food needs yet`, ask: `What should ${who} have for ${when}?` };
  if (g.gate === "full_plate") return { line: `not a full plate for ${who} yet`, ask: `What would make ${when} a full meal for ${who}?` };
  return { line: "a lot of cooking for that time", ask: `Shall I keep ${when} simpler?` };
}

/** The flags for the meals that fail a gate. */
export function mealFlags(scores: MealScore[]): MealFlag[] {
  return scores.flatMap((s) => {
    const g = s.gates.find((x) => !x.ok);
    if (!g) return [];
    const when = `${weekdayLong(s.date)} ${mealWords(s.slot)}`, w = wordsOf(g, when);
    return [{ date: s.date, slot: s.slot, line: `${weekdayOf(s.date)} ${s.slot}: ${w.line}`,
      gap: { id: `meal:${s.date}|${s.slot.toLowerCase()}`, ask: w.ask, why: g.reason, topic: "meals" } }];
  });
}
