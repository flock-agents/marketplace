// Plausible per-unit numbers and default portions for home-cooked Indian dishes: the dish-numbers eval's answer key, and the plan
// eval's "numbers plausible per dish" check. RANGES, not label values (the numbers source is changing; owner rejected INDB as the
// source): each band is wide enough for ordinary recipe variation (oil, ghee, coconut, dal-to-water) and narrow enough to catch a
// dal with twice the real protein or a dosa read as a bowl. Measures as the app's (core/nutrition.ts ML): bowl 150 ml, cup 200 ml,
// tbsp 15 ml; a piece is one of the dish as served.
//
// Sources, per row: IFCT 2017 (NIN, Indian Food Composition Tables) ingredient values put through a common home recipe at that
// serving, cross-checked against NIN's "Nutritive Value of Indian Foods" serving tables and USDA FoodData Central for the dairy,
// egg, meat and fish parts. Bands are ±30–40% around that estimate (wider for fried, coconut or ghee-heavy dishes). Hand-made by
// the eval, never read from the app.
import { convert, type Measure } from "../../server/core/nutrition";

export type Region = "North" | "South" | "East" | "West";
export type Diet = "veg" | "egg" | "nonveg";
export type Stage = "toddler" | "child" | "teen" | "adult" | "elder";
export const STAGES: Stage[] = ["toddler", "child", "teen", "adult", "elder"];
type Band = [number, number];

/** Default portion bands per stage, by the kind of serving (in the row's unit). */
const PORTION: Record<string, Record<Stage, Band>> = {
  small: { toddler: [0.5, 2], child: [1, 4], teen: [2, 6], adult: [2, 6], elder: [1, 4] },          // idli, dhokla
  bread: { toddler: [0.5, 1.5], child: [1, 3], teen: [2, 5], adult: [2, 5], elder: [1, 4] },        // phulka, luchi, bhakri, thepla
  heavy: { toddler: [0.25, 1], child: [0.5, 2], teen: [1, 3], adult: [1, 3], elder: [0.5, 2.5] },   // dosa, stuffed paratha
  egg: { toddler: [0.5, 1], child: [0.5, 2], teen: [1, 3], adult: [1, 3], elder: [0.5, 2] },
  main: { toddler: [0.25, 1], child: [0.5, 1.5], teen: [1, 2.5], adult: [1, 2.5], elder: [0.5, 2] }, // rice, khichdi, poha, biryani
  side: { toddler: [0.25, 0.75], child: [0.25, 1], teen: [0.5, 2], adult: [0.5, 2], elder: [0.5, 1.5] }, // dal, sambar, curry, sabzi
  condiment: { toddler: [0.5, 2], child: [1, 3], teen: [1, 5], adult: [1, 5], elder: [1, 4] },     // chutney (tbsp)
};

export type DishRange = { dish: string; region: Region | "All"; diet: Diet; unit: Measure; kcal: Band; protein: Band; portion: keyof typeof PORTION;
  /** Words a planned dish name must hold (all of one list) to be checked against this row in the plan eval. */ words: string[][]; source: string };
const r = (dish: string, region: DishRange["region"], diet: Diet, unit: Measure, kcal: Band, protein: Band, portion: DishRange["portion"], source: string, words?: string[][]): DishRange =>
  ({ dish, region, diet, unit, kcal, protein, portion, source, words: words ?? [dish.toLowerCase().split(/\s+/)] });

