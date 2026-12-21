// A like for one person after another's target was said out of reach (round 15; owner, 19 Dec: "do the 4 rounds of review that we
// do today and then call it quits after that"; live run 14 t9: "Anay likes pasta" re-chased Ekta's protein, reset Viru's "eat
// lighter" trims to full and repeated her shortfall). The eat-lighter household is seeded with a firm protein target on Ekta that
// its vegetarian meals cannot reach; tracking on, 7 days planned (the target's own plan cycle: its shortfall said once), then
// "Viru wants to eat a bit lighter." and then "Anay likes pasta.", as the Butler sends them (owner, 21 Dec 2026): each a wish
// saved by planner_tell's fields, and the like asked on the second day's dinner with update_plan (its words and that meal).
// Scored by code, on the like's answer:
//   - Ekta's plates changed only at a meal whose change reached Anay's plate too (cooked once), never on their own;
//   - no still_short entry for Ekta (said before; the like is not about her);
//   - the liked dish is on Anay's plate somewhere, or a note says plainly it could not be fitted;
//   - Viru's day calories unchanged on every day his plates did not change (his trims kept);
//   - no revise prompt is told Ekta's target.
//
//   bun evals/eval-unrelated-like.ts --fake            plumbing only, fake models, no paid call
//   bun evals/eval-unrelated-like.ts [--runs 3] [--out dir]
//
// Prod models, as the nutrition plan eval (nutrition/harness.ts). Costs real money unless --fake.
import { join } from "path";
import { dayNumbers, plateNumbers } from "../server/core/nutrition";
import { numbersBook } from "../server/dishBook";
import { addDays } from "../server/dates";
import type { PlannedMeal, TreeNode } from "../server/core/types";
import { arg, flag } from "./lib/model";
import { seedFamily } from "./live-families";
import { eatLighter } from "./nutrition/households/eat-lighter";
import { runLine, save, spendLine, withHome } from "./nutrition/harness";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? (FAKE ? 1 : 3));
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `unrelated-like-${FAKE ? "fake-" : ""}${stamp}`);
const quiet = console.log;
if (!flag("verbose")) console.log = (...a: unknown[]) => { if (!String(a[0] ?? "").startsWith("[planner]")) quiet(...a); };

// Ekta's firm target: well past what the family's vegetarian meals give her (live run 14: 70 g, met on no day).
const TARGET = { id: "ekta-protein", nutrient: "protein_g", min: 90, said: { quote: "I need at least 90 g of protein a day", by: "Ekta" } };
const tree = (eatLighter.fixture.tree as TreeNode[]).map((n) => (n.id === "self" ? { ...n, targets: [TARGET] } : n)) as TreeNode[];
const h = { ...eatLighter, id: "unrelated-like", fixture: { ...eatLighter.fixture, tree } };
const TARGET_WHO = "self", WISH_WHO = "viru", LIKE_WHO = "kid";
const WISH = "Viru wants to eat a bit lighter.", LIKE = "Anay likes pasta.", LIKED = /pasta/i;

