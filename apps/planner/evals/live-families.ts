// Live family eval: replay one family message on a fixture of a real household, with the prod tier models, and check the result.
//   bun evals/live-families.ts --case <id>[,<id>] [--runs 3]
// Exits non-zero unless every run of every named case passes. Costs real money (OpenRouter): name the cases you mean to run.
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import { appModel, arg, spend } from "./lib/model";
import { CASES, type LiveCase } from "./families/cases";
import { tellTurn } from "./lib/answer";
import { PROD_UPSTREAM } from "./lib/prod";
import { EVAL_MAX_ROUNDS } from "../server/core/loop";
// The evals run four revise rounds (owner, 20 Dec); the app runs MAX_REVISE_ROUNDS.
process.env.PLANNER_MAX_ROUNDS ??= String(EVAL_MAX_ROUNDS);

export type Booted = Awaited<ReturnType<typeof boot>>;
export type FamilyFixture = { family: string; tree: any[]; routine: any; weights: any; bars: any; setup: any;
  plans: { date: string; meal: string; status: "cook"; dishes: string[]; plates: { who: string; dishes: string[] }[]; cook: string | null; note: string | null }[] };

const FIXTURES = join(import.meta.dir, "families");
export const loadFamily = (name: LiveCase["family"]): FamilyFixture => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

/** Load a fixture into a freshly booted home through the stores (the household row, then the plan rows). */
export function seedFamily(k: Booted, f: FamilyFixture): void {
  k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  if (f.plans.length) k.planner.week.plans.save(f.plans as any, "fixture");
}

/** Prod's models per tier (lib/prod.ts; the 8 Dec Gemini map was corrected by the owner on 10 Dec). */
export const UPSTREAM = PROD_UPSTREAM;

/** One run of a case on its own temp home: seed, send the line (or ask for the week), check. Returns the failures. */
async function runOnce(c: LiveCase): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "flock-test-live-families-"));
  try {
    const model = appModel({ upstream: UPSTREAM, prodTiers: true });
    const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db"), model, now: () => new Date(c.now) });
    seedFamily(k, c.prepare ? c.prepare(loadFamily(c.family)) : loadFamily(c.family));
    c.seed?.(k);
    let r: unknown = null;
    if (c.op === "plan") for (const week_start of c.weeks ?? [c.week ?? c.line.text]) r = await k.op("plan", { week_start });
    else r = await tellTurn(k, { lines: [{ text: c.line.text, who: c.line.who, ...(c.line.relation ? { relation: c.line.relation } : {}), ...(c.line.id ? { id: c.line.id } : {}) }] }, c.meals ?? []);
    // Weeks planned after the line (what it saved, seen in the next plan); the result stays the line's.
    for (const week_start of c.then ?? []) await k.op("plan", { week_start });
    return c.check(k, r);
  } catch (e) { return [`threw: ${(e as Error).message}`]; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const ids = (arg("case") ?? "").split(",").filter(Boolean);
  const runs = Number(arg("runs") ?? 3);
  const chosen = ids.map((id) => CASES.find((c) => c.id === id) ?? (() => { console.error(`no case ${id}`); return process.exit(2); })());
  if (!chosen.length) { console.error("usage: bun evals/live-families.ts --case <id>[,<id>] [--runs 3]"); process.exit(2); }
  let bad = 0;
  for (const c of chosen) {
    let pass = 0;
    for (let i = 0; i < runs; i++) {
      const fails = await runOnce(c);
      if (!fails.length) pass++; else { bad++; for (const f of fails) console.log(`  [${c.id} run ${i + 1}] ${f}`); }
    }
    console.log(`${c.id}: pass ${pass}/${runs}`);
  }
  console.log(`spend: $${spend.cost.toFixed(4)} over ${spend.calls} calls`);
  process.exit(bad ? 1 : 0);
}
