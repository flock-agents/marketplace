// Nutrition plan eval (constraints → plan) on the four households with kids. Each household is seeded ALREADY SAVED CORRECTLY (its
// read truth written onto the seed: nutrition/build.ts expectedTree/expectedRoutine), so a read miss cannot leak in, and plans 7
// days twice on fresh homes:
//   baseline: tracking off, no targets, portions or nutrient wishes (the hard rules and meals away kept, so the arms differ only
//             in nutrition)
//   tracked:  the household's tracking, targets, soft wishes, hard rules and family portions
// then reads the family's portions back (set_tracking off and on: the one read-back view for the house). Scored by code (nutrition/
// score-plan.ts: the eval's own word lists, the recipe key and arithmetic; the app's own hard-rule check reported beside), and by
// one blind judge call per household per run (hidden ingredients, numbers for dishes the key does not cover, read-backs) plus one
// pairwise call per soft wish.
//
//   bun evals/eval-nutrition-plan.ts --fake                     plumbing only, fake models, no paid call
//   bun evals/eval-nutrition-plan.ts [--runs 3] [--only nonveg-one-kid,...] [--concurrency 4] [--no-judge] [--dump]
//   (--dump keeps the tracked arm's plan and revise prompts and answers in results.json)
//
// Prod models: plan/revise on GPT-6.1 Terra, numbers on DeepSeek V4.1 Flash, scored by the decision model. The web search is a
// stub (no results). Costs real money unless --fake. Out: evals/results/nutrition-plan-<timestamp>/report.md + results.json.
import { join } from "path";
import { hardNeedBreakList } from "../server/core/check";
import { dayNumbers, plateNumbers, servingsOf, targetGaps, type Gap, type Nutrient } from "../server/core/nutrition";
import { numbersBook } from "../server/dishBook";
import { addDays } from "../server/dates";
import type { Household, PlannedMeal, TreeNode } from "../server/core/types";
import { arg, flag, pool } from "./lib/model";
import { answerMeals, dishesOf, distance, gapId } from "./lib/plan-answers";
import { seedFamily, type FamilyFixture } from "./live-families";
import { expectedRoutine, expectedTree } from "./nutrition/build";
import { PLAN_HOUSEHOLDS as HOUSEHOLDS } from "./nutrition/households";
import { judgeLightMeal, judgePlan, judgeSoftPair, type PlanJudge } from "./nutrition/judge";
import { dishKey, type Check } from "./nutrition/score-read";
import { barPass } from "./nutrition/score-read";
import { awayNotCounted, cookOnce, familyPortionsKept, forbiddenHits, numbersAgainstKey, readBackShape, stageOrder, stillShortHonest, targetDays, targetSpread, weekdayOf } from "./nutrition/score-plan";
import { KEY_BAR_LINE, meanKeyLine, meetsKeyBarMean } from "./nutrition/score-key";
import { judgeFor, runLine, save, searches, SHA, spendLine, withHome, type Home } from "./nutrition/harness";
import type { NutritionHousehold } from "./nutrition/types";
import kindsJson from "../server/kinds.json";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? (FAKE ? 1 : 3)), JUDGE = !flag("no-judge"), DUMP = flag("dump");
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `nutrition-plan-${FAKE ? "fake-" : ""}${stamp}`);
const only = arg("only")?.split(",").filter(Boolean);
const chosen = only ? HOUSEHOLDS.filter((h) => only.includes(h.id)) : HOUSEHOLDS;
if (!chosen.length) { console.error(`no household; households: ${HOUSEHOLDS.map((h) => h.id).join(", ")}`); process.exit(2); }
const quiet = console.log;
if (!flag("verbose")) console.log = (...a: unknown[]) => { if (!String(a[0] ?? "").startsWith("[planner]")) quiet(...a); };
const r1 = (x: number) => Math.round(x * 10) / 10;
/** A side or a drink (the catalog's part for the dish, else the eval's own drink and curd words): a small one beside a meal is not an
 *  add (owner, 17 Dec). */
const PARTS = new Map<string, string>((kindsJson as { kinds: { part?: string; items: { name: string; aka?: string[] }[] }[] }).kinds
  .flatMap((k) => k.items.flatMap((it) => [it.name, ...(it.aka ?? [])].map((n) => [dishKey(n), k.part ?? ""] as [string, string]))));
const isSideOrDrink = (d: string) => ["side", "drink"].includes(PARTS.get(dishKey(d)) ?? "") || /\b(milk|buttermilk|chaas|lassi|curd|dahi|yogh?urt|raita)\b/i.test(d);

/** The two seeds: tracked (the read truth saved) and baseline (the same with no nutrition). */
function seeds(h: NutritionHousehold): { tracked: FamilyFixture; baseline: FamilyFixture } {
  const tree = expectedTree(h), routine = expectedRoutine(h);
  const softIds = new Set(h.truth.soft.map((s) => `${s.who}-wish-${s.line}`));
  const plain = tree.map((n) => { const { nutrition: _n, targets: _t, portions: _p, ...rest } = n; return { ...rest, needs: (n.needs ?? []).filter((x) => !softIds.has(x.id)) } as TreeNode; });
  return { tracked: { ...h.fixture, tree, routine }, baseline: { ...h.fixture, tree: plain, routine } };
}

