// Nutrition read eval (input → constraints) on the four households with kids (evals/nutrition/households). Each household is
// seeded with no tracking, targets or portions; its lines go one turn at a time through `tell` alone (update_plan never runs),
// the tree and answer kept after each; the final tree is scored by code (nutrition/score-read.ts) and the saved soft needs' words
// by one blind judge call per household per run (nutrition/judge.ts).
//
//   bun evals/eval-nutrition-read.ts --fake                    plumbing only, fake models, no paid call
//   bun evals/eval-nutrition-read.ts [--runs 3] [--only veg-one-kid,...] [--concurrency 4] [--no-judge]
//
// Prod models (read, verify, numbers on fast = DeepSeek V4.1 Flash). Costs real money unless --fake. Out:
// evals/results/nutrition-read-<timestamp>/report.md + results.json. Exit 1 when a check misses its bar.
import { join } from "path";
import type { Need, TreeNode } from "../server/core/types";
import { arg, flag, pool } from "./lib/model";
import { seedFamily } from "./live-families";
import { READ_HOUSEHOLDS as HOUSEHOLDS } from "./nutrition/households";
import { judgeNeedTexts } from "./nutrition/judge";
import { barPass, scoreRead, type Check, type Turn } from "./nutrition/score-read";
import { judgeFor, runLine, save, SHA, spendLine, withHome } from "./nutrition/harness";
import type { NutritionHousehold } from "./nutrition/types";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? (FAKE ? 1 : 3)), JUDGE = !flag("no-judge");
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `nutrition-read-${FAKE ? "fake-" : ""}${stamp}`);
const only = arg("only")?.split(",").filter(Boolean);
const chosen = only ? HOUSEHOLDS.filter((h) => only.includes(h.id)) : HOUSEHOLDS;
if (!chosen.length) { console.error(`no household; households: ${HOUSEHOLDS.map((h) => h.id).join(", ")}`); process.exit(2); }
const quiet = console.log;
if (!flag("verbose")) console.log = (...a: unknown[]) => { if (!String(a[0] ?? "").startsWith("[planner]")) quiet(...a); };

const needsBy = (tree: TreeNode[]): Record<string, Need[]> => Object.fromEntries(tree.map((n) => [n.id, n.needs ?? []]));

async function runOnce(h: NutritionHousehold, run: number) {
  const t0 = Date.now();
  try {
    return await withHome(h, { fake: FAKE }, async (k) => {
      seedFamily(k, h.fixture);
      const seed = k.planner.week.households.load().household.tree;
      const turns: Turn[] = [];
      const names = Object.fromEntries(seed.map((n) => [n.id, n.name]));
      for (const [i, line] of h.lines.entries()) {
        const before = k.planner.week.households.load().household.tree, n0 = k.calls.length;
        const answer = await k.op("tell", { lines: [{ text: line.text, who: names[line.who] ?? line.who }] });
        const after = k.planner.week.households.load().household.tree;
        turns.push({ line: i, answer, purposes: k.calls.slice(n0).map((c) => c.purpose), needsBefore: needsBy(before), needsAfter: needsBy(after) });
      }
      const saved = k.planner.week.households.load().household;
      const checks: Check[] = scoreRead(h, seed, saved.tree, saved.routine, turns);
      // Judged: each soft wish's saved need texts keep what the family asked (blind; the family's words beside the notes).
      let judged: Awaited<ReturnType<typeof judgeNeedTexts>> = [];
      const seedIds = new Set(seed.flatMap((n) => (n.needs ?? []).map((x) => x.id)));
      const items = h.truth.soft.map((s) => ({ said: h.lines[s.line].text, who: names[s.who], saved: (saved.tree.find((n) => n.id === s.who)?.needs ?? []).filter((x) => !seedIds.has(x.id) && !x.hard).map((x) => x.text) }));
      if (JUDGE && items.length) {
        try { judged = await judgeNeedTexts(judgeFor(FAKE), items); } catch (e) { judged = items.map((x) => ({ who: x.who, kept: false, why: `judge failed: ${String(e).slice(0, 120)}` })); }
        for (const [n, j] of judged.entries()) checks.push({ check: `need text kept (judge) ${h.truth.soft[n]?.who ?? j.who}`, pass: j.kept, detail: j.why, bar: "most" });
      }
      return { household: h.id, run, ok: true, ms: Date.now() - t0, checks, calls: k.calls.map((c) => c.purpose), cost: k.calls.reduce((a, c) => a + c.cost, 0),
        turns: turns.map((x) => ({ line: h.lines[x.line].text, purposes: x.purposes, saved: x.answer?.saved ?? [], notes: x.answer?.notes ?? [], owed: x.answer?.plan_update?.meals?.length ?? 0, ok: x.answer?.ok })),
        tree: saved.tree.map((n) => ({ id: n.id, on: n.nutrition?.on ?? false, targets: n.targets ?? [], portions: n.portions ?? [], needs: (n.needs ?? []).map((x) => ({ text: x.text, hard: x.hard, nutrients: x.nutrients, shape: x.shape })) })),
        where: saved.routine.where, off: saved.routine.meals.map((m) => ({ meal: m.name, off: m.off ?? [] })) };
    });
  } catch (e) { return { household: h.id, run, ok: false, ms: Date.now() - t0, error: String((e as Error)?.stack ?? e).slice(0, 600), checks: [] as Check[] }; }
}

