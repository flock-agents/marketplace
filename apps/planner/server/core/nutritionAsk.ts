// The planner's own nutrition question (owner, 17 Dec): one follow-up asking for a daily number for a wish saved without one, in
// one short ask the Butler words; asked once a wish, never again after a no. It closes only when the reply answers it: left
// unanswered, it is asked once more at the next answer, then never (owner AFK ruling, live run 8). The snack offer is gone (owner,
// 20 Dec: what stands in the way of a target is said with the still-short fact instead); `snack` stays empty in stored asks.
//   - A number in the reply is a target as usual (the read); any firm target replaces the soft wish for the same nutrient. No
//     number: it stays soft.
//   - The planner never suggests a number.
//   - Weight loss for a child is never asked for a number nor planned: the wish is not kept, and the family is told so (a note).
// Code only decides who is asked and stores the answers; the model reads the reply.
import { lifeStage } from "./stages";
import type { HouseholdFacts } from "./setup";
import { NUTRIENTS, type Nutrient } from "./nutrition";
import type { AskFact } from "./facts";
import type { Household, Need, TreeNode } from "./types";
import { andList } from "../messages";

export const NUTRITION_ASK_ID = "nutrition_ask";
/** The open question, kept until the family's next reply (householdStore SetupState.nutritionAsk). `number`: the wishes asked
 *  for a number; `snack`: the people offered a snack. */
export type NutritionAsk = { text: string; at: string; number: { who: string; need: string; nutrients: Nutrient[] }[]; snack: string[];
  /** The keys of the parts asked here a second time ("number:<need id>", "snack:<person id>"): closed by the next reply, whatever it
   *  says (unanswered). */
  again?: string[];
  /** An update_plan answer has carried it (cycle.ts withOpenAsk): never on another until the family's reply (review R4-5). */
  sent?: boolean };

const WORD: Record<Nutrient, string> = { kcal: "calories", protein_g: "protein", carbs_g: "carbs", fat_g: "fat", fibre_g: "fibre" };
const MINOR = new Set(["infant", "toddler", "child", "teen", "teen girl", "teen boy"]);
/** A person's stage: their age from Flock's household facts first (as the portions read it, numbers.ts portionPeople), else the
 *  tree's own. */
const stageOf = (n: TreeNode, facts: HouseholdFacts | null) => {
  const low = (v: string) => v.trim().toLowerCase();
  const f = facts?.people.find((p) => low(p.name) === low(n.name) || low(p.name) === low(n.id));
  return lifeStage({ age: f?.age ?? n.age ?? null, sex: n.sex ?? null, adult: n.adult ?? null, elder: n.elder ?? null, child: f?.child ?? null });
};
const isMinor = (n: TreeNode, facts: HouseholdFacts | null) => MINOR.has(stageOf(n, facts) ?? "");
const isAdult = (n: TreeNode, facts: HouseholdFacts | null) => { const s = stageOf(n, facts); return !!s && !MINOR.has(s); };
const people = (h: Household) => h.tree.filter((n) => n.kind === "person");
/** The nutrients a soft wish is about: the read's tags, calories for a wish about weight with none. */
const aboutOf = (x: Need): Nutrient[] => (x.nutrients?.length ? x.nutrients.filter((k) => NUTRIENTS.includes(k)) : x.loseWeight ? ["kcal"] : []);
const isWish = (x: Need) => !x.hard && (aboutOf(x).length > 0 || !!x.hungry);

/** A wish to lose weight saved now on a child: not kept (never planned as a deficit), with the note the Butler words. */
export function childWeightLoss(before: Household, after: Household, facts: HouseholdFacts | null = null): { household: Household; notes: string[] } {
  const had = new Set(before.tree.flatMap((n) => n.needs.map((x) => x.id)));
  const notes: string[] = [];
  const tree = after.tree.map((n) => {
    if (n.kind !== "person" || !isMinor(n, facts)) return n;
    const gone = n.needs.filter((x) => x.loseWeight && !had.has(x.id));
    if (!gone.length) return n;
    notes.push(`${n.name}: the planner never plans a child's meals to lose weight or asks for a number for it; their meals stay balanced and growing, and a doctor is the one to ask.`);
    return { ...n, needs: n.needs.filter((x) => !gone.includes(x)) };
  });
  return notes.length ? { household: { ...after, tree }, notes } : { household: after, notes };
}

/** A firm target saved this turn for a person and nutrient replaces their soft wishes about it (live run 8: "80 g a day" became the
 *  target and "more protein" stayed): a wish is dropped when every nutrient it is about now holds a target and one of them was set
 *  or changed now, whether or not the planner had asked for the number. A wish about hunger alone is never one. */
