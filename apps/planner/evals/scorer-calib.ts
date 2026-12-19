// The plan scorer's calibration (5.7.0-beta.8): each labelled plan of the rounds eval (a run's kept plan after round 2, 3 or 4,
// with an Opus judge's verdict and the meals it failed) is scored again by today's scorer on the real models, through the same loop
// code the app runs (core/loop.ts planLoop with `planned`: no plan call, code's findings and day totals as in a run, then the
// scorer). Reports plan-level agreement and failing-meal precision and recall against the judge.
//
//   bun evals/scorer-calib.ts --labels <labels.json> --tapes <dir> --set tuning|heldout|all --out <dir> [--only <id,id>] [--n 6]
//     [--tier balanced|balanced-reasoning] (the tier the score calls go to; default tiers.ts's) [--fake]
// A plan whose scoring failed twice (the loop then keeps it unscored) counts as ERROR, out of the numbers. Latency: each plan's
// scoring, retries included.
//
// The tape gives the household as the loop saw it, the plan, the range before a change, the scoring's portions and each dish's
// numbers; the history is the eval household's fixture. The OpenRouter key is read by lib/model.ts from the environment.
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { appModel, arg, flag, pool, spend, type CallRow } from "./lib/model";
import { PROD_UPSTREAM } from "./lib/prod";
import { household as nutritionHousehold } from "./nutrition/households";
import { askWith } from "../server/core/ask";
import { planScorer } from "../server/core/decide";
import { planLoop } from "../server/core/loop";
import { failingCount, type Scores } from "../server/core/score";
import { mealKey, type Household, type PlannedMeal } from "../server/core/types";
import type { DishNumbers, Nutrient, NumbersBook } from "../server/core/nutrition";
import type { ModelRequest } from "../server/model";

type Label = { id: string; family: string; run: number; tape: string; loop: number; snap: number; judge: "PASS" | "FAIL"; failing_meals: string[];
  failing_items: { kind: string; why: string }[]; heldout: boolean };
type Ev = Record<string, any> & { ev: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WORD: Record<Nutrient, string> = { kcal: "kcal", protein_g: "protein", carbs_g: "carbs", fat_g: "fat", fibre_g: "fibre" } as Record<Nutrient, string>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const plain = (ms: PlannedMeal[]) => ms.map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, portions: m.portions ?? null }));

