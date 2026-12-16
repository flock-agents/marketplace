// Builds server/core/indb-foods.tsv, the bundled Indian ingredient values the ingredient numbers read (core/ingredients.ts) offers
// beside the USDA set (owner, 16 Dec: "Just use the ingredient macros from that repo"): the ingredient level of the Indian Nutrient
// Databank (INDB; Vijayakumar et al. 2024, Curr Dev Nutr 8:103790, github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-), five
// values per 100 g edible portion (energy kcal, protein, carbohydrate, total fat, dietary fibre), never its recipes.
//
// INDB's ingredient level is IFCT 2017 (ICMR-NIN, Longvah et al.) first, then UK CoFID 2021 for the ingredients IFCT lacks, then
// USDA. The INDB repo ships the CoFID rows (UK_fct.xlsx) but not IFCT itself (its README: request it from NIN), so the IFCT 2017
// values come from the open digitised tables (@ifct2017/compositions, MIT, the data of ifct2017.github.io), under the same food
// codes INDB uses. INDB's own USDA rows are left out: the bundled USDA set (usda-foods.tsv) already holds them. Each row's `also`
// names: the English and Hindi names IFCT gives, and the names INDB's recipes call the ingredient by (recipes.xlsx), so code finds
// "toor dal" or "besan" by its words.
//
//   1. Into a fresh empty folder: the INDB repo's UK_fct.xlsx and recipes.xlsx, and npm's @ifct2017/compositions tarball unpacked
//      (its index.csv).
//   2. bun scripts/build-indb.ts <folder with UK_fct.xlsx and recipes.xlsx> <folder with index.csv>
//
// Energy: IFCT states it in kJ (÷ 4.184); a value missing, or far from 4/4/9/2 kcal a gram of protein, carbohydrate, fat and fibre
// (a misprint: chicken leg 1605 kJ), is that sum. CoFID "Tr" (trace) is 0 and "N" (not known) 0, except fibre: a CoFID food with
// no fibre value ("N" or blank) has an empty fibre cell, unknown, never 0 (core/ingredients.ts fills it); an "N" energy is the sum.
import { execFileSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { csvFields } from "./build-usda";

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
/** The first sheet of an .xlsx as rows of cell text (unzip and a few regexes: the sheets are plain). */
function sheet(file: string): string[][] {
  const part = (p: string) => { try { return execFileSync("unzip", ["-p", file, p], { maxBuffer: 1 << 30 }).toString("utf8"); } catch { return ""; } };
  const shared = [...part("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const out: string[][] = [];
  for (const r of part("xl/worksheets/sheet1.xml").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const col = [...c[1]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? "")?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] ?? "")?.[1] ?? "";
      row[col] = /t="s"/.test(c[2]) ? shared[Number(v)] ?? "" : unesc(v);
    }
    out.push(Array.from(row, (x) => (x ?? "").trim()));
  }
  return out;
}
const byHead = (rows: string[][]) => rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i] ?? ""])));

const num = (v: string | undefined): number | null => { const n = Number(v); return v === undefined || v === "" || !Number.isFinite(n) ? null : n; };
/** kcal from the macros (4/4/9, fibre 2). */
const atwater = (p: number, c: number, f: number, fb: number) => 4 * p + 4 * c + 9 * f + 2 * fb;
function energy(stated: number | null, p: number, c: number, f: number, fb: number): number {
  const sum = atwater(p, c, f, fb);
  if (stated === null || stated <= 0) return sum;
  return Math.abs(stated - sum) > Math.max(30, 0.5 * sum) ? sum : stated;
}

type Row = { code: string; desc: string; v: number[]; origin: "ifct2017" | "cofid"; also: string[]; noFibre?: boolean };

/** IFCT 2017: index.csv of @ifct2017/compositions ("Label; column" headers). Its `lang` gives local names by language. */
function ifct(dir: string): Row[] {
  const lines = readFileSync(join(dir, "index.csv"), "utf8").split(/\r?\n/).filter(Boolean);
  const head = csvFields(lines[0]).map((h) => h.split("; ").pop()!);
  return lines.slice(1).map((l) => {
    const f = Object.fromEntries(csvFields(l).map((x, i) => [head[i], x]));
    const p = num(f.protcnt) ?? 0, c = num(f.choavldf) ?? 0, fat = num(f.fatce) ?? 0, fb = num(f.fibtg) ?? 0;
    const kj = num(f.enerc);
    // "B., Kash., H. Arhar dal; E. Pigeon pea": the English and Hindi names.
    const also = (f.lang ?? "").replace(/\.$/, "").split(/;\s*/).flatMap((e) => {
      const m = /^((?:[A-Z][a-z]*\.,?\s*)+)(.+)$/.exec(e.trim());
      return m && /\b(E|H)\./.test(m[1]) ? [m[2].trim()] : [];
    });
    return { code: f.code, desc: f.name, v: [energy(kj === null ? null : kj / 4.184, p, c, fat, fb), p, c, fat, fb], origin: "ifct2017" as const, also };
  });
}