export const RANGES: DishRange[] = [
  // South
  r("Idli", "South", "veg", "piece", [35, 75], [1.5, 3.2], "small", "IFCT: parboiled rice + black gram dal, ~40 g piece; NIN ~58 kcal", [["idli"]]),
  r("Plain dosa", "South", "veg", "piece", [90, 200], [2, 5], "heavy", "IFCT: rice + urad batter ~60 g + 1 tsp oil", [["dosa"]]),
  r("Sambar", "South", "veg", "bowl", [70, 180], [3, 8], "side", "IFCT: toor dal ~20 g + vegetables + tamarind, 150 ml", [["sambar"]]),
  r("Rasam", "South", "veg", "bowl", [25, 90], [0.5, 3], "side", "IFCT: tamarind-tomato broth, ~5 g dal, 150 ml", [["rasam"]]),
  r("Coconut chutney", "South", "veg", "tbsp", [15, 55], [0.2, 1.2], "condiment", "IFCT: fresh coconut + roasted gram, 15 ml", [["coconut", "chutney"]]),
  r("Ven pongal", "South", "veg", "bowl", [180, 320], [4, 9], "main", "IFCT: rice + moong dal 3:1 with ghee, 150 ml", [["pongal"]]),
  r("Rava upma", "South", "veg", "bowl", [150, 280], [3, 7], "main", "IFCT: semolina ~35 g + oil + vegetables, 150 ml", [["upma"]]),
  r("Curd rice", "South", "veg", "bowl", [150, 280], [3.5, 8], "main", "IFCT rice + USDA whole-milk yogurt, 150 ml", [["curd", "rice"]]),
  r("Lemon rice", "South", "veg", "bowl", [180, 320], [3, 6], "main", "IFCT: cooked rice + oil + peanuts, 150 ml", [["lemon", "rice"]]),
  r("Avial", "South", "veg", "bowl", [100, 220], [2, 5], "side", "IFCT: mixed vegetables + coconut + curd + coconut oil, 150 ml", [["avial"]]),
  r("Meen kuzhambu", "South", "nonveg", "bowl", [150, 320], [12, 25], "side", "USDA fish (~70 g) + IFCT tamarind-coconut gravy, 150 ml", [["meen", "kuzhambu"], ["fish", "kuzhambu"]]),
  r("Chicken chettinad", "South", "nonveg", "bowl", [200, 400], [15, 30], "side", "USDA chicken (~80 g) + IFCT coconut-spice gravy, 150 ml", [["chettinad"]]),
  // North
  r("Phulka", "North", "veg", "piece", [60, 110], [2, 4], "bread", "IFCT: whole-wheat atta ~25–30 g, no ghee; NIN chapati ~80 kcal", [["phulka"], ["roti"], ["chapati"], ["ruti"]]),
  r("Aloo paratha", "North", "veg", "piece", [180, 330], [4, 8], "heavy", "IFCT: atta ~50 g + potato filling + 1–2 tsp ghee", [["aloo", "paratha"]]),
  r("Dal tadka", "North", "veg", "bowl", [100, 220], [5, 11], "side", "IFCT: toor/moong dal ~30 g raw + ghee tadka, 150 ml", [["dal", "tadka"], ["moong", "dal"], ["toor", "dal"], ["masoor", "dal"]]),
  r("Rajma", "North", "veg", "bowl", [140, 280], [6, 13], "side", "IFCT: kidney beans ~35 g raw + onion-tomato gravy, 150 ml", [["rajma"]]),
  r("Chole", "North", "veg", "bowl", [160, 300], [6, 12], "side", "IFCT: chickpeas ~35 g raw + gravy + oil, 150 ml", [["chole"], ["chana", "masala"]]),
  r("Palak paneer", "North", "veg", "bowl", [180, 350], [8, 16], "side", "IFCT spinach + USDA paneer (~50 g), 150 ml", [["palak", "paneer"]]),
  r("Paneer bhurji", "North", "veg", "bowl", [200, 400], [12, 24], "side", "USDA paneer ~80–100 g + onion-tomato + oil, 150 ml", [["paneer", "bhurji"]]),
  r("Dal makhani", "North", "veg", "bowl", [180, 350], [6, 12], "side", "IFCT: whole urad + rajma ~30 g + butter/cream, 150 ml", [["dal", "makhani"]]),
  r("Kadhi", "North", "veg", "bowl", [90, 200], [3, 7], "side", "IFCT: curd + besan ~10 g, tempered, 150 ml", [["kadhi"]]),
  r("Aloo gobi", "North", "veg", "bowl", [100, 220], [2, 5], "side", "IFCT: potato + cauliflower + oil, 150 ml", [["aloo", "gobi"]]),
  r("Vegetable khichdi", "North", "veg", "bowl", [150, 280], [5, 10], "main", "IFCT: rice + moong dal 2:1 + ghee, 150 ml", [["khichdi"], ["khichuri"]]),
  r("Butter chicken", "North", "nonveg", "bowl", [250, 450], [18, 32], "side", "USDA chicken (~90 g) + butter-cream gravy, 150 ml", [["butter", "chicken"]]),
  r("Mutton rogan josh", "North", "nonveg", "bowl", [230, 420], [18, 30], "side", "USDA goat/lamb (~90 g) + oil gravy, 150 ml", [["rogan", "josh"], ["mutton", "curry"]]),
  // East
  r("Maacher jhol", "East", "nonveg", "bowl", [140, 300], [12, 24], "side", "USDA rohu/carp (~80 g) + mustard-oil vegetable broth, 150 ml", [["maacher", "jhol"], ["fish", "curry"]]),
  r("Shukto", "East", "veg", "bowl", [90, 200], [2, 5], "side", "IFCT: bitter gourd, raw banana, brinjal, milk, mustard paste, 150 ml", [["shukto"]]),
  r("Aloo posto", "East", "veg", "bowl", [150, 300], [3, 7], "side", "IFCT: potato + poppy-seed paste + mustard oil, 150 ml", [["posto"]]),
  r("Luchi", "East", "veg", "piece", [70, 140], [1.5, 3], "bread", "IFCT: maida ~20 g, deep-fried", [["luchi"], ["poori"], ["puri"]]),
  r("Kosha mangsho", "East", "nonveg", "bowl", [260, 460], [18, 30], "side", "USDA goat (~100 g) slow-cooked in mustard oil, 150 ml", [["kosha", "mangsho"]]),
  r("Dim er dalna", "East", "egg", "bowl", [150, 300], [6, 15], "side", "USDA egg (1–2) + potato + gravy, 150 ml", [["dim"], ["egg", "curry"]]),
  r("Ghugni", "East", "veg", "bowl", [160, 280], [7, 12], "side", "IFCT: dried yellow peas ~40 g raw + spices, 150 ml", [["ghugni"]]),
  r("Cholar dal", "East", "veg", "bowl", [150, 280], [6, 12], "side", "IFCT: Bengal gram dal ~30 g raw + coconut + ghee, 150 ml", [["cholar", "dal"]]),
  // West
  r("Poha", "West", "veg", "bowl", [150, 280], [2.5, 6], "main", "IFCT: flattened rice ~40 g + oil + peanuts, 150 ml", [["poha"]]),
  r("Khaman dhokla", "West", "veg", "piece", [40, 100], [1.5, 4], "small", "IFCT: besan, steamed, ~35 g piece", [["dhokla"]]),
  r("Methi thepla", "West", "veg", "piece", [90, 170], [2.5, 5], "bread", "IFCT: atta + besan ~30 g + methi + oil", [["thepla"]]),
  r("Jowar bhakri", "West", "veg", "piece", [90, 170], [2.5, 5], "bread", "IFCT: jowar flour ~35 g", [["bhakri"]]),
  r("Matki usal", "West", "veg", "bowl", [150, 280], [7, 13], "side", "IFCT: sprouted moth beans ~40 g + coconut-onion masala, 150 ml", [["usal"]]),
  r("Pithla", "West", "veg", "bowl", [120, 250], [6, 12], "side", "IFCT: besan ~30 g cooked with oil, 150 ml", [["pithla"]]),
  r("Sabudana khichdi", "West", "veg", "bowl", [200, 380], [2, 6], "main", "IFCT: sago ~50 g + peanuts + ghee, 150 ml", [["sabudana"], ["sabudana", "khichdi"]]),
  r("Egg bhurji", "West", "egg", "bowl", [150, 340], [10, 20], "side", "USDA egg (2–3) + onion-tomato + oil, 150 ml", [["egg", "bhurji"], ["anda", "bhurji"]]),
  // Everywhere
  r("Steamed rice", "All", "veg", "bowl", [150, 230], [2.5, 5], "main", "IFCT: raw rice ~45 g cooked, 150 ml", [["rice"]]),
  r("Chicken biryani", "All", "nonveg", "bowl", [220, 420], [10, 22], "main", "IFCT rice + USDA chicken (~50 g) + ghee, 150 ml", [["biryani"]]),
  r("Boiled egg", "All", "egg", "piece", [65, 85], [5.5, 7], "egg", "USDA large egg ~50 g edible: 72 kcal, 6.3 g protein", [["boiled", "egg"]]),
  r("Plain curd", "All", "veg", "bowl", [70, 150], [4, 8], "side", "USDA whole-milk yogurt ~150 g: ~90 kcal, 5 g protein", [["curd"], ["dahi"]]),
];

