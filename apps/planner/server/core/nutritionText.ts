// How a tracked person's numbers read, in one place for the chat message and the Week page. Pure: types only, no server imports.
import type { Nutrient, Numbers, NutritionTarget } from "./nutrition";

/** A target as shown beside its nutrient, never a verdict: " (aim ≥60 g protein)", " (aim ≤150 g carbs)", " (aim 1800–2000 kcal)".
 *  Every target is firm and reads the same. */
export const aimText = (t: Pick<NutritionTarget, "min" | "max"> | undefined, unit: string): string => {
  const min = t?.min ?? null, max = t?.max ?? null;
  if (min !== null && max !== null) return ` (aim ${min}–${max} ${unit})`;
  if (min !== null) return ` (aim ≥${min} ${unit})`;
  if (max !== null) return ` (aim ≤${max} ${unit})`;
  return "";
};

const PARTS: [Nutrient, string][] = [["kcal", "kcal"], ["protein_g", "g protein"], ["carbs_g", "g carbs"], ["fat_g", "g fat"], ["fibre_g", "g fibre"]];

/** Numbers in one run, rounded: "1850 kcal · 62 g protein (aim ≥60 g protein) · 240 g carbs · 31 g fibre". Fat only with `fat` (the page). */
export function numbersRun(n: Numbers, targets: readonly Pick<NutritionTarget, "nutrient" | "min" | "max">[] = [], fat = false): string {
  return PARTS.filter(([k]) => fat || k !== "fat_g")
    .map(([k, unit]) => `${Math.round(n[k])} ${unit}${aimText(targets.find((t) => t.nutrient === k), unit)}`).join(" · ");
}
