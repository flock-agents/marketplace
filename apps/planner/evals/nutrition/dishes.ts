// The dish evals' 45 home-cooked Indian dishes (North, South, East and West; veg, egg, non-veg): what each is served in, which
// names a planned dish may go by, and the default portion bands per life stage. The numbers' bar is the recipe key (owner, 16
// Dec: recipes.ts, scored by score-key.ts), which has one entry per dish here in the same measure; the hand-written kcal and
// protein bands this file used to hold are gone. Measures as the app's (core/nutrition.ts ML): bowl 150 ml, cup 200 ml, tbsp
// 15 ml; a piece is one of the dish as served.
import { convert, type Measure } from "../../server/core/nutrition";

export type Region = "North" | "South" | "East" | "West";
export type Diet = "veg" | "egg" | "nonveg";
export type Stage = "toddler" | "child" | "teen" | "adult" | "elder";
export const STAGES: Stage[] = ["toddler", "child", "teen", "adult", "elder"];
type Band = [number, number];

/** Default portion bands per stage, by the kind of serving (in the dish's unit). */
const PORTION: Record<string, Record<Stage, Band>> = {
  small: { toddler: [0.5, 2], child: [1, 4], teen: [2, 6], adult: [2, 6], elder: [1, 4] },          // idli, dhokla
  bread: { toddler: [0.5, 1.5], child: [1, 3], teen: [2, 5], adult: [2, 5], elder: [1, 4] },        // phulka, luchi, bhakri, thepla
  heavy: { toddler: [0.25, 1], child: [0.5, 2], teen: [1, 3], adult: [1, 3], elder: [0.5, 2.5] },   // dosa, stuffed paratha
  egg: { toddler: [0.5, 1], child: [0.5, 2], teen: [1, 3], adult: [1, 3], elder: [0.5, 2] },
  main: { toddler: [0.25, 1], child: [0.5, 1.5], teen: [1, 2.5], adult: [1, 2.5], elder: [0.5, 2] }, // rice, khichdi, poha, biryani
  side: { toddler: [0.25, 0.75], child: [0.25, 1], teen: [0.5, 2], adult: [0.5, 2], elder: [0.5, 1.5] }, // dal, sambar, curry, sabzi
  condiment: { toddler: [0.5, 2], child: [1, 3], teen: [1, 5], adult: [1, 5], elder: [1, 4] },     // chutney (tbsp)
};

export type Dish = { dish: string; region: Region | "All"; diet: Diet; unit: Measure; portion: keyof typeof PORTION;
  /** Words a planned dish name must hold (all of one list) to be scored as this dish in the plan eval. */ words: string[][] };
const r = (dish: string, region: Dish["region"], diet: Diet, unit: Measure, portion: Dish["portion"], words?: string[][]): Dish =>
  ({ dish, region, diet, unit, portion, words: words ?? [dish.toLowerCase().split(/\s+/)] });

