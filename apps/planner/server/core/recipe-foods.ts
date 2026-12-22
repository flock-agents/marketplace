// The food each recipe ingredient name is valued with (owner, 16 Dec), shared by the dish-numbers eval's answer key
// (evals/nutrition/recipes.ts) and the catalog's recipe-built numbers (catalog-recipes.json, scripts/build-catalog-numbers.ts): a
// USDA FoodData Central food (bundled usda-foods.tsv) or a UK CoFID 2021 one (cofid-foods.tsv: paneer, the dals, atta, Indian
// vegetables), with its kind for the eval's per-kind gram comparison; a note says where the closest food stands in. A CoFID food
// with no fibre value takes its fibre from the USDA food `fibreFdc` names (never a silent 0). KEY_FOODS are the eval key's names;
// CATALOG_FOODS the names the catalog's recipes added (gathered 16 Dec 2026). A name is valued only by the food named here, never
// by a pick call.
import { cofidFoods, ingredientKey, usdaFoods, type IngredientValue } from "./ingredients";

export type Kind = "fat" | "grain" | "pulse" | "dairy" | "meat" | "veg" | "other";
/** A recipe name's food: a USDA one (`fdc`) or a CoFID one (`cofid`, its food code in cofid-foods.tsv; `fibreFdc`: the USDA food
 *  its fibre is taken from when CoFID gives none). */
export type RecipeFood = ({ fdc: number; cofid?: never; fibreFdc?: never } | { cofid: string; fibreFdc?: number; fdc?: never }) & { kind: Kind; note?: string };

