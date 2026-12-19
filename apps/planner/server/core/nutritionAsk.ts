// The planner's own nutrition question (owner, 17 Dec): one follow-up asking for a daily number for a wish saved without one, and
// the offer of a light, healthy snack for someone with a target or a wish about a nutrient, their weight or hunger. Both go in one
// short ask the Butler words; each is asked once (a wish, a person), never again after a no. Each part closes only when the reply
// answers it: one left unanswered is asked once more at the next answer, then never (owner AFK ruling, live run 8).
//   - A number in the reply is a target as usual (the read); any firm target replaces the soft wish for the same nutrient. No
//     number: it stays soft.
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
export function unanswered(open: NutritionAsk | null | undefined, before: Household, after: Household, snackYes: boolean | null | undefined, noNumber: boolean | null | undefined): Pick<NutritionAsk, "number" | "snack"> | null {
  if (!open) return null;
  const again = new Set(open.again ?? []);
  const key = (n: TreeNode | undefined, k: Nutrient) => JSON.stringify((n?.targets ?? []).filter((t) => t.nutrient === k).map((t) => [t.min ?? null, t.max ?? null]));
  const number = noNumber === true ? [] : open.number.filter((e) => !again.has(`number:${e.need}`) && after.tree.find((n) => n.id === e.who)?.needs.some((x) => x.id === e.need)
    && !e.nutrients.some((k) => key(after.tree.find((n) => n.id === e.who), k) !== key(before.tree.find((n) => n.id === e.who), k)));
  const snack = typeof snackYes === "boolean" ? [] : open.snack.filter((id) => !again.has(`snack:${id}`));
  return number.length || snack.length ? { number, snack } : null;
}

/** How many of the routine's slots this person eats (a slot for everyone, or one for them). */
const slotsEaten = (h: Household, id: string) => h.routine.meals.filter((m) => m.planned !== false && (!m.for?.length || m.for.includes(id))).length;
/** Someone who eats this many slots or more already has a smaller meal in their day: no snack is offered. */
export const SNACK_OFFER_BELOW = 4;

/** The question to ask this turn, if any, and the keys asked (kept so nothing is asked twice). `short`: the people (ids) still
 *  short of a target in this answer. */
export function nutritionAskOf(before: Household, after: Household, asked: readonly string[], short: readonly string[], speaker: string | null, at: string,
  facts: HouseholdFacts | null = null, left: Pick<NutritionAsk, "number" | "snack"> | null = null): { ask: AskFact; open: NutritionAsk; keys: string[] } | null {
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
  // The parts the last reply left unanswered, asked once more (unanswered): a number part while the wish stands with no target for
  // its nutrients yet, a snack part while the person still eats fewer slots than SNACK_OFFER_BELOW.
  const again: string[] = [];
  for (const e of left?.number ?? []) {
    const p = after.tree.find((n) => n.id === e.who);
    const ks = e.nutrients.filter((k) => !(p?.targets ?? []).some((t) => t.nutrient === k));
    if (!p?.needs.some((x) => x.id === e.need) || !ks.length || number.some((x) => x.need === e.need)) continue;
    number.push({ ...e, nutrients: ks });
    again.push(`number:${e.need}`);
  }
  for (const id of left?.snack ?? []) {
    if (snack.includes(id) || !after.tree.some((n) => n.id === id) || slotsEaten(after, id) >= SNACK_OFFER_BELOW) continue;
    snack.push(id);
    again.push(`snack:${id}`);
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
  return { ask: { id: NUTRITION_ASK_ID, text }, open: { text, at, number, snack, ...(again.length ? { again } : {}) },
    keys: [...number.map((e) => `number:${e.need}`), ...snack.map((id) => `snack:${id}`)].filter((x) => !again.includes(x)) };
}

/** A yes to the snack: one slot for those people alone, planned like any slot. Named "Snack" unless a slot has that name. */
export function withSnackSlot(h: Household, ids: readonly string[], named: { name: string; time: string | null } | null = null): { household: Household; slot: string } | null {
  const who = ids.filter((id) => h.tree.some((n) => n.id === id && n.kind === "person"));
  if (!who.length) return null;
  const taken = (s: string) => h.routine.meals.some((m) => m.name.trim().toLowerCase() === s.toLowerCase());
  const names = who.map((id) => h.tree.find((n) => n.id === id)!.name.trim());
  // The name and time the reply or the offer named (the read's snack_slot; live run 8: "Snack" with no time), else "Snack".
  const base = named?.name.trim() || "Snack";
  const time = named?.time && /^\d{2}:\d{2}$/.test(named.time) ? named.time : null;
  // A slot of that name already for exactly these people (live run 14: the same reply's read saved "Evening snack" for her, and a
  // second "Evening snack for Ekta" was added, never planned, an empty row every day) is the snack: one slot, given its words.
  const same = (m: RoutineMeal) => [base, `${base} for ${andList(names)}`].some((x) => m.name.trim().toLowerCase() === x.toLowerCase())
    && !!m.for?.length && m.for.length === who.length && who.every((id) => m.for!.includes(id));
  const had = h.routine.meals.find(same);
  if (had) {
    const meals = h.routine.meals.map((m) => (m === had ? { ...m, usual: m.usual?.trim() ? m.usual : "A light, healthy snack", ...(!m.time && time ? { time } : {}) } : m));
    return { household: { ...h, routine: { ...h.routine, meals } }, slot: had.name };
  }
  const name = [base, `${base} for ${andList(names)}`].find((s) => !taken(s));
  if (!name) return null;
  const slot: RoutineMeal = { id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, for: who, usual: "A light, healthy snack", ...(time ? { time } : {}) };
  // Between lunch and dinner: placed before the last slot of the day when the routine ends with one.
  const meals = [...h.routine.meals];
  meals.splice(Math.max(meals.length - 1, 0), 0, slot);
  return { household: { ...h, routine: { ...h.routine, meals } }, slot: name };
}