/** CoFID rows INDB adds (UK_fct.xlsx, its own food codes). */
function cofid(dir: string): Row[] {
  const v = (x: string) => (x === "Tr" || x === "N" || x === "" ? 0 : num(x) ?? 0);
  return byHead(sheet(join(dir, "UK_fct.xlsx"))).filter((r) => r.food_code).map((r) => {
    const p = v(r.protein_g), c = v(r.carb_g), fat = v(r.fat_g), fb = v(r.fibre_g);
    return { code: r.food_code, desc: r.food_name, v: [energy(r.energy_kcal === "N" ? null : num(r.energy_kcal), p, c, fat, fb), p, c, fat, fb], origin: "cofid" as const, also: [],
      ...(r.fibre_g === "N" || r.fibre_g === "" ? { noFibre: true } : {}) };
  });
}

/** The names INDB's recipes call each food code by at least twice, most used first (a recipe's "toor dal (pigeon pea)" gives
 *  both; one naming two foods, "ghee/oil", none). */
function recipeNames(dir: string): Map<string, string[]> {
  const counts = new Map<string, Map<string, number>>();
  for (const r of byHead(sheet(join(dir, "recipes.xlsx")))) {
    const code = r.food_code, raw = (r.ingredient_name_org ?? "").toLowerCase();
    if (!code || !raw || raw.includes("/")) continue;
    const m = counts.get(code) ?? new Map<string, number>();
    for (const part of [raw.replace(/\([^)]*\)/g, " "), ...[...raw.matchAll(/\(([^)]*)\)/g)].map((x) => x[1])]) {
      const n = part.replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
      if (n.length > 2 && n.split(" ").length <= 4) m.set(n, (m.get(n) ?? 0) + 1);
    }
    counts.set(code, m);
  }
  return new Map([...counts].map(([code, m]) => [code, [...m].filter(([, k]) => k >= 2).sort((a, b) => b[1] - a[1]).map(([n]) => n)]));
}

if (import.meta.main) {
  const [indbDir, ifctDir] = process.argv.slice(2);
  if (!indbDir || !ifctDir) { console.error("usage: bun scripts/build-indb.ts <INDB folder: UK_fct.xlsx, recipes.xlsx> <@ifct2017/compositions folder: index.csv>"); process.exit(1); }
  const names = recipeNames(indbDir);
  const rows = [...ifct(ifctDir), ...cofid(indbDir)];
  const r1 = (x: number) => String(Math.round(x * 10) / 10);
  const clean = (s: string) => s.replace(/[\t\n;]/g, " ").replace(/\s+/g, " ").trim();
  const lines = rows.map((x) => {
    const desc = clean(x.desc).toLowerCase();
    const also = [...new Set([...x.also, ...(names.get(x.code) ?? [])].map((a) => clean(a).toLowerCase()))].filter((a) => a && a !== desc).slice(0, 6);
    return [x.code, clean(x.desc), String(Math.round(x.v[0])), ...x.v.slice(1, 4).map(r1), x.noFibre ? "" : r1(x.v[4]), x.origin, also.join("; ")].join("\t");
  });
  const out = join(import.meta.dir, "..", "server", "core", "indb-foods.tsv");
  writeFileSync(out, "# Indian Nutrient Databank (INDB, Vijayakumar et al. 2024, github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-), ingredient level, per 100 g edible portion:\n"
    + "# ifct2017 = Indian Food Composition Tables 2017, ICMR-NIN (Longvah et al.), as digitised by @ifct2017/compositions; cofid = UK CoFID 2021 rows INDB adds. Built by scripts/build-indb.ts.\n"
    + `# code\tdescription\tkcal\tprotein_g\tcarbs_g\tfat_g\tfibre_g\torigin\talso\n${lines.join("\n")}\n`);
  console.log(`${rows.filter((x) => x.origin === "ifct2017").length} IFCT 2017 + ${rows.filter((x) => x.origin === "cofid").length} CoFID foods; ${out}`);
}