export const portionBand = (row: DishRange, stage: Stage): Band => PORTION[row.portion][stage];

/** The range row a planned dish name falls under: the row whose word list is all in the name, most words first (so "curd rice"
 *  is not "curd", "dal makhani" not "dal tadka"); null when none. */
export function rangeFor(name: string): DishRange | null {
  const exact = RANGES.find((x) => x.dish.toLowerCase() === name.trim().toLowerCase());
  if (exact) return exact;
  const list = name.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  const words = new Set(list), head = list.at(-1) ?? "";
  // The dish's last word says what it is ("Moong dal chilla" is a chilla, not a dal): a row matches only when its words hold it (round 8).
  let best: { row: DishRange; n: number } | null = null;
  for (const row of RANGES) for (const ws of row.words) if (ws.every((w) => words.has(w)) && ws.includes(head) && (!best || ws.length > best.n)) best = { row, n: ws.length };
  return best?.row ?? null;
}

const inBand = (x: number, b: Band) => x >= b[0] && x <= b[1];

/** One dish's numbers against its row: in the row's unit (a volume converts through ml; a piece against a volume does not and
 *  fails as a unit mismatch). Per-unit kcal and protein, and each stage's default portion when given. */
export function scoreNumbers(row: DishRange, got: { unit: Measure; kcal: number; protein_g: number }, portions: Partial<Record<Stage, number>> = {}) {
  const per = convert(1, row.unit, got.unit); // model units in one of the row's
  if (per === null) return { unitOk: false, kcalOk: false, proteinOk: false, kcal: null, protein: null, portions: {} as Record<string, { count: number; ok: boolean } | null>, order: [] as string[] };
  const kcal = got.kcal * per, protein = got.protein_g * per;
  const inRow: Partial<Record<Stage, number>> = {};
  const out: Record<string, { count: number; ok: boolean } | null> = {};
  for (const s of STAGES) {
    const c = portions[s];
    if (c === undefined) { out[s] = null; continue; }
    const n = convert(c, got.unit, row.unit)!;
    inRow[s] = n;
    out[s] = { count: Math.round(n * 100) / 100, ok: inBand(n, portionBand(row, s)) };
  }
  // Stage order: a toddler no more than a child, a child no more than an adult or a teen.
  const order: string[] = [];
  const le = (a: Stage, b: Stage) => { if (inRow[a] !== undefined && inRow[b] !== undefined && inRow[a]! > inRow[b]!) order.push(`${a} ${inRow[a]} > ${b} ${inRow[b]}`); };
  le("toddler", "child"); le("child", "adult"); le("child", "teen");
  return { unitOk: true, kcalOk: inBand(kcal, row.kcal), proteinOk: inBand(protein, row.protein), kcal: Math.round(kcal), protein: Math.round(protein * 10) / 10, portions: out, order };
}