export const DISHES: Dish[] = [
  // South
  r("Idli", "South", "veg", "piece", "small", [["idli"]]),
  r("Plain dosa", "South", "veg", "piece", "heavy", [["dosa"]]),
  r("Sambar", "South", "veg", "bowl", "side", [["sambar"]]),
  r("Rasam", "South", "veg", "bowl", "side", [["rasam"]]),
  r("Coconut chutney", "South", "veg", "tbsp", "condiment", [["coconut", "chutney"]]),
  r("Ven pongal", "South", "veg", "bowl", "main", [["pongal"]]),
  r("Rava upma", "South", "veg", "bowl", "main", [["upma"]]),
  r("Curd rice", "South", "veg", "bowl", "main", [["curd", "rice"]]),
  r("Lemon rice", "South", "veg", "bowl", "main", [["lemon", "rice"]]),
  r("Avial", "South", "veg", "bowl", "side", [["avial"]]),
  r("Meen kuzhambu", "South", "nonveg", "bowl", "side", [["meen", "kuzhambu"], ["fish", "kuzhambu"]]),
  r("Chicken chettinad", "South", "nonveg", "bowl", "side", [["chettinad"]]),
  // North
  r("Phulka", "North", "veg", "piece", "bread", [["phulka"], ["roti"], ["chapati"], ["ruti"]]),
  r("Aloo paratha", "North", "veg", "piece", "heavy", [["aloo", "paratha"]]),
  r("Dal tadka", "North", "veg", "bowl", "side", [["dal", "tadka"], ["moong", "dal"], ["toor", "dal"], ["masoor", "dal"]]),
  r("Rajma", "North", "veg", "bowl", "side", [["rajma"]]),
  r("Chole", "North", "veg", "bowl", "side", [["chole"], ["chana", "masala"]]),
  r("Palak paneer", "North", "veg", "bowl", "side", [["palak", "paneer"]]),
  r("Paneer bhurji", "North", "veg", "bowl", "side", [["paneer", "bhurji"]]),
  r("Dal makhani", "North", "veg", "bowl", "side", [["dal", "makhani"]]),
  r("Kadhi", "North", "veg", "bowl", "side", [["kadhi"]]),
  r("Aloo gobi", "North", "veg", "bowl", "side", [["aloo", "gobi"]]),
  r("Vegetable khichdi", "North", "veg", "bowl", "main", [["khichdi"], ["khichuri"]]),
  r("Butter chicken", "North", "nonveg", "bowl", "side", [["butter", "chicken"]]),
  r("Mutton rogan josh", "North", "nonveg", "bowl", "side", [["rogan", "josh"], ["mutton", "curry"]]),
  // East
  r("Maacher jhol", "East", "nonveg", "bowl", "side", [["maacher", "jhol"], ["fish", "curry"]]),
  r("Shukto", "East", "veg", "bowl", "side", [["shukto"]]),
  r("Aloo posto", "East", "veg", "bowl", "side", [["posto"]]),
  r("Luchi", "East", "veg", "piece", "bread", [["luchi"], ["poori"], ["puri"]]),
  r("Kosha mangsho", "East", "nonveg", "bowl", "side", [["kosha", "mangsho"]]),
  r("Dim er dalna", "East", "egg", "bowl", "side", [["dim"], ["egg", "curry"]]),
  r("Ghugni", "East", "veg", "bowl", "side", [["ghugni"]]),
  r("Cholar dal", "East", "veg", "bowl", "side", [["cholar", "dal"]]),
  // West
  r("Poha", "West", "veg", "bowl", "main", [["poha"]]),
  r("Khaman dhokla", "West", "veg", "piece", "small", [["dhokla"]]),
  r("Methi thepla", "West", "veg", "piece", "bread", [["thepla"]]),
  r("Jowar bhakri", "West", "veg", "piece", "bread", [["bhakri"]]),
  r("Matki usal", "West", "veg", "bowl", "side", [["usal"]]),
  r("Pithla", "West", "veg", "bowl", "side", [["pithla"]]),
  r("Sabudana khichdi", "West", "veg", "bowl", "main", [["sabudana"], ["sabudana", "khichdi"]]),
  r("Egg bhurji", "West", "egg", "bowl", "side", [["egg", "bhurji"], ["anda", "bhurji"]]),
  // Everywhere
  r("Steamed rice", "All", "veg", "bowl", "main", [["rice"]]),
  r("Chicken biryani", "All", "nonveg", "bowl", "main", [["biryani"]]),
  r("Boiled egg", "All", "egg", "piece", "egg", [["boiled", "egg"]]),
  r("Plain curd", "All", "veg", "bowl", "side", [["curd"], ["dahi"]]),
  // The dish's last word says what it is ("Moong dal chilla" is a chilla, not a dal): a row matches only when its words hold it (round 8).
  // Stage order: a toddler no more than a child, a child no more than an adult or a teen.
];

export const portionBand = (row: Dish, stage: Stage): Band => PORTION[row.portion][stage];

/** The dish a planned dish name falls under: the row whose word list is all in the name, most words first (so "curd rice" is
 *  not "curd", "dal makhani" not "dal tadka"); null when none. */
export function dishFor(name: string): Dish | null {
  const exact = DISHES.find((x) => x.dish.toLowerCase() === name.trim().toLowerCase());
  if (exact) return exact;
  const list = name.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  const words = new Set(list), head = list.at(-1) ?? "";
  // The dish's last word says what it is ("Moong dal chilla" is a chilla, not a dal): a row matches only when its words hold it (round 8).
  let best: { row: Dish; n: number } | null = null;
  for (const row of DISHES) for (const ws of row.words) if (ws.every((w) => words.has(w)) && ws.includes(head) && (!best || ws.length > best.n)) best = { row, n: ws.length };
  return best?.row ?? null;
}

const inBand = (x: number, b: Band) => x >= b[0] && x <= b[1];

/** One dish's default portions per stage: the answer's unit convertible to the dish's (a volume converts through ml; a piece
 *  against a volume does not and fails as a unit miss), each stage's count in its band, and the stages in order. */
export function scorePortions(row: Dish, unit: Measure, portions: Partial<Record<Stage, number>> = {}) {
  if (convert(1, row.unit, unit) === null) return { unitOk: false, portions: {} as Record<string, { count: number; ok: boolean } | null>, order: [] as string[] };
  const inRow: Partial<Record<Stage, number>> = {};
  const out: Record<string, { count: number; ok: boolean } | null> = {};
  for (const s of STAGES) {
    const c = portions[s];
    if (c === undefined) { out[s] = null; continue; }
    const n = convert(c, unit, row.unit)!;
    inRow[s] = n;
    out[s] = { count: Math.round(n * 100) / 100, ok: inBand(n, portionBand(row, s)) };
  }
  // Stage order: a toddler no more than a child, a child no more than an adult or a teen.
  const order: string[] = [];
  const le = (a: Stage, b: Stage) => { if (inRow[a] !== undefined && inRow[b] !== undefined && inRow[a]! > inRow[b]!) order.push(`${a} ${inRow[a]} > ${b} ${inRow[b]}`); };
  le("toddler", "child"); le("child", "adult"); le("child", "teen");
  return { unitOk: true, portions: out, order };
}
