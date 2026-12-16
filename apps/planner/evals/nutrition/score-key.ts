// Scoring the numbers read against the recipe key (recipes.ts): each dish's key numbers from its median grams, valued with the
// bundled USDA and INDB foods through the app's own sum (core/ingredients.ts usdaFoods + dishPer); a dish total is right within ±25% of the
// key's kcal and protein; and, per kind of ingredient (fat, grain, pulse, dairy, meat/fish/egg, vegetables), the model's grams over
// the key's, so a prompt line can say where the model writes lean or heavy. Code only, no model.
import { dishPer, indbFoods, ingredientKey, usdaFoods, type IngredientValue } from "../../server/core/ingredients";
import { convert, type Measure, type Numbers } from "../../server/core/nutrition";
import { FOODS, RECIPE_KEY, type DishKey, type Kind } from "./recipes";

export const KINDS: Kind[] = ["fat", "grain", "pulse", "dairy", "meat", "veg", "other"];
export const KIND_LABEL: Record<Kind, string> = { fat: "oil / fat", grain: "grain / flour", pulse: "dal / legume", dairy: "dairy", meat: "meat / fish / egg", veg: "vegetables / fruit", other: "sugar, nuts, seeds, coconut" };
/** A total within this share of the key's counts as right. */
export const KEY_TOLERANCE = 0.25;
/** The bar (owner, 16 Dec: the key replaces the hand-written bands): at least this share of the dishes scored within ±25% of the
 *  key, for kcal and for protein, on every run. Proposed from the fast tier's three runs on the ingredient path with the
 *  home-kitchen prompt (dish-numbers-20261216105328: kcal 73/71/69%, protein 71/67/58%), under them by about one to two dishes in
 *  45 and above every earlier path's runs on protein (whole-dish guess 38-47%, ingredient path before the prompt 36-53%); for the
 *  owner to set. */
export const KEY_BAR = { kcal: 0.65, protein: 0.55 } as const;

let values: Map<string, IngredientValue> | null = null;
/** The key names' values per 100 g, from their USDA or INDB foods (the bundled tables the app reads). */
export function keyValues(): Map<string, IngredientValue> {
  if (values) return values;
  const usda = new Map(usdaFoods().map((f) => [f.id, f])), indb = new Map(indbFoods().map((f) => [f.id, f]));
  values = new Map(Object.entries(FOODS).map(([name, f]) => {
    const u = f.indb ? indb.get(f.indb) : usda.get(f.fdc!);
    if (!u) throw new Error(`recipe key: no ${f.indb ? `INDB food ${f.indb}` : `USDA food ${f.fdc}`} for ${name}`);
    return [ingredientKey(name), { name, per: u.per, source: f.indb ? `indb:${u.id}` : `usda:${u.id}`, food: u.desc, at: "" }];
  }));
  return values;
}

const grams = (g: Record<string, number>) => Object.entries(g).map(([name, grams]) => ({ name, grams }));
/** One measure's numbers from key grams. */
export const keyNumbers = (g: Record<string, number>): Numbers => dishPer(grams(g), keyValues())!;
export const keyFor = (dish: string): DishKey | undefined => RECIPE_KEY.find((k) => k.dish.toLowerCase() === dish.trim().toLowerCase());

/** The kind of an ingredient as the model names it (generic American English, as the numbers prompt asks); key names classify
 *  by FOODS. Order matters: a fat before its source (coconut oil), coconut before dairy (coconut milk), pulses before grains
 *  (chickpea flour), the green beans and peas a vegetable. */
