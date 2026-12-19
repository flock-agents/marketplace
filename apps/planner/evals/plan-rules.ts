// Eval 2 on the 5.x core (saved rules → plan): the build set's firm rules, saved as they should be (shapes.ts BUILD_SET), seeded
// onto the three anonymised family fixtures; one week planned per family; each rule scored by the code check on that week. This
// measures the plan step alone: the read is not run, so a miss here is the plan breaking a rule it was given right.
//   bun evals/plan-rules.ts [--runs 3] [--balanced <openrouter id>] [--fast <openrouter id>] [--reasoning <id: plan and revise>] [--out <file.json>]
// Costs real money (OpenRouter). Defaults are prod's routes (owner, 10 Dec): fast and balanced DeepSeek V4.1 Flash (reasoning off /
// low), balanced-reasoning (plan, revise) GPT-6.1 Terra at low, best GPT Sol. Fixtures: family-a = the build set's B, family-b = A, family-c = C.
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import { appModel, arg, spend } from "./lib/model";
import { checkPlan } from "../server/core/check";
import { targetOf as t } from "../server/core/shapes";
import { loadFamily, seedFamily, type FamilyFixture } from "./live-families";
import { openRouterDecide } from "../scripts/replay-v5";
import type { CallRow } from "./lib/model";
import { EVAL_MAX_ROUNDS } from "../server/core/loop";
// The evals run four revise rounds (owner, 20 Dec); the app runs MAX_REVISE_ROUNDS.
process.env.PLANNER_MAX_ROUNDS ??= String(EVAL_MAX_ROUNDS);

type Rule = { id: string; family: "family-a" | "family-b" | "family-c"; about: string;
  need?: { node: string; meals: string[]; shape: any }; fill?: { slot: string; fill: any } };

// The firm rules of shapes.ts BUILD_SET with a slot or meal scope that fits the fixture. Left out: the egg count (no meal said),
// the tiffin's items (no tiffin slot in the fixture) and the cook's five items (a visit, not a meal).
export const RULES: Rule[] = [
  { id: "veg", family: "family-a", about: "the household is vegetarian: no meat or fish", need: { node: "household", meals: [], shape: { exclude: [t("meat"), t("seafood")] } } },
  { id: "box-fruit", family: "family-a", about: "the child's snack box always has fruit", fill: { slot: "Snack", fill: { always: [t("fruit")] } } },
  { id: "grandpa-no-egg", family: "family-b", about: "the grandfather never has egg or mushroom", need: { node: "father-in-law", meals: [], shape: { exclude: [t("egg"), t("mushroom")] } } },
  { id: "two-parathas", family: "family-b", about: "the child's lunch is two plain parathas", need: { node: "son", meals: ["Lunch"], shape: { include: [{ dish: "plain paratha" }], count: 2 } } },
  { id: "one-breakfast", family: "family-b", about: "one breakfast item a day", need: { node: "household", meals: ["Breakfast"], shape: { max_dishes: 1 } } },
  { id: "fruit-breakfast-only", family: "family-b", about: "fruit only at breakfast, none at the child's other meals", need: { node: "son", meals: ["Lunch", "Dinner", "Bus snack"], shape: { exclude: [t("fruit")] } } },
  { id: "bus-snacks-own", family: "family-b", about: "the bus snacks belong to the bus snack only",
    fill: { slot: "Bus snack", fill: { own: [t("mixture"), { dish: "peanut butter sandwich" }, { dish: "biscuit" }, { dish: "dates" }, { dish: "roasted chickpeas" }] } } },
  { id: "upma-pancake", family: "family-b", about: "when the breakfast is upma the child has a pancake", need: { node: "son", meals: ["Breakfast"], shape: { when: { has: [t("upma")], then: [{ dish: "pancake" }], not: [t("upma")] } } } },
  { id: "chana-no-cabbage", family: "family-b", about: "with black chana there is no extra cabbage", need: { node: "household", meals: [], shape: { when: { has: [{ dish: "black chana" }], not: [{ dish: "cabbage" }] } } } },
  { id: "lunch-sabzi-roti", family: "family-c", about: "lunch has one sabzi and roti", fill: { slot: "Lunch", fill: { always: [{ kind: "Sabzi" }, { kind: "Roti" }] } } },
  { id: "dinner-dal-sabzi-roti", family: "family-c", about: "dinner has dal, sabzi and roti", fill: { slot: "Dinner", fill: { always: [t("dal"), t("sabzi"), t("roti")] } } },
];

const SAID = { quote: "", by: null, on: null };
function withRules(f: FamilyFixture, rules: Rule[]): FamilyFixture {
  let out: FamilyFixture = { ...f, tree: f.tree.map((n: any) => ({ ...n, needs: [...n.needs] })), routine: { ...f.routine, meals: f.routine.meals.map((m: any) => ({ ...m })) } };
  for (const r of rules) {
    if (r.need) {
      const node = out.tree.find((n: any) => n.id === r.need!.node);
      if (!node) throw new Error(`${r.id}: no node ${r.need.node} in ${r.family}`);
      node.needs.push({ id: r.id, text: r.about, meals: r.need.meals, hard: true, scope: "plate", days: null, said: SAID, shape: r.need.shape });
    } else {
      const slot = out.routine.meals.find((m: any) => m.name === r.fill!.slot);
      if (!slot) throw new Error(`${r.id}: no slot ${r.fill!.slot} in ${r.family}`);
      slot.fill = { ...(slot.fill ?? {}), ...r.fill!.fill };
    }
  }
  return out;
}

