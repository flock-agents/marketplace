// The food each recipe ingredient name is valued with (owner, 16 Dec), shared by the dish-numbers eval's answer key
// (evals/nutrition/recipes.ts) and the catalog's recipe-built numbers (catalog-recipes.json, scripts/build-catalog-numbers.ts): a
// USDA FoodData Central food (bundled usda-foods.tsv) or, for the Indian ingredients IFCT 2017 has (paneer, poha, jaggery, the
// dals, atta, millets, Indian vegetables, goat), the INDB one (indb-foods.tsv), with its kind for the eval's per-kind gram
// comparison; a note says where the closest food stands in. KEY_FOODS are the eval key's names; CATALOG_FOODS the names the
// catalog's recipes added (gathered 16 Dec 2026). A name is valued only by the food named here, never by a pick call.
import { indbFoods, ingredientKey, usdaFoods, type IngredientValue } from "./ingredients";

export type Kind = "fat" | "grain" | "pulse" | "dairy" | "meat" | "veg" | "other";
/** A recipe name's food: a USDA one (`fdc`) or an INDB one (`indb`, its food code in indb-foods.tsv). */
export type RecipeFood = ({ fdc: number; indb?: never } | { indb: string; fdc?: never }) & { kind: Kind; note?: string };

export const KEY_FOODS: Record<string, RecipeFood> = {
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

/** The names the catalog's recipes added (catalog-recipes.json). Where two gatherings named one name differently, one was kept:
 *  broccoli, lemon juice and oats the USDA food (the INDB rows a CoFID broccoli, a lemon juice with no carbs, porridge oats beside
 *  "rolled oats"), almonds IFCT 2017's. */
export const CATALOG_FOODS: Record<string, RecipeFood> = {
  "almonds": { indb: "H001", kind: "other", note: "almond (IFCT 2017)" },
  "apple": { indb: "E001", kind: "veg", note: "apple (IFCT 2017)" },
  "ash gourd": { indb: "D001", kind: "veg", note: "IFCT 2017" },
  "bajra": { indb: "A003", kind: "grain", note: "pearl millet (IFCT 2017)" },
  "bajra flour": { indb: "A003", kind: "grain", note: "pearl millet (IFCT 2017)" },
  "banana": { indb: "E009", kind: "veg", note: "ripe banana, montham (IFCT 2017)" },
  "beetroot": { indb: "F001", kind: "veg", note: "beet root (IFCT 2017)" },
  "bitter gourd": { indb: "D004", kind: "veg", note: "karela (IFCT 2017)" },
  "black chickpeas": { indb: "B002", kind: "pulse", note: "Bengal gram whole, kala chana (IFCT 2017), dry" },
  "bottle gourd": { indb: "D007", kind: "veg", note: "elongate pale green (IFCT 2017)" },
  "bread": { indb: "U511", kind: "grain", note: "white bread average; pav and bread slices counted as bread (pav 40 g, slice 28 g)" },
  "broccoli": { fdc: 747447, kind: "veg", note: "raw (USDA)" },
  "broken wheat": { indb: "A021", kind: "grain", note: "dalia: bulgur, the closest IFCT 2017 broken wheat" },
  "brown bread": { indb: "U501", kind: "grain", note: "brown bread, average (CoFID in INDB)" },
  "cabbage": { indb: "C015", kind: "veg", note: "green cabbage (IFCT 2017)" },
  "cheese": { fdc: 328637, kind: "dairy", note: "cheddar" },
  "collard greens": { indb: "C014", kind: "veg", note: "haak = Kashmiri collard greens (IFCT 2017)" },
  "colocasia": { indb: "F004", kind: "veg", note: "arbi (IFCT 2017)" },
  "coriander leaves": { indb: "G009", kind: "veg", note: "IFCT 2017" },
  "cornmeal": { indb: "A006", kind: "grain", note: "maize, dry (IFCT 2017), makki ka atta" },
  "cowpeas": { indb: "B006", kind: "pulse", note: "black-eyed peas, dry (IFCT 2017); raw weight" },
  "drumstick leaves": { indb: "C019", kind: "veg", note: "IFCT 2017" },
  "elephant foot yam": { indb: "F017", kind: "veg", note: "suran (IFCT 2017)" },
  "elephant yam": { indb: "F017", kind: "veg", note: "IFCT 2017" },
  "foxtail millet": { indb: "A016", kind: "grain", note: "samai (little millet, IFCT 2017) stands in for foxtail millet" },
  "horse gram": { indb: "B012", kind: "pulse", note: "whole horse gram (IFCT 2017), dried" },
  "ivy gourd": { indb: "D054", kind: "veg", note: "kundru/tindora, kovai big (IFCT 2017)" },
  "kala chana": { indb: "B002", kind: "pulse", note: "whole bengal gram, dry (IFCT 2017)" },
  "lemon": { indb: "E520", kind: "veg", note: "lemons, flesh only, raw, weighed with peel and pips; limes taken as lemons" },
  "lemon juice": { fdc: 167747, kind: "other", note: "raw (USDA)" },
  "lobia": { indb: "B005", kind: "pulse", note: "brown cowpea, dry (IFCT 2017)" },
  "lotus stem": { indb: "F005", kind: "veg", note: "lotus root (IFCT 2017), nadru/kamal kakdi" },
  "maize": { indb: "A006", kind: "grain", note: "dry maize (IFCT 2017) for corn meal / broken corn" },
  "maize flour": { indb: "A006", kind: "grain", note: "dry maize, makki atta (IFCT 2017)" },
  "makhana": { fdc: 170149, kind: "other", note: "lotus seeds, dried (USDA); closest to phool makhana" },
  "masoor dal": { indb: "B013", kind: "pulse", note: "lentil dal (IFCT 2017)" },
  "mint leaves": { indb: "G016", kind: "veg", note: "IFCT 2017" },
  "moong sprouts": { fdc: 169957, kind: "veg", note: "mung beans, mature seeds, sprouted, raw" },
  "mullet": { indb: "P039", kind: "meat", note: "parshe, flathead grey mullet (IFCT 2017)" },
  "mushrooms": { fdc: 1999629, kind: "veg", note: "white button" },
  "mustard greens": { indb: "C026", kind: "veg", note: "mustard leaves (IFCT 2017)" },
  "mustard seeds": { fdc: 170929, kind: "other", note: "only ground mustard seed is bundled" },
  "noodles": { fdc: 169736, kind: "grain", note: "dry wheat noodles valued as dry pasta" },
  "oats": { fdc: 2346396, kind: "grain", note: "rolled oats (USDA), as \"rolled oats\"" },
  "olive oil": { fdc: 171413, kind: "fat" },
  "papad": { fdc: 168106, kind: "other", note: "USDA papad (urad)" },
  "pasta": { fdc: 169736, kind: "grain", note: "dry enriched pasta" },
  "pineapple": { indb: "E053", kind: "veg", note: "IFCT 2017" },
  "pistachios": { fdc: 2515379, kind: "other" },
  "prawns": { indb: "S008", kind: "meat", note: "big prawns (IFCT 2017); recipes' cleaned weight kept" },
  "puffed rice": { indb: "A012", kind: "grain", note: "muramure (IFCT 2017)" },
  "pumpkin": { indb: "D066", kind: "veg", note: "orange round pumpkin (IFCT 2017); yellow pumpkin and ash gourd mor/puli kuzhambu" },
  "radish": { indb: "F010", kind: "veg", note: "white elongate mooli (IFCT 2017)" },
  "ragi": { indb: "A010", kind: "grain", note: "finger millet flour (IFCT 2017)" },
  "ragi flour": { indb: "A010", kind: "grain", note: "finger millet (IFCT 2017)" },
  "raw banana": { indb: "D063", kind: "veg", note: "green plantain (IFCT 2017)" },
  "raw mango": { indb: "D057", kind: "veg", note: "green raw mango (IFCT 2017)" },
  "raw papaya": { indb: "D059", kind: "veg", note: "IFCT 2017" },
  "rolled oats": { fdc: 2346396, kind: "grain", note: "whole grain rolled, old fashioned (USDA)" },
  "sangri": { indb: "B016", kind: "pulse", note: "dried khejri pods and ker berries have no IFCT entry; moth bean stands in, dry weight" },
  "snake gourd": { indb: "D070", kind: "veg", note: "long pale green (IFCT 2017)" },
  "tinda": { indb: "D073", kind: "veg", note: "tinda, tender (IFCT 2017)" },
  "whole moong": { indb: "B011", kind: "pulse", note: "whole green gram (IFCT 2017); sprouts counted as the dry bean" },
  "yellow cucumber": { indb: "D045", kind: "veg", note: "orange round cucumber, dosakaya/Madras cucumber (IFCT 2017)" },
};

/** Every recipe name's food: the key's and the catalog's. */
export const FOODS: Record<string, RecipeFood> = { ...KEY_FOODS, ...CATALOG_FOODS };

let values: Map<string, IngredientValue> | null = null;
/** Every recipe name's values per 100 g, from its USDA or INDB food (the bundled tables the app reads), by ingredientKey. */
export function recipeFoodValues(): Map<string, IngredientValue> {
  if (values) return values;
  const usda = new Map(usdaFoods().map((f) => [f.id, f])), indb = new Map(indbFoods().map((f) => [f.id, f]));
  values = new Map(Object.entries(FOODS).map(([name, f]) => {
    const u = f.indb ? indb.get(f.indb) : usda.get(f.fdc!);
    if (!u) throw new Error(`recipe foods: no ${f.indb ? `INDB food ${f.indb}` : `USDA food ${f.fdc}`} for ${name}`);
    return [ingredientKey(name), { name, per: u.per, source: f.indb ? `indb:${u.id}` : `usda:${u.id}`, food: u.desc, at: "" }];
  }));
  return values;
}
