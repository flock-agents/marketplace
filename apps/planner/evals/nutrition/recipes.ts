// The dish-numbers eval's answer key (owner, 16 Dec): what one household measure of each of the 45 range dishes is made of, in raw
// grams of its main nutrition-bearing ingredients (grains and flours, dals, dairy, oil and ghee, sugar, nuts, vegetables and fruit,
// meat, fish and egg; spices, salt, water and herbs left out), read ONCE from 2-3 recipes per dish on popular Indian home-cooking
// sites (gathered 16 Dec 2026; the app itself makes no web search). Only grams and links are kept, never recipe text.
//
// How a recipe became grams per measure (each recipe's `yield` says how its own yield was worked out):
// - Quantities as the card gives them: grams when given; else cups (the site's 240 or 250 ml) and spoons by common weights (a cup
//   of raw rice or dal ~200 g, atta ~125 g, besan ~92 g, semolina ~170 g; 1 tbsp oil ~14 g, ghee ~13 g; a medium onion ~110 g,
//   tomato ~100 g, potato ~150 g). An item marked optional but given an amount is kept; "X or Y" takes X.
// - Meat and fish as edible raw weight: bone-in curry cut chicken 75%, bone-in mutton 80%, fish steaks 90%, whole cleaned small
//   fish 65%. Deep-fried items (luchi, pakoras) take up ~20% of their flour or batter weight in oil.
// - Pieces: the card's count (else as noted). A volume measure (bowl 150 ml, tbsp 15 ml, as core/nutrition.ts ML): the finished
//   dish's weight, read as millilitres as the app does (core/numbers.ts: a bowl weighs about as many grams as it holds), from the
//   card's total when given, else summed from the raw ingredients, the water kept, and what simmering or frying takes off.
// - `median`: per ingredient across the dish's recipes (a recipe without it counts 0), substitutes summed first (any cooking fat;
//   rice and parboiled rice; tomato, canned or puree; onion and shallots; yogurt and Greek; sugar, jaggery, honey; any fish) and
//   named by the most used one. medianGrams below reproduces it.
// - FOODS: the food each key name is valued with, a USDA FoodData Central one (bundled core/usda-foods.tsv) or, for the Indian
//   ingredients IFCT 2017 has (owner, 16 Dec: paneer, poha, jaggery, the dals, atta, millets, Indian vegetables, goat), the INDB
//   one (core/indb-foods.tsv), and its kind for the per-kind gram comparison; a note says where the closest food stands in.
import type { Measure } from "../../server/core/nutrition";

export type Kind = "fat" | "grain" | "pulse" | "dairy" | "meat" | "veg" | "other";
/** A key name's food: a USDA one (`fdc`) or an INDB one (`indb`, its food code in core/indb-foods.tsv). */
export type KeyFood = ({ fdc: number; indb?: never } | { indb: string; fdc?: never }) & { kind: Kind; note?: string };
export type KeyRecipe = { site: string; url: string; yield: string; grams: Record<string, number> };
export type DishKey = { dish: string; measure: Measure; median: Record<string, number>; recipes: KeyRecipe[] };

/** The key names that stand in for each other in a recipe: summed before the median, so a dish made with ghee in one recipe and
 *  oil in another still carries its fat. */
export const ROLES: Record<string, string[]> = { fat: ["vegetable oil", "ghee", "butter", "mustard oil", "coconut oil", "sesame oil"], rice: ["rice", "parboiled rice"],
  chicken: ["chicken", "chicken thigh"], tomato: ["tomato", "canned tomatoes", "tomato puree"], onion: ["onion", "shallots"], yogurt: ["yogurt", "greek yogurt"],
  sugar: ["sugar", "jaggery", "honey"], fish: ["carp", "fish steak", "sardine"] };
