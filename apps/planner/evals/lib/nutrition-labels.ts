// The labelled dish set for Eval 3's numbers accuracy (bun evals/eval-nutrition.ts --labels): 15 common Indian home dishes,
// each with reference numbers for ONE unit of our household measure (piece, bowl 150 ml, cup 200 ml), taken from Indian food
// composition data and scaled to that serving. Written by hand from the sources below, never from a model's answer.
//
// Sources (each row names its own code):
// - INDB: Indian Nutrient Databank (Vijayakumar, Jaacks et al., Current Developments in Nutrition, July 2024), the cooked-recipe
//   databank computed from IFCT 2017 (IFCT 2004 for gaps). Values read from INDB.xlsx at
//   https://github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB- (commit fbdb62b), by food_code: per 100 g of the cooked
//   recipe, or per the recipe's own serving unit (unit_serving_*) for countable items.
// - IFCT 2017: Indian Food Composition Tables 2017 (NIN), by food code, as published in the @ifct2017/compositions 2.0.9 package
//   (index.csv; energy given in kJ, converted at 4.184 kJ/kcal).
// - USDA FoodData Central portion weights, only where a gram weight per piece or per cup is needed (FDC id given).
//
// Grams per measure: a volume measure is turned into grams by the density stated on each row: cooked rice 158 g per 240 ml cup
// (USDA FDC 168878), so 132 g in our 200 ml cup; wet dishes (dal, curry, curd) 1 g/ml (assumed); dry cooked dishes (sabzi, poha,
// upma) at the cooked-rice density, 0.67 g/ml (assumed: no source gives these per volume). The density is the reference's
// largest uncertainty and is said on every row.
//
// `verified`: the composition values were read at the source named, for this dish. false: no source we could reach has this dish
// (a proxy recipe or numbers made here; the row's note says which); it stays for the owner to see and is reported apart.
import type { Measure, Numbers, PortionKind } from "../../server/core/nutrition";

export type NumbersLabel = { dish: string; kind: PortionKind; unit: Measure; /** The serving the reference was scaled to. */ serving: string;
  per: Numbers; source: string; verified: boolean; note?: string };

const n = (kcal: number, protein_g: number, carbs_g: number, fat_g: number, fibre_g: number): Numbers => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });
const INDB = "INDB (IFCT 2017 based) github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB- @fbdb62b, INDB.xlsx";