export function kindOf(name: string): Kind {
  const known = FOODS[name.trim().toLowerCase()];
  if (known) return known.kind;
  const n = ` ${name.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ")} `;
  const has = (re: RegExp) => re.test(n);
  if (has(/ (oil|ghee|butter|clarified|lard|shortening|vanaspati|margarine) /) && !has(/ (peanut|nut|cashew|almond) butter /)) return "fat";
  if (has(/ (coconut|copra) /)) return "other";
  if (has(/ (milk|yogurt|yoghurt|curd|curds|cream|paneer|cheese|khoa|khoya|buttermilk|whey|dahi) /)) return "dairy";
  if (has(/ (chicken|mutton|goat|lamb|beef|pork|meat|fish|carp|rohu|catla|mackerel|sardines?|salmon|tuna|seer|kingfish|pomfret|hilsa|tilapia|prawns?|shrimps?|crab|eggs?|egg whites?|yolks?) /)) return "meat";
  if (has(/ (green|snap|french|string|broad|runner|long|cluster|flat) (beans?|peas?) /) || has(/ (snow|sugar snap) peas? /)) return "veg";
  if (has(/ (dal|dhal|daal|lentils?|gram|chickpeas?|garbanzo|pigeon ?peas?|pigeonpeas|mung|moong|urad|mungo|beans?|split peas?|dried peas?|yellow peas?|white peas?|kidney|moth|rajma|besan|chana|chickpea|soy|soya|matki|vatana) /)) return "pulse";
  if (has(/ (rice|flour|wheat|semolina|sooji|suji|rava|poha|flattened|beaten|oats?|millet|sorghum|jowar|bajra|ragi|cornstarch|corn starch|tapioca|sago|vermicelli|bread|noodles?|pasta|maida|atta|grain|cornmeal|bulgur|barley|quinoa) /)) return "grain";
  if (has(/ (sugar|jaggery|honey|syrup|ketchup|peanuts?|cashews?|almonds?|walnuts?|pistachios?|nuts?|seeds?|sesame|poppy|raisins?|dates|tamarind|chocolate|cocoa) /)) return "other";
  if (has(/ (onions?|tomato(es)?|potato(es)?|carrots?|spinach|cauliflower|cabbage|peas|okra|eggplants?|brinjal|aubergine|gourd|drumsticks?|moringa|peppers?|capsicum|garlic|ginger|cucumbers?|mangos?|mangoes|bananas?|plantains?|pumpkin|squash|zucchini|yam|radish|beet(root)?|corn|leaves|fenugreek|coriander|cilantro|mint|mushrooms?|lemon|lime|pomegranate|vegetables?|shallots?|sweet potato|apple|fruit|greens|lettuce|celery|jackfruit|colocasia|taro|beans sprouts|sprouts|kokum|amla) /)) return "veg";
  return "other";
}

/** Grams per kind of one measure. */
export function gramsByKind(ings: readonly { name: string; grams: number }[], factor = 1): Record<Kind, number> {
  const out = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>;
  for (const g of ings) out[kindOf(g.name)] += g.grams * factor;
  return out;
}

export type KeyScore = { dish: string; measure: Measure; key: Numbers; range: { kcal: [number, number]; protein: [number, number] };
  got: { kcal: number; protein: number } | null; kcalOk: boolean; proteinOk: boolean; kcalPct: number | null; proteinPct: number | null;
  kinds: { key: Record<Kind, number>; got: Record<Kind, number> | null } };

/** One dish's answer against its key, in the key's measure: `unit` and `per` as the model answered (null: not answered or no
 *  numbers yet); `ingredients` its grams per its own unit, when it gave them (the old whole-dish call did not). */
export function scoreAgainstKey(dish: string, unit: Measure | null, per: { kcal: number; protein_g: number } | null, ingredients?: readonly { name: string; grams: number }[]): KeyScore | null {
  const k = keyFor(dish);
  if (!k) return null;
  const key = keyNumbers(k.median);
  const each = k.recipes.map((x) => keyNumbers(x.grams));
  const range = { kcal: [Math.min(...each.map((x) => x.kcal)), Math.max(...each.map((x) => x.kcal))] as [number, number],
    protein: [Math.min(...each.map((x) => x.protein_g)), Math.max(...each.map((x) => x.protein_g))] as [number, number] };
  const kinds = { key: gramsByKind(grams(k.median)), got: null as Record<Kind, number> | null };
  // Model units in one of the key's measure (as dishes.ts scorePortions): a piece against a volume does not convert.
  const f = unit ? convert(1, k.measure, unit) : null;
  if (!per || f === null) return { dish: k.dish, measure: k.measure, key, range, got: null, kcalOk: false, proteinOk: false, kcalPct: null, proteinPct: null, kinds };
  const got = { kcal: per.kcal * f, protein: per.protein_g * f };
  const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) + 0 : null);
  if (ingredients?.length) kinds.got = gramsByKind(ingredients, f);
  return { dish: k.dish, measure: k.measure, key, range, got: { kcal: Math.round(got.kcal), protein: Math.round(got.protein * 10) / 10 },
    kcalOk: Math.abs(got.kcal - key.kcal) <= KEY_TOLERANCE * key.kcal, proteinOk: Math.abs(got.protein - key.protein_g) <= KEY_TOLERANCE * key.protein_g,
    kcalPct: pct(got.kcal, key.kcal), proteinPct: pct(got.protein, key.protein_g), kinds };
}