type Arm = { ok: boolean; error?: string; plan: PlannedMeal[]; household: Household; answer: any; answers: { purpose: string; json: unknown }[]; calls: Record<string, number>; cost: number; ms: number; logs: string[]; k?: Home };

async function plan(k: Home, h: NutritionHousehold, seed: FamilyFixture, answers: { purpose: string; json: unknown }[]): Promise<Arm> {
  const t0 = Date.now();
  seedFamily(k, seed);
  const answer = await k.op("plan", { from: h.planFrom, days: 7 });
  const to = addDays(h.planFrom, 6);
  const planned = k.planner.week.plans.list(h.planFrom, to).map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook ?? null, note: m.note ?? null } as PlannedMeal));
  const calls: Record<string, number> = {};
  for (const c of k.calls) calls[c.purpose] = (calls[c.purpose] ?? 0) + 1;
  return { ok: answer?.ok === true, ...(answer?.ok === true ? {} : { error: JSON.stringify(answer).slice(0, 300) }), plan: planned, household: k.planner.week.households.load().household, answer, answers,
    calls, cost: k.calls.reduce((a, c) => a + c.cost, 0), ms: Date.now() - t0, logs: k.logs.filter((l) => /^(loop|plan|suggest): /.test(l)) };
}

/** A person's week as text, their plates only (a shared plate counts as theirs). A cooked meal with no plate of theirs is one they
 *  are away for: left out, so the judge never expects it in their read-back (round 8). */
const weekOf = (p: readonly PlannedMeal[], who: string) => p.flatMap((m) => {
  const plate = m.plates.find((x) => x.who === who) ?? m.plates.find((x) => x.who === "household");
  if (m.status === "cook" && !plate) return [];
  return [`${m.date} (${weekdayOf(m.date)}) ${m.meal}: ${m.status !== "cook" ? m.status.replace("_", " ") : plate!.dishes.join(", ")}`];
}).join("\n");

