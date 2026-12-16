// Eval 3: nutrition, how it runs for each family (spec docs/specs/2026-12-15-planner-nutrition-design.md). Real families on the
// prod tier models over OpenRouter (key from ~/Developer/flock/flock-web-services/.env, never printed). Costs real money.
//
//   bun evals/eval-nutrition.ts --labels                       the numbers read on 15 labelled dishes (lib/nutrition-labels.ts):
//                                                              % error per nutrient; bar: median error ≤ 20% for kcal and protein
//   bun evals/eval-nutrition.ts [--only family-a,...] [--runs 3] [--concurrency 4]
//
// Families: every evals/families/*.json (seedFamily), server/core/fixtures/owner-v5-11-home.json (tree and routine, default
// weights and bars) and the two recorded conversations server/core/fixtures/{museglow-2dec,shiva-v5-5}.json (replayed once a run
// through tell, scripts/replay-v5.ts, and the home it saved seeded like the others). Each run, on its own fresh homes, plans the
// next 7 days with make_plan (the plan op) five times: a baseline with nobody tracked, then
//   inform:        every adult (adult, elder, or no stage) tracked, no targets
//   firm-protein:  the same, and one adult protein_g min 60 (any number is a firm target; owner, 15 Dec)
//   firm-carbs:    the same, and one elder (else an adult) carbs_g max 150
//   soft:          the same, and the first adult's need "More protein" (words with no number: a soft need, no target)
// Tracking, portions, targets and the soft need are written on the person nodes directly (the read is not under test). Portions
// (round 6: per person per dish): one numbers read a run, with everyone usually home's default portions in it, for the dishes of
// the family's plans before the window (reported per person with their stage), kept for the tracked people; a planned dish with
// none gets its default with the plan run's own numbers read.
// Bars (exit 1 when one breaks; none passes unless every scenario of every run planned): inform uses the baseline's revise
// rounds ±0 on ≥ 2 of 3 runs (all of 1 run); no planned dish that no plan/revise answer of the run named (a found dish counts
// when a plan/revise answer named it); the firm scenarios close or shrink ≥ 50% of their first plans' day gaps across families
// (no gap on any family's first plan: not judged, which fails); every child's and toddler's default of each dish no more than
// every adult's and their total below, where a family has both. Reported, no bar: the soft scenario's protein for that adult beside inform's.
// Out: evals/results/nutrition-<timestamp>/report.md + results.json.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import type { ModelCall, ModelRequest } from "../server/model";
import { askWith } from "../server/core/ask";
import { norm } from "../server/core/catalog";
import { portionPeople, readNumbers, type PortionPerson, type Stage } from "../server/core/numbers";
import { convert, dayNumbers, plateNumbers, NUTRIENTS, targetGaps, type DayNumbers, type Gap, type Nutrient, type NutritionTarget, type Portion } from "../server/core/nutrition";
import { perPerson } from "../server/core/plan";
import { dishKey } from "../server/core/shapes";
import { numbersBook } from "../server/dishBook";
import { addDays } from "../server/dates";
import { answerText } from "./lib/answer";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household, type PlannedMeal, type TreeNode } from "../server/core/types";
import { appModel, arg, flag, pool, spend, type CallRow } from "./lib/model";
import { NUMBERS_LABELS } from "./lib/nutrition-labels";
import { seedFamily, UPSTREAM, type Booted, type FamilyFixture } from "./live-families";

const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const log0 = console.log;
if (!flag("verbose")) console.log = (...a: unknown[]) => { if (!String(a[0] ?? "").startsWith("[planner]")) log0(...a); };
const OUT = arg("out") ?? join(import.meta.dir, "results", `nutrition-${flag("labels") ? "labels-" : ""}${stamp}`);
const r1 = (x: number) => Math.round(x * 10) / 10;
const median = (xs: number[]) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const model = (sink?: CallRow[], capture?: (req: ModelRequest, json: unknown) => void): ModelCall => {
  const base = appModel({ upstream: UPSTREAM, prodTiers: true, ...(sink ? { sink } : {}) });
  return async (req) => { const r = await base(req); if (r.ok) capture?.(req, r.json); return r; };
};
const done = (lines: string[], json: unknown, pass: boolean) => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.md"), lines.join("\n"));
  writeFileSync(join(OUT, "results.json"), JSON.stringify(json, null, 1));
  log0(`${lines.join("\n")}\nsaved ${OUT}/report.md and results.json`);
  process.exit(pass ? 0 : 1);
};

