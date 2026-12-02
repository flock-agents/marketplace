// A planned meal no candidate could make valid (design 07): the least bad is kept and asked about with one plain question (a gap
// the Butler asks, and the plan's question when it has no other). Never the score's own words ("not a full plate"). Pure.
import { weekdayLong } from "../dates";
import type { GateResult, MealScore } from "./types";

/** A question for the family about one meal, in the setup's gap shape. */
export type MealGap = { id: string; ask: string; why: string; topic: "meals" };
export type MealFlag = { date: string; slot: string; gap: MealGap };
/** A meal scored, with its dishes for everyone at it (what the question names). `work`: the dishes to make and the minutes of
 *  cooking, when the family said the meals are too much work (a limit of theirs, P2): only then is "simpler" asked. */
export type FlaggedMeal = { score: MealScore; dishes: string[]; work?: { dishes: number; minutes: number } | null };

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const mealWords = (slot: string) => (/^(Breakfast|Lunch|Dinner)$/.test(slot) ? slot.toLowerCase() : slot);

/** The plain question about the first gate a meal fails: what they eat with its dishes, what someone should have, or whether
 *  to keep it simpler. `everyone`: the gate failed for everyone at the meal. */
function askOf(g: GateResult, when: string, dishes: string[], everyone: boolean, work: FlaggedMeal["work"]): string {
  const who = andList(g.who);
  if (g.gate === "critical") return `What should ${who} have for ${when}?`;
  if (g.gate === "full_plate") {
    const with_ = dishes.length ? ` with the ${andList(dishes.map((d) => d.toLowerCase()))}` : "";
    return everyone ? `What do you usually have${with_} for ${when}?` : `What ${g.who.length > 1 ? "do" : "does"} ${who} usually have${with_} for ${when}?`;
  }
  const n = work?.dishes ?? dishes.length;
  return `${when.charAt(0).toUpperCase()}${when.slice(1)} is ${n} dish${n === 1 ? "" : "es"}${work?.minutes ? `, about ${work.minutes} minutes of cooking` : ""}. Shall I keep it simpler?`;
}

/** The flags for the meals that fail a gate. */
export function mealFlags(meals: FlaggedMeal[]): MealFlag[] {
  return meals.flatMap(({ score: s, dishes, work }) => {
    // Too much work is asked only against a limit the family said (P2: "simpler?" of scrambled eggs on a guessed morning).
    const g = s.gates.find((x) => !x.ok && (x.gate !== "ease_cutoff" || !!work));
    if (!g) return [];
    const everyone = g.who.length >= Object.keys(s.scores.person).length;
    return [{ date: s.date, slot: s.slot, gap: { id: `meal:${s.date}|${s.slot.toLowerCase()}`, ask: askOf(g, `${weekdayLong(s.date)} ${mealWords(s.slot)}`, dishes, everyone, work),
      why: g.reason, topic: "meals" } }];
  });
}