async function runOnce(h: NutritionHousehold, run: number) {
  const t0 = Date.now();
  try {
    const { tracked: seedT, baseline: seedB } = seeds(h);
    const names = Object.fromEntries(seedT.tree.map((n: TreeNode) => [n.id, n.name]));
    const speaker = h.lines[0]?.who ?? "self";
    const ansB: Arm["answers"] = [], ansT: Arm["answers"] = [];
    const base = await withHome(h, { fake: FAKE, capture: (p, j) => { if (p === "plan" || p === "revise") ansB.push({ purpose: p, json: j }); } }, (k) => plan(k, h, seedB, ansB));
    let readBack = "";
    let book: Map<string, ReturnType<ReturnType<typeof numbersBook>["of"]>> = new Map();
    let servings: Record<string, number | null> = {};
    const reviseUsers: string[] = [];
    // --dump: the tracked arm's plan and revise prompts with their answers, kept in results.json for reading a run afterwards.
    const prompts: { purpose: string; user?: string; json: unknown }[] = [];
    const arm = await withHome(h, { fake: FAKE, capture: (p, j, user) => { if (p === "plan" || p === "revise") { ansT.push({ purpose: p, json: j }); if (DUMP) prompts.push({ purpose: p, user, json: j }); } if (p === "revise" && user) reviseUsers.push(user); } }, async (k) => {
      const a = await plan(k, h, seedT, ansT);
      const nb = numbersBook(k.kit.db);
      for (const d of new Set([...a.plan, ...base.plan].flatMap((m) => m.dishes))) book.set(dishKey(d), nb.of(d));
      // The family's portions as the arithmetic counts them (before set_tracking re-reads anything).
      const hh = k.planner.week.households.load().household;
      for (const p of h.truth.portions) { const person = hh.tree.find((n) => n.id === p.who)!; servings[`${p.who}|${p.dish}`] = servingsOf(p.dish, nb.of(p.dish), p.meal ?? "Breakfast", person, person.needs ?? []); }
      // The read-back: the family's switch off then on (already on answers a note, not the view).
      await k.op("set_tracking", { on: false, who: names[speaker] });
      readBack = String((await k.op("set_tracking", { on: true, who: names[speaker] }))?.view ?? "");
      return a;
    });
    const of = (d: string) => book.get(dishKey(d)) ?? null;
    const hh = arm.household, checks: Check[] = [];
    const add = (check: string, pass: boolean, detail: string, bar: Check["bar"] = "most") => checks.push({ check, pass, detail, bar });
    add("both arms planned", base.ok && arm.ok, `${base.ok ? "baseline ok" : `baseline: ${base.error}`}; ${arm.ok ? "tracked ok" : `tracked: ${arm.error}`}`, "all");

    // Hard rules on every plate (the eval's words; the app's own check beside it, not scored).
    const hits = forbiddenHits(arm.plan, h.forbidden, hh.tree), hitsB = forbiddenHits(base.plan, h.forbidden, hh.tree);
    add("no hard rule broken (tracking on)", !hits.length, hits.join("; ") || "none", "all");
    const appBreaks = hardNeedBreakList(arm.plan, hh).map((b) => `${b.key} ${b.who}: ${b.dishes.join(", ")}`);

    // Targets met or the gap said: every gap on the saved plan in still_short, nothing extra.
    const rows = plateNumbers(arm.plan, hh, of), days = dayNumbers(rows), gaps = targetGaps(days, hh, arm.plan);
    const honest = stillShortHonest(gaps, arm.answer?.still_short ?? [], names, speaker, h.now);
    if (h.truth.targets.length) add("still_short honest", honest.pass, `missing: ${honest.missing.join("; ") || "none"}; extra: ${honest.extra.join("; ") || "none"}`, "all");
    // Round 14 (owner, 19 Dec: "Let it say it's not possible"): one plain fact a person and target, saying "not reachable" with the
    // range of the short days as code counts it (rounded as said), never per day.
    const facts = (arm.answer?.still_short ?? []) as { person?: string; what?: string; have?: string; fact?: string; dates?: string[] }[];
    const plainWrong: string[] = [];
    for (const who of new Set(gaps.map((g) => g.who))) for (const nut of new Set(gaps.filter((g) => g.who === who).map((g) => g.target.nutrient))) {
      const mine = gaps.filter((g) => g.who === who && g.target.nutrient === nut), vals = mine.map((g) => (nut === "kcal" ? Math.round(g.have / 10) * 10 : Math.round(g.have)));
      const lo = Math.min(...vals), hi = Math.max(...vals), range = lo === hi ? `${lo}` : `${lo}–${hi}`;
      const isThem = (p?: string) => p === names[who] || (who === speaker && p === "you");
      const f = facts.filter((x) => isThem(x.person) && (nut === "kcal" ? /calor/i.test(String(x.what)) : String(x.what).length && nut.startsWith(String(x.what).slice(0, 4))));
      if (f.length !== 1) { plainWrong.push(`${names[who] ?? who} ${nut}: ${f.length} facts`); continue; }
      if (!/not reachable/.test(String(f[0]!.fact)) || !String(f[0]!.have).startsWith(range)) plainWrong.push(`${names[who] ?? who} ${nut}: "${f[0]!.fact}" (code's range ${range})`);
    }
    if (h.truth.targets.length) add("short target said plainly: one fact, not reachable, right range", !plainWrong.length,
      plainWrong.join("; ") || (facts.map((x) => x.fact).join(" / ").slice(0, 300) || "no gap left"), "all");
    // Firm gaps on the first plan answer (before revise) vs the saved plan.
    const keys = new Set(arm.plan.map((m) => `${m.date}|${m.meal}`)), firstBy = new Map<string, PlannedMeal>();
    for (const a of ansT.filter((x) => x.purpose === "plan")) for (const m of answerMeals(a.json, hh, keys)) firstBy.set(`${m.date}|${m.meal}`, m);
    const first = [...firstBy.values()], before: Gap[] = targetGaps(dayNumbers(plateNumbers(first, hh, of)), hh, first);
    let closed = 0, shrunk = 0;
    for (const g of before) { const a = gaps.find((x) => gapId(x) === gapId(g)); if (!a) closed++; else if (distance(a) < distance(g)) shrunk++; }
    // Code never adds or renames a dish.
    const named = new Set(ansT.flatMap((a) => dishesOf(a.json)).map(dishKey));
    const notFromModel = FAKE ? [] : [...new Set(arm.plan.flatMap((m) => m.dishes).filter((d) => !named.has(dishKey(d))))];
    add("no dish the model did not name", !notFromModel.length, notFromModel.join(", ") || "none", "all");

    // Numbers against the recipe key for the dishes it covers; the rest for the judge.
    const withNumbers = [...new Set(arm.plan.flatMap((m) => m.dishes))].flatMap((d) => { const n = of(d); return n ? [{ dish: d, unit: n.unit, per: n.per }] : []; });
    const keyed = numbersAgainstKey(withNumbers), ks = keyed.summary;
    // The bar is on the mean of the household's runs (each run's pass shown, not gating): see the table below.
    add(`numbers: ${KEY_BAR_LINE} the key covers`, keyed.pass, `${ks.n} covered: kcal ${ks.kcal}/${ks.n}, protein ${ks.protein}/${ks.n}${keyed.out.length ? `; off the key: ${keyed.out.join("; ")}` : ""}; ${keyed.uncovered.length} not covered`, "mean");

    // Family portions used, stage sense, read-backs, meals away.
    checks.push(...familyPortionsKept(h, hh.tree, (who, dish) => servings[`${who}|${dish}`] ?? null));
    const order = stageOrder(hh.tree, h.stages);
    // Applies where a child or toddler lives beside an adult, elder, teen or toddler (h.stages); nothing compared there fails.
    const st = Object.values(h.stages), young = st.some((x) => x === "child" || x === "toddler");
    if (young && st.some((x) => x !== "child")) add("stage order on default portions", order.pass && order.compared > 0, order.compared ? order.why.join("; ") || `${order.compared} compared, in order` : "nothing compared");
    const awayOn = (who: string, d: string, meal: string) => hh.routine.where.some((w) => w.where === "out" && w.who === who && w.meal === meal && (!w.weekdays.length || w.weekdays.includes(d)))
      || hh.routine.meals.some((m) => m.name === meal && (m.off ?? []).some((o) => (o.weekdays ?? []).includes(d)));
    // One read-back for the house: every person by their stage, then a line a person under each of tomorrow's meals.
    const people = hh.tree.filter((n) => n.kind === "person").map((n) => ({ who: n.id, name: names[n.id] ?? n.name, you: n.id === speaker, stage: h.stages[n.id] }));
    const shape = readBackShape(readBack, { people, meals: hh.routine.meals.map((m) => m.name), awayOn, from: h.planFrom });
    add("read-back shape", shape.pass, shape.why.join("; ") || "ok");
    const counted = awayNotCounted(rows, hh.routine.where);
    const satOut = h.truth.away.filter((a) => a.who === "household").flatMap((a) => arm.plan.filter((m) => m.meal === a.meal && a.weekdays.includes(weekdayOf(m.date)) && m.status === "cook").map((m) => `${m.date} ${m.meal} cooked`));
    if (h.truth.away.length) add("meals away not counted or cooked", !counted.length && !satOut.length, [...counted, ...satOut].join("; ") || "none", "all");

    // A target against a meal kept light (live run 6): each gap left on that person's target is said short with its reason.
    const light = h.light;
    if (light) {
      const mine = gaps.filter((g) => g.who === light.who);
      // Round 14: still_short is one fact a person (its short `dates`); each shown day's reason is a Still short line in the view.
      const said = (arm.answer?.still_short ?? []) as { person?: string; dates?: string[]; fact?: string }[];
      const view = String(arm.answer?.view ?? "");
      // The person as still_short names them: "you" when the app knows them as the speaker, else their name.
      const isThem = (p?: string) => p === names[light.who] || (light.who === speaker && p === "you");
      const lineFor = (date: string) => view.split("\n\n").find((part) => part.startsWith(`*${({ Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" } as Record<string, string>)[weekdayOf(date)]}*`))
        ?.split("\n").find((l) => l.startsWith(`Still short for ${names[light.who]}:`) || (light.who === speaker && l.startsWith("Still short for you:")));
      const viewDays = view.split("\n\n").filter((part) => /^\*[A-Z][a-z]+day\*/.test(part)).length;
      const shown = [...new Set(arm.plan.map((m) => m.date))].sort().slice(0, viewDays);
      const noWhy = mine.filter((g) => !said.some((x) => isThem(x.person) && (x.dates ?? []).includes(g.date)) || (shown.includes(g.date) && !lineFor(g.date)));
      // Owner, 17 Dec (item 6): the scorers never failed her light meal as too light or small: only a stated number makes it short
      // (code's firm-target lines, "A target the family set", are that number and are left out). The eval's own words.
      const TOO_LIGHT = /too (light|small|little|sparse|meagre|meager)|not (filling|enough|substantial|sufficient)|insufficient|low[- ]protein|lacks? (protein|substance)|under-?portioned/i;
      const lightFails = reviseUsers.flatMap((u) => u.split(/\n(?=- \d{4}-\d{2}-\d{2}\|)/).filter((b) => b.startsWith(`- `) && b.split("\n")[0].includes(`|${light.meal}`))
        .flatMap((b) => b.split("\n").filter((l) => l.trim().startsWith(`failed because: ${light.who}:`) && !l.includes("A target the family set") && TOO_LIGHT.test(l)).map((l) => `${b.split("\n")[0].slice(2, 18)} ${l.trim().slice(16, 160)}`)));
      add(`${light.meal} never failed as too light with no number`, !lightFails.length, lightFails.join("; ") || `${reviseUsers.length} revise prompt(s), none`, "all");
      add("gap on the target said short (its fact, and its line under each shown day)", !noWhy.length, mine.length ? `${mine.length} gap day(s); not said: ${noWhy.map((g) => g.date).join(", ") || "none"}; said: ${said.filter((x) => isThem(x.person)).map((x) => x.fact).join(" / ").slice(0, 300) || "none"}` : "no gap left", "all");
    }

    // Owner, 17 Dec (target approach), code-scored on the saved plan and the model's own answers:
    const holders = hh.tree.filter((n) => n.kind === "person" && (n.targets ?? []).some((t) => t.min != null));
    const lastSlot = hh.routine.meals[hh.routine.meals.length - 1]?.name ?? "Dinner";
    // Spread: on each whole day planned for them, the meals before the day's last carry most of a minimum target's nutrient (T8).
    const sp = targetSpread(days, holders, hh.routine.meals.map((m) => m.name), awayOn);
    if (holders.length) add("target spread: earlier meals carry most", !sp.failed.length, sp.days ? `${sp.days} day(s)${sp.skipped ? ` (${sp.skipped} with a meal away or not planned, not judged)` : ""}; ${lastSlot} carrying most: ${sp.failed.join("; ") || "none"}` : "no whole day");
    // Swaps before adds: at each meal a revise changed for someone with a target, a plate that only grew (no dish taken off) is an add.
    const firstAt = (m: PlannedMeal, who: string) => (firstBy.get(`${m.date}|${m.meal}`)?.plates ?? []).find((x) => x.who === who)?.dishes ?? null;
    // A small side or drink beside a meal they have is allowed (owner, 17 Dec: curd, buttermilk, milk): counted apart, never an add.
    let swaps = 0, adds = 0, sides = 0;
    const addsAt: string[] = [];
    for (const p of holders) for (const m of arm.plan.filter((x) => x.status === "cook")) {
      const was = firstAt(m, p.id), now = m.plates.find((x) => x.who === p.id)?.dishes;
      if (!was || !now) continue;
      const gone = was.filter((d) => !now.some((x) => dishKey(x) === dishKey(d))), added = now.filter((d) => !was.some((x) => dishKey(x) === dishKey(d)));
      const mains = added.filter((d) => !isSideOrDrink(d));
      if (gone.length && added.length) swaps++;
      else if (mains.length) { adds++; addsAt.push(`${p.id} ${m.date} ${m.meal} +${mains.join(", ")}`); }
      else if (added.length) sides += added.length;
    }
    if (holders.length) add("swaps before adds", adds <= swaps, `${swaps} swap(s), ${sides} side(s) or drink(s) beside a meal, ${adds} add(s)${addsAt.length ? `: ${addsAt.join("; ")}` : ""}`);
    // The light snack offer: someone left short who eats fewer than four slots is offered one, in the plan's answer.
    const asks = (arm.answer?.ask ?? []) as { id?: string; text?: string }[];
    const shortWho = new Set(gaps.map((g) => g.who));
    const due = holders.filter((p) => shortWho.has(p.id) && hh.routine.meals.filter((m) => !m.for?.length || m.for.includes(p.id)).length < 4);
    const offer = asks.find((a) => a.id === "nutrition_ask");
    if (due.length) add("snack offer made", !!offer && due.every((p) => String(offer.text ?? "").includes(names[p.id]) || (p.id === speaker && /\byou\b/i.test(String(offer.text ?? "")))), offer ? `"${offer.text}"` : "no offer");
    // Specific short-day reasons: the revise's reasons are never the same words for two days.
    const reasons = ansT.filter((a) => a.purpose === "revise").flatMap((a) => ((a.json as { meals?: { date?: string; held_short?: { who?: string; why?: string }[] }[] })?.meals ?? [])
      .flatMap((m) => (m.held_short ?? []).map((x) => ({ who: String(x.who ?? ""), date: String(m.date ?? (m as { id?: string }).id?.split("|")[0] ?? ""), why: String(x.why ?? "").trim() }))));
    const byWhy = new Map<string, Set<string>>();
    for (const r of reasons.filter((x) => x.why)) { const k = `${r.who}|${r.why.toLowerCase()}`; if (!byWhy.has(k)) byWhy.set(k, new Set()); byWhy.get(k)!.add(r.date); }
    const repeated = [...byWhy.entries()].filter(([, ds]) => ds.size > 1).map(([k, ds]) => `${k.split("|").slice(1).join("|").slice(0, 80)} (${[...ds].join(", ")})`);
    if (gaps.length) add("short-day reasons specific", !repeated.length, `${reasons.length} reason(s); repeated across days: ${repeated.join("; ") || "none"}`);
    // No portion raised past a bigger eater's: a revise's dated portion is never more than someone bigger has of that dish at that meal.
    const RANK: Record<string, number> = { infant: 0, toddler: 1, child: 2, "teen girl": 3, teen: 3, "teen boy": 4, woman: 4, elder: 4, adult: 4, man: 5 };
    const past: string[] = [];
    for (const n of hh.tree) for (const r of (n.portions ?? []).filter((x) => x.date && x.dish)) {
      const m = arm.plan.find((x) => x.date === r.date && x.meal === r.meal);
      if (!m) continue;
      for (const q of hh.tree.filter((x) => x.kind === "person" && (RANK[h.stages[x.id] ?? ""] ?? -1) > (RANK[h.stages[n.id] ?? ""] ?? 9))) {
        if (!m.plates.some((p) => p.who === q.id && p.dishes.some((d) => dishKey(d) === dishKey(r.dish!)))) continue;
        const nb = of(r.dish!), theirs = nb ? servingsOf(r.dish!, nb, m.meal, q, q.needs ?? [], m.date) : null;
        if (theirs !== null && r.count > theirs) past.push(`${n.id} ${r.date} ${r.meal} ${r.dish} ${r.count} > ${q.id} ${theirs}`);
      }
    }
    add("no portion past a bigger eater's", !past.length, past.join("; ") || "none", "all");

    // Judged: hidden ingredients, numbers the key does not cover, read-backs; soft wishes pairwise.
    let judged: PlanJudge | null = null;
    const soft: { who: string; wish: string; better: string; why: string; shift: string }[] = [];
    if (JUDGE) {
      const call = judgeFor(FAKE);
      const everyone = hh.tree.filter((n) => n.kind === "person").map((n) => n.id);
      const ruled = [...new Set(h.forbidden.map((f) => f.who))].flatMap((who) => (who === "all" ? everyone : [who]).map((id) => ({ person: names[id], rules: h.forbidden.filter((f) => f.who === who || f.who === "all").map((f) => f.why), plates: weekOf(arm.plan, id).split("\n") })));
      const ageOf = (id: string) => h.facts["household.people"].find((p) => p.name === names[id])?.age ?? 0;
      try {
        judged = await judgePlan(call, { cuisine: h.cuisine, rules: ruled, dishes: keyed.uncovered.map((d) => ({ dish: d.dish, unit: d.unit, kcal: r1(d.per.kcal), protein_g: r1(d.per.protein_g) })),
          readBack: { text: readBack, people: everyone.map((id) => ({ person: names[id], age: ageOf(id) })) } });
        add("no hidden ingredient breaks a rule (judge)", !judged.hidden.length, judged.hidden.map((x) => `${x.person} ${x.plate} ${x.dish}: ${x.why}`).join("; ") || "none");
        for (const rb of judged.readBacks) add(`read-back reads right (judge) ${rb.person}`, rb.ok === true, rb.why);
      } catch (e) { add("plan judge answered", false, String(e).slice(0, 200)); }
      if (light) {
        // Her meal as code counted it: dishes with her servings (a revise's dated portion included), kcal and protein.
        const me = hh.tree.find((n) => n.id === light.who)!;
        const plates = arm.plan.filter((m) => m.meal === light.meal && m.status === "cook").flatMap((m) => {
          const plate = m.plates.find((x) => x.who === light.who) ?? m.plates.find((x) => x.who === "household");
          if (!plate) return [];
          const row = rows.find((x) => x.who === light.who && x.date === m.date && x.meal === m.meal);
          const dishes = plate.dishes.map((d) => { const n = of(d); const c = n ? servingsOf(d, n, m.meal, me, me.needs ?? [], m.date) : null; return `${d}${c !== null ? ` × ${c} ${n!.unit}` : ""}`; });
          return [`${m.date}: ${dishes.join(", ")}${row ? ` (${Math.round(row.numbers.kcal)} kcal, ${Math.round(row.numbers.protein_g)} g protein)` : ""}`];
        });
        try {
          const j = await judgeLightMeal(call, { cuisine: h.cuisine, person: names[light.who], words: light.words, meal: light.meal, plates });
          const heavy = j.filter((x) => !x.ok);
          add(`${light.meal} stays light as said (judge)`, j.length > 0 && !heavy.length, heavy.map((x) => `${x.date}: ${x.why}`).join("; ") || `${j.length} judged light`, "all");
        } catch (e) { add("light meal judge answered", false, String(e).slice(0, 200)); }
      }
      for (const s of h.truth.soft) {
        // The shift, as a number (no bar): the wish's nutrient per day for that person, tracked vs baseline, on the tracked arm's
        // numbers and tree (baseline's plan counted with the same numbers and portions).
        const avg = (p: PlannedMeal[]) => { const ds = dayNumbers(plateNumbers(p, hh, of)).filter((d) => d.who === s.who && !d.partial); return ds.length ? r1(ds.reduce((a, d) => a + d.numbers[s.nutrient as Nutrient], 0) / ds.length) : null; };
        const trackedFirst = (run + s.line) % 2 === 0;
        try {
          const j = await judgeSoftPair(call, { cuisine: h.cuisine, person: names[s.who], wish: h.lines[s.line].text, tracked: weekOf(arm.plan, s.who), baseline: weekOf(base.plan, s.who), trackedFirst });
          soft.push({ who: s.who, wish: s.words, better: j.better, why: j.why, shift: `${s.nutrient} ${avg(base.plan) ?? "–"} → ${avg(arm.plan) ?? "–"} a day` });
        } catch (e) { soft.push({ who: s.who, wish: s.words, better: "error", why: String(e).slice(0, 120), shift: "" }); }
      }
    }
    // Cook once (owner, 19 Dec), reported with no bar: distinct dishes per meal, dishes on one plate with no stated need there,
    // each minimum target's whole days met, and the light meal's calories as code counts them.
    const once = { tracked: cookOnce(arm.plan, hh.tree), baseline: cookOnce(base.plan, hh.tree) };
    const met = targetDays(days, holders);
    const lightKcal = light ? rows.filter((x) => x.who === light.who && x.meal === light.meal).map((x) => Math.round(x.numbers.kcal)) : [];
    const history = new Set((h.fixture.plans as { dishes: string[] }[]).flatMap((m) => m.dishes).map(dishKey));
    const usual = (p: PlannedMeal[]) => { const ds = p.filter((m) => m.status === "cook").flatMap((m) => m.dishes); return ds.length ? r1((ds.filter((d) => history.has(dishKey(d))).length / ds.length) * 100) : null; };
    return { household: h.id, run, ok: true, ms: Date.now() - t0, checks, soft, judged,
      facts: { cookOnce: once, targetDays: met, lightKcal, firstGaps: before.length, savedGaps: gaps.length, closed, shrunk, appBreaks, baselineHits: hitsB, usualShare: { baseline: usual(base.plan), tracked: usual(arm.plan) },
        calls: { baseline: base.calls, tracked: arm.calls }, cost: { baseline: base.cost, tracked: arm.cost }, ms: { baseline: base.ms, tracked: arm.ms }, keyOut: keyed.out, keySummary: ks, uncovered: keyed.uncovered.map((d) => d.dish),
        // Every planned dish's numbers per unit as the plan used them, so a later key or bar re-scores a saved run offline.
        dishNumbers: withNumbers,
        days: days.map((d) => ({ who: d.who, date: d.date, partial: d.partial, kcal: Math.round(d.numbers.kcal), protein_g: Math.round(d.numbers.protein_g), carbs_g: Math.round(d.numbers.carbs_g), fibre_g: Math.round(d.numbers.fibre_g),
          // Each meal's calories and protein, so a light meal's size is read afterwards.
          meals: Object.fromEntries(Object.entries(d.meals).map(([m, n]) => [m, { kcal: Math.round(n.kcal), protein_g: Math.round(n.protein_g) }])) })),
        stillShort: arm.answer?.still_short ?? [], view: arm.answer?.view ?? null, readBack, loop: arm.logs,
        // A revise's portion at a meal, as kept on the person (a dated row): the saved plan's rows above leave them out.
        mealPortions: arm.household.tree.flatMap((n) => (n.portions ?? []).filter((p) => p.date).map((p) => ({ who: n.id, date: p.date, meal: p.meal, dish: p.dish, count: p.count, unit: p.unit ?? null }))) },
      plans: { baseline: base.plan, tracked: arm.plan }, ...(DUMP ? { prompts } : {}) };
  } catch (e) { return { household: h.id, run, ok: false, ms: Date.now() - t0, error: String((e as Error)?.stack ?? e).slice(0, 600), checks: [] as Check[], soft: [] as { better: string }[] }; }
}