/** A kind's grams counted in the bias only where the key has at least this many in the dish (so a pinch is no ratio). */
export const KIND_MIN_G = 3;
/** Per kind, across dishes where the key carries it: the median of the model's grams over the key's, the dishes counted, and
 *  the quartiles (a model that left the kind out counts 0). */
export function kindBias(scores: readonly (KeyScore | null)[]): Record<Kind, { n: number; median: number | null; q1: number | null; q3: number | null }> {
  const out = {} as Record<Kind, { n: number; median: number | null; q1: number | null; q3: number | null }>;
  for (const kind of KINDS) {
    const rs = scores.flatMap((s) => (s?.kinds.got && s.kinds.key[kind] >= KIND_MIN_G ? [s.kinds.got[kind] / s.kinds.key[kind]] : [])).sort((a, b) => a - b);
    const q = (p: number) => (rs.length ? Math.round(rs[Math.min(rs.length - 1, Math.floor(p * (rs.length - 1) + 0.5))] * 100) / 100 : null);
    out[kind] = { n: rs.length, median: rs.length ? Math.round(median(rs) * 100) / 100 : null, q1: q(0.25), q3: q(0.75) };
  }
  return out;
}
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** A run's summary against the key: dishes within ±25% for kcal and for protein, of those in the key. */
export function keySummary(scores: readonly (KeyScore | null)[]) {
  const s = scores.filter((x): x is KeyScore => !!x);
  return { n: s.length, kcal: s.filter((x) => x.kcalOk).length, protein: s.filter((x) => x.proteinOk).length, both: s.filter((x) => x.kcalOk && x.proteinOk).length };
}
/** A summary meets KEY_BAR: something scored, and the kcal and protein shares each at their bar. */
export const meetsKeyBar = (sum: { n: number; kcal: number; protein: number }) => sum.n > 0 && sum.kcal / sum.n >= KEY_BAR.kcal && sum.protein / sum.n >= KEY_BAR.protein;
/** The runs' mean kcal and protein shares: each run's share of its scored dishes, averaged over the runs (a run with nothing
 *  scored counts as 0). Nothing to average gives null. */
export function meanKeyShares(sums: readonly { n: number; kcal: number; protein: number }[]) {
  if (!sums.length) return null;
  const share = (x: number, n: number) => (n ? x / n : 0);
  return { runs: sums.length, kcal: sums.reduce((a, s) => a + share(s.kcal, s.n), 0) / sums.length, protein: sums.reduce((a, s) => a + share(s.protein, s.n), 0) / sums.length };
}
/** The bar is on the MEAN of the runs, not each run: run-to-run spread (one dish either side) should not fail an unchanged
 *  prompt. The mean kcal and protein shares each at KEY_BAR; no run fails. */
export const meetsKeyBarMean = (sums: readonly { n: number; kcal: number; protein: number }[]) => {
  const m = meanKeyShares(sums);
  return !!m && m.kcal >= KEY_BAR.kcal && m.protein >= KEY_BAR.protein;
};
/** The mean in words: "mean of 3 runs: kcal 68%, protein 57%". */
export const meanKeyLine = (sums: readonly { n: number; kcal: number; protein: number }[]) => {
  const m = meanKeyShares(sums);
  return m ? `mean of ${m.runs} run(s): kcal ${Math.round(m.kcal * 100)}%, protein ${Math.round(m.protein * 100)}%` : "no run scored";
};
/** The bar in words, for check names and reports. */
export const KEY_BAR_LINE = `kcal and protein each within ±${KEY_TOLERANCE * 100}% of the recipe key on ≥ ${Math.round(KEY_BAR.kcal * 100)}% / ≥ ${Math.round(KEY_BAR.protein * 100)}% of dishes`;
