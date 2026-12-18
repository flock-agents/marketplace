// The planner's data, as one household model (docs/v5-core.md). Mostly the family's own words, organised by group or person; only
// the structure the cycle needs is structured: who is in the family, when they are home, who eats where and when, and the cook's
// time. Code stores these and hands them to the model; it never reads meaning out of them.

/** The family's words behind a fact: what was said, by whom, on which day. */
export type Said = { quote: string; by?: string | null; on?: string | null };

import type { AddedDish, NutritionTarget, Portion, Tracking } from "./nutrition";

/** A stay (visitors) or a time away, with explicit inclusive dates as the model resolved them; meals: [] for every meal. */
export type DatedPresence = { from: string; to: string; meals?: string[]; words?: string | null };

/** When a node is at the table: usually home or a visitor, plus stays and times away with dates. */
export type Presence = { usuallyHome: boolean; stays?: DatedPresence[]; away?: DatedPresence[] };
/** A presence as the read writes it: `drop` takes a stay or time away (by its from and to) out, for a correction. */
export type PresenceChange = Partial<Presence> & { drop?: { from: string; to: string }[] };

/** Where a need is judged: on one person's plate at one meal ("plate"), or across days ("range": how often, repeats, variety). */
export type NeedScope = "plate" | "range";

/** What a shape or fill names: a dish by its words (with a count), a catalog kind, or a food group code owns. */
export type Target = { dish: string; count?: number } | { kind: string } | { group: string };
/** A family's firm rule as a checkable shape. */
export type Shape = { exclude: Target[] } | { include: Target[]; count?: number } | { max_dishes: number } | { when: { has: Target[]; then?: Target[]; not?: Target[] } };
/** What a slot is filled with: from another meal (when it matches), else its own dishes, plus always-there dishes. */
export type SlotFill = { from?: { meal: string; when?: Target[] }; own?: Target[]; always?: Target[] };
/** Something a node needs at the table, as the family means it: a clear, specific rule a cook can act on, conditional where they
 *  mean a condition ("when a richer variation of the dish is easy (roti to ghee roti, plain dosa to ghee dosa), make that one for
 *  her"), never a blanket "always X". With the scope the model wrote: meals ([] for all), days in words ("Thursdays", "school
 *  days"; empty for every day), from/to dates when it holds for a while, hard (allergy, diet, religion, health, a fast: always
 *  kept) or soft. `everyone`: it holds for everyone at the table while this node is there ("while my parents are here, no egg
 *  dishes for anyone"). `scope`: plate (the default) or range. `when`: dish words, one of which must be on the plate for the need
 *  to hold there ("roti", "chapati" for "ghee on her chapati"); none: it holds at every meal of its scope. */
export type Need = { id: string; text: string; meals: string[]; days?: string | null; from?: string | null; to?: string | null; hard: boolean; everyone?: boolean; scope?: NeedScope; when?: string[]; said: Said; /** The rule as a checkable shape, when the family's words fit one. */ shape?: Shape;
  /** A soft wish about a nutrient on a person (when tracking is on) ("more protein"): their mean per day of it on the plan as it was when the
   *  need was saved, so the scorer can judge "more than before" (owner, 15 Dec; nutrition.ts needBaselines). Never a code verdict. */
  baseline?: Partial<Record<"kcal" | "protein_g" | "carbs_g" | "fat_g" | "fibre_g", number>>;
  /** The nutrients a soft wish with no number is about, as the read tagged them: what its baseline is kept for. */
  nutrients?: ("kcal" | "protein_g" | "carbs_g" | "fat_g" | "fibre_g")[];
  /** A soft wish to lose weight, and one about being hungry (between meals, by dinner), as the read tagged them (owner, 17 Dec:
   *  the number follow-up and the snack offer, nutritionAsk.ts). */
  loseWeight?: true; hungry?: true };