export function targetReplacesWish(before: Household, after: Household): Household {
  const key = (n: TreeNode | undefined, k: Nutrient) => JSON.stringify((n?.targets ?? []).filter((t) => t.nutrient === k).map((t) => [t.min ?? null, t.max ?? null]));
  let changed = false;
  const tree = after.tree.map((a) => {
    if (a.kind !== "person" || !a.targets?.length) return a;
    const b = before.tree.find((n) => n.id === a.id);
    const held = (k: Nutrient) => (a.targets ?? []).some((t) => t.nutrient === k);
    const gone = a.needs.filter((x) => { const ks = isWish(x) ? aboutOf(x) : []; return ks.length > 0 && ks.every(held) && ks.some((k) => key(a, k) !== key(b, k)); });
    if (!gone.length) return a;
    changed = true;
    return { ...a, needs: a.needs.filter((x) => !gone.includes(x)) };
  });
  return changed ? { ...after, tree } : after;
}

/** The parts of the open question the reply left unanswered (owner AFK ruling, live run 8: the combined ask closed on any reply), to
 *  be asked once more at the next answer: a number part with no target set now for any of its nutrients and no "no number"
 *  (`noNumber`), a snack part with no yes or no. A part already asked a second time closes whatever the reply says. */
export function unanswered(open: NutritionAsk | null | undefined, before: Household, after: Household, noNumber: boolean | null | undefined): Pick<NutritionAsk, "number" | "snack"> | null {
  if (!open) return null;
  const again = new Set(open.again ?? []);
  const key = (n: TreeNode | undefined, k: Nutrient) => JSON.stringify((n?.targets ?? []).filter((t) => t.nutrient === k).map((t) => [t.min ?? null, t.max ?? null]));
  const number = noNumber === true ? [] : open.number.filter((e) => !again.has(`number:${e.need}`) && after.tree.find((n) => n.id === e.who)?.needs.some((x) => x.id === e.need)
    && !e.nutrients.some((k) => key(after.tree.find((n) => n.id === e.who), k) !== key(before.tree.find((n) => n.id === e.who), k)));
  return number.length ? { number, snack: [] } : null;
}

/** The question to ask this turn, if any, and the keys asked (kept so nothing is asked twice). */
export function nutritionAskOf(before: Household, after: Household, asked: readonly string[], speaker: string | null, at: string,
  facts: HouseholdFacts | null = null, left: Pick<NutritionAsk, "number" | "snack"> | null = null): { ask: AskFact; open: NutritionAsk; keys: string[] } | null {
  const had = new Set(before.tree.flatMap((n) => n.needs.map((x) => x.id)));
  const name = (n: TreeNode) => (speaker && n.id === speaker ? "you" : n.name.trim() || n.id);
  const number: NutritionAsk["number"] = [];
  for (const p of people(after)) {
    const fresh = p.needs.filter((x) => !had.has(x.id) && isWish(x));
    // One follow-up for a number: a new soft wish about a nutrient, on an adult, asked once per wish, never for a nutrient they
    // already hold a number for.
    if (isAdult(p, facts)) for (const x of fresh) {
      const ks = aboutOf(x).filter((k) => !(p.targets ?? []).some((t) => t.nutrient === k));
      if (ks.length && !asked.includes(`number:${x.id}`)) number.push({ who: p.id, need: x.id, nutrients: ks });
    }
  }
  // The parts the last reply left unanswered, asked once more (unanswered): a number part while the wish stands with no target for
  // its nutrients yet.
  const again: string[] = [];
  for (const e of left?.number ?? []) {
    const p = after.tree.find((n) => n.id === e.who);
    const ks = e.nutrients.filter((k) => !(p?.targets ?? []).some((t) => t.nutrient === k));
    if (!p?.needs.some((x) => x.id === e.need) || !ks.length || number.some((x) => x.need === e.need)) continue;
    number.push({ ...e, nutrients: ks });
    again.push(`number:${e.need}`);
  }
  if (!number.length) return null;
  const byId = (id: string) => after.tree.find((n) => n.id === id)!;
  const numberWho = [...new Set(number.map((e) => e.who))];
  const parts = numberWho.map((id) => {
    const n = byId(id), ks = [...new Set(number.filter((e) => e.who === id).flatMap((e) => e.nutrients))];
    return `${name(n) === "you" ? "Do you" : `Does ${name(n)}`} have a daily number in mind for ${andList(ks.map((k) => WORD[k]))}?`;
  });
  const text = parts.join(" ");
  return { ask: { id: NUTRITION_ASK_ID, text }, open: { text, at, number, snack: [], ...(again.length ? { again } : {}) },
    keys: number.map((e) => `number:${e.need}`).filter((x) => !again.includes(x)) };
}
