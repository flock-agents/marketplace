// Dish-numbers eval (cuisine breadth, cheap): the planner's numbers call alone (core/numbers.ts readNumbers, as the planner asks it,
// on the fast tier = DeepSeek V4.1 Flash) on the range table's dishes (nutrition/ranges.ts: North, South, East and West Indian; veg,
// egg, non-veg), with one person of each life stage asking a default portion of every dish. No planning. Scored by code against
// plausible ranges: per-unit kcal and protein in the dish's band (a volume answer converts through ml; a piece vs a volume is a
// unit miss), each stage's default portion in its band, and the stages in order (toddler ≤ child ≤ adult, child ≤ teen).
//
//   bun evals/eval-dish-numbers.ts --fake          plumbing only, fake model, no paid call
//   bun evals/eval-dish-numbers.ts [--runs 3]       one numbers call a run (the dishes fit one batch of 40; more split)
//
// Out: evals/results/dish-numbers-<timestamp>/report.md + results.json. Exit 1 unless ≥ 80% of dishes are in range for kcal and
// for protein on every run (a proposed bar, for the owner to set).
import { join } from "path";
import { askWith } from "../server/core/ask";
import { norm } from "../server/core/catalog";
import { readNumbers, type PortionPerson } from "../server/core/numbers";
import { appModel, arg, flag, spend, type CallRow } from "./lib/model";
import { PROD_UPSTREAM } from "./lib/prod";
import { fakePlannerModel } from "./nutrition/fake";
import { RANGES, STAGES, scoreNumbers, type Stage } from "./nutrition/ranges";
import { save, SHA } from "./nutrition/harness";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? 1);
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `dish-numbers-${FAKE ? "fake-" : ""}${stamp}`);
const AGES: Record<Stage, number> = { toddler: 2, child: 8, teen: 15, adult: 35, elder: 72 };
const dishes = RANGES.map((r) => r.dish);
// One generic person per stage (ids are the stage words; no names a family would use).
const people: PortionPerson[] = STAGES.map((s) => ({ id: s, name: s, relation: s, stage: s, age: AGES[s], about: [], needs: [], said: [], dishes: dishes.map((dish) => ({ dish })) }));

const calls: CallRow[] = [];
const model = FAKE ? fakePlannerModel(null, Object.fromEntries(STAGES.map((s) => [s, s]))) : appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: calls });
const t0 = Date.now();
const runs = [];
for (let run = 1; run <= RUNS; run++) {
  const r = await readNumbers(askWith(model), dishes, undefined, people);
  if (!r.ok) { runs.push({ run, ok: false, error: `${r.code} ${r.message}`, rows: [] }); continue; }
  const rows = RANGES.map((row) => {
    const got = r.json.find((x) => norm(x.dish) === norm(row.dish));
    if (!got) return { dish: row.dish, region: row.region, diet: row.diet, answered: false as const };
    const portions = Object.fromEntries((got.counts ?? []).map((c) => [c.who, c.count])) as Partial<Record<Stage, number>>;
    const s = scoreNumbers(row, { unit: got.unit, kcal: got.per.kcal, protein_g: got.per.protein_g }, portions);
    return { dish: row.dish, region: row.region, diet: row.diet, answered: true as const, unit: got.unit, rowUnit: row.unit, per: got.per, band: { kcal: row.kcal, protein: row.protein }, ...s };
  });
  runs.push({ run, ok: true, rows });
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");
const lines = [`# Dish-numbers eval — ${new Date().toISOString().slice(0, 16)}`, "",
  `commit ${SHA.sha}${SHA.dirty ? " (uncommitted changes)" : ""}; ${FAKE ? "FAKE model (plumbing only)" : `numbers on fast (${PROD_UPSTREAM.fast}, reasoning off)`}; ${RANGES.length} dishes; ${RUNS} run(s); ${((Date.now() - t0) / 1000).toFixed(0)} s; spend $${spend.cost.toFixed(4)} (${spend.calls} calls)`, ""];
let pass = runs.length > 0;
for (const r of runs) {
  if (!r.ok) { pass = false; lines.push(`## Run ${r.run}: the numbers call FAILED (${(r as { error?: string }).error})`, ""); continue; }
  const rows = r.rows as any[];
  const ans = rows.filter((x) => x.answered), n = rows.length;
  const kcal = ans.filter((x) => x.kcalOk).length, prot = ans.filter((x) => x.proteinOk).length, units = ans.filter((x) => x.unitOk).length;
  const portionCells = ans.flatMap((x) => Object.values(x.portions ?? {}).filter(Boolean)) as { ok: boolean }[];
  const ordered = ans.filter((x) => x.unitOk && !x.order.length).length;
  if (kcal / n < 0.8 || prot / n < 0.8) pass = false;
  lines.push(`## Run ${r.run}`, "", `answered ${ans.length}/${n}; unit convertible ${units}/${n}; **kcal in range ${kcal}/${n} (${pct(kcal, n)})**; **protein in range ${prot}/${n} (${pct(prot, n)})**; ` +
    `stage portions in band ${portionCells.filter((c) => c.ok).length}/${portionCells.length}; stages in order on ${ordered}/${ans.length} dishes`, "",
    "| by | dishes | kcal in range | protein in range |", "|---|---|---|---|",
    ...[...new Set(rows.map((x) => x.region)), ...new Set(rows.map((x) => x.diet))].map((g) => {
      const xs = rows.filter((x) => x.region === g || x.diet === g);
      return `| ${g} | ${xs.length} | ${pct(xs.filter((x) => x.kcalOk).length, xs.length)} | ${pct(xs.filter((x) => x.proteinOk).length, xs.length)} |`;
    }), "",
    "| dish | region | diet | unit (band's) | kcal [band] | protein g [band] | " + STAGES.join(" | ") + " | order |", "|---|---|---|---|---|---|" + STAGES.map(() => "---").join("|") + "|---|",
    ...rows.map((x) => !x.answered ? `| ${x.dish} | ${x.region} | ${x.diet} | NOT ANSWERED |||||||||`
      : `| ${x.dish} | ${x.region} | ${x.diet} | ${x.unit} (${x.rowUnit}) | ${x.unitOk ? `${x.kcalOk ? "" : "**"}${x.kcal}${x.kcalOk ? "" : "**"}` : "unit miss"} [${x.band.kcal.join("–")}] | ${x.unitOk ? `${x.proteinOk ? "" : "**"}${x.protein}${x.proteinOk ? "" : "**"}` : "–"} [${x.band.protein.join("–")}] | ` +
        STAGES.map((s) => { const c = x.portions?.[s]; return c ? `${c.ok ? "" : "**"}${c.count}${c.ok ? "" : "**"}` : "–"; }).join(" | ") + ` | ${x.order?.join("; ") || "ok"} |`), "");
}
lines.push("Bands and sources: evals/nutrition/ranges.ts (per-row source note). Portion counts are in the band's unit.");
save(OUT, lines, { kind: "dish-numbers", fake: FAKE, commit: SHA, model: FAKE ? "fake" : PROD_UPSTREAM.fast, runs, calls, spend });
console.log(`${lines.slice(0, 12).join("\n")}\nsaved ${OUT}/report.md and results.json`);
process.exit(pass ? 0 : 1);
