// The recipe answer key against saved dish-numbers runs, side by side (code only, no model, no spend): each run's numbers per dish
// against the key's (nutrition/recipes.ts, valued by nutrition/score-key.ts with the bundled USDA and CoFID foods), within ±25% for kcal and
// for protein; the ingredient path's grams per kind against the key's (median model ÷ key: under 1 = the model writes less of that
// kind than home recipes use); each run against the bar (score-key.ts KEY_BAR). A saved plan run (eval-nutrition-plan.ts output)
// is scored as the plan eval scores it: its planned dishes the key covers, against the key.
//
//   bun evals/eval-recipe-key.ts                                   the key alone: each dish's numbers and its recipes' spread
//   bun evals/eval-recipe-key.ts <label>=<results.json> ...        and each saved run (eval-dish-numbers.ts or eval-nutrition-plan.ts
//                                                                  output) against it (an old whole-dish run has no ingredients: no
//                                                                  kind column; a plan run before facts.dishNumbers has no numbers)
//   --out <dir>                                                    report.md + results.json there (default: printed only)
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { RECIPE_KEY } from "./nutrition/recipes";
import { KEY_BAR_LINE, KINDS, KIND_LABEL, keyNumbers, keySummary, kindBias, meetsKeyBar, scoreAgainstKey, type KeyScore } from "./nutrition/score-key";
import { numbersAgainstKey } from "./nutrition/score-plan";
import { save } from "./nutrition/harness";
import { arg } from "./lib/model";

const sets = process.argv.slice(2).filter((a, i, all) => a.includes("=") && all[i - 1] !== "--out").map((a) => { const [label, path] = a.split("="); return { label, path }; });
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");
const lines = [`# Recipe key — ${new Date().toISOString().slice(0, 16)}`, "",
  `${RECIPE_KEY.length} dishes, ${RECIPE_KEY.reduce((a, k) => a + k.recipes.length, 0)} recipes (nutrition/recipes.ts); a dish total is right within ±25% of the key's kcal and protein.`,
  `Bar, on the mean of a set's runs (each run's line shows that run alone): ${KEY_BAR_LINE}.`, ""];

type Scored = { label: string; run: number; scores: (KeyScore | null)[] };
const scored: Scored[] = [];
type PlanScored = { label: string; household: string; run: number; summary: ReturnType<typeof keySummary> | null; out: string[] };
const planned: PlanScored[] = [];
for (const s of sets) {
  if (!existsSync(s.path)) throw new Error(`no ${s.path}`);
  const j = JSON.parse(readFileSync(s.path, "utf8"));
  if (j.kind === "nutrition-plan") {
    for (const r of j.results ?? []) {
      if (!r.ok) continue;
      const got = r.facts?.dishNumbers ? numbersAgainstKey(r.facts.dishNumbers) : null;
      planned.push({ label: s.label, household: r.household, run: r.run, summary: got?.summary ?? null, out: got?.out ?? [] });
    }
    continue;
  }
  for (const r of j.runs ?? []) {
    if (!r.ok) continue;
    const scores = RECIPE_KEY.map((k) => { const x = r.rows.find((y: any) => y.dish === k.dish);
      return scoreAgainstKey(k.dish, x?.answered ? x.unit : null, x?.answered ? x.per : null, x?.ingredients); });
    scored.push({ label: s.label, run: r.run, scores });
  }
}

if (scored.length) {
  lines.push("## Against the key", "", "| set | run | kcal ±25% | protein ±25% | both | bar | " + KINDS.filter((k) => k !== "other").map((k) => KIND_LABEL[k]).join(" | ") + " |",
    "|---|---|---|---|---|---|" + KINDS.filter((k) => k !== "other").map(() => "---").join("|") + "|");
  for (const s of scored) {
    const sum = keySummary(s.scores), bias = kindBias(s.scores);
    lines.push(`| ${s.label} | ${s.run} | ${sum.kcal}/${sum.n} (${pct(sum.kcal, sum.n)}) | ${sum.protein}/${sum.n} (${pct(sum.protein, sum.n)}) | ${pct(sum.both, sum.n)} | ${meetsKeyBar(sum) ? "meets" : "**below**"} | ` +
      KINDS.filter((k) => k !== "other").map((k) => (bias[k].median === null ? "–" : `${bias[k].median} (${bias[k].q1}–${bias[k].q3}, n ${bias[k].n})`)).join(" | ") + " |");
  }
  lines.push("", "Kind columns: median of the model's grams ÷ the key's over the dishes where the key has ≥ 3 g of that kind (quartiles, dishes); 1 = as home recipes.", "");
}

if (planned.length) {
  lines.push("## Plan runs: planned dishes the key covers", "", "| set | household | run | covered | kcal ±25% | protein ±25% | bar | off the key |", "|---|---|---|---|---|---|---|---|",
    ...planned.map((p) => !p.summary ? `| ${p.label} | ${p.household} | ${p.run} | no per-dish numbers saved (run before facts.dishNumbers) ||||| `
      : `| ${p.label} | ${p.household} | ${p.run} | ${p.summary.n} | ${p.summary.kcal}/${p.summary.n} (${pct(p.summary.kcal, p.summary.n)}) | ${p.summary.protein}/${p.summary.n} (${pct(p.summary.protein, p.summary.n)}) | ${meetsKeyBar(p.summary) ? "meets" : "**below**"} | ${p.out.join("<br>")} |`), "");
}

lines.push("## Per dish", "", "| dish | measure | key kcal (recipes) | key protein g (recipes) | " + scored.map((s) => `${s.label} r${s.run} kcal / protein`).join(" | ") + " |",
  "|---|---|---|---|" + scored.map(() => "---").join("|") + "|");
for (const k of RECIPE_KEY) {
  const each = k.recipes.map((x) => keyNumbers(x.grams)), key = keyNumbers(k.median);
  const cell = (x: KeyScore | null | undefined) => (!x?.got ? "–" : `${x.kcalOk ? "" : "**"}${x.got.kcal} (${x.kcalPct! > 0 ? "+" : ""}${x.kcalPct}%)${x.kcalOk ? "" : "**"} / ${x.proteinOk ? "" : "**"}${x.got.protein} (${x.proteinPct! > 0 ? "+" : ""}${x.proteinPct}%)${x.proteinOk ? "" : "**"}`);
  lines.push(`| ${k.dish} | ${k.measure} | ${Math.round(key.kcal)} (${each.map((x) => Math.round(x.kcal)).join(", ")}) | ${key.protein_g.toFixed(1)} (${each.map((x) => x.protein_g.toFixed(1)).join(", ")}) | ` +
    scored.map((s) => cell(s.scores.find((x) => x?.dish === k.dish))).join(" | ") + " |");
}
lines.push("", "Key: the median recipe's grams valued with USDA and CoFID foods (nutrition/recipes.ts FOODS); in brackets each recipe's own total.");

const out = arg("out");
if (out) save(out, lines, { kind: "recipe-key", sets, scored: scored.map((s) => ({ ...s, summary: keySummary(s.scores), bias: kindBias(s.scores) })), planned });
console.log(lines.join("\n"));
if (out) console.log(`saved ${join(out, "report.md")}`);
