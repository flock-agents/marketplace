// Scratch (not committed): replay owner-exp25 with one scorer, then score its final plan with both scorers.
import { writeFileSync } from "fs";
import { replay, openRouterDecide } from "./replay-v5";
import { appModel, type CallRow } from "../evals/lib/model";
import { askWith } from "../server/core/ask";
import { llmScorer, scoresLog, total, type Scores } from "../server/core/score";
import { decisionScorer } from "../server/core/decide";
import { varietyFindings } from "../server/core/findings";
import { mealKey, type PlannedMeal } from "../server/core/types";
import type { ScorerKind } from "../server/core/tiers";

const OUT = process.argv[2];
const scorer = (process.argv[3] ?? "llm") as ScorerKind;
const compare = process.argv[4] === "compare";
const upstream = { balanced: "deepseek/deepseek-v4-flash", fast: "deepseek/deepseek-v4-flash" };
const rows: CallRow[] = [];
const model = appModel({ upstream, sink: { push: (r: CallRow) => rows.push(r) } });
const decide = openRouterDecide("typesafe/jev-1.14", rows);
const summary: string[] = [];
const cost = (rs: CallRow[]) => rs.reduce((a, r) => a + r.cost, 0);

const report = await replay("owner-exp25", { model, rows, now: new Date("2026-12-01T10:00:00"), label: `deepseek, scorer ${scorer}`, scorer, decide,
  inspect: async (k) => {
    const b = rows.length, t = Date.now();
    const pr = await k.op("plan", { from: "2026-12-02", days: 3 });
    const pRows = rows.slice(b);
    summary.push(`## plan 3 days with scorer ${scorer}: ${((Date.now() - t) / 1000).toFixed(1)} s, ${pRows.length} calls (${pRows.map((x) => `${x.purpose} ${(x.ms / 1000).toFixed(1)}s`).join("; ")}), cost $${cost(pRows).toFixed(4)}`,
      `ok=${pr.ok !== false} ${pr.ok === false ? JSON.stringify(pr) : ""}`, String(pr.message ?? ""), "");
    if (!compare) return;
    const household = k.planner.week.households.load().household;
    const plan: PlannedMeal[] = k.planner.week.plans.list("2000-01-01", "2100-01-01").map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook, note: m.note }));
    const input = { household, plan, history: [], toScore: plan.filter((m) => m.status === "cook"), changeable: plan.map(mealKey), findings: varietyFindings(plan) };
    for (const [name, s] of [["llm", llmScorer(askWith(model))], ["decide", decisionScorer(decide, askWith(model), (l) => summary.push(`  ${l}`))]] as const) {
      const before = rows.length, t0 = Date.now();
      const r = await s(input);
      const ms = Date.now() - t0, rs = rows.slice(before);
      summary.push(`## same plan, scorer ${name}: ${(ms / 1000).toFixed(1)} s, ${rs.length} calls (${rs.map((x) => `${x.purpose} ${(x.ms / 1000).toFixed(1)}s $${x.cost.toFixed(4)}`).join("; ")}), cost $${cost(rs).toFixed(4)}`);
      if (!r.ok) { summary.push(`failed: ${r.code} ${r.message}`); continue; }
      const sc = r.json as Scores;
      summary.push(`total ${total(sc, household.weights).toFixed(3)}`, scoresLog(sc, household.tree), "");
    }
  } });
writeFileSync(`${OUT}/owner-exp25-${scorer}.md`, report);
writeFileSync(`${OUT}/compare-${scorer}.txt`, summary.join("\n"));
const byP = rows.reduce<Record<string, { n: number; ms: number; cost: number }>>((a, r) => { const x = a[r.purpose] ?? { n: 0, ms: 0, cost: 0 }; a[r.purpose] = { n: x.n + 1, ms: x.ms + r.ms, cost: x.cost + r.cost }; return a; }, {});
console.log(`scorer ${scorer}: ${rows.length} calls, $${cost(rows).toFixed(4)}`);
for (const [p, x] of Object.entries(byP)) console.log(`  ${p}: ${x.n} calls, ${(x.ms / 1000).toFixed(1)} s, $${x.cost.toFixed(4)}`);
