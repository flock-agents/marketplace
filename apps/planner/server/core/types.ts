// The planner's data, as one household model (docs/v5-core.md). Mostly the family's own words, organised by group or person; only
// the structure the cycle needs is structured: who is in the family, when they are home, who eats where and when, and the cook's
// time. Code stores these and hands them to the model; it never reads meaning out of them.

/** The family's words behind a fact: what was said, by whom, on which day. */
export type Said = { quote: string; by?: string | null; on?: string | null };

/** A stay (visitors) or a time away, with explicit inclusive dates as the model resolved them; meals: [] for every meal. */
export type DatedPresence = { from: string; to: string; meals?: string[]; words?: string | null };

/** When a node is at the table: usually home or a visitor, plus stays and times away with dates. */
export type Presence = { usuallyHome: boolean; stays?: DatedPresence[]; away?: DatedPresence[] };

/** The household, a group in it (visiting "Parents", "the kids") or one person, only when someone needs something of their own.
 *  `about`: what the family said about their food, in their words (diet, health, likes, a fast, a box, portions). */
export type TreeNode = {
  id: string;
  kind: "household" | "group" | "person";
  name: string;
  parent?: string | null;
  about: string[];
  presence: Presence;
  said: Said[];
};

/** A meal of the day, with what the family generally eats there, in their words. */
export type RoutineMeal = { name: string; usual?: string | null };
/** Who eats a meal where, on which days, in light structure: where is "home", "packed" or "out". */
export type WhereRule = { who: string; meal: string; days: string; where: "home" | "packed" | "out" };
/** A cook's visit: who, which days, when, which meals, and how much time, in the family's words; `paid` for a paid cook (not
 *  someone of the family). */
export type CookVisit = { cook: string; days: string; at?: string | null; meals: string[]; time?: string | null; paid?: boolean };

/** The household's routine. `words`: anything else about how they eat (eating out, ordering in), in their words. */
export type Routine = { meals: RoutineMeal[]; where: WhereRule[]; cooks: CookVisit[]; words: string[] };

/** A rule or preference the family stated, in their words, with a light scope the model wrote: who (node ids, [] for everyone),
 *  meals ([] for all), days (free words: "weekdays", "Thursdays"; "" for every day), dates (inclusive) when it holds for a while. */
export type Requirement = {
  id: string;
  text: string;
  who: string[];
  meals: string[];
  days?: string | null;
  from?: string | null;
  to?: string | null;
  hard: boolean;
  said: Said;
};

/** How much each scoring criterion counts for this household, adjusted by the model from feedback. */
export type Weights = { plates: number; effort: number; variety: number; requirements: number };
export const DEFAULT_WEIGHTS: Weights = { plates: 0.35, effort: 0.2, variety: 0.15, requirements: 0.3 };

/** Everything the planner knows about a household. */
export type Household = { tree: TreeNode[]; routine: Routine; requirements: Requirement[]; weights: Weights };

/** One node's plate at a meal: which of the meal's dishes, whether it is packed, and a short kitchen note. */
export type Plate = { who: string; dishes: string[]; packed?: boolean; note?: string | null };
/** One meal on one date: cooked (with dishes and plates), or eaten out, ordered in or skipped. */
export type PlannedMeal = {
  date: string;
  meal: string;
  status: "cook" | "eat_out" | "order_in" | "skip";
  dishes: string[];
  plates: Plate[];
  cook?: string | null;
  note?: string | null;
};
/** A meal as a key: "2026-12-04 Lunch". */
export const mealKey = (m: Pick<PlannedMeal, "date" | "meal">): string => `${m.date} ${m.meal}`;