// ── --labels: the numbers read on the labelled dishes ──
if (flag("labels")) {
  const calls: CallRow[] = [];
  const r = await readNumbers(askWith(model(calls)), NUMBERS_LABELS.map((l) => l.dish));
  if (!r.ok) { log0(`numbers read failed: ${r.code} ${r.message}`); process.exit(2); }
  const rows = NUMBERS_LABELS.map((l) => {
    const got = r.json.find((x) => norm(x.dish) === norm(l.dish));
    if (!got) return { dish: l.dish, verified: l.verified, missing: true as const };
    // The model's numbers per one of the label's units: through ml for volumes; a piece never converts.
    const per = convert(1, l.unit, got.unit);
    if (per === null) return { dish: l.dish, verified: l.verified, unitMismatch: `${got.unit} vs ${l.unit}`, got };
    const err = Object.fromEntries(NUTRIENTS.map((k) => [k, l.per[k] === 0 ? null : r1((Math.abs(got.per[k] * per - l.per[k]) / l.per[k]) * 100)])) as Record<Nutrient, number | null>;
    return { dish: l.dish, verified: l.verified, ref: l.per, unit: l.unit, model: { unit: got.unit, per: got.per }, scaled: Object.fromEntries(NUTRIENTS.map((k) => [k, r1(got.per[k] * per)])), err };
  });
  const scored = rows.filter((x): x is Extract<typeof x, { err: unknown }> => "err" in x);
  // A row not answered, or answered in a measure that will not convert, is an infinite error for every nutrient: it can only push
  // the median up. A nutrient whose reference is 0 (egg carbs and fibre, curd fibre) has no % error and is left out of that median.
  const med = (k: Nutrient, only?: boolean) => r1(median(rows.filter((x) => !only || x.verified)
    .map((x) => ("err" in x ? x.err[k] : Infinity)).filter((e): e is number => e !== null)));
  const zeroRef = NUMBERS_LABELS.flatMap((l) => NUTRIENTS.filter((k) => l.per[k] === 0).map((k) => `${l.dish} ${k}`));
  const pass = med("kcal") <= 20 && med("protein_g") <= 20;
  const lines = [`# Eval 3 (nutrition, labels) — ${new Date().toISOString().slice(0, 16)}`, "",
    `numbers read on ${NUMBERS_LABELS.length} labelled dishes (lib/nutrition-labels.ts), tier fast (${UPSTREAM.fast}); spend $${spend.cost.toFixed(4)} (${spend.calls} calls)`, "",
    `**Bar (median error ≤ 20% for kcal and protein, all rows): ${pass ? "PASS" : "FAIL"}** (${scored.length} of ${NUMBERS_LABELS.length} scored; a row not scored counts as an infinite error)`, "",
    `Left out of a nutrient's median (reference 0, no % error): ${zeroRef.join(", ") || "none"}.`, "",
    "| median % error | " + NUTRIENTS.join(" | ") + " |", "|---|" + NUTRIENTS.map(() => "---").join("|") + "|",
    `| all rows (${rows.length}, ${scored.length} scored) | ${NUTRIENTS.map((k) => med(k)).join(" | ")} |`,
    `| verified rows (${rows.filter((x) => x.verified).length}, ${scored.filter((x) => x.verified).length} scored) | ${NUTRIENTS.map((k) => med(k, true)).join(" | ")} |`, "",
    "| dish | verified | ref unit | model unit | kcal ref / model | protein | carbs | fat | fibre | % error kcal, P, C, F, Fi |", "|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((x) => "err" in x
      ? `| ${x.dish} | ${x.verified ? "yes" : "no"} | ${x.unit} | ${x.model.unit} | ${NUTRIENTS.map((k) => `${x.ref[k]} / ${x.scaled[k]}`).join(" | ")} | ${NUTRIENTS.map((k) => x.err[k] ?? "–").join(", ")} |`
      : `| ${x.dish} | ${x.verified ? "yes" : "no"} | ${"missing" in x ? "not answered" : `unit mismatch (${x.unitMismatch})`} ||||||||`), ""];
  done(lines, { kind: "eval3-labels", model: UPSTREAM.fast, spend, scored: scored.length, of: NUMBERS_LABELS.length, zeroRef, medians: Object.fromEntries(NUTRIENTS.map((k) => [k, { all: med(k), verified: med(k, true) }])), pass, rows, calls }, pass);
}

