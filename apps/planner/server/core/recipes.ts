// Grams per household measure from real recipes (owner, 16 Dec): the median across a dish's recipes of each main ingredient's raw
// grams per measure, shared by the dish-numbers eval's answer key (evals/nutrition/recipes.ts), the catalog build
// (scripts/build-catalog-numbers.ts, from catalog-recipes.json) and, later, a live recipe search at plan time. Each recipe gives
// raw grams of the main nutrition-bearing ingredients per one measure, named as recipe-foods.ts names them; how a recipe card
// becomes grams per measure is written in evals/nutrition/recipes.ts's header.
//
// The median is per ingredient across the recipes (a recipe without it counts 0), stand-ins summed first (any cooking fat; rice
// and parboiled rice; tomato, canned or puree; onion and shallots; yogurt and Greek; sugar, jaggery, honey; any fish; and one food
// under two names: ragi and ragi flour, oats and rolled oats ...) and named by the most used one. Code only, no model.
import { dishPer, type IngredientValue } from "./ingredients";
import type { Numbers } from "./nutrition";

/** One recipe: where it is from, how its own yield became one measure, and its raw grams per measure by recipe-food name. */
export type Recipe = { site: string; url: string; yield: string; grams: Record<string, number> };

/** The names that stand in for each other in a recipe: summed before the median, so a dish made with ghee in one recipe and oil
 *  in another still carries its fat. The eval key's roles first (its names only, so its medians are as they were); the catalog's
 *  recipe names after (olive oil a fat, and one food under two names). */
export const ROLES: Record<string, string[]> = { fat: ["vegetable oil", "ghee", "butter", "mustard oil", "coconut oil", "sesame oil", "olive oil"], rice: ["rice", "parboiled rice"],
  chicken: ["chicken", "chicken thigh"], tomato: ["tomato", "canned tomatoes", "tomato puree"], onion: ["onion", "shallots"], yogurt: ["yogurt", "greek yogurt"],
  sugar: ["sugar", "jaggery", "honey"], fish: ["carp", "fish steak", "sardine", "mullet"],
  ragi: ["ragi", "ragi flour"], bajra: ["bajra", "bajra flour"], maize: ["maize", "maize flour", "cornmeal"], oats: ["oats", "rolled oats"],
  "kala chana": ["kala chana", "black chickpeas"], "elephant yam": ["elephant yam", "elephant foot yam"], bread: ["bread", "brown bread"] };
const ROLE_OF = new Map(Object.entries(ROLES).flatMap(([role, names]) => names.map((n) => [n, role] as const)));
const r1 = (x: number) => Math.round(x * 10) / 10;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The median grams of one measure across the recipes (see the header), rounded to 0.1 g, by name. */
export function medianGrams(recipes: readonly Recipe[]): Record<string, number> {
  const roles = new Map<string, Set<string>>();
  for (const x of recipes) for (const k of Object.keys(x.grams)) { const r = ROLE_OF.get(k) ?? k; roles.set(r, (roles.get(r) ?? new Set()).add(k)); }
  const out: Record<string, number> = {};
  for (const [role, members] of roles) {
    const m = r1(median(recipes.map((x) => Object.entries(x.grams).reduce((a, [k, v]) => a + ((ROLE_OF.get(k) ?? k) === role ? v : 0), 0))));
    if (m <= 0) continue;
    const use = [...members].map((k) => ({ k, g: recipes.reduce((a, x) => a + (x.grams[k] ?? 0), 0) }));
    use.sort((a, b) => Math.round(b.g * 1e6) - Math.round(a.g * 1e6) || (a.k < b.k ? -1 : 1));
    out[use[0].k] = m;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Grams by name as the ingredient list the app sums. */
export const gramsList = (g: Record<string, number>): { name: string; grams: number }[] => Object.entries(g).map(([name, grams]) => ({ name, grams }));
/** One measure's numbers from grams by name, valued with these foods' values (recipe-foods.ts recipeFoodValues) through the app's
 *  own sum (ingredients.ts dishPer); null when a name has no value. */
export const recipeNumbers = (g: Record<string, number>, values: ReadonlyMap<string, IngredientValue>): Numbers | null => dishPer(gramsList(g), values);