export const KEY_FOODS: Record<string, RecipeFood> = {
  "all-purpose flour": { fdc: 168894, kind: "grain" },
  "bell pepper": { fdc: 170427, kind: "veg" },
  "butter": { fdc: 173430, kind: "fat" },
  "canned tomatoes": { fdc: 170051, kind: "veg" },
  "carp": { fdc: 171952, kind: "meat" },
  "carrot": { fdc: 170393, kind: "veg" },
  "cashews": { fdc: 170162, kind: "other" },
  "cauliflower": { fdc: 169986, kind: "veg" },
  "chana dal": { cofid: "13-076", fibreFdc: 173756, kind: "pulse", note: "split chickpeas, dried (CoFID); fibre: USDA dry chickpeas" },
  "chicken": { fdc: 171052, kind: "meat", note: "skinless meat, as Indian curry cut is; bone left out of the grams" },
  "chicken thigh": { fdc: 173627, kind: "meat" },
  "chickpea flour": { fdc: 174288, kind: "pulse" },
  "chickpeas": { fdc: 173756, kind: "pulse" },
  "coconut": { cofid: "14-816", fibreFdc: 170169, kind: "other", note: "fresh flesh (CoFID); fibre: USDA raw coconut meat" },
  "coconut milk": { fdc: 170172, kind: "other" },
  "coconut oil": { fdc: 171412, kind: "fat" },
  "corn": { fdc: 169998, kind: "veg" },
  "cornstarch": { fdc: 169698, kind: "grain" },
  "cucumber": { fdc: 168409, kind: "veg" },
  "dried coconut": { cofid: "14-873", fibreFdc: 170170, kind: "other", note: "desiccated (CoFID); fibre: USDA desiccated coconut" },
  "dried yellow peas": { cofid: "13-130", fibreFdc: 172428, kind: "pulse", note: "dried peas (CoFID); fibre: USDA split peas" },
  "drumstick": { cofid: "13-238", fibreFdc: 170483, kind: "veg", note: "drumstick pods (CoFID); fibre: USDA drumstick pods" },
  "dry milk": { fdc: 173454, kind: "dairy" },
  "egg": { fdc: 171287, kind: "meat" },
  "eggplant": { cofid: "13-161", fibreFdc: 169228, kind: "veg", note: "aubergine (CoFID); fibre: USDA eggplant" },
  "fenugreek leaves": { cofid: "13-243", fibreFdc: 168462, kind: "veg", note: "CoFID; fibre: USDA spinach (no fenugreek leaves in USDA)" },
  "fish steak": { fdc: 175122, kind: "meat", note: "seer or Indian salmon steaks: king mackerel" },
  "garlic": { fdc: 169230, kind: "veg" },
  "ghee": { fdc: 173412, kind: "fat" },
  "goat": { cofid: "18-478", kind: "meat", note: "lamb, average, lean and fat (CoFID: no goat meat), as Indian curry-cut mutton is; USDA game goat is 2% fat" },
  "greek yogurt": { fdc: 171304, kind: "dairy" },
  "green beans": { fdc: 169961, kind: "veg" },
  "green peas": { cofid: "13-438", kind: "veg", note: "fresh peas (CoFID)" },
  "heavy cream": { fdc: 170859, kind: "dairy" },
  "honey": { fdc: 169640, kind: "other" },
  "jaggery": { fdc: 168833, kind: "other", note: "neither table has jaggery: USDA brown sugar" },
  "ketchup": { fdc: 168556, kind: "other" },
  "kidney beans": { cofid: "13-109", fibreFdc: 173744, kind: "pulse", note: "red kidney beans, dried (CoFID); fibre: USDA red kidney beans" },
  "lamb": { fdc: 172500, kind: "meat", note: "lamb shoulder, lean and fat" },
  "mango": { fdc: 169910, kind: "veg" },
  "milk": { fdc: 746782, kind: "dairy" },
  "mixed vegetables": { fdc: 170065, kind: "veg", note: "Kerala and Bengali vegetable mixes: canned mixed vegetables, drained" },
  "moong dal": { cofid: "13-098", fibreFdc: 174256, kind: "pulse", note: "mung dahl, dried (CoFID); fibre: USDA whole mung beans" },
  "moth beans": { fdc: 172425, kind: "pulse", note: "USDA (gives no fibre)" },
  "mustard oil": { fdc: 172337, kind: "fat" },
  "okra": { cofid: "13-300", fibreFdc: 169260, kind: "veg", note: "CoFID; fibre: USDA okra" },
  "onion": { fdc: 170000, kind: "veg" },
  "paneer": { cofid: "12-495", kind: "dairy", note: "paneer (CoFID)" },
  "parboiled rice": { cofid: "11-863", kind: "grain", note: "easy cook (parboiled) long grain, raw (CoFID)" },
  "peanuts": { cofid: "14-877", fibreFdc: 2515376, kind: "other", note: "kernel, plain (CoFID); fibre: USDA raw peanuts" },
  "poha": { fdc: 168877, kind: "grain", note: "neither table has rice flakes: USDA raw white rice, as the rice" },
  "pointed gourd": { cofid: "13-277", fibreFdc: 168414, kind: "veg", note: "parwal (CoFID); fibre: USDA towel gourd" },
  "pomegranate": { fdc: 169134, kind: "veg" },
  "poppy seeds": { fdc: 171330, kind: "other" },
  "potato": { fdc: 170026, kind: "veg" },
  "raisins": { fdc: 168165, kind: "other" },
  "rice": { fdc: 168877, kind: "grain", note: "raw white rice (USDA)" },
  "rice flour": { fdc: 169714, kind: "grain" },
  "ridge gourd": { cofid: "13-254", fibreFdc: 168414, kind: "veg", note: "CoFID; fibre: USDA towel gourd (luffa)" },
  "roasted chana": { cofid: "13-076", fibreFdc: 173756, kind: "pulse", note: "roasted gram: split chickpeas, dried (CoFID); fibre: USDA dry chickpeas" },
  "sardine": { cofid: "16-401", kind: "meat", note: "sardines, raw (CoFID)" },
  "semolina": { cofid: "11-903", kind: "grain", note: "semolina, raw (CoFID), sooji" },
  "sesame oil": { fdc: 171016, kind: "fat" },
  "sesame seeds": { fdc: 170150, kind: "other" },
  "shallots": { fdc: 170499, kind: "veg" },
  "sorghum flour": { fdc: 168943, kind: "grain", note: "jowar: whole-grain sorghum flour (USDA)" },
  "spinach": { fdc: 168462, kind: "veg" },
  "sugar": { fdc: 169655, kind: "other" },
  "tamarind": { fdc: 167763, kind: "other" },
  "tapioca pearls": { fdc: 169717, kind: "grain" },
  "tomato": { fdc: 170457, kind: "veg" },
  "tomato puree": { fdc: 170460, kind: "veg" },
  "toor dal": { cofid: "13-104", fibreFdc: 172436, kind: "pulse", note: "pigeon pea dahl, dried (CoFID); fibre: USDA pigeon peas" },
  "urad dal": { cofid: "13-060", fibreFdc: 174259, kind: "pulse", note: "black gram, duhli (husked) urad dahl, dried (CoFID); fibre: USDA mungo beans" },
  "vegetable oil": { fdc: 171025, kind: "fat" },
  "whole urad": { cofid: "13-056", fibreFdc: 174259, kind: "pulse", note: "whole black gram, dried (CoFID); fibre: USDA mungo beans" },
  "whole wheat flour": { cofid: "11-895", kind: "grain", note: "atta: brown chapati flour (CoFID)" },
  "yogurt": { fdc: 2259793, kind: "dairy" },
};

