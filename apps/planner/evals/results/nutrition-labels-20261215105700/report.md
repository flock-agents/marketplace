# Eval 3 (nutrition, labels) — 2026-12-15T10:57

numbers read on 15 labelled dishes (lib/nutrition-labels.ts), tier fast (google/gemini-3.1-flash-lite); spend $0.0021 (1 calls)

**Bar (median error ≤ 20% for kcal and protein, all rows): FAIL** (15 of 15 scored; a row not scored counts as an infinite error)

Left out of a nutrient's median (reference 0, no % error): Curd fibre_g, Boiled egg carbs_g, Boiled egg fibre_g.

| median % error | kcal | protein_g | carbs_g | fat_g | fibre_g |
|---|---|---|---|---|---|
| all rows (15, 15 scored) | 30.2 | 27.5 | 64.5 | 19.2 | 47.4 |
| verified rows (12, 12 scored) | 30.6 | 27.7 | 69 | 25.2 | 38.8 |

| dish | verified | ref unit | model unit, kind | kcal ref / model | protein | carbs | fat | fibre | % error kcal, P, C, F, Fi |
|---|---|---|---|---|---|---|---|---|---|
| Phulka | yes | piece | piece, bread | 72.8 / 70 | 2.1 / 2.5 | 12.8 / 14 | 1.3 / 0.5 | 2.3 / 2 | 3.8, 19, 9.4, 61.5, 13 |
| Plain rice | yes | cup | cup, rice | 154.7 / 200 | 3.4 / 4 | 34 / 45 | 0.2 / 0.5 | 1.6 / 0.6 | 29.3, 17.6, 32.4, 150, 62.5 |
| Toor dal | no | bowl | bowl, dal_curry | 79.3 / 150 | 3.1 / 8 | 7.1 / 22 | 4.1 / 4 | 1.9 / 5 | 89.2, 158.1, 209.9, 2.4, 163.2 |
| Moong dal | yes | bowl | bowl, dal_curry | 75 / 130 | 4 / 9 | 8.9 / 20 | 2.5 / 2 | 1.8 / 6 | 73.3, 125, 124.7, 20, 233.3 |
| Rajma | yes | bowl | bowl, dal_curry | 215.6 / 180 | 8.9 / 9 | 24.6 / 28 | 8.7 / 4 | 8.7 / 8 | 16.5, 1.1, 13.8, 54, 8 |
| Chole | yes | bowl | bowl, dal_curry | 102.9 / 200 | 4.4 / 8 | 11.4 / 30 | 4.6 / 6 | 1.7 / 9 | 94.4, 81.8, 163.2, 30.4, 429.4 |
| Paneer bhurji | no | bowl | bowl, dry_sabzi | 315 / 220 | 19.3 / 14 | 15 / 6 | 19.8 / 16 | 0.6 / 2 | 30.2, 27.5, 60, 19.2, 233.3 |
| Aloo gobi | yes | bowl | bowl, dry_sabzi | 106.2 / 140 | 1.9 / 3 | 6 / 18 | 8.1 / 7 | 3 / 4 | 31.8, 57.9, 200, 13.6, 33.3 |
| Bhindi sabzi | yes | bowl | bowl, dry_sabzi | 110.8 / 120 | 1.8 / 2 | 4.5 / 10 | 9.3 / 8 | 3.6 / 4 | 8.3, 11.1, 122.2, 14, 11.1 |
| Poha | yes | cup | cup, one_dish | 391.7 / 250 | 8.1 / 5 | 46.6 / 40 | 18.8 / 8 | 4.9 / 3 | 36.2, 38.3, 14.2, 57.4, 38.8 |
| Upma | yes | bowl | cup, one_dish | 147.9 / 210 | 3.3 / 4.5 | 16.3 / 31.5 | 7.5 / 6.8 | 3.2 / 3 | 42, 36.4, 93.3, 10, 6.3 |
| Idli | yes | piece | piece, pieces | 34.5 / 60 | 1.2 / 2 | 7.1 / 12 | 0.1 / 0.5 | 0.6 / 1 | 73.9, 66.7, 69, 400, 66.7 |
| Plain dosa | yes | piece | piece, pieces | 137.6 / 120 | 3.7 / 3 | 23.1 / 20 | 3 / 3 | 1.9 / 1 | 12.8, 18.9, 13.4, 0, 47.4 |
| Curd | no | bowl | bowl, side | 90 / 90 | 4.5 / 5 | 4.5 / 6 | 6 / 5 | 0 / 0 | 0, 11.1, 33.3, 16.7, – |
| Boiled egg | yes | piece | piece, pieces | 73.9 / 75 | 6.7 / 6 | 0 / 0.5 | 5.3 / 5 | 0 / 0 | 1.5, 10.4, –, 5.7, – |
