# Eval 3 (nutrition, labels) — 2026-12-15T10:52

numbers read on 15 labelled dishes (lib/nutrition-labels.ts), tier fast (google/gemini-3.1-flash-lite); spend $0.0021 (1 calls)

**Bar (median error ≤ 20% for kcal and protein, all rows): FAIL**

| median % error | kcal | protein_g | carbs_g | fat_g | fibre_g |
|---|---|---|---|---|---|
| all rows (15) | 30.2 | 25 | 50.4 | 19.2 | 38.8 |
| verified rows (13) | 31.8 | 25 | 57.8 | 20 | 38.2 |

| dish | verified | ref unit | model unit, kind | kcal ref / model | protein | carbs | fat | fibre | % error kcal, P, C, F, Fi |
|---|---|---|---|---|---|---|---|---|---|
| Phulka | yes | piece | piece, bread | 72.8 / 70 | 2.1 / 2.5 | 12.8 / 14 | 1.3 / 0.5 | 2.3 / 2 | 3.8, 19, 9.4, 61.5, 13 |
| Plain rice | yes | cup | cup, rice | 154.7 / 200 | 3.4 / 4 | 34 / 45 | 0.2 / 0.5 | 1.6 / 1 | 29.3, 17.6, 32.4, 150, 37.5 |
| Toor dal | yes | bowl | bowl, dal_curry | 79.3 / 120 | 3.1 / 7 | 7.1 / 18 | 4.1 / 3 | 1.9 / 4 | 51.3, 125.8, 153.5, 26.8, 110.5 |
| Moong dal | yes | bowl | bowl, dal_curry | 75 / 110 | 4 / 8 | 8.9 / 16 | 2.5 / 2 | 1.8 / 3 | 46.7, 100, 79.8, 20, 66.7 |
| Rajma | yes | bowl | bowl, dal_curry | 215.6 / 160 | 8.9 / 9 | 24.6 / 22 | 8.7 / 4 | 8.7 / 7 | 25.8, 1.1, 10.6, 54, 19.5 |
| Chole | yes | bowl | bowl, dal_curry | 102.9 / 180 | 4.4 / 8 | 11.4 / 25 | 4.6 / 5 | 1.7 / 8 | 74.9, 81.8, 119.3, 8.7, 370.6 |
| Paneer bhurji | no | bowl | bowl, dry_sabzi | 315 / 220 | 19.3 / 14 | 15 / 6 | 19.8 / 16 | 0.6 / 2 | 30.2, 27.5, 60, 19.2, 233.3 |
| Aloo gobi | yes | bowl | bowl, dry_sabzi | 106.2 / 140 | 1.9 / 3 | 6 / 15 | 8.1 / 8 | 3 / 4 | 31.8, 57.9, 150, 1.2, 33.3 |
| Bhindi sabzi | yes | bowl | bowl, dry_sabzi | 110.8 / 120 | 1.8 / 2 | 4.5 / 10 | 9.3 / 8 | 3.6 / 5 | 8.3, 11.1, 122.2, 14, 38.9 |
| Poha | yes | cup | cup, one_dish | 391.7 / 250 | 8.1 / 5 | 46.6 / 40 | 18.8 / 8 | 4.9 / 3 | 36.2, 38.3, 14.2, 57.4, 38.8 |
| Upma | yes | bowl | cup, one_dish | 147.9 / 195 | 3.3 / 4.5 | 16.3 / 28.5 | 7.5 / 6.8 | 3.2 / 3 | 31.8, 36.4, 74.8, 10, 6.3 |
| Idli | yes | piece | piece, pieces | 34.5 / 50 | 1.2 / 1.5 | 7.1 / 10 | 0.1 / 0.2 | 0.6 / 1 | 44.9, 25, 40.8, 100, 66.7 |
| Plain dosa | yes | piece | piece, bread | 137.6 / 120 | 3.7 / 3 | 23.1 / 20 | 3 / 3 | 1.9 / 2 | 12.8, 18.9, 13.4, 0, 5.3 |
| Curd | no | bowl | bowl, side | 90 / 90 | 4.5 / 5 | 4.5 / 6 | 6 / 5 | 0 / 0 | 0, 11.1, 33.3, 16.7, – |
| Boiled egg | yes | piece | piece, pieces | 73.9 / 75 | 6.7 / 6 | 0 / 0.5 | 5.3 / 5 | 0 / 0 | 1.5, 10.4, –, 5.7, – |