export const scopeOf = (x: Pick<Need, "scope">): NeedScope => (x.scope === "range" ? "range" : "plate");
/** Does a need hold for these dishes: it names no dish words, or one of its words is in one of the dishes' names. */
export const holdsFor = (x: Pick<Need, "when">, dishes: readonly string[]): boolean =>
  !x.when?.length || x.when.some((w) => dishes.some((d) => d.toLowerCase().includes(w.trim().toLowerCase())));

/** The household, a group in it (visiting "Parents", "the kids") or one person, only when someone needs something of their own.
 *  `needs`: everything about their food that should shape plans; `about`: other facts, not food (age, school, daycare). */
export type TreeNode = {
  id: string;
  kind: "household" | "group" | "person";
  name: string;
  parent?: string | null;
  about: string[];
  needs: Need[];
  presence: Presence;
  said: Said[];
  /** The family's nutrition tracking switch: on the household node only, for every person of the house (core/nutrition.ts
   *  tracked). A person's own: what they usually have of each dish, and the targets they stated. */
  nutrition?: Tracking;
  portions?: Portion[];
  /** Dishes the family added to this person's meal themselves, each for that one meal only (owner, 18 Dec): never part of the
   *  plan, so no re-plan drops them; counted in their numbers (nutrition.ts AddedDish). */
  added?: AddedDish[];
  targets?: NutritionTarget[];
  /** A person's age in years, as the read gave it when it was said (live run 6: code knows their life stage from it; the about
   *  line keeps their words). */
  age?: number;
  /** A person's sex as the model read it from the family's words ("my wife Ekta": woman; a boy or a girl too), and `adult`: true
   *  when no age is said but they are clearly grown up. With the age, code knows their portion stage (stages.ts lifeStage). */
  sex?: "man" | "woman";
  adult?: boolean;
  /** True when no age is said but the model read them as of the grandparents' generation (a grandparent, a parent-in-law;
   *  owner, 17 Dec): an elder's portions. */
  elder?: boolean;
  /** What the family said about this person's build or appetite, in their words ("eats a lot", "small eater", "tall"): their
   *  portions are then the numbers read's to judge from their stage's usual (owner, 16 Dec). */
  appetite?: string;
};

/** A meal not cooked at home on some days of a slot: eaten out, ordered in, or skipped. */
export type SlotOff = { weekdays?: string[]; dates?: string[]; how: "eat_out" | "order_in" | "leftovers" | "skip" };
/** A slot: a meal of the family's day in their own name (Breakfast, Evening snack, Sunday brunch, a festival dinner), with the
 *  days it happens as the model wrote them: `weekdays` ("Mon".."Sun"; none: every day), or only `dates`; never on `except`
 *  dates; `off`: the days it is eaten out, ordered in or skipped. A time and what they generally eat there, in their words. */
export type RoutineMeal = { id?: string; name: string; fill?: SlotFill; planned?: false; /** Person ids this slot is for alone (a snack box for one child); empty: everyone present. */ for?: string[]; usual?: string | null; time?: string | null; weekdays?: string[]; dates?: string[]; except?: string[]; off?: SlotOff[] };
/** Who (a node id) eats a meal where: "home", "packed" or "out", on the weekdays listed ("Mon".."Sun"; [] for every day). */
export type WhereRule = { id?: string; who: string; meal: string; weekdays: string[]; where: "home" | "packed" | "out" };
/** A cook's visit: who, which days, when, which meals, and how much time, in the family's words; `paid` for a paid cook (not
 *  someone of the family). */
export type CookVisit = { id?: string; cook: string; days: string; at?: string | null; meals: string[]; time?: string | null; paid?: boolean };

/** The family eats one meal together (owner, 9 Dec): no separate dish for one person; when someone cannot eat a dish, the meal's
 *  dish changes for everyone. `said`: their words. Not saved (a home from before 5.3.2 too): the default, someone who cannot
 *  eat a dish gets one more dish that is easy to make, on their plate only. */
export type OneMeal = { said: Said };
/** The household's routine. `words`: anything else about how they eat (eating out, ordering in), in their words. `oneMeal`: set
 *  only when the family said they eat one meal together. */
