// The planner's setup questions (flock.app.json setup[]) as the Butler's setup reads them, and which of them a setup chat has
// asked and got a reply to (kept for diagnostics only: never what makes a question done). No model: a question is asked when a Butler line has its wording (the longest fixed part of its
// ask, recall, reask or fallback) or its topic words, and a reply comes after it.
import manifest from "../flock.app.json" with { type: "json" };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Lower case, letters and digits only (setup.ts plainWords; kept here so setup.ts can read this file without a cycle). */
const plainWords = (s: string): string => s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** `required`: first_plan (asked before the first plan) or later; `core`: the structured part the topic needs, in words. */
export type Question = { id: string; ask: string; recall?: string; reask?: string; fallback?: string; when?: string; default?: unknown; assume?: string;
  required?: "first_plan" | "later"; core?: string; action?: string };
export const QUESTIONS: Question[] = ((manifest as { setup?: unknown[] }).setup ?? []).filter(isObject)
  .filter((q) => typeof q.id === "string" && typeof q.ask === "string" && !q.action) as Question[];

/** Asked after the first plan, never before (grocery apps, then what their orders say). */
export const AFTER_PLAN = new Set(["apps", "mainApp", "connectLater", "orderFindings"]);
/** The setup's rounds before the first plan (spec 2026-11-29 "The flow"), in order, one topic each: cooking (who cooks, the cook's
 *  meals and time, her days off, who takes care of the cooking), who eats where (weekday lunch, the children's food and box),
 *  breakfast and lunch with each box, then dinner. Then the confirms, with "anything special?" asked among them once (where
 *  differently and ownDish are asked now). Nothing said or saved is read back: the first plan is what the family checks. */
export const ROUNDS: { name: string; ids: string[] }[] = [
  { name: "cooking", ids: ["cook", "otherDays", "roles"] },
  { name: "where", ids: ["lunchWhere", "childSame"] },
  { name: "breakfast and lunch", ids: ["familyBreakfast", "familyLunch", "childMeals"] },
  { name: "dinner", ids: ["familyDinner"] },
];
/** "Anything special?" (something someone doesn't eat, an allergy, a fasting day): asked once with the confirms, before the
 *  first plan; any reply closes it. */
export const SPECIAL_ID = "special";
/** Asked by "anything special": done once it is answered. */
export const IN_SPECIAL = new Set(["differently", "ownDish"]);
/** Each question's topic phrases, in plain words: a Butler line with one of them, and a reply after it, asked the question in its
 *  own words. A line asking several at once ("breakfast, lunch and dinner?") asks each. */
const TOPICS: Record<string, string[]> = {
  pain: ["hardest part", "most annoying"], apps: ["grocery app", "grocery apps", "groceries on"], mainApp: ["main app"],
  lunchWhere: ["carries lunch", "carry lunch", "weekday lunch", "weekdays who"], cook: ["meals does", "cook make", "cook makes", "does she come", "does he come"],
  cookTime: ["short of time", "time for the whole meal", "only a few dishes"], otherDays: ["days off", "who cooks", "ordered in", "order in", "eat out on"],
  roles: ["who decides", "takes care of the cooking", "plans the meals"],
  childSame: ["familys food", "what the family eats", "box for school", "box to school"],
  familyBreakfast: ["breakfast"], familyLunch: ["for lunch", "have lunch"], familyDinner: ["dinner"],
  childMeals: ["in the box", "school box", "on the plate"],
  ownDish: ["different dish", "food adjusted", "dish of their own"],
  differently: ["eat differently", "eats differently", "allergy", "allergies", "doesnt eat", "dont eat"],
  special: ["anything special"],
  subscriptions: ["subscription", "delivered regularly", "milkman"], connectLater: ["sign in"], orderFindings: ["your orders", "anything off"],
};
const hasPhrase = (line: string, phrase: string) => ` ${line} `.includes(` ${phrase} `);

/** The longest fixed part of a wording (its placeholders cut out), in plain words: what a line asking it contains. */
const fixedPart = (text: string): string => text.split(/\{\{[^}]+\}\}/).map(plainWords).sort((a, b) => b.length - a.length)[0] ?? "";

/** The question ids a setup chat asked and got a reply to. `lines`: Q:/A: lines, in order. */
export function askedIn(lines: string[], questions: Question[] = QUESTIONS): string[] {
  const out = new Set<string>();
  lines.forEach((l, i) => {
    if (!/^Q:/i.test(l) || !lines.slice(i + 1).some((x) => /^A\d*:/i.test(x))) return;
    const q = plainWords(l.replace(/^Q:\s*/i, ""));
    for (const x of questions) {
      const wordings = [x.ask, x.recall, x.reask, x.fallback].filter((w): w is string => !!w).map(fixedPart).filter((w) => w.length >= 12);
      const topic = (TOPICS[x.id] ?? []).some((p) => hasPhrase(q, p));
      if (wordings.some((w) => hasPhrase(q, w)) || topic) out.add(x.id);
    }
  });
  return [...out];
}

