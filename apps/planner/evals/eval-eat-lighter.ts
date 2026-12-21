// "Eat a bit lighter" after a plan (round 14 fix 8; live run 13 t6/t7: the wish scored met on an unchanged plan, nothing changed,
// and the Butler said it would keep his meals lighter). The eat-lighter household is seeded (its history, no wish), tracking turned on, 7
// days planned, then the family says "Viru wants to eat a bit lighter." through tell and update_plan, as the Butler does in one turn.
// Scored by code: his day's calories fall (by WISH_STEP or more on the mean) or the answer says plainly it could not (an unmet
// note); nobody else's plate changes (an amount wish holds the others' plates).
//
//   bun evals/eval-eat-lighter.ts --fake            plumbing only, fake models, no paid call
//   bun evals/eval-eat-lighter.ts [--runs 3]
//
// Prod models, as the nutrition plan eval (nutrition/harness.ts). Costs real money unless --fake. Out:
// evals/results/eat-lighter-<timestamp>/report.md + results.json.
import { join } from "path";
import { dayNumbers, plateNumbers } from "../server/core/nutrition";
/** The eval's own bar for "lighter" (the app's 3% rule, nutrition.ts WISH_STEP, was removed on 20 Dec; the scorer judges it now). */
const WISH_STEP = 0.03;
import { numbersBook } from "../server/dishBook";
import { addDays } from "../server/dates";
import type { PlannedMeal, TreeNode } from "../server/core/types";
import { arg, flag } from "./lib/model";
import { seedFamily } from "./live-families";
import { eatLighter as h } from "./nutrition/households/eat-lighter";
import { runLine, save, spendLine, withHome } from "./nutrition/harness";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? (FAKE ? 1 : 3));
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `eat-lighter-${FAKE ? "fake-" : ""}${stamp}`);
const quiet = console.log;
if (!flag("verbose")) console.log = (...a: unknown[]) => { if (!String(a[0] ?? "").startsWith("[planner]")) quiet(...a); };

const WHO = "viru", LINE = h.lines[1]!;

async function runOnce(run: number) {
  const t0 = Date.now();
  return withHome(h, { fake: FAKE }, async (k) => {
    seedFamily(k, h.fixture);
    const tree = h.fixture.tree as TreeNode[];
    const names = Object.fromEntries(tree.map((n) => [n.id, n.name]));
    await k.op("set_tracking", { on: true, who: names.self });
    const planned = await k.op("plan", { from: h.planFrom, days: 7 });
    const to = addDays(h.planFrom, 6);
    const list = (): PlannedMeal[] => k.planner.week.plans.list(h.planFrom, to).map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook ?? null, note: m.note ?? null, ...(m.portions ? { portions: m.portions } : {}) } as PlannedMeal));
    const kcalDays = () => {
      const hh = k.planner.week.households.load().household, nb = numbersBook(k.kit.db);
      return dayNumbers(plateNumbers(list(), hh, (d) => nb.of(d))).filter((d) => d.who === WHO && !d.partial).map((d) => ({ date: d.date, kcal: Math.round(d.numbers.kcal) })).sort((a, b) => a.date.localeCompare(b.date));
    };
    const before = kcalDays(), plansBefore = list();
    const n0 = k.calls.length;
    const told = await k.op("tell", { lines: [{ text: LINE.text, who: names[LINE.who] ?? LINE.who }] });
    // As the Butler calls it (fix round 31): the change in the family's words and the meals it names; this line names none.
    const done = told?.plan_update ? await k.op("update_plan", { ...told.plan_update, change: LINE.text, meals: [] }) : null;
    const after = kcalDays(), plansAfter = list();
    const mean = (xs: { kcal: number }[]) => (xs.length ? Math.round(xs.reduce((a, x) => a + x.kcal, 0) / xs.length) : null);
    const mb = mean(before), ma = mean(after);
    const lighter = mb !== null && ma !== null && ma <= mb * (1 - WISH_STEP);
    // After the first plan every answer is facts (owner 19 Dec): notes and changed are under `facts`.
    const notes: string[] = [...(done?.facts?.notes ?? []), ...(told?.facts?.notes ?? [])];
    const saidCouldNot = notes.some((n) => /is not met by the plan yet/.test(n));
    // Nobody else's plate changed.
    const plate = (ms: PlannedMeal[], m: PlannedMeal, who: string) => JSON.stringify(ms.find((x) => x.date === m.date && x.meal === m.meal)?.plates.find((p) => p.who === who)?.dishes ?? null);
    const others = tree.filter((n) => n.kind === "person" && n.id !== WHO).map((n) => n.id);
    const othersChanged = plansAfter.flatMap((m) => others.filter((w) => plate(plansBefore, m, w) !== plate(plansAfter, m, w)).map((w) => `${m.date} ${m.meal} ${w}`));
    const hisChanged = plansAfter.filter((m) => plate(plansBefore, m, WHO) !== plate(plansAfter, m, WHO)).length;
    // His portion changes as update_plan said them (changed[].portions, in plain words).
    const portions: string[] = (done?.facts?.changed ?? []).flatMap((c: { date?: string; meal: string; portions?: string[] }) => (c.portions ?? []).filter((p) => p.startsWith(`${names[WHO]}:`)).map((p) => `${c.date ?? ""} ${c.meal} ${p}`));
    return { run, ok: planned?.ok === true, ms: Date.now() - t0, before, after, meanBefore: mb, meanAfter: ma, lighter, saidCouldNot,
      pass: (lighter || saidCouldNot) && !othersChanged.length, othersChanged, hisPlatesChanged: hisChanged, hisPortions: portions,
      saved: told?.saved ?? [], notes, planUpdate: told?.plan_update ?? null, changed: done?.facts?.changed ?? [], updateOk: done?.ok ?? null,
      loop: k.logs.filter((l) => /^(loop|update_plan): /.test(l)).slice(-40), calls: k.calls.slice(n0).map((c) => c.purpose), cost: k.calls.reduce((a, c) => a + c.cost, 0) };
  });
}

const results = await Promise.all(Array.from({ length: RUNS }, (_, n) => runOnce(n + 1).catch((e) => ({ run: n + 1, ok: false, pass: false, error: String(e).slice(0, 300) }))));
const lines = [`# Eat lighter after a plan (${stamp})`, "", runLine(FAKE), "", spendLine(), "",
  "| run | Viru kcal/day before → after (mean) | lighter | said it could not | his plates changed | others' plates changed | pass |", "|---|---|---|---|---|---|---|",
  ...results.map((r: any) => r.error ? `| ${r.run} | error: ${r.error} | | | | | FAIL |`
    : `| ${r.run} | ${r.meanBefore} → ${r.meanAfter} | ${r.lighter ? "yes" : "no"} | ${r.saidCouldNot ? "yes" : "no"} | ${r.hisPlatesChanged} (portions: ${r.hisPortions.length}) | ${r.othersChanged.length} | ${r.pass ? "PASS" : "FAIL"} |`),
  "", ...results.flatMap((r: any) => r.error ? [] : [`run ${r.run}: notes ${JSON.stringify(r.notes)}; days ${r.before.map((x: any) => x.kcal).join(",")} → ${r.after.map((x: any) => x.kcal).join(",")}`])];
save(OUT, lines, results);
quiet(lines.join("\n"));
quiet(`\nout: ${OUT}`);
