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

/** How a recipe card becomes raw grams per household measure, short, for a prompt that reads recipes (a later live recipe search)
 *  to reuse: the method in evals/nutrition/recipes.ts's header, with the audit's seven rules (16 Dec). */
export const RECIPE_METHOD = [
  "Raw grams of the main nutrition-bearing ingredients per one measure; spices, salt, water and herbs left out. Quantities as the card gives them: grams when given, else cups (240-250 ml) and spoons by common weights (1 tbsp oil ~14 g, ghee ~13 g; a medium onion ~110 g, tomato ~100 g, potato ~150 g).",
  "Meat and fish as edible raw weight: bone-in chicken 75%, bone-in mutton 80%, fish steaks 90%, whole cleaned small fish 65%.",
  "Pieces: the card's count. A volume measure (katori 150 ml, big bowl 300 ml, glass 250 ml, cup 200 ml, tbsp 15 ml): the finished dish's weight read as millilitres, from the card's total, else the raw ingredients summed, the water kept, less what simmering or frying takes off.",
  "1. Greens keep their weight: boiled or braised leafy greens keep ~90% of their raw weight, and water on the card or in the method stays unless the card drains it or cooks it dry.",
  "2. Cooked to dry: idiyappam or fresh sevai is ~35% rice flour, cooked rice ~1/3 raw rice, cooked dal ~1/4 to 1/3 dry dal.",
  "3. Read the method for water: \"no water\" only after the method is read. Water to grind or \"as needed\" with no amount counts as 1/4 cup (60 ml); a sprinkle in a dry dish cooks off and counts 0.",
  "4. Frying oil: a pool of oil for frying is never eaten whole. Deep-fried battered or dough items take up 20% of their flour or batter weight; unbattered koftas, vegetable pieces and fish ~10% of their own weight (brinjal slices ~20%), and so does a drained shallow fry. An undrained tadka or stir-fry counts in full. Frying with no oil amount is counted at these rates, not left out.",
  "5. Bones: a bone-in dish's finished weight includes its bones, as served; the meat is taken at its edible share.",
  "6. Reduced milk dishes (phirni, kheer, basundi) cut the milk by ~30% to reach \"thick but pourable\".",
  "7. The card's serving weight wins over a weight summed from the ingredients when the card states one, unless the card's own ingredients cannot fill it; then the sum is kept and noted.",
].join("\n");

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
