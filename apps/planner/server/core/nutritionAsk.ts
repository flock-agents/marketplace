// The planner's own nutrition question (owner, 17 Dec): one follow-up asking for a daily number for a wish saved without one, and
// the offer of a light, healthy snack for someone with a target or a wish about a nutrient, their weight or hunger. Both go in one
// short ask the Butler words; each is asked once (a wish, a person), never again after a no or no answer.
//   - A number in the reply is a target as usual (the read); the soft wish it answers is then dropped here. No number: it stays soft.
//   - The planner never suggests a number.
//   - Weight loss for a child is never asked for a number nor planned: the wish is not kept, and the family is told so (a note).
// Code only decides who is asked and stores the answers; the model reads the reply.
import { lifeStage } from "./stages";
import type { HouseholdFacts } from "./setup";
import { NUTRIENTS, type Nutrient } from "./nutrition";
import type { AskFact } from "./facts";
import type { Household, Need, RoutineMeal, TreeNode } from "./types";
import { andList } from "../messages";

export const NUTRITION_ASK_ID = "nutrition_ask";
/** The open question, kept until the family's next reply (householdStore SetupState.nutritionAsk). `number`: the wishes asked
 *  for a number; `snack`: the people offered a snack. */
export type NutritionAsk = { text: string; at: string; number: { who: string; need: string; nutrients: Nutrient[] }[]; snack: string[] };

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

/** The wishes the open question asked a number for that the reply answered with a target for one of their nutrients: the soft
 *  wish is dropped, the target holds (a number is firm). */
export function numberAnswered(open: NutritionAsk | null | undefined, before: Household, after: Household): Household {
  if (!open?.number.length) return after;
  const key = (n: TreeNode | undefined, k: Nutrient) => JSON.stringify((n?.targets ?? []).filter((t) => t.nutrient === k).map((t) => [t.min ?? null, t.max ?? null]));
  const drop = new Set(open.number.filter((e) => {
    const b = before.tree.find((n) => n.id === e.who), a = after.tree.find((n) => n.id === e.who);
    return e.nutrients.some((k) => (a?.targets ?? []).some((t) => t.nutrient === k) && key(a, k) !== key(b, k));
  }).map((e) => e.need));
  if (!drop.size) return after;
  return { ...after, tree: after.tree.map((n) => (n.needs.some((x) => drop.has(x.id)) ? { ...n, needs: n.needs.filter((x) => !drop.has(x.id)) } : n)) };
}

/** How many of the routine's slots this person eats (a slot for everyone, or one for them). */
const slotsEaten = (h: Household, id: string) => h.routine.meals.filter((m) => m.planned !== false && (!m.for?.length || m.for.includes(id))).length;
/** Someone who eats this many slots or more already has a smaller meal in their day: no snack is offered. */
export const SNACK_OFFER_BELOW = 4;

/** The question to ask this turn, if any, and the keys asked (kept so nothing is asked twice). `short`: the people (ids) still
 *  short of a target in this answer. */
export function nutritionAskOf(before: Household, after: Household, asked: readonly string[], short: readonly string[], speaker: string | null, at: string,
  facts: HouseholdFacts | null = null): { ask: AskFact; open: NutritionAsk; keys: string[] } | null {
  const had = new Set(before.tree.flatMap((n) => n.needs.map((x) => x.id)));
  const targetsOf = (h: Household, id: string) => JSON.stringify(h.tree.find((n) => n.id === id)?.targets ?? []);
  const name = (n: TreeNode) => (speaker && n.id === speaker ? "you" : n.name.trim() || n.id);
  const number: NutritionAsk["number"] = [];
  const snack: string[] = [];
  for (const p of people(after)) {
    const fresh = p.needs.filter((x) => !had.has(x.id) && isWish(x));
    // One follow-up for a number: a new soft wish about a nutrient, on an adult, asked once per wish, never for a nutrient they
    // already hold a number for.
    if (isAdult(p, facts)) for (const x of fresh) {
      const ks = aboutOf(x).filter((k) => !(p.targets ?? []).some((t) => t.nutrient === k));
      if (ks.length && !asked.includes(`number:${x.id}`)) number.push({ who: p.id, need: x.id, nutrients: ks });
    }
    // The snack offer: a new wish or target, or still short now; once per person; not for someone with a smaller meal already.
    const why = fresh.length > 0 || targetsOf(after, p.id) !== targetsOf(before, p.id) && (p.targets ?? []).length > 0 || short.includes(p.id);
    const has = (p.targets ?? []).length > 0 || p.needs.some(isWish);
    if (why && has && !(isMinor(p, facts) && p.needs.some((x) => x.loseWeight)) && !asked.includes(`snack:${p.id}`) && slotsEaten(after, p.id) < SNACK_OFFER_BELOW) snack.push(p.id);
  }
  if (!number.length && !snack.length) return null;
  const byId = (id: string) => after.tree.find((n) => n.id === id)!;
  const numberWho = [...new Set(number.map((e) => e.who))];
  const parts = numberWho.map((id) => {
    const n = byId(id), ks = [...new Set(number.filter((e) => e.who === id).flatMap((e) => e.nutrients))];
    return `${name(n) === "you" ? "Do you" : `Does ${name(n)}`} have a daily number in mind for ${andList(ks.map((k) => WORD[k]))}?`;
  });
  if (snack.length) {
    const offer = `want me to add a light, healthy snack for ${andList(snack.map((id) => name(byId(id))))} on the days it fits?`;
    parts.push(parts.length ? `And ${offer}` : offer[0].toUpperCase() + offer.slice(1));
  }
  const text = parts.join(" ");
  return { ask: { id: NUTRITION_ASK_ID, text }, open: { text, at, number, snack },
    keys: [...number.map((e) => `number:${e.need}`), ...snack.map((id) => `snack:${id}`)] };
}

/** A yes to the snack: one slot for those people alone, planned like any slot. Named "Snack" unless a slot has that name. */
export function withSnackSlot(h: Household, ids: readonly string[]): { household: Household; slot: string } | null {
  const who = ids.filter((id) => h.tree.some((n) => n.id === id && n.kind === "person"));
  if (!who.length) return null;
  const taken = (s: string) => h.routine.meals.some((m) => m.name.trim().toLowerCase() === s.toLowerCase());
  const names = who.map((id) => h.tree.find((n) => n.id === id)!.name.trim());
  const name = ["Snack", `Snack for ${andList(names)}`].find((s) => !taken(s));
  if (!name) return null;
  const slot: RoutineMeal = { id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, for: who, usual: "A light, healthy snack" };
  // Between lunch and dinner: placed before the last slot of the day when the routine ends with one.
  const meals = [...h.routine.meals];
  meals.splice(Math.max(meals.length - 1, 0), 0, slot);
  return { household: { ...h, routine: { ...h.routine, meals } }, slot: name };
}