const ROLE_OF = new Map(Object.entries(ROLES).flatMap(([role, names]) => names.map((n) => [n, role] as const)));
const r1 = (x: number) => Math.round(x * 10) / 10;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The median grams of one measure across the recipes (see the header), rounded to 0.1 g. */
export function medianGrams(recipes: readonly KeyRecipe[]): Record<string, number> {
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

export const FOODS: Record<string, KeyFood> = {
  "all-purpose flour": { fdc: 168894, kind: "grain" },
  "bell pepper": { fdc: 170427, kind: "veg" },
  "butter": { fdc: 173430, kind: "fat" },
  "canned tomatoes": { fdc: 170051, kind: "veg" },
  "carp": { fdc: 171952, kind: "meat" },
  "carrot": { fdc: 170393, kind: "veg" },
  "cashews": { fdc: 170162, kind: "other" },
  "cauliflower": { fdc: 169986, kind: "veg" },
  "chana dal": { indb: "B001", kind: "pulse", note: "Bengal gram dal (IFCT 2017)" },
  "chicken": { fdc: 171052, kind: "meat", note: "skinless meat, as Indian curry cut is; bone left out of the grams" },
  "chicken thigh": { fdc: 173627, kind: "meat" },
  "chickpea flour": { fdc: 174288, kind: "pulse" },
  "chickpeas": { fdc: 173756, kind: "pulse" },
  "coconut": { indb: "H007", kind: "other", note: "fresh kernel (IFCT 2017)" },
  "coconut milk": { fdc: 170172, kind: "other" },
  "coconut oil": { fdc: 171412, kind: "fat" },
  "corn": { fdc: 169998, kind: "veg" },
  "cornstarch": { fdc: 169698, kind: "grain" },
  "cucumber": { fdc: 168409, kind: "veg" },
  "dried coconut": { indb: "H006", kind: "other", note: "dry kernel (IFCT 2017)" },
  "dried yellow peas": { indb: "B017", kind: "pulse", note: "dry peas (IFCT 2017)" },
  "drumstick": { indb: "D046", kind: "veg" },
  "dry milk": { fdc: 173454, kind: "dairy" },
  "egg": { fdc: 171287, kind: "meat" },
  "eggplant": { indb: "D031", kind: "veg", note: "brinjal, all varieties (IFCT 2017)" },
  "fenugreek leaves": { indb: "C020", kind: "veg", note: "IFCT 2017 (was USDA spinach)" },
  "fish steak": { fdc: 175122, kind: "meat", note: "seer or Indian salmon steaks: king mackerel" },
  "garlic": { fdc: 169230, kind: "veg" },
  "ghee": { fdc: 173412, kind: "fat" },
  "goat": { indb: "O001", kind: "meat", note: "goat shoulder meat (IFCT 2017), as Indian curry-cut mutton is; was USDA game goat (2% fat)" },
  "greek yogurt": { fdc: 171304, kind: "dairy" },
  "green beans": { fdc: 169961, kind: "veg" },
  "green peas": { indb: "D061", kind: "veg", note: "fresh peas (IFCT 2017)" },
  "heavy cream": { fdc: 170859, kind: "dairy" },
  "honey": { fdc: 169640, kind: "other" },
  "jaggery": { indb: "I001", kind: "other", note: "cane jaggery (IFCT 2017; was USDA brown sugar)" },
  "ketchup": { fdc: 168556, kind: "other" },
  "kidney beans": { indb: "B020", kind: "pulse", note: "red rajmah (IFCT 2017)" },
  "lamb": { fdc: 172500, kind: "meat", note: "lamb shoulder, lean and fat" },
  "mango": { fdc: 169910, kind: "veg" },
  "milk": { fdc: 746782, kind: "dairy" },
  "mixed vegetables": { fdc: 170065, kind: "veg", note: "Kerala and Bengali vegetable mixes: canned mixed vegetables, drained" },
  "moong dal": { indb: "B010", kind: "pulse", note: "green gram dal (IFCT 2017)" },
  "moth beans": { indb: "B016", kind: "pulse" },
  "mustard oil": { fdc: 172337, kind: "fat" },
  "okra": { indb: "D056", kind: "veg", note: "ladies finger (IFCT 2017)" },
  "onion": { fdc: 170000, kind: "veg" },
  "paneer": { indb: "L003", kind: "dairy", note: "paneer (IFCT 2017; was USDA queso fresco)" },
  "parboiled rice": { indb: "A014", kind: "grain" },
  "peanuts": { indb: "H012", kind: "other", note: "groundnut (IFCT 2017)" },
  "poha": { indb: "A011", kind: "grain", note: "rice flakes (IFCT 2017; was USDA raw white rice)" },
  "pointed gourd": { indb: "D060", kind: "veg", note: "parwar (IFCT 2017; was USDA towel gourd)" },
  "pomegranate": { fdc: 169134, kind: "veg" },
  "poppy seeds": { fdc: 171330, kind: "other" },
  "potato": { fdc: 170026, kind: "veg" },
  "raisins": { fdc: 168165, kind: "other" },
  "rice": { indb: "A015", kind: "grain", note: "raw milled rice (IFCT 2017)" },
  "rice flour": { fdc: 169714, kind: "grain" },
  "ridge gourd": { indb: "D068", kind: "veg" },
  "roasted chana": { indb: "B001", kind: "pulse", note: "roasted gram: Bengal gram dal (IFCT 2017)" },
  "sardine": { indb: "P071", kind: "meat", note: "IFCT 2017 (was USDA Spanish mackerel)" },
  "semolina": { indb: "A022", kind: "grain", note: "IFCT 2017 semolina (sooji)" },
  "sesame oil": { fdc: 171016, kind: "fat" },
  "sesame seeds": { fdc: 170150, kind: "other" },
  "shallots": { fdc: 170499, kind: "veg" },
  "sorghum flour": { indb: "A005", kind: "grain", note: "jowar (IFCT 2017)" },
  "spinach": { fdc: 168462, kind: "veg" },
  "sugar": { fdc: 169655, kind: "other" },
  "tamarind": { fdc: 167763, kind: "other" },
  "tapioca pearls": { fdc: 169717, kind: "grain" },
  "tomato": { fdc: 170457, kind: "veg" },
  "tomato puree": { fdc: 170460, kind: "veg" },
  "toor dal": { indb: "B021", kind: "pulse", note: "red gram dal (IFCT 2017)" },
  "urad dal": { indb: "B003", kind: "pulse", note: "black gram dal, split and husked (IFCT 2017)" },
  "vegetable oil": { fdc: 171025, kind: "fat" },
  "whole urad": { indb: "B004", kind: "pulse", note: "whole black gram (IFCT 2017)" },
  "whole wheat flour": { indb: "A019", kind: "grain", note: "atta (IFCT 2017)" },
  "yogurt": { fdc: 2259793, kind: "dairy" },
};

export const RECIPE_KEY: DishKey[] = [
  { dish: "Idli", measure: "piece", median: {"parboiled rice": 16.3, "poha": 0.8, "urad dal": 5.7}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/soft-idli-recipe-using-idli-rava/", yield: "card: 16 idlis (recipe 1)", grams: {"parboiled rice": 12.5, "urad dal": 6.3, "poha": 0.9} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/idli-recipe/", yield: "card: 40 idlis; grams on card", grams: {"parboiled rice": 20.0, "urad dal": 5.0, "poha": 0.6} },
  ] },
  { dish: "Plain dosa", measure: "piece", median: {"parboiled rice": 26.3, "poha": 1.3, "urad dal": 8.3, "vegetable oil": 3.0}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/dosa-recipe-dosa-batter/", yield: "card: 12 dosas, grams on card; post: 1 tsp oil a dosa", grams: {"rice": 26.3, "urad dal": 8.3, "chana dal": 2.1, "poha": 1.3, "vegetable oil": 4.5} },
    { site: "Kannamma Cooks", url: "https://www.kannammacooks.com/murugal-dosai-dosa-batter-recipe/", yield: "card: 30 dosas, 1/3 cup batter each, 1/4 tsp oil a dosa; 250 ml cup", grams: {"parboiled rice": 6.7, "rice": 6.7, "urad dal": 3.3, "toor dal": 0.8, "poha": 0.8, "vegetable oil": 1.1} },
    { site: "My Food Story", url: "https://myfoodstory.com/dosa-recipe/", yield: "card: 1 cup batter makes 3 dosas with 2 tsp oil; the batch (405 g solids soaked + 360 ml water) is about 3.4 cups batter, so about 10 dosas", grams: {"parboiled rice": 29.8, "urad dal": 9.5, "poha": 2.5, "vegetable oil": 3.0} },
  ] },
  { dish: "Sambar", measure: "bowl", median: {"carrot": 7.7, "drumstick": 6.9, "jaggery": 0.8, "onion": 10.3, "tamarind": 1.1, "tomato": 10.7, "toor dal": 16.1, "urad dal": 0.2, "vegetable oil": 1.7}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/andhra-sambar-recipe-how-to-make-south-indian-sambar/", yield: "serves 4, no volume: dal 150 g + 500 ml dal water + 460 g vegetables + about 375 ml water for the vegetables, less ~10% simmered off = ~1400 ml", grams: {"toor dal": 16.1, "onion": 16.1, "tomato": 10.7, "carrot": 6.4, "drumstick": 10.7, "okra": 5.4, "ghee": 1.4, "jaggery": 1.3, "chana dal": 1.3, "urad dal": 0.4, "tamarind": 1.1} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/sambar/", yield: "serves 8, no volume: dal 200 g + 6 cups water + 1/3 cup tamarind water + 355 g vegetables, less ~10% = ~1900 ml", grams: {"toor dal": 15.8, "eggplant": 3.2, "carrot": 9.5, "drumstick": 5.9, "tomato": 9.5, "vegetable oil": 0.7, "ghee": 1.0, "jaggery": 0.8, "tamarind": 0.8} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/sambar-recipe/", yield: "serves 3, no volume: dal 200 g + 3.5 cups dal water + 1.5 cups vegetable water + 3/4 cup tamarind water + 440 g vegetables, less ~15% = ~1750 ml", grams: {"toor dal": 17.1, "onion": 10.3, "tomato": 12.9, "carrot": 7.7, "drumstick": 6.9, "vegetable oil": 2.5, "urad dal": 0.2, "tamarind": 1.3} },
  ] },
  { dish: "Rasam", measure: "bowl", median: {"garlic": 1.6, "jaggery": 0.7, "tamarind": 2.0, "tomato": 32.6, "vegetable oil": 2.3}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/tomato-rasam-recipe/", yield: "serves 3-4, no volume: 250 g tomato + 2.75 cups water + fat and jaggery, less ~10% = ~900 ml", grams: {"tomato": 41.7, "tamarind": 0.8, "jaggery": 3.0, "vegetable oil": 3.3} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/rasam-recipe-easy-rasam-recipe/", yield: "no servings: 200 g tomato + about 4 cups water (method), less ~10% = ~1100 ml", grams: {"tomato": 27.3, "garlic": 1.6, "tamarind": 2.0, "jaggery": 0.5, "vegetable oil": 1.9} },
    { site: "Yummy Tummy Aarthi", url: "https://www.yummytummyaarthi.com/tomato-rasam-recipe-thakkali-rasam/", yield: "serves 6, no volume: 200 g tomato + 3 cups water + 3 tbsp tamarind pulp, less ~10% = ~920 ml", grams: {"tomato": 32.6, "garlic": 5.9, "tamarind": 3.3, "sugar": 0.7, "vegetable oil": 2.3} },
  ] },
  { dish: "Coconut chutney", measure: "tbsp", median: {"coconut": 5.8, "urad dal": 0.3, "vegetable oil": 0.5}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/coconut-chutney-recipe-idli-dosa-chutney/", yield: "serves 4, no volume: 100 g coconut + 24 g dal + 14 g oil + ~1/2 cup water = ~260 ml", grams: {"coconut": 5.8, "chana dal": 1.0, "urad dal": 0.3, "garlic": 0.5, "vegetable oil": 0.8} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/coconut-chutney/", yield: "serves 10, no volume: 190 g coconut (card) + ~7/8 cup water + 14 g oil = ~400 ml", grams: {"coconut": 7.1, "vegetable oil": 0.5, "urad dal": 0.1} },
    { site: "Raks Kitchen", url: "https://rakskitchen.net/south-indian-coconut-chutney-recipe/", yield: "serves 3, no volume: 50 g coconut + 18 g fried gram + water as needed (~1/3 cup) = ~150 ml", grams: {"coconut": 5.0, "roasted chana": 1.8, "urad dal": 0.4, "vegetable oil": 0.5} },
  ] },
  { dish: "Ven pongal", measure: "bowl", median: {"cashews": 2.3, "ghee": 5.9, "moong dal": 15.0, "rice": 15.0}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/pongal-recipe-venn-pongal/", yield: "serves 3, no volume: 200 g rice+dal + 820 ml water (card) + fat and cashews, pressure cooked = ~1000 ml", grams: {"rice": 15.0, "moong dal": 15.0, "ghee": 5.9, "cashews": 2.3} },
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/ven-pongal-recipe-khara-pongal/", yield: "serves 3, no volume: 200 g rice+dal + 3.75 cups water + 1/2 cup ghee, pressure cooked = ~1150 ml", grams: {"rice": 13.0, "moong dal": 13.0, "ghee": 15.0, "cashews": 2.3} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/ven-pongal/", yield: "serves 3, no volume: 200 g rice+dal (card grams) + 2.25 cups water + 1 cup milk, pressure cooked = ~950 ml", grams: {"rice": 15.8, "moong dal": 15.8, "milk": 38.7, "ghee": 5.1, "cashews": 1.9} },
  ] },
  { dish: "Rava upma", measure: "bowl", median: {"cashews": 2.1, "chana dal": 0.8, "onion": 21.7, "semolina": 24.8, "urad dal": 0.6, "vegetable oil": 5.7}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/upma-recipe-how-to-make-upma/", yield: "serves 2-3, no volume: 175 g rava + 3 cups water + 140 g onion/veg/nuts + fat, less ~8% = ~1060 g", grams: {"semolina": 24.8, "vegetable oil": 4.4, "ghee": 1.3, "urad dal": 0.6, "chana dal": 0.8, "peanuts": 2.5, "cashews": 2.1, "onion": 5.7, "mixed vegetables": 9.2} },
    { site: "Raks Kitchen", url: "https://rakskitchen.net/rava-upma-recipe-how-to-make-rava-upma/", yield: "serves 2, no volume: 170 g rava + 2 cups water + 110 g onion + fat, less ~5% = ~760 g", grams: {"semolina": 33.6, "onion": 21.7, "vegetable oil": 5.9, "urad dal": 0.8, "chana dal": 1.6} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/rava-upma-recipe-south-indian-breakfast/", yield: "serves 2, no volume: 85 g rava + 1.25 cups water + 110 g onion + milk, nuts, fat = ~530 g", grams: {"semolina": 24.1, "onion": 31.1, "milk": 8.5, "cashews": 3.7, "vegetable oil": 2.5, "ghee": 1.3, "urad dal": 0.6, "chana dal": 0.6} },
  ] },
  { dish: "Curd rice", measure: "bowl", median: {"carrot": 1.5, "cashews": 1.7, "chana dal": 0.4, "cucumber": 2.6, "milk": 16.3, "rice": 19.4, "urad dal": 0.7, "vegetable oil": 2.4, "yogurt": 44.3}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/curd-rice-recipe/", yield: "serves 2, no volume: 100 g rice cooked soft in 1.5 cups water (~430 g) + 310 g curd + 60 ml milk + vegetables, nuts, oil = ~850 g", grams: {"rice": 17.6, "yogurt": 54.7, "milk": 10.6, "carrot": 2.6, "cucumber": 2.6, "vegetable oil": 0.8, "chana dal": 0.7, "urad dal": 0.7, "cashews": 1.8} },
    { site: "Raks Kitchen", url: "https://rakskitchen.net/curd-rice-recipe-how-to-make-thayir-sadam-recipe/", yield: "serves 2, no volume: 100 g rice in 1.75 cups water (~470 g cooked) + 120 ml milk + 120 g curd + vegetables, nuts, fat = ~775 g", grams: {"rice": 19.4, "milk": 23.2, "butter": 1.0, "yogurt": 23.2, "mango": 2.9, "cucumber": 2.9, "carrot": 1.5, "vegetable oil": 1.7, "urad dal": 0.8, "cashews": 1.7} },
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/curd-rice-recipe-mosaranna-thayir-sadam/", yield: "serves 4, no volume: 5 cups cooked rice (~850 g, ~280 g raw) + 2 cups curd + 3/4 cup milk + cream, nuts, fruit, oil = ~1660 g", grams: {"rice": 25.3, "yogurt": 44.3, "heavy cream": 2.7, "milk": 16.3, "vegetable oil": 2.4, "chana dal": 0.4, "urad dal": 0.4, "cashews": 1.6, "raisins": 1.6, "pomegranate": 3.6} },
  ] },
  { dish: "Lemon rice", measure: "bowl", median: {"chana dal": 0.9, "peanuts": 5.4, "rice": 43.5, "urad dal": 0.6, "vegetable oil": 4.1}, recipes: [
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/lemon-rice/", yield: "serves 3, no volume: 200 g rice (card) in 1.5 cups water (~540 g cooked) + oil, peanuts, dal, lemon juice = ~610 g", grams: {"rice": 49.2, "vegetable oil": 3.4, "peanuts": 4.4, "urad dal": 0.5, "chana dal": 0.5} },
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/lemon-rice-recipe/", yield: "serves 3-4, no volume: 290 g rice in 2.5 cups water (~850 g cooked) + oil, peanuts, dal, lemon, tempering water = ~1000 g", grams: {"rice": 43.5, "vegetable oil": 4.1, "peanuts": 5.4, "chana dal": 0.9, "urad dal": 0.6} },
    { site: "Raks Kitchen", url: "https://rakskitchen.net/lemon-rice-recipe-quick-lunch-ideas/", yield: "serves 3, no volume: 2.5 cups cooked rice (~400 g; ~133 g raw) + oil, peanuts, dal, lemon = ~515 g", grams: {"rice": 38.7, "vegetable oil": 9.3, "peanuts": 7.9, "chana dal": 3.5, "urad dal": 1.2} },
  ] },
  { dish: "Avial", measure: "bowl", median: {"coconut": 11.6, "coconut oil": 4.2, "mixed vegetables": 80.4, "potato": 20.1, "yogurt": 7.9}, recipes: [
    { site: "Raks Kitchen", url: "https://rakskitchen.net/avial-recipe-how-to-make-aviyal/", yield: "serves 3 (Kerala version), no volume: ~560 g vegetables + 100 g coconut + 45 g curd + 27 g oil + about half the 1 cup water kept = ~850 g", grams: {"mixed vegetables": 81.2, "potato": 17.6, "coconut": 17.6, "yogurt": 7.9, "coconut oil": 4.8} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/aviyal-recipe/", yield: "serves 2, no volume: 5 cups vegetables (~650 g) + 75 g coconut + 1/2 cup curd + 27 g oil + ~100 ml water kept = ~970 g", grams: {"mixed vegetables": 80.4, "potato": 20.1, "coconut": 11.6, "yogurt": 18.6, "coconut oil": 4.2} },
    { site: "Kannamma Cooks", url: "https://www.kannammacooks.com/avial-recipe-aviyal-tamil/", yield: "serves 4, no volume: 3 cups vegetables (~400 g) + 33 g coconut + ~200 ml of the cooking water = ~640 g", grams: {"mixed vegetables": 70.3, "potato": 23.4, "coconut": 7.7, "coconut oil": 1.1} },
  ] },
  { dish: "Meen kuzhambu", measure: "bowl", median: {"coconut": 3.9, "fish steak": 35.5, "onion": 20.9, "sesame oil": 3.4, "tamarind": 1.2, "tomato": 21.1}, recipes: [
    { site: "Kannamma Cooks", url: "https://www.kannammacooks.com/tamilnadu-fish-curry-recipe-meen-kuzhambu/", yield: "serves 4, no volume: 500 g fish steaks (450 g edible) + 720 g onion/shallot/tomato + 50 g coconut + 54 g oil + 3.5 cups (250 ml) water less ~30% simmered = ~1900 g", grams: {"fish steak": 35.5, "shallots": 11.8, "onion": 17.4, "tomato": 23.7, "coconut": 3.9, "sesame oil": 4.3, "tamarind": 1.2} },
    { site: "Yummy Tummy Aarthi", url: "https://www.yummytummyaarthi.com/hubbys-fish-curry-recipe-hubbys-chala/", yield: "serves 4, no volume: 20 cleaned sardines (~600 g, ~400 g edible) + 200 g coconut + 300 g vegetables + ~600 ml water kept = ~1720 g", grams: {"sardine": 34.9, "coconut": 17.4, "shallots": 2.8, "eggplant": 13.1, "drumstick": 1.7, "tomato": 8.7, "tamarind": 1.3} },
    { site: "Kannamma Cooks", url: "https://www.kannammacooks.com/thengai-paal-meen-kuzhambu/", yield: "serves 4, no volume: 500 g fish steaks (450 g edible) + 420 g onion/tomato/garlic + 1 cup water + 1 cup thin and 1/2 cup thick coconut milk, less ~10% = ~1420 g (thin milk counted as 1/3 thick)", grams: {"fish steak": 47.5, "coconut oil": 2.9, "ghee": 0.5, "onion": 15.8, "shallots": 5.1, "tomato": 21.1, "garlic": 1.9, "tamarind": 0.5, "coconut milk": 22.2} },
  ] },
  { dish: "Chicken chettinad", measure: "bowl", median: {"chicken": 59.2, "coconut": 5.4, "garlic": 3.2, "onion": 35.6, "tomato": 31.6, "vegetable oil": 4.8, "yogurt": 2.4}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/chicken-chettinad/", yield: "serves 3, no volume: 500 g bone-in chicken (375 g meat) + 350 g onion/tomato + coconut, cashews, 54 g fat + ~300 ml water, less cooking loss = ~950 g with bones", grams: {"chicken": 59.2, "coconut": 5.5, "cashews": 1.9, "vegetable oil": 6.5, "ghee": 2.1, "onion": 23.7, "tomato": 31.6, "yogurt": 2.4} },
    { site: "Kannamma Cooks", url: "https://www.kannammacooks.com/chettinad-chicken-recipe/", yield: "serves 3, no volume: 500 g bone-in chicken (375 g meat) + 250 g shallots (card) + 27 g oil + 1.5 cups water reduced to a thick gravy = ~850 g with bones", grams: {"chicken": 66.2, "shallots": 44.1, "sesame oil": 4.8, "garlic": 5.3} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/chettinad-chicken-gravy-chicken/", yield: "serves 2, no volume: 250 g chicken (taken as bone-in, 188 g meat) + 370 g onion/tomato + coconut, curd, oil + 1/2 cup water, less ~15% = ~700 g", grams: {"chicken": 40.3, "yogurt": 6.4, "coconut": 5.4, "roasted chana": 0.6, "onion": 35.6, "tomato": 42.9, "vegetable oil": 3.0, "garlic": 3.2} },
  ] },
  { dish: "Phulka", measure: "piece", median: {"vegetable oil": 0.6, "whole wheat flour": 23.3}, recipes: [
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/roti-recipe/", yield: "card: 12 rotis; 270 g atta on card + ~10 g of the dusting flour; ghee unquantified, left out", grams: {"whole wheat flour": 23.3, "vegetable oil": 0.6} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/roti-chapati-indian-flatbread/", yield: "card: 12 roti; 2 cups atta (~250 g) + ~10 g dusting; ghee optional, unquantified", grams: {"whole wheat flour": 21.7, "vegetable oil": 0.4} },
    { site: "My Food Story", url: "https://myfoodstory.com/soft-rotis-recipe/", yield: "card: 12 rotis; 2.25 cups atta in the dough (~280 g) + ~10 g dusting; 1-2 tsp ghee smeared", grams: {"whole wheat flour": 24.2, "ghee": 0.6} },
  ] },
  { dish: "Aloo paratha", measure: "piece", median: {"potato": 53.1, "vegetable oil": 7.9, "whole wheat flour": 32.5}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/aloo-paratha/", yield: "card: 8 parathas; grams on card (+10 g dusting); 4 tbsp ghee to pan fry", grams: {"whole wheat flour": 31.3, "vegetable oil": 1.8, "potato": 43.8, "ghee": 6.5} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/aloo-paratha/", yield: "card: 8 parathas; grams on card (+10 g dusting); 1.5 tsp oil a paratha (rolling + cooking)", grams: {"whole wheat flour": 33.8, "vegetable oil": 7.9, "potato": 53.1} },
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/aloo-paratha-recipe-aalu-ka-paratha-aloo/", yield: "card: 8 servings, taken as 8 parathas; 3 potatoes ~450 g; roasting fat unquantified, 1 tsp a paratha assumed", grams: {"whole wheat flour": 32.5, "vegetable oil": 7.9, "potato": 56.3} },
  ] },
  { dish: "Dal tadka", measure: "bowl", median: {"garlic": 1.9, "ghee": 4.4, "onion": 12.3, "tomato": 21.4, "toor dal": 22.4}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/dal-tadka/", yield: "serves 4, no volume: 200 g dal (card) + 3.75 cups water + 300 g onion/tomato/garlic + 50 g fat, less ~10% = ~1340 ml", grams: {"toor dal": 22.4, "vegetable oil": 2.7, "ghee": 2.9, "onion": 12.3, "tomato": 20.1, "garlic": 1.1} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/dal-tadka/", yield: "serves 4, no volume: 200 g dal (card) + 4 cups water + 368 g onion/tomato/garlic + 33 g ghee, less ~10% = ~1400 ml", grams: {"toor dal": 21.4, "ghee": 3.5, "onion": 16.1, "tomato": 21.4, "garlic": 1.9} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/dal-tadka/", yield: "serves 4, no volume: 1 cup dal (~200 g) + 3 cups water + 280 g onion/tomato/garlic + 33 g ghee, less ~8% = ~1130 ml", grams: {"toor dal": 26.5, "ghee": 4.4, "onion": 10.0, "tomato": 23.9, "garlic": 3.2} },
  ] },
  { dish: "Rajma", measure: "bowl", median: {"ghee": 3.7, "kidney beans": 25.5, "onion": 31.0, "tomato": 34.4}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/rajma-recipe-rajma-masala-recipe/", yield: "serves 4, no volume: 200 g dry beans (card; ~400 g soaked) + 2.25 cups water + 420 g onion/tomato + ghee, cream, less ~10% = ~1310 ml", grams: {"kidney beans": 22.9, "ghee": 3.7, "onion": 13.7, "tomato": 34.4, "heavy cream": 4.2} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/rajma-masala/", yield: "serves 5, author: about 1 to 1.5 cups a serving, so ~5 x 300 ml = 1500 ml; grams on card", grams: {"kidney beans": 30.0, "vegetable oil": 2.7, "ghee": 1.3, "onion": 32.0, "tomato": 56.0} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/rajma-masala-instant-pot/", yield: "serves 4, no volume: 1 cup dry beans (~185 g; ~370 g soaked) + 1.5 cups water + 405 g onion/tomato + ghee, less ~5% = ~1090 ml (brown rice side left out)", grams: {"kidney beans": 25.5, "ghee": 1.8, "onion": 31.0, "tomato": 24.8} },
  ] },
  { dish: "Chole", measure: "bowl", median: {"chickpeas": 22.1, "garlic": 1.2, "ghee": 3.1, "onion": 22.4, "tomato": 18.4}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/chole/", yield: "serves 4, no volume: 1 cup dry chickpeas (~200 g; ~400 g soaked) + 2 cups cooking water + ~0.9 cup gravy water + 470 g onion/tomato + 40 g fat, less ~10% = ~1470 ml", grams: {"chickpeas": 20.4, "vegetable oil": 2.8, "ghee": 1.3, "onion": 22.4, "tomato": 25.5, "jaggery": 0.4} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/punjabi-chole-instant-pot/", yield: "serves 4, no volume: 1 cup (250 ml) dry chickpeas (~200 g; ~400 g soaked) + 1.5 cups water + 375 g onion/tomato/garlic + ghee, less ~5% = ~1100 ml", grams: {"chickpeas": 27.3, "ghee": 1.8, "garlic": 2.0, "onion": 30.7, "tomato": 18.4} },
    { site: "Ministry of Curry", url: "https://ministryofcurry.com/chana-masala/", yield: "serves 4, no volume: 1 cup dry chickpeas (~190 g; ~380 g soaked) + ~3 cups of the water kept + 290 g onion/tomato + 27 g ghee, less ~10% = ~1290 ml", grams: {"chickpeas": 22.1, "ghee": 3.1, "onion": 17.4, "tomato": 16.3, "garlic": 1.2} },
  ] },
  { dish: "Palak paneer", measure: "bowl", median: {"cashews": 0.7, "garlic": 2.4, "heavy cream": 6.0, "onion": 21.7, "paneer": 36.7, "spinach": 31.6, "tomato": 16.3, "vegetable oil": 6.0}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/palak-paneer-recipe-easy-paneer-recipes-step-by-step-pics/", yield: "serves 2-3, no volume: grams on card + 1 cup water + cream, cashews, 2 tbsp fat, less ~10% = ~670 ml", grams: {"paneer": 33.6, "spinach": 24.6, "vegetable oil": 6.0, "onion": 20.1, "tomato": 15.7, "cashews": 2.9, "heavy cream": 10.1} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/palak-paneer/", yield: "serves 4, no volume: 350 g spinach + 225 g paneer (card) + 265 g onion/tomato/garlic + 1/2 cup water + cream, oil, less ~10% = ~920 ml", grams: {"spinach": 57.1, "tomato": 16.3, "garlic": 2.4, "cashews": 0.7, "vegetable oil": 3.3, "onion": 24.5, "heavy cream": 6.0, "paneer": 36.7} },
    { site: "My Food Story", url: "https://myfoodstory.com/easy-palak-paneer-recipe/", yield: "serves 4, no volume: 160 g greens + 200 g paneer (card) + 290 g onion/tomato/garlic + 1/2 cup water + cream, 3.5 tbsp ghee, less ~10% = ~760 ml", grams: {"ghee": 8.9, "garlic": 6.5, "onion": 21.7, "spinach": 31.6, "tomato": 29.6, "heavy cream": 5.9, "paneer": 39.5} },
  ] },
  { dish: "Paneer bhurji", measure: "bowl", median: {"onion": 39.3, "paneer": 72.1, "tomato": 50.0, "vegetable oil": 7.7}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/paneer-bhurji-recipe/", yield: "serves 4, no volume: 200 g paneer (card) + 245 g onion/tomato/capsicum + 20 g oil, the vegetables cooked down = ~400 g (bowl taken as 150 g)", grams: {"paneer": 75.0, "vegetable oil": 7.5, "onion": 41.3, "tomato": 37.5, "bell pepper": 13.1} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/paneer-bhurji/", yield: "serves 4, no volume: 250 g paneer (card) + 330 g onion/tomato/garlic + 27 g fat, cooked down = ~520 g", grams: {"paneer": 72.1, "garlic": 5.8, "vegetable oil": 4.0, "ghee": 3.7, "onion": 31.7, "tomato": 57.7} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/paneer-bhurji-recipe/", yield: "serves 3, no volume: 200 g paneer (card) + 250 g onion/tomato + 41 g oil, cooked down = ~420 g", grams: {"paneer": 71.4, "vegetable oil": 14.6, "onion": 39.3, "tomato": 50.0} },
  ] },
  { dish: "Dal makhani", measure: "bowl", median: {"butter": 4.8, "heavy cream": 5.3, "kidney beans": 4.3, "onion": 5.8, "tomato": 10.6, "whole urad": 15.4}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/dal-makhani-recipe/", yield: "serves 4-5, no volume: 255 g dry dal+rajma (card; ~510 g soaked) + 6 cups water + 300 g onion/tomato + butter, ghee, cream, long simmer less ~20% = ~1900 ml", grams: {"whole urad": 15.8, "kidney beans": 4.3, "ghee": 2.1, "butter": 3.3, "onion": 5.1, "tomato": 17.4, "heavy cream": 5.5} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/dal-makhani/", yield: "serves 5, no volume: 225 g dry dal+rajma (card; ~450 g soaked) + 5.5 cups water + onion, puree, butter, ghee, cream, less ~20% = ~1700 ml", grams: {"whole urad": 14.6, "kidney beans": 5.3, "ghee": 1.1, "butter": 3.7, "onion": 10.1, "tomato puree": 10.6, "sugar": 0.2, "heavy cream": 5.3} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/dal-makhani/", yield: "serves 5, no volume: 1 cup urad (~200 g) + 1/4 cup rajma (~45 g), ~490 g soaked + ~6.75 cups water + onion, puree, butter, ghee, cream, less ~20% = ~1950 ml", grams: {"whole urad": 15.4, "kidney beans": 3.5, "ghee": 1.0, "butter": 3.2, "onion": 5.8, "garlic": 1.4, "tomato": 9.2, "heavy cream": 4.6} },
  ] },
  { dish: "Kadhi", measure: "bowl", median: {"chickpea flour": 14.2, "onion": 15.5, "vegetable oil": 9.7, "yogurt": 33.6}, recipes: [
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/punjabi-kadhi-pakora/", yield: "serves 4 (kadhi pakora): kadhi 1937 g raw simmered ~30 min, less ~25% = ~1450 ml, + pakoras (~270 g fried) + tadka = ~1740 ml; pakoras taken to soak up ~20% of their batter weight in frying oil (66 g)", grams: {"chickpea flour": 14.2, "yogurt": 33.6, "vegetable oil": 8.0, "onion": 15.5, "garlic": 2.2, "ghee": 1.7} },
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/kadhi-pakora-recipe/", yield: "serves 3 (kadhi pakora): kadhi ~1100 g raw less ~20% = ~880 ml, + pakoras (~190 g) + tadka = ~1090 ml; frying oil taken as ~20% of batter weight (45 g)", grams: {"chickpea flour": 14.6, "cornstarch": 1.1, "yogurt": 33.7, "vegetable oil": 8.9, "onion": 15.1, "ghee": 2.8} },
    { site: "My Food Story", url: "https://myfoodstory.com/kadhi-pakoda-punjabi-kadhi-pakora/", yield: "serves 6 (kadhi pakora): kadhi ~1270 g raw less ~20% = ~1020 ml, + pakoras (~130 g) = ~1150 ml; frying oil taken as ~20% of batter weight (30 g)", grams: {"chickpea flour": 11.1, "yogurt": 32.0, "ghee": 5.1, "vegetable oil": 3.9, "onion": 17.0, "tomato": 5.9} },
  ] },
  { dish: "Aloo gobi", measure: "bowl", median: {"cauliflower": 56.0, "onion": 29.2, "potato": 48.0, "tomato": 35.1, "vegetable oil": 5.3}, recipes: [
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/aloo-gobi/", yield: "serves 2, no volume: 960 g vegetables (card grams) + 36 g oil, dry sabzi cooked down ~25% = ~750 g", grams: {"vegetable oil": 7.2, "potato": 48.0, "cauliflower": 56.0, "onion": 40.0, "tomato": 48.0} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/aloo-gobi/", yield: "serves 4, no volume: 670 g potato+cauliflower (card) + 330 g onion/tomato + 27 g oil, cooked down ~25% = ~770 g", grams: {"vegetable oil": 5.3, "onion": 29.2, "tomato": 35.1, "potato": 62.3, "cauliflower": 68.2} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/aloo-gobi-recipe/", yield: "serves 2 (gravy style), no volume: ~1150 g vegetables and puree + curd, besan, oil + 2 cups hot water mostly cooked off = ~1260 g", grams: {"potato": 35.7, "cauliflower": 53.6, "onion": 17.9, "tomato": 29.2, "chickpea flour": 1.0, "yogurt": 7.1, "vegetable oil": 3.2} },
  ] },
  { dish: "Vegetable khichdi", measure: "bowl", median: {"ghee": 1.7, "moong dal": 11.4, "rice": 16.2}, recipes: [
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/masala-khichdi-recipe-vegetable-khichdi/", yield: "serves 4, no volume: 400 g rice+dal + 400 g vegetables + 52 g ghee + 5 cups water, pressure cooked = ~1950 ml", grams: {"rice": 15.4, "toor dal": 7.7, "moong dal": 7.7, "ghee": 4.0, "onion": 8.5, "tomato": 7.7, "green peas": 2.3, "carrot": 4.6, "potato": 5.8, "green beans": 1.9} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/khichdi-instant-pot/", yield: "serves 4 (plain dal khichdi, no vegetables), no volume: 250 g rice+dal (card) + 4 cups water + ghee = ~1160 ml", grams: {"rice": 16.2, "moong dal": 16.2, "ghee": 1.7} },
    { site: "Ministry of Curry", url: "https://ministryofcurry.com/khichdi/", yield: "serves 4 (plain khichdi), no volume: 300 g rice+dal + 4.5 cups water = ~1320 ml; ghee to serve unquantified, 1 tbsp assumed", grams: {"rice": 22.7, "moong dal": 11.4, "ghee": 1.5} },
  ] },
  { dish: "Butter chicken", measure: "bowl", median: {"butter": 4.0, "cashews": 3.4, "chicken thigh": 85.0, "garlic": 1.7, "heavy cream": 7.5, "honey": 0.4, "onion": 13.4, "tomato": 50.0, "yogurt": 8.8}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/butter-chicken/", yield: "serves 4, no volume: 500 g boneless chicken + 730 g onion/tomato (card grams) + 42 g cashews + 90 ml cream + 47 g fat + 1.5 cups water, less cooking loss = ~1450 ml", grams: {"chicken": 51.7, "greek yogurt": 8.8, "vegetable oil": 1.2, "butter": 3.6, "onion": 13.4, "tomato": 62.1, "cashews": 4.3, "sugar": 0.4, "heavy cream": 9.3} },
    { site: "My Food Story", url: "https://myfoodstory.com/easy-restaurant-style-butter-chicken-masala-murgh-makhani/", yield: "serves 6, no volume: 1 kg boneless skinless thighs + 610 g onion/tomato + yogurt, cashews, cream, ketchup, 41 g fat, less cooking loss = ~1550 ml", grams: {"chicken thigh": 96.8, "vegetable oil": 2.6, "butter": 1.4, "yogurt": 11.6, "onion": 10.6, "cashews": 3.4, "tomato": 48.4, "ketchup": 2.9, "heavy cream": 5.0, "garlic": 1.7} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/butter-chicken-instant-pot/", yield: "serves 5, no volume: 1.5 lb boneless thighs (680 g) + 150 g onion + 14 oz can tomatoes + butter, cream, optional cashews, less cooking loss = ~1200 ml", grams: {"chicken thigh": 85.0, "butter": 3.5, "onion": 18.8, "garlic": 2.0, "canned tomatoes": 50.0, "honey": 0.9, "heavy cream": 7.5, "cashews": 2.5} },
  ] },
  { dish: "Mutton rogan josh", measure: "bowl", median: {"ghee": 6.6, "lamb": 69.0, "onion": 27.4, "yogurt": 22.0}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/rogan-josh/", yield: "serves 3, no volume: 500 g bone-in lamb (taken as 400 g meat) + yogurt, onion, 32 g ghee + water reduced, less cooking loss = ~870 g with bones", grams: {"lamb": 69.0, "ghee": 5.5, "yogurt": 20.7, "onion": 27.6} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/rogan-josh/", yield: "serves 4, no volume: 750 g bone-in mutton or boneless lamb (taken as 640 g meat) + 225 g onion + 3/4 cup yogurt + 54 g fat + 2 cups water reduced, less cooking loss = ~1230 g", grams: {"lamb": 78.0, "mustard oil": 5.0, "ghee": 1.6, "onion": 27.4, "yogurt": 22.0} },
    { site: "Yummy Tummy Aarthi", url: "https://www.yummytummyaarthi.com/rogan-josh-recipe-mutton-rogan-josh/", yield: "serves 5, no volume: 500 g bone-in lamb (400 g meat) + 1 cup yogurt + 5 tbsp ghee + water unquantified (~1 cup kept), less cooking loss = ~925 g with bones", grams: {"lamb": 64.9, "ghee": 10.5, "yogurt": 39.7} },
  ] },
  { dish: "Maacher jhol", measure: "bowl", median: {"carp": 54.0, "mustard oil": 5.7, "potato": 19.1, "tomato": 16.7}, recipes: [
    { site: "The Big Sweet Tooth", url: "https://www.thebigsweettooth.com/macher-jhol-bengali-fish-potato-curry/", yield: "serves 3-4, no volume: 350 g rohu pieces (300 g edible) + 350 g potato/tomato + 41 g mustard oil + water for a thin jhol (~2 cups, unquantified) less frying and simmer loss = ~1100 g with bones", grams: {"carp": 40.9, "mustard oil": 5.6, "potato": 27.3, "tomato": 20.5} },
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/rui-macher-jhol/", yield: "serves 6, grams on page: 500 g rui (425 g edible) + 400 g vegetables + 45 g mustard oil + 15 g bori + 350 ml water, less ~10% frying loss = ~1180 g with bones", grams: {"carp": 54.0, "potato": 19.1, "pointed gourd": 19.1, "ridge gourd": 12.7, "mustard oil": 5.7, "urad dal": 1.9} },
    { site: "Licious", url: "https://www.licious.in/blog/recipe/macher-jhol-with-fish-steaks", yield: "no servings: 450 g fish steaks (400 g edible) + 140 g onion/tomato + 41 g mustard oil + 1.5 cups water, less ~10% = ~900 g with bones", grams: {"carp": 66.7, "mustard oil": 6.8, "onion": 6.7, "tomato": 16.7} },
  ] },
  { dish: "Shukto", measure: "bowl", median: {"milk": 7.5, "mixed vegetables": 84.4, "mustard oil": 4.3, "poppy seeds": 1.1, "potato": 28.1, "sugar": 0.6, "urad dal": 3.7}, recipes: [
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/shukto-recipe-bengali-mixed-vegetable-in-mustard-and-poppy-seed-gravy", yield: "serves 4, no volume: ~600 g vegetables (1 each of six) + 1/2 cup milk + poppy, sugar, 9 g mustard oil + ~150 ml water, less ~10% = ~800 g", grams: {"mixed vegetables": 84.4, "potato": 28.1, "poppy seeds": 1.1, "milk": 22.5, "sugar": 0.8, "mustard oil": 1.7} },
    { site: "Scratching Canvas", url: "https://www.scratchingcanvas.com/shukto-recipe/", yield: "serves 6, no volume: ~870 g vegetables + 1/2 cup coconut milk + poppy and mustard paste + ~1 cup water; of 1/2 cup mustard oil for frying the vegetables ~70 g taken as kept; less ~10% = ~1220 g", grams: {"mixed vegetables": 88.5, "potato": 18.4, "ghee": 0.6, "poppy seeds": 1.8, "coconut milk": 14.8, "sugar": 0.5, "mustard oil": 8.6, "urad dal": 3.7} },
    { site: "The Bengali Recipe", url: "https://www.thebengalirecipe.com/index.php/vegetarian-recipes/shukto-bengali-recipe", yield: "serves 6, no volume: ~1200 g vegetables (cup measures) + 1 cup bori + 5 tbsp milk + 1 cup water; oil unquantified, 3 tbsp assumed; less ~8% = ~1500 g", grams: {"mixed vegetables": 60.0, "potato": 60.0, "urad dal": 6.0, "milk": 7.5, "all-purpose flour": 0.8, "ghee": 0.2, "mustard oil": 4.1, "sugar": 0.6} },
  ] },
  { dish: "Aloo posto", measure: "bowl", median: {"mustard oil": 13.0, "onion": 21.2, "poppy seeds": 11.5, "potato": 115.4, "sugar": 0.4}, recipes: [
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/alu-posto/", yield: "serves 5, grams on page: 500 g potato + 50 g poppy + 65 g mustard oil + 75 g water, dry dish = ~650 g", grams: {"potato": 115.4, "poppy seeds": 11.5, "mustard oil": 15.0, "onion": 5.8, "sugar": 1.8} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/aloo-posto-recipe-potatoes-in-poppy-seed-paste", yield: "serves 4, no volume: 2 potatoes (~300 g) + 1 cup poppy seeds (~140 g, as written) + onion + 54 g oil + a little water = ~620 g", grams: {"potato": 72.6, "poppy seeds": 33.9, "onion": 26.6, "vegetable oil": 6.5, "mustard oil": 6.5} },
    { site: "Sanjeev Kapoor", url: "https://www.sanjeevkapoor.com/Recipe/Aloo-Posto---SK-Khazana.html", yield: "serves 4, no volume: 4 medium potatoes (~600 g) + 2 tbsp poppy (~18 g) + onion + ~32 g mustard oil (incl. drizzle) + ~1/2 cup water = ~780 g", grams: {"potato": 115.4, "poppy seeds": 3.5, "mustard oil": 6.2, "onion": 21.2, "sugar": 0.4} },
  ] },
  { dish: "Luchi", measure: "piece", median: {"all-purpose flour": 13.9, "vegetable oil": 3.8}, recipes: [
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/bengali-luchi-recipe-traditional-bengali-style-fried-puffed-indian-bread", yield: "page: dough divided into about 20 balls; 3 cups maida (~375 g); frying oil unquantified, taken as ~20% of the flour soaked up", grams: {"all-purpose flour": 18.8, "ghee": 1.3, "vegetable oil": 3.8} },
    { site: "Masala Korb", url: "https://www.masalakorb.com/bengali-luchi-recipe-luchi-maida-poori/", yield: "no count: 2 cups maida (~250 g) makes ~400 g dough, ~20 g a 4-5 inch luchi = ~20; frying oil taken as ~20% of the flour", grams: {"all-purpose flour": 12.5, "ghee": 1.3, "sugar": 0.2, "vegetable oil": 2.5} },
    { site: "Simple Indian Recipes", url: "https://simpleindianrecipes.com/Home/Luchi.aspx", yield: "no count: 2 cups maida (~250 g) makes ~385 g dough, ~21 g a 4 inch luchi = ~18; frying oil taken as ~20% of the flour", grams: {"all-purpose flour": 13.9, "ghee": 0.7, "vegetable oil": 2.8} },
  ] },
  { dish: "Kosha mangsho", measure: "bowl", median: {"garlic": 1.5, "goat": 66.7, "mustard oil": 2.5, "onion": 34.4, "sugar": 0.4, "yogurt": 27.5}, recipes: [
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/mutton-kosha/", yield: "serves 6, grams on page: 1 kg mutton (taken as bone-in goat, 800 g meat) + 500 g onion + 275 g yoghurt + 25 g fat + ~1 litre water slowly cooked off = ~1500 g with bones", grams: {"goat": 80.0, "onion": 50.0, "garlic": 1.5, "yogurt": 27.5, "mustard oil": 2.0, "ghee": 0.5, "sugar": 1.0} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/kosha-mangsho-recipe-bengali-mutton-curry", yield: "serves 3, no volume: 250 g mutton (taken as bone-in, 200 g meat) + onion + 1/2 cup curd + 27 g mustard oil + 1 cup water reduced = ~480 g with bones", grams: {"goat": 62.5, "mustard oil": 8.4, "onion": 34.4, "yogurt": 37.5} },
    { site: "Sanjeev Kapoor", url: "https://www.sanjeevkapoor.com/Recipe/Bengali-Kosha-Mangsho.html", yield: "serves 4, no volume: 750 g mutton on bone (600 g meat) + onion, 1 cup tomato puree, 1 large potato + yogurt + 14 g mustard oil + 1/2 cup water, less cooking loss = ~1350 g with bones", grams: {"goat": 66.7, "yogurt": 13.3, "garlic": 3.3, "mustard oil": 1.6, "onion": 16.7, "tomato": 27.2, "sugar": 0.4, "potato": 27.8} },
  ] },
  { dish: "Dim er dalna", measure: "bowl", median: {"egg": 30.0, "onion": 34.1, "potato": 30.0, "tomato": 15.0, "vegetable oil": 8.1}, recipes: [
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/dimer-dalna/", yield: "4 eggs, grams on page: 4 eggs (200 g) + 290 g potato/onion/tomato + ~50 g of the 60 g mustard oil + sugar + ~350 g water reduced = ~750 g", grams: {"egg": 40.0, "mustard oil": 10.0, "potato": 30.0, "onion": 20.0, "tomato": 5.0, "sugar": 3.0} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/bengali-egg-curry-recipe", yield: "serves 4-5, no volume: 4 eggs + 1 potato + 2.5 onions + tomato + 54 g oil + ~1.75 cups water, less ~15% = ~1000 g", grams: {"egg": 30.0, "potato": 22.5, "onion": 41.3, "tomato": 15.0, "vegetable oil": 8.1} },
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/potato-egg-curry-aloo-egg-curry-recipe/", yield: "serves 4 (aloo anda curry, same dish shape), no volume: 4 eggs + 3.5 potatoes (~525 g) + 480 g onion/tomato + 27 g oil + water to cover reduced = ~1450 g", grams: {"egg": 20.7, "vegetable oil": 2.8, "onion": 34.1, "tomato": 15.5, "potato": 54.3} },
  ] },
  { dish: "Ghugni", measure: "bowl", median: {"coconut": 1.2, "dried yellow peas": 24.2, "onion": 13.8, "tomato": 5.8, "vegetable oil": 2.3}, recipes: [
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/ghugni/", yield: "serves 6-8, grams on page: 200 g dry peas (~400 g soaked) + 800 g boiling water mostly kept + 230 g vegetables + 20 g fat + 100 g water, thickened = ~1300 g", grams: {"dried yellow peas": 23.1, "onion": 13.8, "mustard oil": 1.7, "ghee": 0.6, "potato": 5.8, "coconut": 1.2, "tomato": 5.8, "garlic": 0.5, "sugar": 2.3} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/calcutta-ghugni-recipe-a-delicious-street-food-snack-from-dried-peas", yield: "serves 4, no volume: 1 cup dry peas (~190 g; ~380 g soaked) + 2 cups water, less ~10% = ~780 g", grams: {"dried yellow peas": 36.5, "vegetable oil": 0.9} },
    { site: "Sanjeev Kapoor", url: "https://www.sanjeevkapoor.com/Recipe/Ghugni.html", yield: "serves 4, no volume: 1 cup dry peas (~190 g) pressure cooked (~2 cups water) + 2 onions + 1 cup tomato puree + coconut + 41 g oil, less ~15% = ~1180 g", grams: {"dried yellow peas": 24.2, "vegetable oil": 5.2, "coconut": 3.2, "onion": 28.0, "tomato": 31.1} },
  ] },
  { dish: "Cholar dal", measure: "bowl", median: {"chana dal": 32.6, "coconut": 3.3, "ghee": 4.1, "sugar": 1.0}, recipes: [
    { site: "Bong Eats", url: "https://www.bongeats.com/recipe/cholar-dal/", yield: "serves 6, grams on page: 200 g dal + 750 g water + coconut, raisins, sugar, 25 g fat, less ~10% = ~920 g", grams: {"chana dal": 32.6, "coconut": 3.3, "raisins": 3.3, "mustard oil": 3.3, "ghee": 0.8, "sugar": 3.9} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/bengali-style-cholar-dal-recipe", yield: "serves 3, no volume: 1 cup dal (~200 g) + 2.5 cups water + 1/2 cup dry coconut pieces (~45 g) + 9 g mustard oil, less ~8% = ~790 g", grams: {"chana dal": 38.0, "dried coconut": 8.5, "mustard oil": 1.7} },
    { site: "Yummy Tummy Aarthi", url: "https://www.yummytummyaarthi.com/bengali-cholar-dal-recipe/", yield: "serves 2, no volume: 1/2 cup dal (~100 g) + 2 cups water + 2 tbsp ghee + coconut; sugar to taste, 1 tsp assumed; less ~8% = ~580 g", grams: {"chana dal": 25.9, "ghee": 6.7, "coconut": 5.2, "sugar": 1.0} },
  ] },
  { dish: "Poha", measure: "bowl", median: {"onion": 22.8, "peanuts": 8.1, "poha": 30.5, "potato": 22.8, "sugar": 0.8, "vegetable oil": 5.3}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/poha-recipe-kanda-batata-poha/", yield: "serves 2, no volume: 1.5 cups thick poha (~120 g, ~300 g rinsed) + onion, potato + peanuts + 20 g oil = ~590 g", grams: {"poha": 30.5, "onion": 28.0, "potato": 38.1, "vegetable oil": 5.1, "peanuts": 8.1, "sugar": 0.8} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/poha-recipe/", yield: "serves 3, no volume: 2.5 cups poha (~190 g, ~475 g rinsed) + 220 g potato/onion + peanuts + 27 g oil = ~725 g", grams: {"poha": 39.3, "potato": 22.8, "onion": 22.8, "peanuts": 3.7, "vegetable oil": 5.6, "sugar": 0.4} },
    { site: "Ministry of Curry", url: "https://ministryofcurry.com/poha/", yield: "serves 4, no volume: 2 cups poha (~150 g, ~375 g rinsed) + onion, potato and the optional peanuts, peas, corn, carrot + coconut, sev + 27 g oil = ~985 g (sev counted as chickpea flour + oil)", grams: {"poha": 22.8, "vegetable oil": 5.3, "onion": 22.8, "potato": 22.8, "sugar": 0.9, "coconut": 3.0, "chickpea flour": 2.3, "peanuts": 11.1, "green peas": 10.7, "corn": 11.4, "carrot": 9.1} },
  ] },
  { dish: "Khaman dhokla", measure: "piece", median: {"chickpea flour": 13.8, "semolina": 1.3, "sugar": 2.6, "vegetable oil": 2.6}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/khaman-dhokla/", yield: "card: 16 squares from a 7-8 inch pan; grams on card (~800 g cooked with the sugar water, ~50 g a piece)", grams: {"chickpea flour": 13.8, "semolina": 1.3, "sugar": 3.3, "vegetable oil": 2.6, "coconut": 0.5} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/khaman-dhokla/", yield: "serves 5, no count: ~560 g cooked (grams on card) at ~50 g a piece (as Swasthi's 16 squares) = ~11 pieces", grams: {"chickpea flour": 14.5, "semolina": 1.3, "sugar": 2.6, "vegetable oil": 2.6} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/khaman-dhokla/", yield: "serves 4, no count: 1.25 cups besan (~115 g) batch ~460 g cooked at ~50 g a piece = ~9 pieces", grams: {"chickpea flour": 12.8, "semolina": 2.2, "sugar": 0.9, "vegetable oil": 4.6, "sesame seeds": 0.3} },
  ] },
  { dish: "Methi thepla", measure: "piece", median: {"chickpea flour": 1.6, "fenugreek leaves": 5.0, "sesame seeds": 0.3, "vegetable oil": 6.3, "whole wheat flour": 25.6, "yogurt": 7.5}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/methi-thepla-recipe/", yield: "serves 8, no count: taken as 8 theplas; 1.5 cups atta (~195 g) + ~10 g dusting", grams: {"whole wheat flour": 25.6, "sorghum flour": 3.8, "chickpea flour": 3.5, "fenugreek leaves": 5.0, "yogurt": 7.5, "vegetable oil": 5.1} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/methi-thepla/", yield: "card: 10 theplas; 2 cups atta (~250 g) + ~10 g dusting; cooking oil unquantified, 1 tsp a thepla assumed", grams: {"whole wheat flour": 26.0, "chickpea flour": 1.6, "fenugreek leaves": 3.5, "sesame seeds": 0.3, "jaggery": 1.2, "vegetable oil": 6.5, "yogurt": 6.0} },
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/methi-thepla-recipe-methi-ka-thepla/", yield: "card: 15 servings, taken as 15 theplas; 1.5 cups atta (~190 g) + ~10 g dusting; 1 bunch methi ~80 g; roasting oil unquantified, 1 tsp a thepla assumed", grams: {"whole wheat flour": 13.3, "chickpea flour": 1.5, "fenugreek leaves": 5.3, "sesame seeds": 1.2, "yogurt": 8.0, "vegetable oil": 6.3} },
  ] },
  { dish: "Jowar bhakri", measure: "piece", median: {"rice flour": 4.5, "sorghum flour": 23.3}, recipes: [
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/jowar-roti-recipe-jowar-bhakri-jolada/", yield: "card: 6 servings, no count, taken as 6 rotis; 1 cup jowar (~120 g) + ~20 g of the dusting flour; no fat", grams: {"sorghum flour": 23.3} },
    { site: "Madhura's Recipe", url: "https://madhurasrecipe.com/breads/jwarichi-bhakri", yield: "serves 2, no count: taken as 2 bhakris each = 4; 1 cup jowar (~120 g) + 2 tbsp rice flour + ~10 g dusting; ghee to serve unquantified, left out", grams: {"sorghum flour": 32.5, "rice flour": 4.5} },
    { site: "Archana's Kitchen", url: "https://www.archanaskitchen.com/recipe/jolada-roti-jowar-bhakri-recipe", yield: "serves 4, no count: taken as 2 rotis each = 8; 1.5 cups jowar (~180 g) + 1/2 cup rice flour (~80 g)", grams: {"sorghum flour": 22.5, "rice flour": 10.0, "vegetable oil": 0.6} },
  ] },
  { dish: "Matki usal", measure: "bowl", median: {"dried coconut": 2.9, "garlic": 1.5, "moth beans": 16.4, "onion": 19.0, "tomato": 38.5, "vegetable oil": 1.6}, recipes: [
    { site: "Kali Mirch by Smita", url: "https://kalimirchbysmita.com/maharashtrian-matki-usal-recipe/", yield: "serves 4-5, grams on card: 125 g dry matki (250 g sprouted) + 315 g potato/tomato/onion + 40 g dry coconut + ~75 g oil + ~2.25 cups water kept = ~1330 g", grams: {"moth beans": 14.1, "potato": 16.9, "tomato": 14.1, "garlic": 2.8, "onion": 13.0, "dried coconut": 4.5, "vegetable oil": 8.5} },
    { site: "Vidhya's Home Cooking", url: "https://www.vidhyashomecooking.com/instant-pot-matki-usal-matki-chi-usal/", yield: "serves 6, no volume: 1/2 cup dry matki (~95 g, ~190 g sprouted) + 410 g onion/tomato + 9 g oil + 1.5 cups water, less ~10% = ~870 g", grams: {"moth beans": 16.4, "vegetable oil": 1.6, "onion": 19.0, "tomato": 51.7} },
    { site: "Vidya's Recipes (Akshay Patre)", url: "https://www.akshaypatre.com/2014/01/matki-chi-usal-sprouted-moth-beans-usal.html", yield: "serves 4, no volume: 2 cups sprouts (~200 g, ~100 g dry) + 350 g onion/tomato + dry coconut + 7 g oil + some water (~1 cup) = ~780 g", grams: {"moth beans": 19.2, "onion": 28.8, "tomato": 38.5, "vegetable oil": 1.3, "dried coconut": 2.9, "garlic": 1.5} },
  ] },
  { dish: "Pithla", measure: "bowl", median: {"chickpea flour": 10.5, "garlic": 3.5, "onion": 17.4, "vegetable oil": 2.2}, recipes: [
    { site: "Madhura's Recipe", url: "https://madhurasrecipe.com/veg/maharashtrian-pithla/", yield: "no servings: 1 cup besan (~92 g) + 4 cups water cooked down ~25% + onion, garlic, 14 g oil = ~950 g", grams: {"chickpea flour": 14.5, "vegetable oil": 2.2, "onion": 17.4, "garlic": 1.9} },
    { site: "Simple Indian Recipes", url: "https://simpleindianrecipes.com/Home/Pithla.aspx", yield: "serves 4, no volume: 1/2 cup besan (~46 g) + ~3.75 cups water cooked down ~25% + onion, garlic, 11 g oil = ~860 g", grams: {"chickpea flour": 8.0, "onion": 19.2, "garlic": 3.5, "vegetable oil": 1.9} },
    { site: "Dine With Gitanjali", url: "https://dinewithgitanjali.com/maharashtrian-pithla/", yield: "serves 2-4, 200 ml cup: 1 cup besan (~77 g) + 1 cup sour yogurt + 3.5 cups water cooked down ~20% + onion, garlic, 27 g oil = ~1100 g", grams: {"chickpea flour": 10.5, "onion": 15.0, "garlic": 4.5, "vegetable oil": 3.7, "yogurt": 27.3} },
  ] },
  { dish: "Sabudana khichdi", measure: "bowl", median: {"peanuts": 6.0, "potato": 37.5, "sugar": 0.5, "tapioca pearls": 41.7, "vegetable oil": 4.5}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/sabudana-khichdi-recipe/", yield: "serves 2, no volume: 1 cup sago (~170 g) soaked in 3/4 cup water + potato, peanuts, coconut, 26 g ghee = ~600 g", grams: {"tapioca pearls": 42.5, "peanuts": 9.0, "ghee": 6.5, "potato": 37.5, "sugar": 0.5, "coconut": 3.0} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/sabudana-khichdi/", yield: "serves 2, no volume: 180 g sago (card) soaked in 1 cup water + 200 g potato + peanuts + 14 g oil = ~650 g", grams: {"tapioca pearls": 41.5, "vegetable oil": 3.2, "potato": 46.2, "peanuts": 4.2, "sugar": 0.5} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/sabudana-khichdi/", yield: "serves 4, no volume: 1.5 cups sago (~250 g) soaked in 1 cup water + 200 g potato + carrot, peas + peanuts + 27 g oil = ~900 g", grams: {"tapioca pearls": 41.7, "vegetable oil": 4.5, "potato": 33.3, "carrot": 10.0, "green peas": 11.7, "peanuts": 6.0, "sugar": 0.3} },
  ] },
  { dish: "Egg bhurji", measure: "bowl", median: {"bell pepper": 14.6, "egg": 63.8, "onion": 37.5, "tomato": 38.3, "vegetable oil": 8.6}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/egg-bhurji-andhra-egg-porutu/", yield: "serves 2, no volume: 4 eggs (200 g) + 195 g onion/tomato/capsicum + 27 g oil, cooked down = ~360 g", grams: {"egg": 83.3, "vegetable oil": 11.3, "onion": 37.5, "tomato": 29.2, "bell pepper": 14.6} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/egg-bhurji-recipe/", yield: "serves 4, no volume: 4 eggs (200 g) + 1.5 cups onion + 3/4 cup tomato + 27 g oil, cooked down = ~470 g", grams: {"egg": 63.8, "vegetable oil": 8.6, "onion": 70.2, "tomato": 38.3} },
    { site: "Cook With Manali", url: "https://www.cookwithmanali.com/egg-bhurji/", yield: "serves 2, no volume: 2 large eggs (100 g) + 250 g onion/tomato/pepper/peas + 13 g ghee, cooked down = ~300 g", grams: {"egg": 50.0, "onion": 35.0, "tomato": 50.0, "bell pepper": 30.0, "ghee": 6.5, "green peas": 9.0} },
  ] },
  { dish: "Steamed rice", measure: "bowl", median: {"rice": 43.8}, recipes: [
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/instant-pot-sona-masoori-rice/", yield: "serves 4, no volume: 1 cup sona masoori (~190 g) + 2 cups water, pot-in-pot, nearly all absorbed = ~650 g", grams: {"rice": 43.8, "ghee": 1.0} },
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/instant-pot-rice/", yield: "serves 3, no volume: 1/2 cup parboiled ponni rice (~95 g) + 1.5 cups water (method 1), ~90% absorbed = ~420 g", grams: {"parboiled rice": 33.9} },
    { site: "Ministry of Curry", url: "https://ministryofcurry.com/instant-pot-basmati-rice/", yield: "serves 4, no volume: 1.5 cups basmati (~280 g) + 3 cups water, ~92% absorbed = ~940 g", grams: {"rice": 44.7} },
  ] },
  { dish: "Chicken biryani", measure: "bowl", median: {"chicken": 33.1, "ghee": 5.0, "milk": 1.9, "onion": 14.6, "rice": 30.3, "yogurt": 9.8}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/chicken-biryani-recipe/", yield: "serves 4 (one-pot card): 500 g chicken (taken as bone-in, 375 g meat) + 2 cups basmati (~370 g) cooked in 3 cups water + yogurt, onion, 26 g ghee, milk = ~1700 g with bones", grams: {"chicken": 33.1, "yogurt": 9.3, "rice": 32.6, "ghee": 2.3, "onion": 14.6, "milk": 2.6} },
    { site: "Ministry of Curry", url: "https://ministryofcurry.com/chicken-biryani/", yield: "serves 6: 1 lb drumsticks (skin off, ~320 g meat) + 1 lb boneless thighs + 2.5 cups basmati (~460 g) parboiled and drained (~1200 g cooked) + yogurt, onion, 78 g ghee = ~2320 g with bones", grams: {"chicken thigh": 49.8, "yogurt": 11.6, "ghee": 5.0, "onion": 9.7, "rice": 29.7, "milk": 1.9} },
    { site: "Yummy Tummy Aarthi", url: "https://www.yummytummyaarthi.com/chicken-biryani-recipe/", yield: "240 ml cup, serving count not usable: 500 g bone-in chicken (375 g meat) + 2 cups basmati (~370 g) + 1 cup coconut milk + 2 cups water + 2 onions + 72 g fat = ~1830 g with bones", grams: {"chicken": 30.7, "yogurt": 9.8, "ghee": 2.5, "coconut oil": 3.4, "onion": 24.6, "rice": 30.3, "coconut milk": 19.7} },
  ] },
  { dish: "Boiled egg", measure: "piece", median: {"egg": 50.0}, recipes: [
    { site: "Sharmis Passions", url: "https://www.sharmispassions.com/how-to-make-perfect-hard-boiled-eggs/", yield: "one egg; the page gives no weight, a large egg taken (50 g edible)", grams: {"egg": 50.0} },
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/egg-salad-recipe-egg-recipes-breakfast/", yield: "one boiled egg; the page gives no weight, a large egg taken (50 g edible)", grams: {"egg": 50.0} },
  ] },
  { dish: "Plain curd", measure: "bowl", median: {"milk": 150.0}, recipes: [
    { site: "Swasthi's Recipes", url: "https://www.indianhealthyrecipes.com/how-to-make-thick-curd-at-home/", yield: "1 litre full-fat milk + ~1 tsp starter, simmered 10-15 min (~5% lost) = ~950 g curd", grams: {"milk": 157.9} },
    { site: "Piping Pot Curry", url: "https://pipingpotcurry.com/instant-pot-dahi-yogurt/", yield: "milk set as is (pot-in-pot); curd weighs as the milk: 150 g milk a 150 ml bowl", grams: {"milk": 150.0} },
    { site: "Hebbar's Kitchen", url: "https://hebbarskitchen.com/homemade-thick-curd-dahi-recipe/", yield: "milk + 2 tbsp milk powder a litre for creamier curd; curd weighs as the milk", grams: {"milk": 150.0, "dry milk": 2.3} },
  ] },
];
