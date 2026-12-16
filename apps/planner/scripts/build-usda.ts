// Builds server/core/usda-foods.tsv, the bundled USDA FoodData Central values the ingredient numbers read (core/ingredients.ts):
// every Foundation Foods and SR Legacy food, with its fdc id, its description and five values per 100 g (energy kcal, protein,
// carbohydrate, total fat, dietary fibre). Public domain (CC0). No network at plan time: the file is committed.
//
//   1. Download the CSV zips from https://fdc.nal.usda.gov/download-datasets into a fresh empty folder and unzip them:
//      FoodData_Central_foundation_food_csv_<date>.zip (one that holds food.csv and food_nutrient.csv: the 2026-10-29 zip
//      does not, the 2026-04-30 one does) and FoodData_Central_sr_legacy_food_csv_2018-04.zip.
//   2. bun scripts/build-usda.ts <foundation folder> <sr legacy folder>
//
// A value USDA leaves out: energy falls back to the Atwater factors (specific, then general), then 4/4/9 from the macros; fat to
// NLEA total fat; carbohydrate to the sum; fibre to AOAC 2011.25; a carbohydrate or fibre still missing is 0 (meat, fish, oil).
// A food with no protein or no energy at all is left out.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

/** One CSV line's fields (USDA quotes every field; a quote inside one is doubled). */
export function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function rows(file: string): Record<string, string>[] {
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  const head = csvFields(lines[0]);
  return lines.slice(1).map((l) => { const f = csvFields(l); return Object.fromEntries(head.map((h, i) => [h, f[i] ?? ""])); });
}

/** The nutrient ids read, in the order each value is tried. */
const IDS = { kcal: [1008, 2048, 2047], protein: [1003], fat: [1004, 1085], carbs: [1005, 1050], fibre: [1079, 2033] } as const;

function build(dir: string, keepIds: Set<string>): { id: string; desc: string; v: number[] }[] {
  const desc = new Map<string, string>();
  for (const r of rows(join(dir, "food.csv"))) if (keepIds.has(r.fdc_id)) desc.set(r.fdc_id, r.description.trim());
  const wanted = new Set<number>(Object.values(IDS).flat());
  const amounts = new Map<string, Map<number, number>>();
  for (const r of rows(join(dir, "food_nutrient.csv"))) {
    const n = Number(r.nutrient_id);
    if (!wanted.has(n) || !desc.has(r.fdc_id) || r.amount === "") continue;
    const a = Number(r.amount);
    if (!Number.isFinite(a)) continue;
    const m = amounts.get(r.fdc_id) ?? new Map<number, number>();
    m.set(n, a);
    amounts.set(r.fdc_id, m);
  }
  const out: { id: string; desc: string; v: number[] }[] = [];
  for (const [id, d] of desc) {
    const m = amounts.get(id);
    if (!m) continue;
    const first = (ids: readonly number[]) => { for (const x of ids) if (m.has(x)) return m.get(x)!; return null; };
    const protein = first(IDS.protein), fat = first(IDS.fat) ?? 0, carbs = first(IDS.carbs) ?? 0, fibre = first(IDS.fibre) ?? 0;
    if (protein === null) continue;
    const kcal = first(IDS.kcal) ?? (protein || fat || carbs ? 4 * protein + 4 * carbs + 9 * fat : null);
    if (kcal === null) continue;
    out.push({ id, desc: d, v: [kcal, protein, carbs, fat, fibre] });
  }
  return out;
}

if (import.meta.main) {
  const [foundation, sr] = process.argv.slice(2);
  if (!foundation || !sr) { console.error("usage: bun scripts/build-usda.ts <foundation folder> <sr legacy folder>"); process.exit(1); }
  const fIds = new Set(rows(join(foundation, "foundation_food.csv")).map((r) => r.fdc_id));
  const sIds = new Set(rows(join(sr, "sr_legacy_food.csv")).map((r) => r.fdc_id));
  const all = [...build(foundation, fIds), ...build(sr, sIds)];
  const r1 = (x: number) => String(Math.round(x * 10) / 10);
  const lines = all.map((x) => [x.id, x.desc.replace(/[\t\n]/g, " "), String(Math.round(x.v[0])), ...x.v.slice(1).map(r1)].join("\t"));
  const out = join(import.meta.dir, "..", "server", "core", "usda-foods.tsv");
  writeFileSync(out, `# USDA FoodData Central (public domain, CC0): Foundation Foods + SR Legacy, per 100 g. Built by scripts/build-usda.ts.\n# fdc_id\tdescription\tkcal\tprotein_g\tcarbs_g\tfat_g\tfibre_g\n${lines.join("\n")}\n`);
  console.log(`${fIds.size} foundation + ${sIds.size} sr legacy ids; ${all.length} foods kept; ${out}`);
}