/** One labelled plan scored again: the loop's own inputs rebuilt from the tape. */
async function scoreOne(l: Label, tapes: string, score: ReturnType<typeof planScorer>, log: (s: string) => void): Promise<Scores | null> {
  const tape = JSON.parse(readFileSync(join(tapes, l.tape), "utf8")) as { events: Ev[] };
  const ev = tape.events.slice(l.loop);
  const start = ev[0]!;
  const snaps = ev.filter((e) => e.ev === "snap");
  const plan = snaps.find((e) => e.k === l.snap)!.plan as PlannedMeal[];
  const round0 = snaps.find((e) => e.k === 0)!.plan as PlannedMeal[];
  const scorings = ev.filter((e) => e.ev === "score-start");
  // The scoring of this very plan: its portions; every scoring of the loop: each dish's numbers.
  const mine = scorings.find((e) => same(plain(e.plan), plain(plan))) ?? scorings[0]!;
  const book = new Map<string, DishNumbers>();
  for (const s of scorings) for (const x of s.servings ?? []) if (!book.has(x.dish)) book.set(x.dish, { unit: x.unit, per: x.per, from: "model", ingredients: [] } as unknown as DishNumbers);
  const numbers: NumbersBook = { of: (d) => book.get(d) ?? null, keep: () => {} };
  const people = new Map<string, any>((mine.people ?? []).map((p: any) => [p.id, p]));
  const h0 = start.household as Household;
  // The scoring's standing rows (the run's default portions read for its dishes), with the dated rows saved before the run; never
  // the scoring's own dated rows, which are the plan's meal portions (fix round 3: they made "before" read as "now" on a change).
  const household = { ...h0, tree: h0.tree.map((n) => (people.has(n.id) ? { ...n, portions: [...(people.get(n.id).portions ?? []).filter((r: any) => !r.date),
    ...(n.portions ?? []).filter((r) => (r as { date?: string }).date)] } : n)) } as Household;
  // When the family was told a target is out of reach: code's own note says it.
  const toldOn = new Map<string, string>();
  for (const s of scorings) for (const n of s.notes ?? []) {
    const m = /The family was told on \w{3} (\d+) (\w{3}) that/.exec(n.text ?? "");
    if (!m || !n.who) continue;
    const date = `2026-${String(MONTHS.indexOf(m[2]!) + 1).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    for (const k of Object.keys(WORD) as Nutrient[]) if (new RegExp(`\\b${WORD[k]}\\b`).test(n.text)) toldOn.set(`${n.who}|${k}`, date);
  }
  const fixture = nutritionHousehold(l.family === "unrelated-like" ? "eat-lighter" : l.family);
  if (!fixture) throw new Error(`no fixture for ${l.family}`);
  const first = [...plan.map((m) => m.date)].sort()[0]!;
  const history = (fixture.fixture.plans as unknown as PlannedMeal[]).filter((m) => m.date < first);
  const range = (start.range ?? []) as PlannedMeal[];
  const none = async () => ({ ok: false as const, code: "unavailable", message: "replay: no model call but the scorer's" });
  const r = await planLoop(none as never, score, {
    household, today: fixture.now.slice(0, 10), range, targets: start.targets ?? [], change: start.change ?? null, locked: new Set(start.locked ?? []),
    history, dishNotes: [], newDishesPerWeek: 2, changedNeeds: null, numbers, told: (who, k) => toldOn.get(`${who}|${k}`) ?? null,
    maxRounds: 0, planned: plan, ...(range.length ? {} : { baseline: round0 }),
  }, log);
  if (!r.ok) { log(`${l.id}: the loop failed (${r.code}): ${r.message}`); return null; }
  return r.scores;
}

async function main() {
  const labels = JSON.parse(readFileSync(arg("labels")!, "utf8")) as Label[];
  const set = arg("set") ?? "tuning", only = arg("only")?.split(",");
  const pick = labels.filter((l) => (only ? only.includes(l.id) : set === "all" || (set === "heldout") === l.heldout));
  const out = arg("out")!;
  mkdirSync(out, { recursive: true });
  const rows: CallRow[] = [];
  // --fake: every item passes, no paid call (the plumbing only); each scorer prompt is kept beside the results.
  const prompts: Record<string, string> = {};
  const tier = arg("tier") as ModelRequest["tier"] | undefined;
  const live = appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: rows, ...(tier ? { retier: (req: ModelRequest) => (req.purpose === "score" ? { ...req, tier } : req) } : {}) });
  const ask = askWith(async (req) => {
    prompts[`${Object.keys(prompts).length}`] = `${req.system}\n\n${req.user}`;
    if (!flag("fake")) return live(req);
    const ids = (/(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^.\n]+)/.exec(req.user)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    return { ok: true, json: { items: ids.map((id) => ({ id, fail: false, why: "fake", change: "", quality: 3 })) }, model: "fake" };
  });
  const logs: string[] = [];
  const results = await pool(pick, Number(arg("n") ?? 6), async (l) => {
    const mine: string[] = [];
    const log = (s: string) => mine.push(s);
    const t0 = Date.now();
    const s0 = await scoreOne(l, arg("tapes")!, planScorer(ask, log), log).catch((e) => { log(`error: ${e instanceof Error ? e.stack : String(e)}`); return null; });
    const ms = Date.now() - t0;
    const s = mine.some((x) => x.includes("the first plan could not be scored")) ? null : s0;
    logs.push(`== ${l.id}\n${mine.join("\n")}`);
    if (!s) return { id: l.id, judge: l.judge, scorer: "ERROR" as const, failing: [], judgeMeals: l.failing_meals, scorerMeals: [] as string[], ms };
    const failing = s.items.filter((x) => !x.ok).map((x) => ({ kind: x.kind, id: x.id, who: x.who ?? null, why: x.why, change: x.change, meals: x.meals }));
    const scorerMeals = s.items.filter((x) => x.kind === "meal" && !x.ok).map((x) => x.id);
    return { id: l.id, judge: l.judge, scorer: failingCount(s) ? "FAIL" as const : "PASS" as const, failing, judgeMeals: l.failing_meals, scorerMeals, judgeItems: l.failing_items, ms };
  });
  const ok = results.filter((r) => r.scorer !== "ERROR");
  const agree = ok.filter((r) => r.scorer === r.judge).length;
  const hit = ok.reduce((a, r) => a + r.scorerMeals.filter((k) => r.judgeMeals.includes(k)).length, 0);
  const said = ok.reduce((a, r) => a + r.scorerMeals.length, 0), wanted = ok.reduce((a, r) => a + r.judgeMeals.length, 0);
  const cost = rows.reduce((a, r) => a + r.cost, 0);
  const summary = { set, n: pick.length, scored: ok.length, agreement: ok.length ? agree / ok.length : 0, agreeCount: agree,
    mealPrecision: said ? hit / said : null, mealRecall: wanted ? hit / wanted : null, mealHits: hit, scorerMeals: said, judgeMeals: wanted,
    calls: rows.length, cost, spend: spend.cost, tier: tier ?? "tiers.ts", p50ms: pct(results.map((r) => r.ms), 0.5), maxms: Math.max(...results.map((r) => r.ms)),
    promptChars: Math.round(Object.values(prompts).reduce((a, p) => a + p.length, 0) / Math.max(1, Object.keys(prompts).length)) };
  writeFileSync(join(out, "results.json"), JSON.stringify({ summary, results }, null, 1));
  writeFileSync(join(out, "log.txt"), logs.join("\n\n"));
  writeFileSync(join(out, "prompts.json"), JSON.stringify(prompts, null, 1));
  console.log(JSON.stringify(summary));
  for (const r of results) console.log(`${r.id}: judge ${r.judge}, scorer ${r.scorer}${r.failing.length ? ` (${r.failing.map((f) => `${f.kind}${f.kind === "meal" ? ` ${f.id}` : ""}`).join(", ")})` : ""}`);
}

/** The q-th share of the values, by rank (the median at 0.5). */
const pct = (xs: number[], q: number) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))]! : 0; };

if (import.meta.main) await main();
