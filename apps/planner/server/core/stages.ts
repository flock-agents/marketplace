// Portion stages by age and sex (owner, 16 Dec): each catalog dish holds one portion, the man's, in its unit; everyone else's is
// a share of it by their life stage, computed here with no model call. Code only computes: who is a man, a woman or a child is
// the family's words, written by the model as age and sex on the person (read.ts, upgrade 5.7.5).
import { convert, type Measure, type Portion } from "./nutrition";
import { catalogNumbers } from "./catalog";
import type { TreeNode } from "./types";

/** Man or woman, as the model read it from the family's words (a boy or a girl too). */
export type Sex = "man" | "woman";
/** A person's life stage for portions. `teen` and `adult`: a teen or an adult whose sex is not known. An infant is not planned. */
export type LifeStage = "infant" | "toddler" | "child" | "teen girl" | "teen boy" | "teen" | "woman" | "man" | "adult" | "elder";
/** Every stage with a portion: an infant has none. */
export type PortionStage = Exclude<LifeStage, "infant">;

/** The share of the dish's man portion each stage has (the owner's table, 16 Dec). A teen or an adult of unknown sex: the
 *  girl/boy midpoint, ⅞. */
export const STAGE_SHARE: Readonly<Record<PortionStage, number>> = { man: 1, woman: 0.75, "teen girl": 0.75, "teen boy": 1, teen: 0.875, adult: 0.875, elder: 2 / 3, child: 0.5, toddler: 1 / 3 };

/** The step a portion is rounded to: ½ a piece, ¼ of a volume measure. */
const stepOf = (unit: Measure): number => (unit === "piece" ? 0.5 : 0.25);
/** A portion rounded to its unit's step, a tie down (the low end of a range), never under one step: someone who eats the dish
 *  has some of it. */
export function roundPortion(count: number, unit: Measure): number {
  const step = stepOf(unit);
  return Math.max(step, Math.ceil(count / step - 0.5 - 1e-9) * step);
}

/** A stage's portion of a dish whose man portion is `man` of `manUnit`, in `unit` (the person's, else the dish's own), rounded in
 *  that unit. null: an infant (not planned), or a piece and a volume that do not convert. */
export function stagePortion(man: number, manUnit: Measure, stage: LifeStage, unit: Measure = manUnit): number | null {
  if (stage === "infant") return null;
  const n = convert(man * STAGE_SHARE[stage], manUnit, unit);
  return n === null ? null : roundPortion(n, unit);
}

/** A person's stage from what is known of them: their age (years) and sex; with no age, `elder` (the model read them as of the
 *  grandparents' generation) is an elder, `adult` (clearly grown up) goes by sex alone, `child` (Flock's child group) is a child;
 *  else null: unknown, the model judges their portions. */
export function lifeStage(p: { age?: number | null; sex?: Sex | null; adult?: boolean | null; elder?: boolean | null; child?: boolean | null }): LifeStage | null {
  const sex = p.sex ?? null;
  if (typeof p.age === "number" && Number.isFinite(p.age) && p.age >= 0) {
    const a = p.age;
    if (a < 1) return "infant";
    if (a < 4) return "toddler";
    if (a < 13) return "child";
    if (a < 18) return sex === "woman" ? "teen girl" : sex === "man" ? "teen boy" : "teen";
    if (a <= 60) return sex ?? "adult";
    return "elder";
  }
  if (p.elder) return "elder";
  if (p.adult) return sex ?? "adult";
  if (p.child) return "child";
  return null;
}

/** A person's stage from what their own node holds (age, sex, adult, elder): what a change of it is judged on. */
export const nodeStage = (n: Pick<TreeNode, "age" | "sex" | "adult" | "elder">): LifeStage | null =>
  lifeStage({ age: n.age ?? null, sex: n.sex ?? null, adult: n.adult ?? null, elder: n.elder ?? null });

/** The tree `after` with each person whose stage changed from `before` (to a known one) sized again (portions leftover B, owner
 *  17 Dec; live run 7: Viru adult → man kept an adult's ⅞): each model row sized for another stage is, for a catalog dish with no
 *  date, the catalog's portion at the new stage (no call); any other (a dish the catalog does not know, a revise's one-meal row, or
 *  a person whose appetite the family described, for the numbers read to judge) is cleared, sized again by the next numbers read.
 *  Family rows are never touched. Nothing changed: `after` itself. */
export function restaged(before: readonly TreeNode[], after: readonly TreeNode[]): readonly TreeNode[] {
  let changed = false;
  const out = after.map((n) => {
    if (n.kind !== "person" || !n.portions?.length) return n;
    const was = before.find((x) => x.id === n.id);
    const stage = nodeStage(n);
    if (!was || !stage || stage === "infant" || nodeStage(was) === stage) return n;
    const portions = n.portions.flatMap((r): Portion[] => {
      if (r.by !== "model" || !r.stage || r.stage === stage) return [r];
      const c = !r.date && !r.extra && !n.appetite && r.dish ? catalogNumbers(r.dish) : null;
      const count = c && c.man > 0 ? stagePortion(c.man, c.unit, stage, r.unit ?? c.unit) : null;
      return count ? [{ ...r, count, stage }] : [];
    });
    if (JSON.stringify(portions) === JSON.stringify(n.portions)) return n;
    changed = true;
    return { ...n, portions };
  });
  return changed ? out : after;
}