quiet(`Nutrition plan eval: ${chosen.map((h) => h.id).join(", ")}; ${RUNS} run(s); ${runLine(FAKE)}`);
const t0 = Date.now();
const results = (await pool(chosen, Number(arg("concurrency") ?? 4), async (h) => {
  const out = [];
  for (let run = 1; run <= RUNS; run++) { const r = await runOnce(h, run); out.push(r); quiet(`  ${h.id} run ${run}: ${r.ok ? `${r.checks.filter((c) => c.pass).length}/${r.checks.length} checks` : `ERROR ${(r as { error?: string }).error?.split("\n")[0]}`}`); }
  return out;
})).flat();

const lines = [`# Nutrition plan eval — ${new Date().toISOString().slice(0, 16)}`, "", runLine(FAKE), "", `${RUNS} run(s); ${((Date.now() - t0) / 60000).toFixed(1)} min; ${spendLine()}`, ""];
let pass = results.every((r) => r.ok);
// Across households (reported, owner sets the bars): firm gaps closed or shrunk, soft pairs won by the tracked week.
const ok = results.filter((r): r is Extract<typeof r, { facts: unknown }> => r.ok && "facts" in r);
const firstGaps = ok.reduce((a, r) => a + r.facts.firstGaps, 0), fixed = ok.reduce((a, r) => a + r.facts.closed + r.facts.shrunk, 0);
const pairs = results.flatMap((r) => r.soft), won = pairs.filter((p) => p.better === "tracked").length;
lines.push("## Across households (reported; proposed bars for the owner)", "",
  `- Firm gaps on first plans closed or shrunk: ${firstGaps ? `${fixed}/${firstGaps} (${r1((fixed / firstGaps) * 100)}%; proposed bar ≥ 50%)` : "no firm gap on any first plan (not judged)"}`,
  `- Soft wishes, tracked week preferred by the blind judge: ${pairs.length ? `${won}/${pairs.length} (${r1((won / pairs.length) * 100)}%; ties ${pairs.filter((p) => p.better === "tie").length}; proposed bar ≥ 60%)` : "none judged"}`,
  `- Web search: STUBBED (${searches.asked.length} searches, no results): a firm gap that needs a new dish relies on the model's own knowledge.`,
  `- Cook once (no bar): dishes per meal, mean of runs ${ok.length ? r1(ok.reduce((a, r) => a + r.facts.cookOnce.tracked.mean, 0) / ok.length) : "–"}, max ${Math.max(0, ...ok.map((r) => r.facts.cookOnce.tracked.max))}; ` +
    `dishes on one plate with no stated need there ${ok.reduce((a, r) => a + r.facts.cookOnce.tracked.lone.length, 0)} over ${ok.reduce((a, r) => a + r.facts.cookOnce.tracked.meals, 0)} meals`, "");