const DECIDE = arg("decide") ?? "typesafe/jev-1.14";
const decideRows: CallRow[] = [];
const WEEK = { from: "2026-12-14", to: "2026-12-20" };
const NOW = "2026-12-08T12:00:00+05:30";

/** One family, one run: seed its rules, plan the week, and say which rules the week breaks (with the check's words). */
async function runFamily(family: Rule["family"], upstream: { balanced: string; fast: string; reasoning?: string; best?: string }): Promise<{ broken: Record<string, string[]>; meals: number; error?: string }> {
  const dir = mkdtempSync(join(tmpdir(), "flock-test-plan-rules-"));
  const rules = RULES.filter((r) => r.family === family && (!process.env.PR_ONLY || process.env.PR_ONLY === family));
  try {
    const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db"), model: appModel({ upstream: { ...upstream, "balanced-reasoning": upstream.reasoning ?? upstream.balanced, best: upstream.best ?? upstream.balanced }, prodTiers: true, onFail: (req, r) => console.log(`  [call failed] ${family} ${req.purpose}: ${r.code} ${String((r as any).message ?? "").slice(0, 400)}`) }), now: () => new Date(NOW),
      // Scored as prod scores (tiers.ts SCORER "decide"): the decision model, on OpenRouter's decisions API here.
      scorer: "decide", decide: openRouterDecide(DECIDE, decideRows) });
    seedFamily(k, withRules(loadFamily(family), rules));
    const ans: any = await k.op("plan", { week_start: WEEK.from });
    if (process.env.PR_DEBUG) console.log(family, JSON.stringify(ans).slice(0, 600));
    const h = (k as any).planner.week.households.load().household;
    const meals: any[] = (k as any).planner.week.plans.list(WEEK.from, WEEK.to);
    const problems = checkPlan(meals, h, { locked: new Set() });
    const slotId = (name: string) => { const s = h.routine.meals.find((m: any) => m.name === name); return `fill:${s?.id ?? name}`; };
    const broken: Record<string, string[]> = {};
    for (const r of rules) {
      const id = r.need ? r.id : slotId(r.fill!.slot);
      const mine = problems.filter((p) => p.need === id).map((p) => p.text);
      if (mine.length) broken[r.id] = mine;
    }
    return { broken, meals: meals.filter((m) => m.status === "cook").length };
  } catch (e) { return { broken: {}, meals: 0, error: (e as Error).message }; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const runs = Number(arg("runs") ?? 3);
  const upstream = { balanced: arg("balanced") ?? "deepseek/deepseek-v4.1-flash", fast: arg("fast") ?? arg("balanced") ?? "deepseek/deepseek-v4.1-flash", reasoning: arg("reasoning") ?? "openai/gpt-6.1-terra", best: arg("best") ?? "openai/gpt-6.2-sol" };
  const families = [...new Set(RULES.map((r) => r.family))];
  const passes: Record<string, number> = Object.fromEntries(RULES.map((r) => [r.id, 0]));
  const log: unknown[] = [];
  const totals: number[] = [];
  for (let i = 0; i < runs; i++) {
    const res = await Promise.all(families.map(async (f) => ({ f, ...(await runFamily(f, upstream)) })));
    let kept = 0;
    for (const r of res) {
      log.push({ run: i + 1, ...r });
      if (r.error) console.log(`  [run ${i + 1}] ${r.f} failed: ${r.error}`);
      else if (!r.meals) console.log(`  [run ${i + 1}] ${r.f}: no meal planned`);
      for (const rule of RULES.filter((x) => x.family === r.f)) {
        const ok = !r.error && r.meals > 0 && !r.broken[rule.id];
        if (ok) { passes[rule.id]++; kept++; } else if (r.broken[rule.id]) console.log(`  [run ${i + 1}] ${rule.id}: ${r.broken[rule.id].slice(0, 3).join(" | ")}`);
      }
    }
    totals.push(kept);
  }
  console.log("\n| rule | family | kept |\n|---|---|---|");
  for (const r of RULES) console.log(`| ${r.about} | ${r.family} | ${passes[r.id]}/${runs} |`);
  console.log(`\nmodel ${upstream.balanced} (fast ${upstream.fast}, plan/revise ${upstream.reasoning ?? upstream.balanced}), prod tiers; rules kept per run: ${totals.join(", ")} of ${RULES.length}; mean ${(totals.reduce((a, b) => a + b, 0) / runs).toFixed(1)}`);
  console.log(`spend: $${(spend.cost + decideRows.reduce((a, r) => a + r.cost, 0)).toFixed(3)} over ${spend.calls} calls + ${decideRows.length} decisions (${decideRows.filter((r) => !r.ok).length} failed)`);
  if (arg("out")) writeFileSync(arg("out")!, JSON.stringify({ upstream, runs, passes, totals, log }, null, 1));
}
