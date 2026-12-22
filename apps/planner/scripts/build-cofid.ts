// Builds server/core/cofid-foods.tsv, the bundled UK food values the ingredient numbers read (core/ingredients.ts) offers beside
// the USDA set: every food of McCance and Widdowson's Composition of Foods Integrated Dataset 2021 (CoFID; Public Health England,
// © Crown copyright, under the Open Government Licence v3.0), with its food code, its name and five values per 100 g (energy kcal,
// protein, carbohydrate, total fat, dietary fibre). No network at plan time: the file is committed. CoFID holds the Indian foods a
// UK kitchen buys (chapati flour, paneer, the dals, jaggery, ghee) beside the rest.
//
//   1. Download "McCance and Widdowson's composition of foods integrated dataset" (the 2021 .xlsx) from
//      https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid into a fresh empty folder.
//   2. bun scripts/build-cofid.ts <the .xlsx>
//
// Values: "Tr" (trace) is 0 and "N" (not known) 0, except fibre and energy. Fibre is CoFID's AOAC fibre (the method USDA's total
// dietary fibre uses; CoFID's NSP reads lower): a food with no AOAC value ("N" or blank) has an empty fibre cell, unknown, never 0
// (core/ingredients.ts fills it). Energy is CoFID's kcal; one missing, or far from 4/4/9/2 kcal a gram of protein, carbohydrate, fat
// and fibre (7 a gram of alcohol), is that sum.
//
// `also`: other names a food goes by in an Indian kitchen ("toor dal" for pigeon peas), so code finds it by those words. They are
// this file's own (ALSO below, written from common kitchen knowledge), never taken from another table.
import { execFileSync } from "child_process";
import { writeFileSync } from "fs";
import { join } from "path";

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
/** One named sheet of an .xlsx as rows of cell text (unzip and a few regexes: the sheets are plain). */
function sheet(file: string, name: string): string[][] {
  const part = (p: string) => { try { return execFileSync("unzip", ["-p", file, p], { maxBuffer: 1 << 30 }).toString("utf8"); } catch { return ""; } };
  const rid = new RegExp(`<sheet [^>]*name="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*r:id="([^"]+)"`).exec(part("xl/workbook.xml"))?.[1];
  const target = rid && new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`).exec(part("xl/_rels/workbook.xml.rels"))?.[1];
  if (!target) throw new Error(`no sheet "${name}" in ${file}`);
  const shared = [...part("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const out: string[][] = [];
  for (const r of part(`xl/${target.replace(/^\/?xl\//, "")}`).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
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

const num = (v: string | undefined): number | null => { const n = Number(v); return v === undefined || v === "" || !Number.isFinite(n) ? null : n; };
/** kcal from the macros (4/4/9, fibre 2, alcohol 7). */
const atwater = (p: number, c: number, f: number, fb: number, alc: number) => 4 * p + 4 * c + 9 * f + 2 * fb + 7 * alc;
function energy(stated: number | null, p: number, c: number, f: number, fb: number, alc: number): number {
  const sum = atwater(p, c, f, fb, alc);
  if (stated === null || stated <= 0) return sum;
  return Math.abs(stated - sum) > Math.max(30, 0.5 * sum) ? sum : stated;
}

/** Other names a CoFID food goes by in an Indian kitchen, by food code: this file's own, from common kitchen knowledge. */
export const ALSO: Record<string, string[]> = {
  // Pulses, flours and grains.
  "13-104": ["toor dal", "tur dal", "arhar dal", "tuvar dal", "red gram dal"],
  "13-102": ["whole toor", "red gram"],
  "13-076": ["chana dal", "bengal gram dal"],
  "13-074": ["kabuli chana", "chole", "chana", "kala chana", "bengal gram"],
  "13-098": ["moong dal", "mung dal", "green gram dal", "yellow moong dal"],
  "13-096": ["whole moong", "sabut moong", "green gram"],
  "13-060": ["urad dal", "white urad dal", "black gram dal"],
  "13-058": ["chilka urad dal", "split black gram with skin"],
  "13-056": ["whole urad", "sabut urad", "black gram"],
  "13-657": ["masoor dal", "red lentil dal"],
  "13-089": ["whole masoor", "sabut masoor"],
  "13-109": ["rajma"],
  "13-130": ["dried peas", "vatana", "safed matar"],
  "11-896": ["besan", "chickpea flour"],
  "11-895": ["atta", "whole wheat flour", "chakki atta"],
  "11-886": ["maida", "all-purpose flour", "refined flour"],
  "11-903": ["sooji", "suji", "rava"],
  // Dairy.
  "12-495": ["chhena"],
  "12-184": ["dahi", "curd"],
  // Spices and herbs.
  "13-889": ["jeera"],
  "13-861": ["haldi"],
  "13-803": ["hing"],
  "13-243": ["methi", "methi leaves"],
  "13-828": ["methi seeds", "methi dana"],
  "13-888": ["dhania", "kothmir", "cilantro"],
  "13-836": ["pudina"],
  "14-265": ["imli"],
  "13-827": ["saunf"],
  "13-809": ["elaichi"],
  "13-839": ["rai", "sarson seeds"],
  "13-821": ["kadi patta"],
  "13-890": ["adrak"],
  "13-244": ["lahsun"],
  // Vegetables.
  "13-572": ["palak"],
  "13-298": ["sarson", "sarson ka saag"],
  "13-300": ["bhindi", "ladies finger"],
  "13-161": ["baingan", "brinjal", "eggplant"],
  "13-249": ["lauki", "dudhi"],
  "13-252": ["bitter gourd"],
  "13-254": ["turai", "tori"],
  "13-256": ["round gourd"],
  "13-277": ["pointed gourd"],
  "13-512": ["gobi"],
  "13-489": ["aloo"],
  "13-438": ["matar", "green peas"],
  "13-376": ["arbi", "colocasia"],
  "13-499": ["pyaz"],
  "13-238": ["drumstick", "moringa"],
  "13-236": ["moringa leaves"],
  "13-323": ["raw banana", "kachha kela"],
  "14-816": ["nariyal", "fresh coconut"],
};

type Row = { code: string; desc: string; v: number[]; noFibre?: boolean };

/** The Proximates sheet: a header row, two code rows, then one row a food. */
export function cofidRows(file: string): Row[] {
  const rows = sheet(file, "1.3 Proximates");
  const head = rows[0];
  const col = (label: string) => { const i = head.findIndex((h) => h === label); if (i < 0) throw new Error(`no column "${label}"`); return i; };
  const C = { code: col("Food Code"), name: col("Food Name"), p: col("Protein (g)"), f: col("Fat (g)"), c: col("Carbohydrate (g)"),
    kcal: col("Energy (kcal) (kcal)"), fb: col("AOAC fibre (g)"), alc: col("Alcohol (g)") };
  const v = (x: string | undefined) => (x === "Tr" || x === "N" || !x ? 0 : num(x) ?? 0);
  return rows.slice(1).filter((r) => /^\d+-\d+$/.test(r[C.code] ?? "")).map((r) => {
    const p = v(r[C.p]), c = v(r[C.c]), fat = v(r[C.f]), fb = v(r[C.fb]), alc = v(r[C.alc]);
    const fibre = r[C.fb];
    return { code: r[C.code], desc: r[C.name], v: [energy(r[C.kcal] === "N" ? null : num(r[C.kcal]), p, c, fat, fb, alc), p, c, fat, fb],
      ...(fibre === "N" || !fibre ? { noFibre: true } : {}) };
  });
}

if (import.meta.main) {
  const [xlsx] = process.argv.slice(2);
  if (!xlsx) { console.error("usage: bun scripts/build-cofid.ts <CoFID 2021 .xlsx>"); process.exit(1); }
  const rows = cofidRows(xlsx);
  const unknown = Object.keys(ALSO).filter((k) => !rows.some((r) => r.code === k));
  if (unknown.length) { console.error(`ALSO names codes CoFID lacks: ${unknown.join(", ")}`); process.exit(1); }
  const r1 = (x: number) => String(Math.round(x * 10) / 10);
  const clean = (s: string) => s.replace(/[\t\n;]/g, " ").replace(/\s+/g, " ").trim();
  const lines = rows.map((x) => [x.code, clean(x.desc), String(Math.round(x.v[0])), ...x.v.slice(1, 4).map(r1), x.noFibre ? "" : r1(x.v[4]),
    (ALSO[x.code] ?? []).map(clean).join("; ")].join("\t"));
  const out = join(import.meta.dir, "..", "server", "core", "cofid-foods.tsv");
  writeFileSync(out, "# McCance and Widdowson's Composition of Foods Integrated Dataset 2021 (CoFID), Public Health England, © Crown copyright, Open Government Licence v3.0 (nationalarchives.gov.uk/doc/open-government-licence/version/3/); per 100 g. Built by scripts/build-cofid.ts.\n"
    + "# also: this app's own other names for a food, not CoFID's.\n"
    + `# code\tdescription\tkcal\tprotein_g\tcarbs_g\tfat_g\tfibre_g\talso\n${lines.join("\n")}\n`);
  console.log(`${rows.length} CoFID foods (${rows.filter((r) => r.noFibre).length} with no fibre value), ${Object.keys(ALSO).length} with other names; ${out}`);
}
