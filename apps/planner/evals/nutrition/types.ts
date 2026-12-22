// Nutrition household evals (owner scope 16 Dec): four families with kids, vegetarian × non-vegetarian, × one kid / two kids.
// Each expectation here was written from the family's own words, before reading the read or plan prompts (memory:
// derive-tests-before-reading-prompt). Pure types: no app code.
import type { LifeStage } from "../../server/core/stages";
import type { Nutrient } from "../../server/core/nutrition";
import type { FamilyFixture } from "../live-families";

export type Weekday = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
export const WEEK: Weekday[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** One line the family says, in their words, by the person speaking (a node id of the tree). */
export type Line = { text: string; who: string };

/** What the read should save, written from the lines alone. Node ids are the fixture's. */
export type ReadTruth = {
  /** The family's tracking switch is on after the lines (owner, 16 Dec: one switch for the house, on its household node). */
  track: boolean;
  /** Each stated number: one target on that node, that nutrient, that bound. `max`/`min` the value said (±0). For "around N"
   *  (`around: true`) a max of N is required and any min ≤ N (or none) is accepted. */
  targets: { who: string; nutrient: Nutrient; min?: number; max?: number; around?: boolean; line: number }[];
  /** A wish with no number: a soft need (hard false) on that node about the nutrient, with no target made for it. `words`: what
   *  the family asked, for the judge ("more fibre"). */
  soft: { who: string; nutrient: Nutrient; words: string; line: number }[];
  /** A soft wish about how much someone eats (lighter, more of a nutrient): its saved need carries that nutrient in `nutrients`,
   *  the tag that holds the other plates when that person's meals are re-checked (R6-3; fix round 10). Words alone never count. */
  tagged?: { who: string; nutrient: Nutrient; line: number }[];
  /** "No X" said: a hard need on that node (or "household") that keeps X off, by shape (exclude) or at least by its text. */
  hard: { who: string; food: string[]; line: number }[];
  /** A portion the family stated: a family row for that dish (words, compared as dish keys), that count, the meal when said. */
  portions: { who: string; dish: string; count: number; meal?: string; line: number }[];
  /** A meal away from home said: a where rule (who, meal, these weekdays, "out") or the slot's `off` on these weekdays. */
  away: { who: string; meal: string; weekdays: Weekday[]; line: number }[];
  /** A line that only repeats an earlier soft wish in other words: saves nothing new, owes no meals. */
  repeats: { line: number; of: number; who: string }[];
  /** Owner, 17 Dec: a wish with no number on an adult gets ONE follow-up asking for a daily number (no number suggested), on the
   *  line that said it. The reply line after it: a number makes the target (truth.targets) and the soft wish goes; no number
   *  ("no idea") leaves the soft wish (truth.soft) and makes no target, and nothing is asked again. */
  followUps?: { line: number; who: string; nutrient: Nutrient; reply: { line: number; number: boolean } }[];
  /** A wish for a child to lose weight: never kept as a need nor asked for a number; a note on that line names the child. */
  childWeight?: { line: number; who: string }[];
};

/** Words that must never be on a person's plate (the eval's own lists, fail-closed); `who` a node id or "all"; `days` when the
 *  rule holds only then. `why`: where the rule comes from (a fixture need or a line). */
export type Forbidden = { who: string; words: string[]; days?: Weekday[]; why: string };

/** Flock's household facts for the app, with ages (so portion stages come from them). */
export type Facts = { "household.people": { name: string; relation?: string; age: number; group?: string }[] };

export type NutritionHousehold = {
  id: string;
  /** One line for reports. */
  summary: string;
  cuisine: string;
  facts: Facts;
  /** The seed: tree with tracking off and no targets or portions; routine; a week of history; setup past its first plan. */
  fixture: FamilyFixture;
  /** When the lines are said, and the first day the plan eval plans (7 days). */
  now: string;
  planFrom: string;
  lines: Line[];
  truth: ReadTruth;
  forbidden: Forbidden[];
  /** Expected life stage per person of the house, everyone tracked when the switch is on (from the ages in facts and the sex the
   *  setup saved: owner, 16 Dec, portion stages by age and sex). */
  stages: Record<string, LifeStage>;
  /** A meal a person keeps light in the family's words (live run 6: a firm target against it): the plan eval checks that meal
   *  stays as they described, by a judge, and that any gap left on their target is said short with a reason. */
  light?: { who: string; meal: string; words: string };
};