async function runOnce(run: number) {
  const t0 = Date.now();
  return withHome(h, { fake: FAKE }, async (k) => {
    seedFamily(k, h.fixture);
    const names = Object.fromEntries(tree.map((n) => [n.id, n.name]));
    await k.op("set_tracking", { on: true, who: names.self });
    const planned = await k.op("plan", { from: h.planFrom, days: 7 });
    const to = addDays(h.planFrom, 6);
    const list = (): PlannedMeal[] => k.planner.week.plans.list(h.planFrom, to).map((m) => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook ?? null, note: m.note ?? null, ...(m.portions ? { portions: m.portions } : {}) } as PlannedMeal));
    const kcalDays = (who: string) => {
      const hh = k.planner.week.households.load().household, nb = numbersBook(k.kit.db);
      return Object.fromEntries(dayNumbers(plateNumbers(list(), hh, (d) => nb.of(d))).filter((d) => d.who === who && !d.partial).map((d) => [d.date, Math.round(d.numbers.kcal)]));
    };
    // After the first plan every answer is facts (owner 19 Dec): still_short, notes and left_out are under `facts`.
    const short = (r: { facts?: { still_short?: { person: string }[] } } | null | undefined) => (r?.facts?.still_short ?? []).map((x) => x.person);
    const plannedShort = short(planned);
    // As the Butler sends it: the wish saved as given; a meal named goes to update_plan with the family's words.
    const turn = async (text: string, who: string, what: string, meals: { date: string; meal: string }[] = []) => {
      const n0 = k.calls.length, l0 = k.logs.length;
      const told = await k.op("tell", { who, what, kind: "wish" });
      const done = meals.length ? await k.op("update_plan", { change: text, meals }) : null;
      return { told, done, calls: k.calls.slice(n0), logs: k.logs.slice(l0) };
    };
    const wish = await turn(WISH, names[WISH_WHO]!, "eat a bit lighter");
    const plansBefore = list(), viruBefore = kcalDays(WISH_WHO);
    const like = await turn(LIKE, names[LIKE_WHO]!, "pasta", [{ date: addDays(h.planFrom, 1), meal: "Dinner" }]);
    const plansAfter = list(), viruAfter = kcalDays(WISH_WHO);
    const plate = (ms: PlannedMeal[], m: PlannedMeal, who: string) => ms.find((x) => x.date === m.date && x.meal === m.meal)?.plates.find((p) => p.who === who)?.dishes ?? null;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    // Ekta's plates: changed only where the meal changed for Anay too (a meal is cooked once: the like reaches every plate there),
    // never on a meal whose change was not his. A change for her alone is the target chased.
    const changedAt = (who: string) => plansAfter.filter((m) => !same(plate(plansBefore, m, who), plate(plansAfter, m, who)));
    const line = (m: PlannedMeal) => `${m.date} ${m.meal}: ${(plate(plansBefore, m, TARGET_WHO) ?? []).join(", ")} → ${(plate(plansAfter, m, TARGET_WHO) ?? []).join(", ")}`;
    const hisMeals = new Set(changedAt(LIKE_WHO).map((m) => `${m.date}|${m.meal}`));
    const ektaWithHim = changedAt(TARGET_WHO).filter((m) => hisMeals.has(`${m.date}|${m.meal}`)).map(line);
    const ektaChanged = changedAt(TARGET_WHO).filter((m) => !hisMeals.has(`${m.date}|${m.meal}`)).map(line);
    const likedOn = plansAfter.filter((m) => (plate(plansAfter, m, LIKE_WHO) ?? []).some((d) => LIKED.test(d))).map((m) => `${m.date} ${m.meal}`);
    const notes: string[] = [...(like.done?.facts?.notes ?? []), ...(like.told?.facts?.notes ?? [])];
    // Said plainly it could not be fitted: a not-done note, or what the planner left out (facts.left_out).
    const leftOut: { what: string; why: string }[] = like.done?.facts?.left_out ?? [];
    const saidCouldNot = notes.some((n) => /was not done|could not/i.test(n)) || leftOut.length > 0;
    // Viru's trims: his day's calories hold on every day none of his plates changed.
    const hisDays = Object.keys(viruBefore).filter((d) => plansAfter.filter((m) => m.date === d).every((m) => same(plate(plansBefore, m, WISH_WHO), plate(plansAfter, m, WISH_WHO))));
    const viruMoved = hisDays.filter((d) => viruBefore[d] !== viruAfter[d]).map((d) => `${d} ${viruBefore[d]}→${viruAfter[d]}`);
    const likeShort = short(like.done).concat(short(like.told));
    const ektaShortAgain = likeShort.includes(names[TARGET_WHO]!);
    const chased = like.calls.some((c: { purpose: string; user?: string }) => c.purpose === "revise" && new RegExp(`${names[TARGET_WHO]}: at least`).test(c.user ?? ""));
    const reviseRounds = like.calls.filter((c: { purpose: string }) => c.purpose === "revise").length;
    const pass = !ektaChanged.length && !ektaShortAgain && (likedOn.length > 0 || saidCouldNot) && !viruMoved.length && !chased;
    return { run, ok: planned?.ok === true, ms: Date.now() - t0, pass, plannedShort, wishShort: short(wish.done), likeShort, ektaShortAgain, ektaChanged, ektaWithHim, likedOn, saidCouldNot,
      notes, leftOut, viruMoved, viruDaysChecked: hisDays.length, chased, reviseRounds, likeChanged: like.done?.facts?.changed ?? [], likeSaved: like.told?.saved ?? null,
      loop: like.logs.filter((l: string) => /^(loop|update_plan|still short)/.test(l)).slice(-40), calls: like.calls.map((c: { purpose: string }) => c.purpose),
      cost: k.calls.reduce((a: number, c: { cost: number }) => a + c.cost, 0) };
  });
}

const results = await Promise.all(Array.from({ length: RUNS }, (_, n) => runOnce(n + 1).catch((e) => ({ run: n + 1, ok: false, pass: false, error: String(e).slice(0, 300) }))));
const lines = [`# A like after a target said out of reach (${stamp})`, "", runLine(FAKE), "", spendLine(), "",
  "| run | Ekta short said at plan | Ekta short said again on the like | Ekta plates changed alone / with Anay's | pasta on Anay's plate / said could not | Viru days moved (of unchanged) | revise rounds (chased Ekta) | pass |",
  "|---|---|---|---|---|---|---|---|",
  ...results.map((r: any) => r.error ? `| ${r.run} | error: ${r.error} | | | | | | FAIL |`
    : `| ${r.run} | ${r.plannedShort.includes("Ekta") || r.plannedShort.includes("you") ? "yes" : "no"} | ${r.ektaShortAgain ? "yes" : "no"} | ${r.ektaChanged.length} / ${r.ektaWithHim.length} | ${r.likedOn.length ? r.likedOn.join("; ") : "none"} / ${r.saidCouldNot ? "yes" : "no"} | ${r.viruMoved.length} of ${r.viruDaysChecked} | ${r.reviseRounds} (${r.chased ? "yes" : "no"}) | ${r.pass ? "PASS" : "FAIL"} |`),
  "", ...results.flatMap((r: any) => r.error ? [] : [`run ${r.run}: notes ${JSON.stringify(r.notes)}; Ekta changed alone ${JSON.stringify(r.ektaChanged)}, with Anay's ${JSON.stringify(r.ektaWithHim)}; Viru moved ${JSON.stringify(r.viruMoved)}; like still_short ${JSON.stringify(r.likeShort)}`])];
save(OUT, lines, results);
quiet(lines.join("\n"));
quiet(`\nout: ${OUT}`);
