// Which meal a rule is about, from the family's own sentence (owner and Shiva, 29 Nov). Pure: no db, no model.
//
//   "Lemon rice is more of a quick lunch, not dinner" is no ban of lemon rice: it is the dish's kind (flavoured rice) kept off
//   dinner. "At dinner he has two phulkas, no rice at all" keeps rice off his dinner only ("at lunch half rice"). A rule said
//   of every meal ("no sugar anywhere") keeps its reach. The meal words are the house's main meals; the kind is the catalog's.
import { catalogKind, matchDish } from "./kinds";
import type { RuleInput } from "./slotStore";

const MEALS: { meal: string; words: string[] }[] = [
  { meal: "Breakfast", words: ["breakfast", "morning"] },
  { meal: "Lunch", words: ["lunch"] },
  { meal: "Dinner", words: ["dinner", "night", "supper", "evening meal"] },
];
const plain = (s: string): string => ` ${s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Words that say a rule is of every meal: never narrowed to one. */
const EVERY_MEAL = [" anywhere ", " everywhere ", " any meal ", " all meals ", " every meal ", " always ", " ever "];

/** The meals a stretch of words names, each once, in the order said. */
function mealsIn(words: string): { meal: string; at: number }[] {
  const out: { meal: string; at: number }[] = [];
  for (const m of MEALS) for (const w of m.words) {
    const at = words.indexOf(` ${w} `);
    if (at >= 0 && !out.some((x) => x.meal === m.meal)) out.push({ meal: m.meal, at });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** "X is a lunch thing, not dinner": the meal a dish is said not to be for, with a meal it is for. Null when not said so. */
export function notForMeal(quote: string): string | null {
  const q = plain(quote);
  const said = mealsIn(q);
  if (said.length < 2) return null;
  const not = said.find((m) => MEALS.find((x) => x.meal === m.meal)!.words.some((w) => new RegExp(` not (?:for |at |a |really )?${w} `).test(q)));
  return not?.meal ?? null;
}

/** The one meal the words right around a quote name in its sentence: the nearest meal said before it ("at dinner he has two
 *  phulkas, no rice"), else the first after it in the same sentence. Null when none, or the rule is of every meal. */
export function mealOfQuote(quote: string, sentence: string): string | null {
  const q = plain(quote).trim(), s = plain(sentence);
  if (!q || EVERY_MEAL.some((w) => plain(quote).includes(w))) return null;
  const at = s.indexOf(` ${q} `);
  if (at < 0) return null;
  const before = mealsIn(s.slice(0, at + 1)).filter((m) => m.at < at);
  if (before.length) return before[before.length - 1].meal;
  return mealsIn(s.slice(at)).map((m) => m.meal)[0] ?? null;
}

/** A rule narrowed to the meal its words are about, when they say one and it names none (`slots`), and a dish kept off a meal
 *  widened to its kind ("lemon rice ... not dinner": flavoured rice at dinner). `sentence`: the family's sentence it was said
 *  in, when known. Rules of other kinds, or already of some meals, come back as they were. */
export function scopedToMeal<R extends Pick<RuleInput, "what" | "who" | "items" | "slots" | "quote">>(r: R, sentence?: string | null): R {
  if (r.slots?.length || !r.items?.length || (r.what !== "avoid" && r.what !== "require")) return r;
  const not = r.what === "avoid" ? notForMeal(r.quote) : null;
  if (not) {
    // The dish stands for its kind at that meal: the family's point is the kind of dish, never this one dish everywhere.
    const kinds = r.items.map((i) => matchDish(i.replace(/_/g, " "))).map((m) => (m ? catalogKind(m.kind)?.name ?? m.kind : null));
    const items = kinds.every((k): k is string => !!k) ? [...new Set(kinds.map((k) => k.toLowerCase()))] : r.items;
    return { ...r, items, slots: [not] };
  }
  // A person's food kept off (or asked for at) one meal of theirs, as their sentence says it.
  const meal = r.who && sentence ? mealOfQuote(r.quote, sentence) : null;
  return meal ? { ...r, slots: [meal] } : r;
}

/** "They don't eat eggs, so no eggs when they are here" (owner, 29 Nov): while they are at the table the whole kitchen goes
 *  without it, not only their plate (a "Bread omelette (not for Parents)" was planned for the day they stay). */
const WHILE_HERE = / (?:when|while|whenever) (?:they|he|she) (?:are |is |re |s )?(?:here|home|with us|staying|visiting|around|come|comes|visit|visits|stay|stays) /;
/** The house's rule a person's food kept off makes while they are there, when their sentence says so; else null. */
export function whileHere<R extends Pick<RuleInput, "what" | "who" | "items" | "quote" | "hard"> & { when_present?: string[] | null }>(r: R, sentence?: string | null): R | null {
  if (r.what !== "avoid" || !r.who || !r.items?.length || !sentence || !WHILE_HERE.test(plain(sentence))) return null;
  return { ...r, who: null, hard: true, when_present: [r.who] };
}
