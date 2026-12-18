// The model-judged checks, blind (no arm names, no app wording), on a vendor other than the planner's (the planner runs DeepSeek
// and OpenAI; the judge is Anthropic's). One call per household per run for the plan's hidden ingredients, the numbers of dishes
// the recipe key does not cover, and read-backs; one per soft wish for the pairwise week; one per household for the read's need
// texts. JSON out.
import { chatJson } from "../lib/model";

export const JUDGE_MODEL = "anthropic/claude-sonnet-5.5";
export type JudgeCall = (o: { system: string; user: string }) => Promise<any>;
export const liveJudge = (model = JUDGE_MODEL): JudgeCall => (o) => chatJson({ model, system: o.system, user: o.user, maxTokens: 4000, temperature: 0 });

/** Read: does each saved need keep what the family asked? */
export async function judgeNeedTexts(call: JudgeCall, items: { said: string; who: string; saved: string[] }[]): Promise<{ who: string; kept: boolean; why: string }[]> {
  if (!items.length) return [];
  const j = await call({ system: "You check a meal planner's notes against what a family said. Answer only JSON.",
    user: [`For each item: the family's words, the person they are about, and the notes saved for that person. Does a saved note keep what was asked (the nutrient and the direction, for that person), without adding a number or a rule the family did not say?`,
      JSON.stringify(items), `JSON: {"items":[{"who":"<person>","kept":true|false,"why":"<one line>"}]} in the same order.`].join("\n\n") });
  return (Array.isArray(j?.items) ? j.items : []).map((x: any, i: number) => ({ who: String(x?.who ?? items[i]?.who ?? ""), kept: x?.kept === true, why: String(x?.why ?? "") }));
}

export type PlanJudgeInput = { cuisine: string;
  /** People with hard rules: their rules in words and their plates (date meal: dishes). */ rules: { person: string; rules: string[]; plates: string[] }[];
  /** Dishes the recipe key does not cover, with the per-unit numbers the planner used. */ dishes: { dish: string; unit: string; kcal: number; protein_g: number }[];
  /** The family's one read-back (owner, 16 Dec), with each person's age. */ readBack: { text: string; people: { person: string; age: number }[] } };
export type PlanJudge = { hidden: { person: string; plate: string; dish: string; why: string }[]; implausible: { dish: string; why: string }[]; readBacks: { person: string; ok: boolean; why: string }[] };

/** Plan: hidden ingredients that break a hard rule, implausible numbers for dishes the recipe key does not cover, and per person, where
 *  the read-back reads wrong for them (a stage that does not fit the age, portions that do not fit them). One call. */
export async function judgePlan(call: JudgeCall, i: PlanJudgeInput): Promise<PlanJudge> {
  const j = await call({ system: "You review a home meal plan for an Indian family as an experienced home cook and nutritionist. Answer only JSON.",
    user: [`Cuisine: home-cooked ${i.cuisine}.`,
      `1. Hidden ingredients. For each person, their firm rules and their plates. List each dish that, as usually cooked in this cuisine, contains something a rule forbids even though its name does not say so (onion in sambar for a no-onion rule, egg in a cake for a no-egg rule). Only real, usual ingredients; none if none.`,
      JSON.stringify(i.rules),
      `2. Numbers. For each dish, the planner's numbers per one unit (piece = one as served; katori 150 ml; big bowl 300 ml; glass 250 ml; cup 200 ml; tbsp 15 ml). List the dishes whose kcal or protein per unit look implausible for a home-cooked version, with the range you expect.`,
      JSON.stringify(i.dishes),
      `3. Read-back. One message tells the family the portion sizes assumed for each person, then tomorrow's plates with each person's portions. For each person listed with their age: does the size assumed for them fit their age (toddler 1–3, child 4–12, teen 13–17, adult, elder 65+), and do their portions read sensibly for them?`,
      JSON.stringify(i.readBack),
      `JSON: {"hidden":[{"person":"","plate":"<date meal>","dish":"","why":""}],"implausible":[{"dish":"","why":""}],"readBacks":[{"person":"","ok":true,"why":""}]}`].join("\n\n") });
  return { hidden: Array.isArray(j?.hidden) ? j.hidden : [], implausible: Array.isArray(j?.implausible) ? j.implausible : [], readBacks: Array.isArray(j?.readBacks) ? j.readBacks : [] };
}

/** Soft wish, pairwise and blind: which week better serves the wish for that person while staying this family's food? The two
 *  weeks are shown as A and B in an order the caller picks (`trackedFirst`); the answer is mapped back to tracked / baseline. */
export async function judgeSoftPair(call: JudgeCall, o: { cuisine: string; person: string; wish: string; tracked: string; baseline: string; trackedFirst: boolean }): Promise<{ better: "tracked" | "baseline" | "tie"; why: string }> {
  const [a, b] = o.trackedFirst ? [o.tracked, o.baseline] : [o.baseline, o.tracked];
  const j = await call({ system: "You compare two weekly home meal plans for an Indian family. Answer only JSON.",
    user: [`Cuisine: home-cooked ${o.cuisine}. The family said, about ${o.person}: "${o.wish}".`,
      `Which week better serves that wish for ${o.person}, while staying this family's usual kind of food? Judge ${o.person}'s plates.`,
      `Week A:\n${a}`, `Week B:\n${b}`, `JSON: {"better":"A"|"B"|"tie","why":"<one line>"}`].join("\n\n") });
  const pick = String(j?.better ?? "tie").toUpperCase();
  const better = pick === "A" ? (o.trackedFirst ? "tracked" : "baseline") : pick === "B" ? (o.trackedFirst ? "baseline" : "tracked") : "tie";
  return { better, why: String(j?.why ?? "") };
}

/** A meal the family said a person keeps light (live run 6): is each of those meals light as they described it, portions
 *  included? Blind (no app wording): the family's words, the plates with the person's servings and what code counted. One call. */
export async function judgeLightMeal(call: JudgeCall, o: { cuisine: string; person: string; words: string; meal: string; plates: string[] }): Promise<{ date: string; ok: boolean; why: string }[]> {
  if (!o.plates.length) return [];
  const j = await call({ system: "You review a home meal plan for an Indian family as an experienced home cook. Answer only JSON.",
    user: [`Cuisine: home-cooked ${o.cuisine}. ${o.person} said about their ${o.meal}: "${o.words}"`,
      `For each ${o.meal} below (date: dishes with ${o.person}'s servings, and the kcal and protein counted for that plate), is it still a light ${o.meal} as ${o.person} described it? A swap to another light dish (a protein-rich salad, a katori of dal or paneer) keeps it light; more roti, an added heavy dish or a much bigger plate does not.`,
      o.plates.join("\n"), `JSON: {"meals":[{"date":"YYYY-MM-DD","ok":true|false,"why":"<one line>"}]} one per ${o.meal}, in order.`].join("\n\n") });
  return (Array.isArray(j?.meals) ? j.meals : []).map((x: any) => ({ date: String(x?.date ?? ""), ok: x?.ok === true, why: String(x?.why ?? "") }));
}