export const NUMBERS_LABELS: NumbersLabel[] = [
  { dish: "Phulka", kind: "bread", unit: "piece", serving: "1 chapati as INDB sizes it (~36 g)", per: n(72.8, 2.1, 12.8, 1.3, 2.3),
    source: `${INDB} ASC096 Chapati/Roti, unit_serving (per chapati)`, verified: true, note: "INDB's chapati; a home phulka is often a little smaller" },
  { dish: "Plain rice", kind: "rice", unit: "cup", serving: "200 ml cup = 132 g cooked (USDA FDC 168878: 158 g per 240 ml)", per: n(154.7, 3.4, 34.0, 0.2, 1.6),
    source: `${INDB} ASC113 Boiled rice (Uble chawal), per 100 g × 1.32`, verified: true },
  { dish: "Toor dal", kind: "dal_curry", unit: "bowl", serving: "150 ml bowl = 150 g (1 g/ml, assumed)", per: n(79.3, 3.1, 7.1, 4.1, 1.9),
    source: `${INDB} BFP172 Arhar with spinach (Arhar dal aur palak), per 100 g × 1.5`, verified: false,
    note: "a proxy: neither INDB (searched arhar, toor, tuvar, red gram, pigeon; only Arhar with spinach, Sambar, Khatti dal) nor IFCT 2017 (raw B021 Red gram dal only) has a plain cooked toor dal; these are toor dal with spinach" },
  { dish: "Moong dal", kind: "dal_curry", unit: "bowl", serving: "150 ml bowl = 150 g (1 g/ml, assumed)", per: n(75.0, 4.0, 8.9, 2.5, 1.8),
    source: `${INDB} ASC151 Washed moong dal (Dhuli moong ki dal), per 100 g × 1.5`, verified: true },
  { dish: "Rajma", kind: "dal_curry", unit: "bowl", serving: "150 ml bowl = 150 g (1 g/ml, assumed)", per: n(215.6, 8.9, 24.6, 8.7, 8.7),
    source: `${INDB} ASC165 Kidney bean curry (Rajmah curry), per 100 g × 1.5`, verified: true },
  { dish: "Chole", kind: "dal_curry", unit: "bowl", serving: "150 ml bowl = 150 g (1 g/ml, assumed)", per: n(102.9, 4.4, 11.4, 4.6, 1.7),
    source: `${INDB} BFP185 Kabuli channa curry, per 100 g × 1.5`, verified: true },
  { dish: "Paneer bhurji", kind: "dry_sabzi", unit: "bowl", serving: "150 ml bowl ≈ 135 g: 100 g paneer, 30 g onion and tomato, 5 g oil", per: n(315, 19.3, 15.0, 19.8, 0.6),
    source: "made here from IFCT 2017 L003 Paneer (1079 kJ, 18.86 g protein, 12.41 g carbs, 14.78 g fat per 100 g) plus 5 g oil and 30 g onion/tomato", verified: false,
    note: "neither INDB nor IFCT 2017 has paneer bhurji: the recipe split is this file's own, not a source's" },
  { dish: "Aloo gobi", kind: "dry_sabzi", unit: "bowl", serving: "150 ml bowl = 100 g (0.67 g/ml, assumed)", per: n(106.2, 1.9, 6.0, 8.1, 3.0),
    source: `${INDB} ASC171 Potato cauliflower (Aloo gobhi), per 100 g × 1.0`, verified: true },
  { dish: "Bhindi sabzi", kind: "dry_sabzi", unit: "bowl", serving: "150 ml bowl = 100 g (0.67 g/ml, assumed)", per: n(110.8, 1.8, 4.5, 9.3, 3.6),
    source: `${INDB} BFP269 Okra/Lady's fingers fry (Bhindi sabzi), per 100 g × 1.0`, verified: true },
  { dish: "Poha", kind: "one_dish", unit: "cup", serving: "200 ml cup = 133 g (0.67 g/ml, assumed)", per: n(391.7, 8.1, 46.6, 18.8, 4.9),
    source: `${INDB} BFP044 Poha, per 100 g × 1.33`, verified: true, note: "INDB's poha is oil-rich (14 g fat per 100 g)" },
  { dish: "Upma", kind: "one_dish", unit: "bowl", serving: "150 ml bowl = 100 g (0.67 g/ml, assumed)", per: n(147.9, 3.3, 16.3, 7.5, 3.2),
    source: `${INDB} BFP039 Semolina upma (Suji/Rava upma), per 100 g × 1.0`, verified: true },
  { dish: "Idli", kind: "pieces", unit: "piece", serving: "1 idli as INDB sizes it (~25 g)", per: n(34.5, 1.2, 7.1, 0.1, 0.6),
    source: `${INDB} ASC144 Idli, unit_serving (per idli)`, verified: true, note: "INDB's idli is small (~25 g); many homes make ~40 g" },
  { dish: "Plain dosa", kind: "pieces", unit: "piece", serving: "1 dosa as INDB sizes it (~36 g)", per: n(137.6, 3.7, 23.1, 3.0, 1.9),
    source: `${INDB} BFP148 Plain dosa, unit_serving (per dosa)`, verified: true, note: "INDB marks this recipe's serving unit as guessed" },
  { dish: "Curd", kind: "side", unit: "bowl", serving: "150 ml bowl = 150 g (1 g/ml, assumed)", per: n(90, 4.5, 4.5, 6.0, 0),
    source: "NIN Nutritive Value of Indian Foods, Curds (cow's milk): 60 kcal, 3 g protein, 4 g fat, 3 g carbs per 100 g, × 1.5; read at "
      + "mohanfoundation.org/calories_in_indianfood/Common_Foods/Milk_and_milk_products.asp", verified: false,
    note: "IFCT 2017 and INDB have no plain curd; the NIN values were read on a page that reproduces them without naming its source" },
  { dish: "Boiled egg", kind: "pieces", unit: "piece", serving: "1 egg = 50 g (USDA FDC 173424: 1 large hard-boiled = 50 g)", per: n(73.9, 6.7, 0, 5.3, 0),
    source: "IFCT 2017 M004 Egg, poultry, whole, boiled (618 kJ, 13.43 g protein, 10.54 g fat, 0 carbs, 0 fibre per 100 g) × 0.5", verified: true },
];
