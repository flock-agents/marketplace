// The gates (design 07): checked before any score. A meal fails, overall 0, when an eater's critical need is not met, when an
// eater is left without a full plate they can eat, or when a dish planned is a kind of dish; the Ease bar only sends it to repair.
// The model's answer decides each (owner, exp.8: code's checks are findings, asked with the question, score/sections.ts): the rule
// question fails the critical gate; the full plate question's score is the plate_full factor (never a zero); the noticed
// question's word on a kind of dish is the repair's (repair.ts noticedMatters). Code's reading decides only where no answer was
// kept (a test's fake model, a plan re-scored after the process restarted). Pure.
import { plateFullness, shapeFor, shapeLacks } from "./plates";
import { isDishType } from "../dishType";

/** Below this fullness (of 10) a plate is not full. */
const HALF_FULL = 5;
import type { PlateShape } from "./profile";
import type { DishView, EaterView, GateResult, MealView } from "./types";

/** Portion forms a baby needs: their plate needs food that can be made so (a main, a staple or a dish that is a meal). */
const BABY_FORMS = ["puree", "mashed"];
const formable = (d: DishView) => d.role !== "side";

/** Below this, the model's answer to an eater's rule question (score/sections.ts) says their plate does not keep their hard rules. */
export const RULES_KEPT = 5;
/** Every eater's critical needs met: their plate keeps their allergies, strict diets, medical needs and fasts (owner, exp.6: the
 *  model's judgement of their plate against the family's words and code's findings; a score the model left unknown never fails;
 *  code's reading only where no answer was kept and none marked unknown: a test's fake model, or a plan re-scored after the
 *  process restarted), and a baby's plate has food that can be pureed or mashed. */
export function criticalGate(m: MealView): GateResult {
  const rulesOf = (e: EaterView): string[] => { const j = m.judged?.rules?.[e.name];
    if (j === "unknown") return [];
    return j ? (j.value < RULES_KEPT ? [`${e.name}: ${j.reason.replace(/^judged: /, "")}`] : []) : e.breaks; };
  const per = m.eaters.map((e) => ({ e, why: [...rulesOf(e), ...(e.portionForm && BABY_FORMS.includes(e.portionForm) && !e.plate.some(formable)
    ? [`${e.name} needs ${e.portionForm} food and has none`] : [])] })).filter((x) => x.why.length);
  return { gate: "critical", ok: !per.length, reason: per.length ? per.flatMap((x) => x.why).join("; ") : "every eater's needs are met", who: per.map((x) => x.e.name) };
}

/** Does the meal have bread or rice for someone: then every plate needs one (their own swap counts). */
const needsStaple = (m: MealView) => m.dishes.some((d) => d.role === "staple");
/** What a plate lacks to be a meal by the usual rule: a dish that is a meal by itself is enough; else a main, and a staple
 *  when the meal has one. */
function usualLacks(e: EaterView, staple: boolean): string | null {
  if (!e.plate.length) return "nothing to eat";
  if (e.plate.some((d) => d.role === "complete")) return null;
  const main = e.plate.some((d) => d.role === "main"), base = e.plate.some((d) => d.role === "staple");
  if (!main && !base) return "only sides";
  if (!main) return "no main dish";
  return staple && !base ? "no rice or bread they can eat" : null;
}
/** What a plate lacks to be a meal: the usual rule, then what the plate learned for them at this meal needs beside it. */
export function plateLacks(e: EaterView, staple: boolean, shape: PlateShape | null): string | null {
  return usualLacks(e, staple) ?? (shape ? shapeLacks(shape, e.plate) : null);
}

/** What code reads an eater's plate as lacking to be a full meal, by the plate learned for them (`plates`: the household's);
 *  null: full. A finding for the model's full plate question (score/sections.ts), and the gate's reading where it has no answer. */
export function plateLackOf(m: MealView, e: EaterView, plates: PlateShape[]): string | null {
  const staple = needsStaple(m);
  // The same measure as the plate_full factor (round 12: the factor said 0 while the gate said full): a plate keeping less than
  // half of every way the home has this meal is not full. Only the family's own ways count (round 13: a tiffin judged by a
  // cuisine's default tiffin failed every day); the cuisine's usual plates only weigh in the factor.
  const shape = shapeFor(plates, m.meal, e.name, e.plate), f = shape || !m.ways?.length ? null : plateFullness({ ...m, cuisines: [] }, e, plates);
  // A plate that is part of one of their ways and short of most of it (rice alone where rice comes with sambar, sabzi and
  // curd); one that is none of their ways (a poha where the plates say dosa once a week) is another way of having it.
  // Bread or rice is never asked of someone whose goal is fewer carbs (round 15 audit: a low-carb eater who skips roti has a
  // full plate of the dal and sabzi); someone who only skips the rice still needs their bread.
  const theirs = staple && !(e.goals ?? []).includes("low_carb");
  return plateLacks(e, theirs, shape) ?? (f && f.value > 0 && f.value < HALF_FULL ? f.reason.replace(/^[^:]*: /, "") : null);
}
/** What an eater's plate lacks, as the gate reads it: where the model answered the full plate question, nothing (its score is
 *  the plate_full factor, which weighs in the meal's score: no zero by code); else code's reading (plateLackOf). */
const gateLack = (m: MealView, e: EaterView, plates: PlateShape[]): string | null => (m.judged?.person[e.name]?.plate_full ? null : plateLackOf(m, e, plates));

/** Every eater has a full plate from the common dishes they can eat and their own add-on or swap. */
export function fullPlateGate(m: MealView, plates: PlateShape[]): GateResult {
  const short = m.eaters.flatMap((e) => { const lack = gateLack(m, e, plates); return lack ? [{ name: e.name, lack }] : []; });
  return { gate: "full_plate", ok: !short.length, reason: short.length ? short.map((x) => `${x.name}: ${x.lack}`).join("; ") : "everyone has a full plate", who: short.map((x) => x.name) };
}

/** The meal is easy enough for this household: Ease at least its bar (the cut-off). Below it the meal is repaired, and kept
 *  only said or asked (round 16: a bar, never a rejection: isHardGate). */
export function easeGate(ease: number, cutoff: number): GateResult {
  return { gate: "ease_cutoff", ok: ease >= cutoff, reason: ease >= cutoff ? `ease ${ease} ≥ ${cutoff}` : `too much work: ease ${ease} < ${cutoff}`, who: [] };
}

/** The dishes planned that code reads as a kind of dish, never one dish ("Sabzi", "Usual sabji": dishType.ts, by the
 *  catalog's data): findings for the model's noticed question (score/sections.ts). A dish taken from another meal as made is that
 *  meal's; a template weighed before it is filled names its kinds, never sent. */
export const dishTypesOf = (m: MealView): string[] => (m.prospect ? [] : m.dishes.filter((d) => !d.made && isDishType(d.name, !d.isNew)).map((d) => d.name));

/** Every dish planned is a real dish: the model's answer to what code noticed (repair.ts noticedMatters) decides where it gave
 *  one; code's reading where it gave none (a test's fake model, a re-score after a restart, an answer left unknown). */
export function realDishGate(m: MealView): GateResult {
  const answered = !!m.judged?.noticed && m.judged.noticed !== "unknown";
  const types = answered ? [] : dishTypesOf(m);
  return { gate: "real_dish", ok: !types.length, reason: types.length ? `${types.join(", ")}: a kind of dish, not a dish` : "every dish is a real dish", who: [] };
}