/** The names the catalog's recipes added (catalog-recipes.json). Where two gatherings named one name differently, one was kept:
 *  broccoli, lemon juice and oats the USDA food. */
export const CATALOG_FOODS: Record<string, RecipeFood> = {
  "almonds": { cofid: "14-896", kind: "other", note: "whole kernels (CoFID)" },
  "apple": { cofid: "14-319", kind: "veg", note: "eating apple, flesh and skin (CoFID)" },
  "ash gourd": { cofid: "13-248", fibreFdc: 170069, kind: "veg", note: "CoFID; fibre: USDA waxgourd" },
  "bajra": { fdc: 169702, kind: "grain", note: "neither table has pearl millet: USDA millet, raw" },
  "bajra flour": { fdc: 169702, kind: "grain", note: "neither table has pearl millet: USDA millet, raw" },
  "banana": { cofid: "14-318", kind: "veg", note: "flesh only (CoFID)" },
  "beetroot": { cofid: "13-164", fibreFdc: 169145, kind: "veg", note: "raw (CoFID); fibre: USDA beets" },
  "bitter gourd": { cofid: "13-252", fibreFdc: 168393, kind: "veg", note: "karela (CoFID); fibre: USDA bitter gourd pods" },
  "black chickpeas": { cofid: "13-074", fibreFdc: 173756, kind: "pulse", note: "whole chickpeas, dried (CoFID), for kala chana; fibre: USDA dry chickpeas" },
  "bottle gourd": { cofid: "13-249", fibreFdc: 169232, kind: "veg", note: "CoFID; fibre: USDA calabash" },
  "bread": { cofid: "11-1145", kind: "grain", note: "white bread average (CoFID); pav and bread slices counted as bread (pav 40 g, slice 28 g)" },
  "broccoli": { fdc: 747447, kind: "veg", note: "raw (USDA)" },
  "broken wheat": { cofid: "11-904", kind: "grain", note: "dalia: bulgur wheat, raw (CoFID)" },
  "brown bread": { cofid: "11-971", kind: "grain", note: "brown bread, average (CoFID)" },
  "cabbage": { cofid: "13-510", kind: "veg", note: "green cabbage (CoFID)" },
  "cheese": { fdc: 328637, kind: "dairy", note: "cheddar" },
  "collard greens": { fdc: 170406, kind: "veg", note: "haak = Kashmiri collard greens (USDA collards)" },
  "colocasia": { cofid: "13-376", fibreFdc: 169308, kind: "veg", note: "arbi: taro (CoFID); fibre: USDA taro" },
  "coriander leaves": { cofid: "13-888", kind: "veg", note: "CoFID" },
  "cornmeal": { fdc: 169697, kind: "grain", note: "whole-grain cornmeal (USDA), makki ka atta" },
  "cowpeas": { fdc: 173758, kind: "pulse", note: "black-eyed peas, dry (USDA); raw weight" },
  "drumstick leaves": { cofid: "13-236", fibreFdc: 168416, kind: "veg", note: "CoFID; fibre: USDA drumstick leaves" },
  "elephant foot yam": { cofid: "13-397", fibreFdc: 170071, kind: "veg", note: "suran: yam stands in (CoFID); fibre: USDA yam" },
  "elephant yam": { cofid: "13-397", fibreFdc: 170071, kind: "veg", note: "yam stands in (CoFID); fibre: USDA yam" },
  "foxtail millet": { cofid: "11-016", fibreFdc: 169702, kind: "grain", note: "foxtail millet flour (CoFID); fibre: USDA millet" },
  "horse gram": { fdc: 172420, kind: "pulse", note: "neither table has horse gram: USDA lentils stand in, dried" },
  "ivy gourd": { cofid: "13-256", fibreFdc: 168414, kind: "veg", note: "kundru/tindora: neither table has it, tinda stands in (CoFID); fibre: USDA towel gourd" },
  "kala chana": { cofid: "13-074", fibreFdc: 173756, kind: "pulse", note: "whole chickpeas, dried (CoFID); fibre: USDA dry chickpeas" },
  "lemon": { cofid: "14-130", fibreFdc: 167747, kind: "veg", note: "lemons, flesh only, raw, weighed with peel and pips (CoFID); limes taken as lemons; fibre: USDA lemon juice" },
  "lemon juice": { fdc: 167747, kind: "other", note: "raw (USDA)" },
  "lobia": { fdc: 173758, kind: "pulse", note: "cowpeas, dry (USDA)" },
  "lotus stem": { cofid: "13-271", fibreFdc: 169250, kind: "veg", note: "lotus tubers (CoFID), nadru/kamal kakdi; fibre: USDA lotus root" },
  "maize": { fdc: 169697, kind: "grain", note: "whole-grain cornmeal (USDA) for corn meal / broken corn" },
  "maize flour": { fdc: 169697, kind: "grain", note: "whole-grain cornmeal (USDA), makki atta" },
  "makhana": { fdc: 170149, kind: "other", note: "lotus seeds, dried (USDA); closest to phool makhana" },
  "masoor dal": { cofid: "13-657", kind: "pulse", note: "red lentils, split, dried (CoFID)" },
  "mint leaves": { cofid: "13-836", fibreFdc: 173475, kind: "veg", note: "CoFID; fibre: USDA spearmint" },
  "moong sprouts": { fdc: 169957, kind: "veg", note: "mung beans, mature seeds, sprouted, raw" },
  "mullet": { cofid: "16-095", fibreFdc: 175123, kind: "meat", note: "grey mullet (CoFID), parshe" },
  "mushrooms": { fdc: 1999629, kind: "veg", note: "white button" },
  "mustard greens": { cofid: "13-298", fibreFdc: 169256, kind: "veg", note: "mustard leaves (CoFID); fibre: USDA mustard greens" },
  "mustard seeds": { fdc: 170929, kind: "other", note: "only ground mustard seed is bundled" },
  "noodles": { fdc: 169736, kind: "grain", note: "dry wheat noodles valued as dry pasta" },
  "oats": { fdc: 2346396, kind: "grain", note: "rolled oats (USDA), as \"rolled oats\"" },
  "olive oil": { fdc: 171413, kind: "fat" },
  "papad": { fdc: 168106, kind: "other", note: "USDA papad (urad)" },
  "pasta": { fdc: 169736, kind: "grain", note: "dry enriched pasta" },
  "pineapple": { cofid: "14-376", kind: "veg", note: "CoFID" },
  "pistachios": { fdc: 2515379, kind: "other" },
  "prawns": { cofid: "16-387", kind: "meat", note: "king prawns, raw (CoFID); recipes' cleaned weight kept" },
  "puffed rice": { fdc: 173912, kind: "grain", note: "puffed rice (USDA), muramure" },
  "pumpkin": { cofid: "13-326", fibreFdc: 168448, kind: "veg", note: "CoFID; yellow pumpkin and ash gourd mor/puli kuzhambu; fibre: USDA pumpkin" },
  "radish": { cofid: "13-331", fibreFdc: 168451, kind: "veg", note: "white mooli (CoFID); fibre: USDA oriental radish" },
  "ragi": { cofid: "11-016", fibreFdc: 169702, kind: "grain", note: "neither table has finger millet: foxtail millet flour stands in (CoFID; nearer ragi's protein and fat than USDA millet); fibre: USDA millet" },
  "ragi flour": { cofid: "11-016", fibreFdc: 169702, kind: "grain", note: "neither table has finger millet: foxtail millet flour stands in (CoFID; nearer ragi's protein and fat than USDA millet); fibre: USDA millet" },
  "raw banana": { cofid: "13-323", fibreFdc: 2710818, kind: "veg", note: "green plantain (CoFID); fibre: USDA underripe plantain" },
  "raw mango": { cofid: "13-273", fibreFdc: 169910, kind: "veg", note: "unripe green mango (CoFID); fibre: USDA mango" },
  "raw papaya": { cofid: "13-311", fibreFdc: 169926, kind: "veg", note: "unripe green papaya (CoFID); fibre: USDA papaya" },
  "rolled oats": { fdc: 2346396, kind: "grain", note: "whole grain rolled, old fashioned (USDA)" },
  "sangri": { fdc: 172425, kind: "pulse", note: "dried khejri pods and ker berries are in neither table; USDA moth bean stands in, dry weight" },
  "snake gourd": { cofid: "13-255", fibreFdc: 168414, kind: "veg", note: "CoFID; fibre: USDA towel gourd" },
  "tinda": { cofid: "13-256", fibreFdc: 168414, kind: "veg", note: "CoFID; fibre: USDA towel gourd" },
  "whole moong": { cofid: "13-096", fibreFdc: 174256, kind: "pulse", note: "whole mung beans, dried (CoFID); sprouts counted as the dry bean; fibre: USDA mung beans" },
  "yellow cucumber": { cofid: "13-523", kind: "veg", note: "dosakaya/Madras cucumber: cucumber (CoFID)" },
};