quiet(`Nutrition read eval: ${chosen.map((h) => h.id).join(", ")}; ${RUNS} run(s); ${runLine(FAKE)}`);
const t0 = Date.now();
const jobs = chosen.flatMap((h) => Array.from({ length: RUNS }, (_, r) => ({ h, run: r + 1 })));
// Households in parallel; a household's runs and turns one after another (each run on its own home).
const results = (await pool(chosen, Number(arg("concurrency") ?? 4), async (h) => {
  const out = [];
  for (const j of jobs.filter((x) => x.h === h)) { const r = await runOnce(j.h, j.run); out.push(r); quiet(`  ${h.id} run ${j.run}: ${r.ok ? `${r.checks.filter((c) => c.pass).length}/${r.checks.length} checks` : `ERROR ${(r as { error?: string }).error?.split("\n")[0]}`}`); }
  return out;
})).flat();

// Per household, per check: passes over runs against its bar. Never averaged across households.
const lines = [`# Nutrition read eval — ${new Date().toISOString().slice(0, 16)}`, "", runLine(FAKE), "", `${RUNS} run(s); ${((Date.now() - t0) / 60000).toFixed(1)} min; ${spendLine()}`, ""];
let pass = results.every((r) => r.ok);
const table: Record<string, Record<string, { passes: number; runs: number; bar: Check["bar"]; ok: boolean; details: string[] }>> = {};
for (const h of chosen) {
  const rs = results.filter((r) => r.household === h.id);
  const rows: Record<string, { passes: number; runs: number; bar: Check["bar"]; ok: boolean; details: string[] }> = {};
  for (const r of rs) for (const c of r.checks) {
    const row = rows[c.check] ??= { passes: 0, runs: rs.length, bar: c.bar, ok: false, details: [] };
    if (c.pass) row.passes++; else row.details.push(`run ${r.run}: ${c.detail}`);
  }
  for (const row of Object.values(rows)) { row.ok = barPass(row.bar, row.passes, row.runs); if (!row.ok) pass = false; }
  table[h.id] = rows;
  lines.push(`## ${h.id}`, "", h.summary, "", ...h.lines.map((l, i) => `${i + 1}. "${l.text}"`), "", "| check | bar | passed | misses |", "|---|---|---|---|",
    ...Object.entries(rows).map(([name, r]) => `| ${name} | ${r.bar === "all" ? "every run" : "≥ 2 of 3"} | ${r.ok ? "" : "**"}${r.passes}/${r.runs}${r.ok ? "" : "**"} | ${r.details.join("<br>").replace(/\|/g, "/").slice(0, 600)} |`), "");
  for (const r of rs.filter((x) => !x.ok)) lines.push(`ERROR run ${r.run}: ${(r as { error?: string }).error}`, "");
}
save(OUT, lines, { kind: "nutrition-read", fake: FAKE, commit: SHA, runs: RUNS, table, results });
quiet(`${lines.join("\n")}\nsaved ${OUT}/report.md and results.json`);
process.exit(FAKE ? (results.every((r) => r.ok) ? 0 : 1) : pass ? 0 : 1);
