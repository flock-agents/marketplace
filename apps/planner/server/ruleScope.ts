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

// ── The family's rules as one meaning each (owner sim, 29 Nov round 10) ──

/** Words that tie a rule to a visit ("while my parents are here", "from next Friday for 10 days"). */
const VISIT_WORDS = / (?:here|stay|stays|staying|visit|visits|visiting|come|comes|coming|onwards|from next|for \d+ days|for (?:a|one|two|three|ten|few) (?:days|weeks?)) /;
/** The people a visit-bound house rule waits for: the people of the stays it names, else of the one stay there is when its
 *  words speak of a visit; null when it is no visit's. (A rule "no eggs from next Friday for 10 days while my parents are here"
 *  saved as a plain avoid took eggs off every day, before they came too.) */
export function visitOf(r: Pick<RuleInput, "who" | "quote"> & { when_present?: string[] | null; from_date?: string | null },
  stays: readonly { who: string[] }[]): string[] | null {
  if (r.who || r.when_present?.length || r.from_date || !stays.length) return null;
  const q = plain(r.quote);
  const named = stays.filter((s) => s.who.some((w) => q.includes(` ${plain(w).trim()} `)));
  if (named.length) return [...new Set(named.flatMap((s) => s.who))];
  return VISIT_WORDS.test(q) && stays.length === 1 ? [...stays[0].who] : null;
}
/** Is a rule's line a complaint about the plan, never a standing rule ("i asked for paneer for her on friday and i don't see
 *  that in the update"): what it asks is the feedback's to do. */
export const aboutThePlan = (quote: string): boolean => / (?:i asked (?:for|you)|i dont see|i do not see|in the update|in the plan|you planned|you have planned|you put) /.test(plain(quote));
/** Does a rule say nothing: an avoid or a require of no food. */
export const saysNoFood = (r: Pick<RuleInput, "what" | "items"> & { targets?: unknown[] | null }): boolean =>
  (r.what === "avoid" || r.what === "require") && !r.items?.length && !r.targets?.length;
/** A rule's meaning, its words aside: two with one meaning are one rule. */
export const meaningOf = (r: Pick<RuleInput, "what" | "hard" | "who" | "items" | "slots" | "days"> & { targets?: unknown[] | null; when_present?: string[] | null;
  from_date?: string | null; to_date?: string | null; to?: string | null }): string => JSON.stringify([r.what, !!r.hard, (r.who ?? "").toLowerCase(),
  (r.targets?.length ? r.targets.map((t) => JSON.stringify(t)) : (r.items ?? []).map((i) => i.toLowerCase().replace(/s$/, ""))).sort(),
  [...(r.when_present ?? [])].map((w) => w.toLowerCase()).sort(), [...(r.slots ?? [])].sort(), [...(r.days ?? [])].sort(), r.from_date ?? null, r.to_date ?? null, r.to ?? null]);
