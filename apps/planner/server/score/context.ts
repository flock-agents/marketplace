// What scoring a household's meals needs beside the plan itself: its people and their food, its kitchen (cooks, weekday
// patterns, meals) and its score profile. Read once per run.
import { asc } from "drizzle-orm";
import { people } from "../db/schema";
import { DIET_FORBIDS } from "../db/constants";
import type { Db } from "../family";
import type { Weekly } from "../planDays";
import { HOUSE, listProfiles, tagOf, type DietProfile } from "../profiles";
import { foodOf } from "./views";
import { listLibrary, listRules, type Rule, type Slot } from "../slotStore";
import { scoreCache, type ScoreCache, type SectionContext } from "./sections";
import { plateLackOf } from "./gates";
import { listDishFrequencies } from "../habits";
import { dishKey } from "../dishText";
import { mealWords, plateText } from "../judge/mealChoice";
import type { ScoreProfile } from "./profile";
import { getScoreProfile } from "./profileStore";
import { listExceptions, type Exception } from "../exceptions";
import type { Kitchen, KitchenCook } from "./window";
import { listVisits, type VisitEstimate } from "../visitTime";

export type ScoreContext = { people: { name: string; age: number | null; group?: string | null }[]; profiles: DietProfile[]; kitchen: Kitchen; profile: ScoreProfile; cuisines: string[];
  /** The family's exceptions: each meal is scored with the profile as they lay it there (exceptions.ts profileAt). */ exceptions?: Exception[];
  /** The cook's visits as the model estimated them (visitTime.ts). */ visits?: Map<string, VisitEstimate>;
  /** The model's answers kept for this household, and what their questions read (score/sections.ts). */ sections?: { cache: ScoreCache; context: SectionContext } };

export function scoreContext(db: Db, o: { slots: Slot[]; cooks: KitchenCook[]; weekly: Weekly[] | null; cuisines: string[] }): ScoreContext {
  const ps = db.select({ name: people.name, age: people.age, group: people.group }).from(people).orderBy(asc(people.created_at)).all();
  return { people: ps.map((p) => ({ name: p.name, age: p.age ?? null, group: p.group ?? null })), profiles: listProfiles(db), profile: getScoreProfile(db), cuisines: o.cuisines,
    kitchen: { cooks: o.cooks, weekly: o.weekly, slots: o.slots, packed: listRules(db).filter((r) => r.what === "packed") }, exceptions: listExceptions(db), visits: listVisits(db),
    sections: { cache: scoreCache(db), context: sectionContextOf(db, o.slots, listRules(db)) } };
}

/** What the score's questions read beside the views: each meal's words and plates, how often each of the family's dishes comes
 *  in their words or as judged, and the checklist (none until the plan reads it: requirements.ts). */
export function sectionContextOf(db: Db, slots: Slot[], rules: Rule[]): SectionContext {
  const freq = listDishFrequencies(db), library = listLibrary(db);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const slotOf = (n: string) => slots.find((s) => same(s.name, n));
  const plates = getScoreProfile(db).plates;
  return {
    wordsOf: (slot) => { const s = slotOf(slot); return s ? mealWords(s, rules) : []; },
    plates: (slot) => (slotOf(slot)?.templates ?? []).map(plateText),
    plateLack: (v, e) => plateLackOf(v, e, plates),
    otherPlates: (slot) => Object.fromEntries(slots.filter((s) => s.kind === "main" && !same(s.name, slot) && s.templates?.length).map((s) => [s.name, s.templates!.map(plateText)])),
    howOften: (dish) => { const k = dishKey(dish), f = freq.get(k), rows = library.filter((r) => r.key === k);
      const words = [...new Set(rows.flatMap((r) => [r.frequency ?? "", r.said ?? ""]).filter(Boolean))];
      return f || words.length ? [f ? `about ${f.times_per_week} a week` : "", ...words].filter(Boolean).join("; ") : null; },
    requirements: [],
  };
}

/** Under this age a child is a young child (a child the family gave no age is one too): no bitter or very hot dish is suggested. */
export const YOUNG_CHILD_AGE = 12;
/** What the week's fill needs of the people's food: the young children, the foods the house's diet eats beside its own dishes'
 *  (eggs, when the diet has them or someone may), and each person's goals with the house's. */
export function fillFood(ctx: Pick<ScoreContext, "people" | "profiles">): { children: string[]; eats: string[]; goals: Map<string, string[]> } {
  const house = ctx.profiles.find((p) => p.who === HOUSE);
  const eggs = (!!house?.diet && !DIET_FORBIDS[house.diet].includes("egg")) || ctx.profiles.some((p) => (p.may ?? []).some((m) => tagOf(m) === "egg"));
  // Someone who has their food mild gets no very hot dish either (Z3: a green chilli pickle for the mild child).
  const mild = (n: string) => ctx.profiles.some((p) => p.who.toLowerCase() === n.toLowerCase() && p.spice === "mild");
  return { children: ctx.people.filter((p) => (p.age != null ? p.age < YOUNG_CHILD_AGE : p.group === "child") || mild(p.name)).map((p) => p.name), eats: eggs ? ["egg"] : [],
    goals: new Map(ctx.people.map((p) => [p.name, foodOf(ctx, p.name).goals] as const).filter(([, g]) => g.length)) };
}