// ── Families ──
type Family = { id: string; load: () => Promise<{ fixture: FamilyFixture; now0: string }> };
const FAMILIES_DIR = join(import.meta.dir, "families"), FIXTURES_DIR = join(import.meta.dir, "..", "server", "core", "fixtures");
const fromStored = (k: Booted): FamilyFixture => {
  const s = k.planner.week.households.load();
  const plans = k.planner.week.plans.list("2000-01-01", "2100-01-01").filter((m) => m.status === "cook")
    .map((m) => ({ date: m.date, meal: m.meal, status: "cook" as const, dishes: m.dishes, plates: m.plates.map((p) => ({ who: p.who, dishes: p.dishes })), cook: m.cook ?? null, note: m.note ?? null }));
  return { family: "replayed", tree: s.household.tree, routine: s.household.routine, weights: s.household.weights, bars: s.household.bars, setup: s.setup, plans } as unknown as FamilyFixture;
};
const FAMILIES: Family[] = [
  ...readdirSync(FAMILIES_DIR).filter((f) => f.endsWith(".json")).sort().map((f): Family => ({ id: f.replace(/\.json$/, ""),
    load: async () => ({ fixture: JSON.parse(readFileSync(join(FAMILIES_DIR, f), "utf8")), now0: "2026-12-08" }) })),
  { id: "owner-v5-11-home", load: async () => {
    // Tree and routine only: default weights and bars, and a fresh setup marked past its first plan so make_plan plans a range.
    const home = JSON.parse(readFileSync(join(FIXTURES_DIR, "owner-v5-11-home.json"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "flock-test-eval-nutrition-"));
    try {
      const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db") });
      const setup = { ...k.planner.week.households.load().setup, firstPlan: { from: "2026-12-01", to: "2026-12-03" } };
      return { fixture: { family: "owner-v5-11-home", tree: home.tree, routine: home.routine, weights: { ...DEFAULT_WEIGHTS }, bars: { ...DEFAULT_BARS }, setup, plans: [] } as unknown as FamilyFixture, now0: "2026-12-04" };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },
  ...["museglow-2dec", "shiva-v5-5"].map((name): Family => ({ id: name, load: async () => {
    // A recorded conversation is a chat, not a home: it is replayed through tell on the same models, and the home it saved is
    // the family's seed (the replay's own calls are counted in the run's spend, not in any scenario's).
    const { replay } = await import("../scripts/replay-v5");
    let fixture: FamilyFixture | null = null;
    await replay(name, { model: model(), rows: [], now: new Date("2026-12-01T10:00:00"), label: "eval-nutrition seed", inspect: async (k) => { fixture = fromStored(k); } });
    if (!fixture) throw new Error(`the replay of ${name} saved no home`);
    return { fixture, now0: "2026-12-01" };
  } })),
];

// ── One family, one run ──
const STAGE_ADULT = new Set<Stage | null>(["adult", "elder", null]);
type Person = PortionPerson & { portions: Portion[] };
type Scenario = "baseline" | "inform" | "firm-protein" | "firm-carbs" | "soft";
const SCENARIOS: Scenario[] = ["baseline", "inform", "firm-protein", "firm-carbs", "soft"];
const FIRM: readonly Scenario[] = ["firm-protein", "firm-carbs"];
type TargetWho = { protein: string | null; carbs: string | null };
const home = (n: TreeNode) => n.kind === "person" && n.presence?.usuallyHome !== false;

/** The days planned: from the day after the fixture's last planned or first-plan day (and its start date), 7 days. */
function window(f: FamilyFixture, now0: string): { from: string; now: string } {
  const last = [now0, ...f.plans.map((p) => p.date), ...((f.setup as any)?.firstPlan?.to ? [(f.setup as any).firstPlan.to] : [])].sort().pop()!;
  const from = addDays(last, 1);
  return { from, now: `${addDays(from, -1)}T12:00:00+05:30` };
}

/** The household of a scenario: the adults tracked with their default portions, and the scenario's one target or soft need. */
function scenarioTree(tree: TreeNode[], s: Scenario, people: Person[], targetWho: TargetWho, on: string): TreeNode[] {
  if (s === "baseline") return tree;
  const adults = new Set(people.filter((p) => STAGE_ADULT.has(p.stage)).map((p) => p.id));
  return tree.map((n) => {
    if (!adults.has(n.id)) return n;
    const p = people.find((x) => x.id === n.id)!;
    const targets: NutritionTarget[] = [];
    if (s === "firm-protein" && n.id === targetWho.protein) targets.push({ id: `${n.id}-protein_g`, nutrient: "protein_g", min: 60, max: null, said: { quote: "about 60 g protein a day", by: null, on } });
    if (s === "firm-carbs" && n.id === targetWho.carbs) targets.push({ id: `${n.id}-carbs_g`, nutrient: "carbs_g", min: null, max: 150, said: { quote: "keep carbs under 150 g a day", by: null, on } });
    const soft = s === "soft" && n.id === targetWho.protein ? [{ id: `${n.id}-more-protein`, text: "More protein", meals: [], hard: false, said: { quote: "more protein for them", by: null, on } }] : [];
    return { ...n, nutrition: { on: true }, portions: [...(n.portions ?? []), ...p.portions], ...(targets.length ? { targets } : {}), ...(soft.length ? { needs: [...(n.needs ?? []), ...soft] as TreeNode["needs"] } : {}) };
  });
}

/** A model plan/revise answer's meals as the loop takes them (planStep's reading, simply): each plate, the meal's dishes. */
function answerMeals(json: any, h: Household, keys: Set<string>): PlannedMeal[] {
  const out = new Map<string, PlannedMeal>();
  for (const r of Array.isArray(json?.meals) ? json.meals : []) {
    const [idDate, idMeal] = String(r?.id ?? "").split("|");
    const date = String(r?.date ?? idDate ?? "").trim(), meal = String(r?.meal ?? idMeal ?? "").trim();
    const key = [...keys].find((k) => k.toLowerCase() === `${date}|${meal}`.toLowerCase());
    if (!key || out.has(key)) continue;
    const status = typeof r.status === "string" && r.status ? r.status : "cook";
    const plates = (Array.isArray(r.plates) ? r.plates : []).filter((p: any) => p?.who).map((p: any) => ({ who: String(p.who), dishes: (Array.isArray(p.dishes) ? p.dishes : []).map(String) }));
    const dishes = status === "cook" ? [...new Set([...(Array.isArray(r.dishes) ? r.dishes.map(String) : []), ...plates.flatMap((p: any) => p.dishes)])] : [];
    const [d, m] = key.split("|");
    out.set(key, perPerson({ date: d, meal: m, status, dishes, plates: status === "cook" ? plates : [], cook: null, note: null } as PlannedMeal, h));
  }
  return [...out.values()];
}
const dishesOf = (json: any): string[] => (Array.isArray(json?.meals) ? json.meals : []).flatMap((m: any) => [...(Array.isArray(m?.dishes) ? m.dishes : []), ...(Array.isArray(m?.plates) ? m.plates.flatMap((p: any) => (Array.isArray(p?.dishes) ? p.dishes : [])) : [])]).map(String);
const gapId = (g: Gap) => `${g.who}|${g.date}|${g.target.nutrient}`;
const distance = (g: Gap) => (g.target.min !== null && g.target.min !== undefined && g.have < g.target.min ? g.target.min - g.have : g.have - (g.target.max ?? g.have));

type ScenarioResult = { scenario: Scenario; ok: boolean; error?: string; rounds: number; calls: Record<string, number>; cost: number;
  days: (DayNumbers & { name: string })[]; gapsBefore: { id: string; have: number; distance: number }[]; gapsAfter: { id: string; have: number; distance: number }[];
  firmClosed: number; firmShrunk: number; notFromModel: string[]; usualShare: number | null; planAnswers: number; loop: string[];
  /** What the plan answered (round 4: facts and a view, lib/answer.ts), and its still_short facts. */
  answer?: string; stillShort?: unknown[] };

async function runScenario(f: FamilyFixture, s: Scenario, people: Person[], targetWho: TargetWho, w: { from: string; now: string }): Promise<ScenarioResult> {
  const dir = mkdtempSync(join(tmpdir(), "flock-test-eval-nutrition-"));
  const calls: CallRow[] = [], answers: { purpose: string; json: unknown }[] = [], logs: string[] = [];
  try {
    const k = await boot({ dataDir: dir, dbFile: join(dir, "app.db"), now: () => new Date(w.now), log: (l) => logs.push(l),
      model: model(calls, (req, json) => { if (req.purpose === "plan" || req.purpose === "revise") answers.push({ purpose: req.purpose, json }); }) });
    seedFamily(k, { ...f, tree: scenarioTree(f.tree, s, people, targetWho, w.now.slice(0, 10)) });
    const to = addDays(w.from, 6);
    const r = await k.op("plan", { from: w.from, days: 7 });
    const h = k.planner.week.households.load().household;
    const plan = k.planner.week.plans.list(w.from, to).map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook ?? null, note: m.note ?? null } as PlannedMeal));
    const byPurpose: Record<string, number> = {};
    for (const c of calls) byPurpose[c.purpose] = (byPurpose[c.purpose] ?? 0) + 1;
    const rounds = logs.filter((l) => /^loop: (round \d+ |revise failed|score failed)/.test(l)).length;
    // No planned dish that no plan or revise answer of this run named (code never inserts or renames a dish).
    const said = new Set(answers.flatMap((a) => dishesOf(a.json)).map(norm));
    const notFromModel = [...new Set(plan.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]).filter((d) => !said.has(norm(d))))];
    // The family's usual dishes: every plan before the window, the routine's fixed dishes, and the routine's own words.
    const history = new Set(k.planner.week.plans.list("2000-01-01", addDays(w.from, -1)).flatMap((m) => m.dishes).map(dishKey));
    const fixed = new Set(h.routine.meals.flatMap((m) => [...(m.fill?.own ?? []), ...(m.fill?.always ?? [])]).flatMap((t) => ("dish" in t ? [dishKey(t.dish)] : [])));
    const usualWords = h.routine.meals.map((m) => ` ${norm(m.usual ?? "")} `).join(" ");
    const planned = plan.filter((m) => m.status === "cook").flatMap((m) => m.dishes);
    const usual = planned.filter((d) => history.has(dishKey(d)) || fixed.has(dishKey(d)) || usualWords.includes(` ${dishKey(d)} `));
    const book = numbersBook(k.kit.db), of = (d: string) => book.of(d);
    const names = new Map(h.tree.map((n) => [n.id, n.name]));
    const days = dayNumbers(plateNumbers(plan, h, of)).map((d) => ({ ...d, name: names.get(d.who) ?? d.who }));
    // Gaps on the first plan (the plan answer before any revise round), with the numbers the run read, and on the plan saved.
    const keys = new Set(plan.map((m) => `${m.date}|${m.meal}`));
    // The plan-purpose answers in order: the plan step's answer, then (planStep) its one retry for the meals that answer left out
    // or marked not cooked without cause; the range run makes no other plan call. Taken per meal, the later answer wins, as the
    // retry's meal is the one planStep keeps; a meal is never counted twice.
    const firstByMeal = new Map<string, PlannedMeal>();
    for (const a of answers.filter((x) => x.purpose === "plan")) for (const m of answerMeals(a.json, h, keys)) firstByMeal.set(`${m.date}|${m.meal}`, m);
    const first = [...firstByMeal.values()];
    const before = targetGaps(dayNumbers(plateNumbers(first, h, of)), h, first), after = targetGaps(dayNumbers(plateNumbers(plan, h, of)), h, plan);
    const afterDays = dayNumbers(plateNumbers(plan, h, of));
    let firmClosed = 0, firmShrunk = 0;
    for (const g of FIRM.includes(s) ? before : []) {
      const a = after.find((x) => gapId(x) === gapId(g));
      const partial = afterDays.find((d) => d.who === g.who && d.date === g.date)?.partial ?? true;
      if (!a && !partial) firmClosed++; else if (a && distance(a) < distance(g)) firmShrunk++;
    }
    const gapRow = (g: Gap) => ({ id: gapId(g), have: r1(g.have), distance: r1(distance(g)) });
    const ok = r?.ok === true;
    return { scenario: s, ok, ...(ok ? {} : { error: JSON.stringify(r).slice(0, 300) }), rounds, calls: byPurpose, cost: calls.reduce((a, c) => a + c.cost, 0), days,
      gapsBefore: before.map(gapRow), gapsAfter: after.map(gapRow), firmClosed, firmShrunk, notFromModel, usualShare: planned.length ? r1((usual.length / planned.length) * 100) : null,
      planAnswers: answers.filter((a) => a.purpose === "plan").length, loop: logs.filter((l) => /^(loop|plan): /.test(l)), answer: answerText(r), stillShort: (r as any)?.still_short ?? [] };
  } catch (e) {
    return { scenario: s, ok: false, error: String((e as Error)?.stack ?? e).slice(0, 500), rounds: 0, calls: {}, cost: 0, days: [], gapsBefore: [], gapsAfter: [], firmClosed: 0, firmShrunk: 0, notFromModel: [], usualShare: null, planAnswers: 0, loop: [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Each child's and toddler's default of each dish no more than every adult's, and their total over the dishes both have below
 *  (round 6: per dish; a dish one of them has no default for is not compared). */
function portionsBar(people: Person[]): { applies: boolean; pass: boolean; why: string[] } {
  const young = people.filter((p) => p.stage === "child" || p.stage === "toddler"), adults = people.filter((p) => STAGE_ADULT.has(p.stage));
  if (!young.length || !adults.length) return { applies: false, pass: true, why: [] };
  const count = (p: Person, dish: string) => p.portions.find((x) => norm(x.dish) === norm(dish))?.count ?? null;
  const why: string[] = [];
  for (const a of adults) for (const y of young) {
    const both = y.portions.map((x) => x.dish).filter((d) => count(a, d) !== null);
    if (!both.length) continue;
    for (const d of both) if (count(y, d)! > count(a, d)!) why.push(`${y.name} (${y.stage}) ${d} ${count(y, d)} > ${a.name} ${count(a, d)}`);
    const sum = (p: Person) => both.reduce((t, d) => t + count(p, d)!, 0);
    if (sum(y) >= sum(a)) why.push(`${y.name} (${y.stage}) total ${sum(y)} ≥ ${a.name} ${sum(a)}`);
  }
  return { applies: true, pass: !why.length, why };
}

async function runFamily(fam: Family, run: number) {
  const { fixture: f, now0 } = await fam.load();
  const w = window(f, now0);
  // Stages and default portions for everyone usually home (tracking on, for portionPeople's read only).
  const everyone = { tree: f.tree.map((n) => (home(n) ? { ...n, nutrition: { on: true } } : n)), routine: f.routine, weights: f.weights, bars: f.bars } as Household;
  // The same dishes for everyone, so stages compare: the family's planned dishes before the window, in the units read for them.
  const portionCalls: CallRow[] = [];
  const ask = askWith(model(portionCalls));
  const usual = [...new Set(f.plans.filter((m) => m.status === "cook").flatMap((m) => m.dishes))].slice(0, 12);
  const pp = portionPeople(everyone, null).map((p) => ({ ...p, dishes: usual.map((dish) => ({ dish })) }));
  // One numbers read with everyone's portions (round 6 fix I1), as the planner asks it.
  const got = await readNumbers(ask, usual, undefined, pp);
  const people: Person[] = pp.map((p) => {
    const given = new Set(p.said.filter((x) => x.by === "family" && x.dish).map((x) => norm(x.dish)));
    const rows: Portion[] = got.ok ? got.json.flatMap((x) => (x.counts ?? []).filter((c) => c.who === p.id).map((c) => ({ dish: x.dish, count: c.count, unit: x.unit, by: "model" as const }))) : [];
    return { ...p, portions: rows.filter((x) => !given.has(norm(x.dish))) };
  });
  const adults = people.filter((p) => STAGE_ADULT.has(p.stage));
  const targetWho: TargetWho = { protein: adults[0]?.id ?? null, carbs: (people.find((p) => p.stage === "elder") ?? adults[0])?.id ?? null };
  const scenarios = await pool(SCENARIOS, Number(arg("concurrency") ?? 4), (s) => runScenario(f, s, people, targetWho, w));
  return { family: fam.id, run, from: w.from, portionsOk: got.ok, people: people.map((p) => ({ id: p.id, name: p.name, stage: p.stage, age: p.age, portions: p.portions.map((x) => `${x.dish} ${x.count} ${x.unit ?? "piece"}`) })),
    portionsBar: portionsBar(people), targetWho, scenarios };
}

const RUNS = Number(arg("runs") ?? 3);
const only = arg("only")?.split(",").filter(Boolean);
const chosen = only ? only.map((id) => FAMILIES.find((x) => x.id === id) ?? (() => { log0(`no family ${id}; families: ${FAMILIES.map((x) => x.id).join(", ")}`); return process.exit(2); })()) : FAMILIES;
log0(`Eval 3 (nutrition): ${chosen.map((x) => x.id).join(", ")}, ${RUNS} run(s), models ${JSON.stringify(UPSTREAM)}, out ${OUT}`);
const t0 = Date.now();
const results: Awaited<ReturnType<typeof runFamily>>[] = [];
const errors: string[] = [];
for (const fam of chosen) for (let run = 1; run <= RUNS; run++) {
  try {
    const r = await runFamily(fam, run);
    results.push(r);
    log0(`  ${fam.id} run ${run}: ${r.scenarios.map((s) => `${s.scenario} ${s.ok ? `${s.rounds} rounds` : "FAILED"}`).join(", ")} ($${spend.cost.toFixed(3)} so far)`);
  } catch (e) { errors.push(`${fam.id} run ${run}: ${String((e as Error)?.message ?? e)}`); log0(`  ${fam.id} run ${run}: ERROR ${String((e as Error)?.message ?? e)}`); }
}

// ── Bars ──
const need = Math.ceil((RUNS * 2) / 3);
const roundsBar = chosen.flatMap((fam) => (["inform"] as const).map((s) => {
  const runs = results.filter((r) => r.family === fam.id);
  const same = runs.filter((r) => { const b = r.scenarios.find((x) => x.scenario === "baseline")!, x = r.scenarios.find((y) => y.scenario === s)!; return b.ok && x.ok && b.rounds === x.rounds; }).length;
  return { family: fam.id, scenario: s, same, runs: runs.length, pass: same >= need && runs.length > 0 };
}));
const notFromModel = results.flatMap((r) => r.scenarios.flatMap((s) => s.notFromModel.map((d) => `${r.family} run ${r.run} ${s.scenario}: ${d}`)));
const firmRuns = results.flatMap((r) => r.scenarios.filter((s) => FIRM.includes(s.scenario)));
const firmBefore = firmRuns.reduce((a, s) => a + s.gapsBefore.length, 0);
const firmFixed = firmRuns.reduce((a, s) => a + s.firmClosed + s.firmShrunk, 0);
// Judged only on families whose firm runs had a gap on a first plan; none anywhere is "not judged", never a pass.
const firmJudged = new Set(results.filter((r) => r.scenarios.some((s) => FIRM.includes(s.scenario) && s.gapsBefore.length)).map((r) => r.family));
const firmPass = firmBefore > 0 && firmFixed / firmBefore >= 0.5;
// Every scenario of every run must have planned: a failed one has no rounds, dishes or gaps to judge, so no bar may pass on it.
const failed = results.flatMap((r) => r.scenarios.filter((s) => !s.ok).map((s) => `${r.family} run ${r.run} ${s.scenario}: ${s.error ?? "failed"}`));
const allOk = !failed.length && !errors.length;
const youngBar = results.filter((r) => r.portionsBar.applies);
const bars = [
  { name: "every scenario of every run planned", pass: allOk, detail: allOk ? `${results.length * SCENARIOS.length} of ${results.length * SCENARIOS.length}` : [...failed, ...errors].join("; ") },
  { name: "inform revise rounds = baseline on ≥ 2 of 3 runs", pass: allOk && roundsBar.every((b) => b.pass), detail: roundsBar.map((b) => `${b.family} ${b.scenario} ${b.same}/${b.runs}`).join("; ") },
  { name: "no planned dish the model didn't return", pass: allOk && !notFromModel.length, detail: notFromModel.length ? notFromModel.join("; ") : "none" },
  { name: "firm targets (protein, carbs) close or shrink ≥ 50% of their day gaps", pass: allOk && firmPass, notJudged: firmBefore === 0,
    detail: firmBefore ? `${firmFixed}/${firmBefore} (${r1((firmFixed / firmBefore) * 100)}%), judged on ${[...firmJudged].join(", ")}` : "NOT JUDGED: no firm gap on any family's first plan" },
  { name: "children's and toddlers' default portions below every adult's", pass: allOk && youngBar.every((r) => r.portionsBar.pass), detail: youngBar.length ? youngBar.map((r) => `${r.family} run ${r.run} ${r.portionsBar.pass ? "ok" : r.portionsBar.why.join(", ")}`).join("; ") : "no family with both" },
];
const pass = bars.every((b) => b.pass);

// ── Report ──
const num = (x: number) => String(Math.round(x));
const lines = [`# Eval 3 (nutrition, families) — ${new Date().toISOString().slice(0, 16)}`, "",
  `families ${chosen.map((x) => x.id).join(", ")}; ${RUNS} run(s); models ${Object.entries(UPSTREAM).map(([k, v]) => `${k} ${v}`).join(", ")} (prod tiers); ${((Date.now() - t0) / 60000).toFixed(1)} min; spend $${spend.cost.toFixed(3)} (${spend.calls} calls)`, "",
  "## Bars", "", ...bars.map((b) => `- **${"notJudged" in b && b.notJudged ? "NOT JUDGED (fails)" : b.pass ? "PASS" : "FAIL"}** ${b.name}: ${b.detail}`), ...errors.map((e) => `- ERROR ${e}`), ""];
for (const r of results) {
  lines.push(`## ${r.family}, run ${r.run} (planned ${r.from} + 7 days)`, "", `Default portions${r.portionsOk ? "" : " (the call failed: none assumed)"}; protein target and "More protein" on ${r.targetWho.protein ?? "nobody"}, carbs target on ${r.targetWho.carbs ?? "nobody"}:`, "",
    "| person | stage | age | default portions |", "|---|---|---|---|", ...r.people.map((p) => `| ${p.name} | ${p.stage ?? "–"} | ${p.age ?? "–"} | ${p.portions.join(", ") || "none"} |`), "",
    `Young below adults: ${r.portionsBar.applies ? (r.portionsBar.pass ? "yes" : `NO: ${r.portionsBar.why.join("; ")}`) : "n/a"}`, "");
  const base = r.scenarios.find((s) => s.scenario === "baseline")!;
  const purposes = [...new Set(r.scenarios.flatMap((s) => Object.keys(s.calls)))].sort();
  lines.push("| scenario | ok | revise rounds | " + purposes.map((p) => `${p} calls`).join(" | ") + " | cost | usual-dish share | gaps first plan → saved |", "|---|---|---|" + purposes.map(() => "---").join("|") + "|---|---|---|",
    ...r.scenarios.map((s) => `| ${s.scenario} | ${s.ok ? "yes" : `NO ${s.error ?? ""}`} (${s.planAnswers} plan answer${s.planAnswers === 1 ? "" : "s"}) | ${s.rounds}${s.scenario === "baseline" ? "" : ` (baseline ${base.rounds})`} | ${purposes.map((p) => s.calls[p] ?? 0).join(" | ")} | $${s.cost.toFixed(3)} | ${s.usualShare ?? "–"}% | ${FIRM.includes(s.scenario) ? `${s.gapsBefore.length} → ${s.gapsAfter.length}` : "–"} |`), "");
  // The soft need beside inform: that adult's protein a day, averaged over the full days (reported, no bar).
  const avgProtein = (sc: Scenario) => { const ds = r.scenarios.find((x) => x.scenario === sc)?.days.filter((d) => d.who === r.targetWho.protein && !d.partial) ?? [];
    return ds.length ? num(ds.reduce((a, d) => a + d.numbers.protein_g, 0) / ds.length) : "–"; };
  lines.push(`Soft "More protein": ${r.targetWho.protein ?? "nobody"} averages ${avgProtein("soft")} g protein a day (inform ${avgProtein("inform")} g).`, "");
  for (const s of r.scenarios.filter((x) => x.scenario !== "baseline")) {
    lines.push(`### ${s.scenario}: per-person day totals`, "", "| person | date | kcal | protein g | carbs g | fat g | fibre g | partial |", "|---|---|---|---|---|---|---|---|",
      ...s.days.map((d) => `| ${d.name} | ${d.date} | ${num(d.numbers.kcal)} | ${num(d.numbers.protein_g)} | ${num(d.numbers.carbs_g)} | ${num(d.numbers.fat_g)} | ${num(d.numbers.fibre_g)} | ${d.partial ? "yes" : ""} |`), "");
    if (FIRM.includes(s.scenario)) lines.push(`Gaps on the first plan: ${s.gapsBefore.map((g) => `${g.id} ${g.have} (off by ${g.distance})`).join("; ") || "none"}`,
      `Gaps on the saved plan: ${s.gapsAfter.map((g) => `${g.id} ${g.have} (off by ${g.distance})`).join("; ") || "none"}`, `Firm: ${s.firmClosed} closed, ${s.firmShrunk} shrunk`, "");
  }
}
done(lines, { kind: "eval3-families", runs: RUNS, models: UPSTREAM, spend, bars, errors, results }, pass);
