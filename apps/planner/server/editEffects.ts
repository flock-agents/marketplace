// What a family's edit of one meal did to the rest of the week (owner, round 16): the other meals are never changed for it;
// the week is scored again and, when the edit made something meaningfully worse there (a dish of it now repeats at a meal near
// it; someone's day now keeps less of what they need), one short question names it ("Bhindi is now on Wednesday and Friday.
// Want me to swap Friday's?"). Their answer goes through the loop for that meal only. Nothing worse: nothing more is said. Pure.
import { weekdayLong } from "./dates";
import { catalogDishId as dishId } from "./kinds";
import type { MealScore } from "./score/types";

/** How much lower a part must score at another meal for the edit to have made it meaningfully worse (of 10). */
export const WORSE_BY = 1;
const GOAL_WORDS: Record<string, string> = { high_protein: "protein", high_calorie: "energy", high_fibre: "fibre", low_carb: "fewer carbs" };
const mealWords = (slot: string) => (/^(Breakfast|Lunch|Dinner)$/.test(slot) ? slot.toLowerCase() : slot);
const keyOf = (m: Pick<MealScore, "date" | "slot">) => `${m.date}|${m.slot.toLowerCase()}`;
/** The dishes a meal's dish_repeat reason names (score/factors.ts: "Bhindi sabzi 2 days ago, Curd rice at another meal today"). */
const repeatsOf = (m: MealScore): string[] => {
  const r = m.reasons.find((x) => x.startsWith("variety dish_repeat "));
  if (!r || /no dish again/.test(r)) return [];
  return r.slice(r.indexOf(": ") + 2).split(", ").map((x) => x.replace(/ (?:\d+ days? ago|at another meal today)$/, "").trim()).filter(Boolean);
};
/** A person's goal a meal's reasons say is missed there ("goals 4: Asha: 0 of 1 goals on the plate"). */
const goalsMissed = (m: MealScore, who: string) => m.reasons.some((x) => x.startsWith(`person ${who} goals `) && / 0 of \d+ goals on the plate/.test(x) && !/by their note|near it/.test(x));

/** The one question about what an edit did to the other meals, or null. `before`/`after`: the week scored before and after the
 *  edit; `edited`: the meals the family changed (by date|slot); `dishes`: each edited meal's dishes now; `goals`: each person's. */
export function editQuestion(before: MealScore[], after: MealScore[], edited: Set<string>, dishesAt: (key: string) => string[], goals: Map<string, string[]>): string | null {
  const was = new Map(before.map((m) => [keyOf(m), m]));
  const dishes = new Map([...edited].map((k) => [k, dishesAt(k)] as const));
  const editedDishes = new Set([...dishes.values()].flat().map((x) => dishId(x)));
  // The edited meal now repeats a dish of a meal before it: that meal is named.
  for (const m of after.filter((x) => edited.has(keyOf(x)))) {
    const b = was.get(keyOf(m));
    const fresh = repeatsOf(m).filter((n) => !(b ? repeatsOf(b) : []).some((x) => dishId(x) === dishId(n)));
    if (!fresh.length || (b && m.scores.variety > b.scores.variety - WORSE_BY / 2)) continue;
    const other = after.filter((x) => !edited.has(keyOf(x)) && x.date <= m.date && Date.parse(m.date) - Date.parse(x.date) <= 3 * 86_400_000
      && dishesAt(keyOf(x)).some((n) => dishId(n) === dishId(fresh[0]))).sort((a, b2) => b2.date.localeCompare(a.date))[0];
    if (other) return `${fresh[0]} is now on ${[...new Set([weekdayLong(other.date), weekdayLong(m.date)])].join(" and ")}. Want me to swap ${weekdayLong(other.date)}'s?`;
  }
  for (const m of after) {
    const k = keyOf(m), b = was.get(k);
    if (edited.has(k) || !b) continue;
    // A dish of the edit now repeats at this meal.
    const fresh = repeatsOf(m).filter((n) => editedDishes.has(dishId(n)) && !repeatsOf(b).some((x) => dishId(x) === dishId(n)));
    if (fresh.length && m.scores.variety <= b.scores.variety - WORSE_BY / 2) {
      const at = [...dishes].find(([, ds]) => ds.some((x) => dishId(x) === dishId(fresh[0])))?.[0];
      const days = [at ? weekdayLong(at.split("|")[0]) : null, weekdayLong(m.date)].filter((x): x is string => !!x);
      return `${fresh[0]} is now on ${days.join(" and ")}. Want me to swap ${weekdayLong(m.date)}'s?`;
    }
  }
  for (const m of after) {
    const k = keyOf(m), b = was.get(k);
    if (edited.has(k) || !b || ![...edited].some((e) => e.startsWith(`${m.date}|`))) continue;
    // Someone's day keeps less of what they need: a goal missed here now that the edited meal no longer keeps it near.
    for (const [who, v] of Object.entries(m.scores.person)) {
      if (v > (b.scores.person[who] ?? 10) - WORSE_BY) continue;
      const g = (goals.get(who) ?? []).find((x) => GOAL_WORDS[x] && goalsMissed(m, who) && !goalsMissed(b, who));
      return g ? `${weekdayLong(m.date)} now has no ${GOAL_WORDS[g]} for ${who}. Want me to add some at ${mealWords(m.slot)}?`
        : `${weekdayLong(m.date)} ${mealWords(m.slot)} suits ${who} less now. Want me to change it?`;
    }
  }
  return null;
}