export type Routine = { meals: RoutineMeal[]; where: WhereRule[]; cooks: CookVisit[]; words: string[]; oneMeal?: OneMeal | null };

/** How much each scoring criterion counts for this household, adjusted by the model from feedback. */
export type Weights = { plates: number; effort: number; variety: number; needs: number };
export const DEFAULT_WEIGHTS: Weights = { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 };

/** The decision scorer's pass bars for this household: a plate, a cooking session's effort and variety pass at or above their
 *  level (0 to 4), a need when the chance it is kept is at or above `need`. The read moves a bar a step when the family's words
 *  show they want stricter or looser (`why`: their words, one line each). */
export type Bars = { plate: number; need: number; effort: number; variety: number; why: string[] };
export type BarName = Exclude<keyof Bars, "why">;
export const DEFAULT_BARS: Bars = { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] };

/** Everything the planner knows about a household. */
export type Household = { tree: TreeNode[]; routine: Routine; weights: Weights; bars: Bars };

/** Every need across the tree, with the node it is on: the scorer's checklist. */
export const allNeeds = (h: Pick<Household, "tree">): (Need & { node: string })[] => h.tree.flatMap((n) => (n.needs ?? []).map((x) => ({ ...x, node: n.id })));

/** One node's plate at a meal: which of the meal's dishes, whether it is packed, and a short kitchen note. */
export type Plate = { who: string; dishes: string[]; packed?: boolean; note?: string | null };
/** One meal on one date: cooked (with dishes and plates), or eaten out, ordered in or skipped. */
export type PlannedMeal = {
  date: string;
  meal: string;
  status: "cook" | "eat_out" | "order_in" | "leftovers" | "skip";
  dishes: string[];
  plates: Plate[];
  cook?: string | null;
  note?: string | null;
  /** What a dish needs done the night before, by dish name, as the plan step marked it (plan.ts prep_ahead): kept on the dish's
   *  row for the evening reminder; the catalog's own word wins (planStore.ts). Never shown on a plate. */
  prep?: Record<string, PrepAhead[]>;
  /** A person's portion of a dish changed at this meal by a revise round (owner, 16 Dec: a firm target may be met by one person's
   *  portion, guided by the prompt only): carried while the loop holds the plan, then kept as that person's model row for the dish
   *  at this date and meal (nutrition.ts withMealPortions). Never stored on the meal. */
  portions?: PortionChange[];
  /** Who a revise round left short of a target at this meal, and why in its plain words (live run 6, owner: a target that would
   *  break what the family said, such as a light dinner, stays short and says why): carried while the loop holds the plan, then
   *  given with that person's still_short for the day. Never stored on the meal. */
  heldShort?: { who: string; why: string }[];
};
/** One person's portion of one dish at one meal, in the dish's own unit, as a revise round set it. */
export type PortionChange = { who: string; dish: string; count: number };
/** The steps ahead a dish can need (the catalog's words, kinds.json `prep`): soak, batter (ferment_overnight), set curd, marinate,
 *  sprout (two nights), dough (core/prep.ts PREP_RULES). */
export const PREPS_AHEAD = ["soak_overnight", "ferment_overnight", "set_curd", "marinate", "sprout", "dough"] as const;
export type PrepAhead = (typeof PREPS_AHEAD)[number];
/** The preps a stored or given value names, in order, each once (owner, 11 Dec: a dish can need several, chole bhature is a
 *  soak and a dough): a list, a comma list ("soak_overnight,dough"), or one value as stored before; [] for none. */
export const prepsOf = (v: unknown): PrepAhead[] => {
  const xs = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return [...new Set(xs.map((x) => String(x).trim()).filter((x): x is PrepAhead => (PREPS_AHEAD as readonly string[]).includes(x)))];
};
/** A meal as a key: "2026-12-04 Lunch". */
export const mealKey = (m: Pick<PlannedMeal, "date" | "meal">): string => `${m.date} ${m.meal}`;