/** Every recipe name's food: the key's and the catalog's. */
export const FOODS: Record<string, RecipeFood> = { ...KEY_FOODS, ...CATALOG_FOODS };

let values: Map<string, IngredientValue> | null = null;
/** Every recipe name's values per 100 g, from its USDA or CoFID food (the bundled tables the app reads), by ingredientKey. */
export function recipeFoodValues(): Map<string, IngredientValue> {
  if (values) return values;
  const usda = new Map(usdaFoods().map((f) => [f.id, f])), cofid = new Map(cofidFoods().map((f) => [f.id, f]));
  values = new Map(Object.entries(FOODS).map(([name, f]) => {
    if (f.cofid) {
      const c = cofid.get(f.cofid), fb = f.fibreFdc ? usda.get(f.fibreFdc) : undefined;
      if (!c) throw new Error(`recipe foods: no CoFID food ${f.cofid} for ${name}`);
      if (f.fibreFdc && !fb) throw new Error(`recipe foods: no USDA food ${f.fibreFdc} for ${name}'s fibre`);
      if (c.noFibre && !fb) throw new Error(`recipe foods: CoFID ${c.id} gives no fibre and ${name} names no fibreFdc`);
      const per = c.noFibre && fb ? { ...c.per, fibre_g: fb.per.fibre_g } : c.per;
      return [ingredientKey(name), { name, per, source: `cofid:${c.id}`, food: c.noFibre && fb ? `${c.desc} (fibre: ${fb.desc})` : c.desc, at: "" }];
    }
    const u = usda.get(f.fdc!);
    if (!u) throw new Error(`recipe foods: no USDA food ${f.fdc} for ${name}`);
    return [ingredientKey(name), { name, per: u.per, source: `usda:${u.id}`, food: u.desc, at: "" }];
  }));
  return values;
}