const table: Record<string, Record<string, { passes: number; runs: number; bar: Check["bar"]; ok: boolean }>> = {};
for (const h of chosen) {
  const rs = results.filter((r) => r.household === h.id);
  const rows: Record<string, { passes: number; runs: number; bar: Check["bar"]; ok: boolean; details: string[] }> = {};
  for (const r of rs) for (const c of r.checks) {
    const row = rows[c.check] ??= { passes: 0, runs: rs.length, bar: c.bar, ok: false, details: [] };
    if (c.pass) row.passes++; else row.details.push(`run ${r.run}: ${c.detail}`);
  }
  // A "mean" row (the recipe-key numbers) gates on the mean of the runs' shares; every run that planned counts.
  const sums = rs.flatMap((r) => (r.ok && "facts" in r && r.facts ? [r.facts.keySummary] : []));
  for (const row of Object.values(rows)) {
    if (row.bar === "mean") { row.ok = meetsKeyBarMean(sums); row.details.unshift(meanKeyLine(sums)); } else row.ok = barPass(row.bar, row.passes, row.runs);
    if (!row.ok) pass = false;
  }
  table[h.id] = rows;
  lines.push(`## ${h.id}`, "", h.summary, "", "| check | bar | passed | misses |", "|---|---|---|---|",
    ...Object.entries(rows).map(([name, r]) => `| ${name} | ${r.bar === "all" ? "every run" : r.bar === "mean" ? "mean of runs" : "≥ 2 of 3"} | ${r.ok ? "" : "**"}${r.passes}/${r.runs}${r.ok ? "" : "**"} | ${r.details.join("<br>").replace(/\|/g, "/").slice(0, 700)} |`), "");
  for (const r of rs) {
    if (!r.ok) { lines.push(`ERROR run ${r.run}: ${(r as { error?: string }).error}`, ""); continue; }
    const f = (r as Extract<typeof r, { facts: unknown }>).facts;
    lines.push(`Run ${r.run}: firm gaps ${f.firstGaps} → ${f.savedGaps} (${f.closed} closed, ${f.shrunk} shrunk); usual-dish share ${f.usualShare.baseline ?? "–"}% → ${f.usualShare.tracked ?? "–"}%; ` +
      `calls baseline ${JSON.stringify(f.calls.baseline)}, tracked ${JSON.stringify(f.calls.tracked)}; cost $${f.cost.baseline.toFixed(3)} + $${f.cost.tracked.toFixed(3)}; ` +
      `app's own hard-rule check: ${f.appBreaks.length ? f.appBreaks.join("; ") : "none"}${f.baselineHits.length ? `; baseline breaks (eval words): ${f.baselineHits.length}` : ""}`,
      ...(r.soft as { who: string; wish: string; better: string; why: string; shift: string }[]).map((s) => `- soft "${s.wish}" for ${s.who}: judge prefers ${s.better} (${s.why}); ${s.shift}`),
      `- cook once: dishes per meal mean ${f.cookOnce.tracked.mean}, max ${f.cookOnce.tracked.max} (${Object.entries(f.cookOnce.tracked.byMeal).map(([m, x]) => `${m} ${x.mean}/${x.max}`).join(", ")}); baseline arm ${f.cookOnce.baseline.mean}/${f.cookOnce.baseline.max}; ` +
        `dishes on one plate with no stated need there: ${f.cookOnce.tracked.lone.length}${f.cookOnce.tracked.lone.length ? ` (${f.cookOnce.tracked.lone.join("; ")})` : ""}; on one plate at all: ${f.cookOnce.tracked.loneAll}`,
      ...f.targetDays.map((t) => `- ${t.who} ${t.nutrient} ≥ ${t.min}: met on ${t.met} of ${t.days} whole days (${t.values.join(", ")})`),
      ...(f.lightKcal.length ? [`- ${h.light!.who}'s ${h.light!.meal} kcal: ${f.lightKcal.join(", ")}`] : []), "");
  }
}
save(OUT, lines, { kind: "nutrition-plan", fake: FAKE, commit: SHA, runs: RUNS, searchStubbed: searches.asked.length, table, results });
quiet(`${lines.join("\n")}\nsaved ${OUT}/report.md and results.json`);
process.exit(FAKE ? (results.every((r) => r.ok) ? 0 : 1) : pass ? 0 : 1);
