// The household measures (owner, 18 Dec: picked by the type of food, never by the family on a planned dish). No imports: the
// Week page uses them too, without the catalog behind core/nutrition.ts.

/** The household measures, each picked by the type of food (owner, 18 Dec): a katori (150 ml) for dal, sabzi, curd, raita or soup;
 *  a big bowl (300 ml) for rice, biryani, pulao, khichdi, noodles or pasta; a glass (250 ml) for milk, buttermilk, lassi or juice; a
 *  cup (200 ml) for chai or coffee; a piece; a tbsp or tsp. The model picks one for a dish; the family steps only the amount. */
export const MEASURES = ["piece", "katori", "big bowl", "glass", "cup", "tbsp", "tsp"] as const;
export type Measure = (typeof MEASURES)[number];
/** Millilitres in a volume measure; a piece has none. */
export const ML: Partial<Record<Measure, number>> = { katori: 150, "big bowl": 300, glass: 250, cup: 200, tbsp: 15, tsp: 5 };
/** The measures a dish's amount may be said in instead of its own (the add sheet's choice): the serving vessels (katori, cup,
 *  glass, big bowl) among themselves, a tbsp and a tsp between them; a piece never. */
export const MEASURE_GROUPS: readonly (readonly Measure[])[] = [["katori", "cup", "glass", "big bowl"], ["tbsp", "tsp"]];
export const measureChoices = (unit: Measure): readonly Measure[] => MEASURE_GROUPS.find((g) => g.includes(unit)) ?? [unit];
/** A portion's step (owner, 18 Dec): half a piece, a quarter of a katori, big bowl, glass or cup, one tbsp or tsp. */
export const stepOf = (unit: Measure | null | undefined): number => (!unit || unit === "piece" ? 0.5 : unit === "tbsp" || unit === "tsp" ? 1 : 0.25);
const PLURAL: Record<Measure, string> = { piece: "pieces", katori: "katoris", "big bowl": "big bowls", glass: "glasses", cup: "cups", tbsp: "tbsp", tsp: "tsp" };
/** The measure's word for a count: one or less "katori", more "katoris"; tbsp and tsp never change. A measure that is gone (a row
 *  still kept in a bowl) has none (review M2: never "undefined"). */
export const measureWord = (count: number | null | undefined, unit: Measure): string =>
  !Object.prototype.hasOwnProperty.call(PLURAL, unit) ? "" : typeof count === "number" && count > 1 ? PLURAL[unit] : unit;
/** A stored measure word as a measure, else null (a row kept in a measure that is gone reads as none). */
export const asMeasure = (v: unknown): Measure | null => ((MEASURES as readonly unknown[]).includes(v) ? (v as Measure) : null);

/** A count in one measure as a count in another; null when a piece would have to become a volume or back. */
export function convert(count: number, from: Measure, to: Measure): number | null {
  if (from === to) return count;
  const a = ML[from], b = ML[to];
  return a === undefined || b === undefined ? null : (count * a) / b;
}

/** The measure a dish's own name leads with, after its count ("One bowl tomato soup", "2 glasses buttermilk"): the family's words
 *  for how it is served (live run 14: "One bowl … soup" read as a big bowl, live run 13 a katori). "bowl", the measure's old name
 *  (150 ml, upgrades.ts 5.7.7), is a katori. `name`: lower case, its count already off. None: null. */
export function leadMeasure(name: string): Measure | null {
  const t = name.trim().toLowerCase().replace(/\s+/g, " ");
  for (const m of [...MEASURES].sort((a, b) => b.length - a.length)) if (new RegExp(`^${m}(?:e?s)?\\b`).test(t)) return m;
  return /^bowls?\b/.test(t) ? "katori" : null;
}
