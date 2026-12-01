// The meal plan score's shapes (design 07): a meal as the score reads it, the four scores, a factor's measure, the gates.
// Pure data: nothing here reads the database.
import type { Prep } from "../kinds";
import type { DishWork } from "../blocks";
import type { Weekday } from "../dates";
import type { FactorId } from "./factors";

/** The four scores of a meal; People is the lowest eater's Person score. */
export const SCORES = ["household", "person", "variety", "ease"] as const;
export type ScoreName = (typeof SCORES)[number];
/** The parts of the overall score: the four, Person read as People. */
export const PARTS = ["household", "people", "variety", "ease"] as const;
export type PartName = (typeof PARTS)[number];

/** A meal's place in the day, for the variety place and the prep window. */
export const MEALS = ["breakfast", "lunch", "dinner", "tiffin", "snack"] as const;
export type Meal = (typeof MEALS)[number];

/** A dish's place on a plate: bread or rice, a dish that is a meal by itself, a main beside a staple, a side. */
export type Role = "staple" | "complete" | "main" | "side";

/** One dish of a meal as the score reads it. `forPeople`: only theirs (a swap's or an add-on's); empty = everyone's.
 *  `made`: already made (a planned leftover), so it costs nothing to make. */
export type DishView = { name: string; key: string; kind: string | null; role: Role; isNew: boolean; forPeople: string[]; notFor: string[];
  prep: Prep | null; cuisines: string[]; made: boolean; /** The plan's note on it ("millet in place of white rice for Nana"). */ note: string | null;
  /** The goals the read said this family dish keeps (a dish no catalog data places). */ keeps?: string[];
  /** Its catalog dish id (kinds catalogDishId): one dish whatever the family calls it. */ id?: string;
  /** How it is made (blocks.ts): its base, minutes, ingredients and utensils, for the cook's work it adds to a meal. */ work?: DishWork | null };

/** One person at a meal: what is on their plate, what of it breaks their critical needs, what they said about food. */
export type EaterView = { name: string; plate: DishView[];
  /** Their critical needs the meal breaks (an allergy, a strict diet, a medical need, a fast), in words: the critical gate's
   *  fallback where the model's rule question has no answer. */ breaks: string[];
  /** Their hard rules at this meal in the family's words, and what code notices of their plate against them (findings). */
  hardRules?: string[]; ruleFindings?: string[];
  /** puree | mashed for a baby: their plate must have food that can be made so. */ portionForm: string | null;
  likes: string[]; dislikes: string[]; goals: string[];
  /** Their soft rules that hold at this meal, and whether a dish on their plate keeps each. */ shoulds: { quote: string; kept: boolean; need?: string[]; within?: number }[];
  /** They had a busy meal lately whose likes were relaxed: a liked dish now makes up for it. */ relaxedBefore: boolean;
  /** Their goals another meal that day or the day before keeps on their plate (a goal is the day's food, not every meal's). */ goalsNear?: string[];
  /** Their goals a standing note of theirs that holds at this meal keeps, whatever the plate (a portion practice: "Tara: add
   *  ghee" is more ghee in her portion; factors noteKeepsGoal). */ goalsNoted?: string[] };

/** When the meal is made and how much time there is (window.ts). `group`: the meals made in one go that day (a cook's morning
 *  visit: breakfast, the boxes and lunch); `groupPrep`: the minutes all of them take, the day checked together. */
export type PrepWindow = { minutes: number; busy: boolean; group: string; groupPrep: number; reason: string; /** Who cooks it (a learned situation's scope): null the family. */ cook?: string | null };

/** A meal as scored: a main slot-day with its add-ons, or a box or own meal. */
export type MealView = { /** A template weighed before it is filled (score/choose.ts): its kinds stand in for its dishes. */ prospect?: boolean; date: string; weekday: Weekday; slot: string; meal: Meal; eaters: EaterView[]; dishes: DishView[]; window: PrepWindow;
  /** Days since the same dishes came at this meal, and since a dish of the same kind did; null: not within a week. */ sinceSame: number | null; sinceKind: number | null;
  /** The family's dishes with a said frequency on this plate, and how many times each comes in the 7 days to this one. */ frequency: { dish: string; had: number; max: number }[];
  /** The house's cuisines; empty: not known. */ cuisines: string[];
  /** This meal's own plates as the family has them (its templates' kinds), the full plate's measure before the cuisine's usual
   *  one (round 12: a chapati-dal dinner measured against a south lunch's rice, rice curry and sabzi). */ ways?: string[][];
  /** The main foods of its dishes (mainFoods) had at another meal that day or the day before: potato twice in a day. */ foodRepeats?: string[];
  /** Those had at another meal the same day. */ foodToday?: string[];
  /** Its protein foods the week keeps to a few days (mainFoods cappedFoods: egg, paneer) had on more of the 7 days to this one,
   *  and on how many (`most`: its source's days). */ foodsOverWeek?: { food: string; days: number; most?: number }[];
  /** The house's everyday foods that hold at this meal (REGULARS: dal at a lunch or dinner, eggs where everyone there may have
   *  them), and how many days ago one last came at such a meal (0: this one; null: not within a week). */ regulars?: { kind: string; since: number | null; every: number }[];
  /** Its dishes (mains, by catalog id) had at another meal that day (days 0) or on a day before (days back), the nearest. */
  dishRepeats?: { name: string; days: number }[];
  /** The day the plan is made, when known: a dish needing the night before cannot be made for it. */ today: string | null;
  /** The model's answers for this meal (score/sections.ts), standing in for the formulas of the factors they answer; `missed`:
   *  the questions with no answer (their factors measured by the formula). */
  judged?: { meal: Partial<Record<FactorId, Measure>>; person: Record<string, Partial<Record<FactorId, Measure>>>; missed: number;
    /** The model's answer to each eater's rule question (does the plate keep their hard rules): the critical gate's word;
     *  "unknown": asked twice, no answer. */ rules?: Record<string, Measure | "unknown">;
    /** The model's answer to what code noticed about the meal (findings): whether they matter; "unknown": no answer. */ noticed?: Measure | "unknown";
    /** The people whose plate the model judged as dishes that do not go together, with why. */ incompatible?: { who: string; why: string }[];
    /** The requirement ids (requirements.ts) the model judged this meal breaks. */ breaks?: string[] } };

/** A factor's measure: 0 to 10 with why, or null when it says nothing about this meal. */
export type Measure = { value: number; reason: string } | null;

/** A gate's verdict: passed, or failed with why. */
export type GateResult = { gate: "critical" | "full_plate" | "ease_cutoff" | "real_dish"; ok: boolean; reason: string; /** The eaters it failed for. */ who: string[] };

export type MealScore = { date: string; slot: string; gates: GateResult[]; valid: boolean;
  scores: { household: number; people: number; variety: number; ease: number; person: Record<string, number> };
  /** The weights used for this meal (busy meals shift People to Ease; the variety place scales Variety), percent. */ weights: Record<PartName, number>;
  overall: number; reasons: string[];
  /** A dish or main food had at another meal the same day (bhindi at lunch and dinner): a finding, never a gate. */ sameDay?: string[];
  /** The model's answer to what code noticed about the meal (0 to 10, 10: nothing that matters); none: not asked or answered. */
  noticed?: { value: number; why: string } | "unknown";
  /** The people whose plate the model judged as dishes that do not go together, with why. */ incompatible?: { who: string; why: string }[];
  /** The requirement ids the model judged this meal breaks. */ breaks?: string[] };
