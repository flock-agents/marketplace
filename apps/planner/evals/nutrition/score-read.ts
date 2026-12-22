// The read eval's code-scored checks (input → constraints): the tree the read left after the family's lines, sent one turn at a
// time through tell alone, against the household's ReadTruth. Pure: trees and answers in, check rows out. No app code.
import type { Nutrient } from "../../server/core/nutrition";
import type { Need, RoutineMeal, TreeNode, WhereRule } from "../../server/core/types";
import type { NutritionHousehold } from "./types";

export type Check = { check: string; pass: boolean; detail: string; /** Gating bar: every run ("all"), most runs ("most"), or on the mean of the runs' numbers ("mean", the recipe-key bar: the
 *  eval computes it, each run's pass is shown but does not gate). */ bar: "all" | "most" | "mean" };
export type Turn = { line: number; answer: any; purposes: string[]; needsBefore: Record<string, Need[]>; needsAfter: Record<string, Need[]> };

/** A dish name as a key: lowercase letters only, a plural "s" dropped ("3 idlis" → "idli", "Phulkas" → "phulka"). */
export const dishKey = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, "").trim().replace(/\s+/g, " ").split(" ").map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).join(" ");
const NUTRIENT_WORDS: Record<Nutrient, RegExp> = { kcal: /calor|kcal|energy/i, protein_g: /protein/i, carbs_g: /carb/i, fat_g: /\bfat|oil/i, fibre_g: /fib(re|er)/i };
const people = (tree: TreeNode[]) => tree.filter((n) => n.kind === "person");
const nodeOf = (tree: TreeNode[], id: string) => tree.find((n) => n.id === id);
const newNeeds = (seed: TreeNode[], tree: TreeNode[], id: string): Need[] => {
  const before = new Set((nodeOf(seed, id)?.needs ?? []).map((x) => x.id));
  return (nodeOf(tree, id)?.needs ?? []).filter((x) => !before.has(x.id));
};
const mentions = (n: Need, food: string) => {
  const w = food.toLowerCase();
  const inShape = n.shape && "exclude" in n.shape && n.shape.exclude.some((t) => Object.values(t).some((v) => typeof v === "string" && v.toLowerCase().includes(w)));
  return { shape: !!inShape, text: n.text.toLowerCase().includes(w) };
};
/** What a node holds that the read may change, as one comparable text (the household node's tracking switch with it). */
const nutritionState = (n: TreeNode | undefined) => JSON.stringify({ on: !!n?.nutrition?.on, targets: n?.targets ?? [], portions: (n?.portions ?? []).filter((p) => p.by === "family"),
  needs: (n?.needs ?? []).map((x) => ({ id: x.id, text: x.text, hard: x.hard })) });

export function scoreRead(h: NutritionHousehold, seed: TreeNode[], tree: TreeNode[], routine: { meals: RoutineMeal[]; where: WhereRule[] }, turns: Turn[]): Check[] {
  const t = h.truth, out: Check[] = [];
  const add = (check: string, pass: boolean, detail: string, bar: Check["bar"] = "most") => out.push({ check, pass, detail, bar });

  // Tracking: the family's one switch, on the household node, as asked; never on a person (owner, 16 Dec).
  const on = !!tree.find((n) => n.kind === "household")?.nutrition?.on, own = people(tree).filter((n) => n.nutrition).map((n) => n.id);
  add("tracking", on === t.track && !own.length, `family switch ${on ? "on" : "off"}; expected ${t.track ? "on" : "off"}${own.length ? `; on a person: ${own.join(", ")}` : ""}`, "all");

  // Each stated number: one target, right node, nutrient, bound, value.
  for (const g of t.targets) {
    const rows = (nodeOf(tree, g.who)?.targets ?? []).filter((x) => x.nutrient === g.nutrient);
    const r = rows[0];
    const ok = rows.length === 1 && (g.around
      ? r.max === g.max && (r.min === null || r.min === undefined || r.min <= g.max!)
      : (g.min === undefined ? r.min === null || r.min === undefined : r.min === g.min) && (g.max === undefined ? r.max === null || r.max === undefined : r.max === g.max));
    add(`target ${g.who} ${g.nutrient}`, ok, rows.length ? rows.map((x) => `min ${x.min ?? "–"} max ${x.max ?? "–"}`).join("; ") : "no target saved", "all");
    // Number-once: no need beside it naming the number or tagged with its nutrient.
    const twins = newNeeds(seed, tree, g.who).filter((x) => x.text.includes(String(g.min ?? g.max)) || (!x.hard && (x.nutrients ?? []).includes(g.nutrient)));
    add(`number once ${g.who} ${g.nutrient}`, !twins.length, twins.length ? `twin need: ${twins.map((x) => x.text).join(" | ")}` : "no twin need");
  }
  const extraTargets = people(tree).flatMap((n) => (n.targets ?? []).filter((x) => !t.targets.some((g) => g.who === n.id && g.nutrient === x.nutrient)).map((x) => `${n.id} ${x.nutrient}`));
  add("no extra targets", !extraTargets.length, extraTargets.join(", ") || "none", "all");

  // A wish with no number: a soft need on the right node about that nutrient, no target made for it.
  for (const s of t.soft) {
    const got = newNeeds(seed, tree, s.who).filter((x) => !x.hard && ((x.nutrients ?? []).includes(s.nutrient) || NUTRIENT_WORDS[s.nutrient].test(x.text)));
    const target = (nodeOf(tree, s.who)?.targets ?? []).some((x) => x.nutrient === s.nutrient);
    add(`soft ${s.who} ${s.nutrient}`, got.length === 1 && !target, `${got.map((x) => `"${x.text}"${x.nutrients ? ` [${x.nutrients.join(",")}]` : ""}`).join(" | ") || "no soft need"}${target ? "; and a target was made" : ""}${got.length > 1 ? "; more than one" : ""}`);
  }

  // An amount wish's soft need is tagged with its nutrient (the read's `nutrients`), not only worded about it (fix round 10).
  for (const s of t.tagged ?? []) {
    const got = newNeeds(seed, tree, s.who).filter((x) => !x.hard);
    add(`tagged ${s.who} ${s.nutrient}`, got.some((x) => (x.nutrients ?? []).includes(s.nutrient)), got.map((x) => `"${x.text}" [${(x.nutrients ?? []).join(",")}]`).join(" | ") || "no soft need", "all");
  }

  // "No X": a hard need on the right node that keeps X off. Saved (text or shape) gates; the exclude shape is reported apart.
  for (const r of t.hard) {
    const got = newNeeds(seed, tree, r.who).filter((x) => x.hard && r.food.some((f) => { const m = mentions(x, f); return m.shape || m.text; }));
    const shaped = got.some((x) => r.food.some((f) => mentions(x, f).shape));
    const elsewhere = people(tree).filter((n) => n.id !== r.who).flatMap((n) => newNeeds(seed, tree, n.id).filter((x) => r.food.some((f) => { const m = mentions(x, f); return m.shape || m.text; })).map(() => n.id));
    add(`hard no ${r.food[0]} on ${r.who}`, got.length > 0, got.map((x) => `"${x.text}"`).join(" | ") || (elsewhere.length ? `saved on ${elsewhere.join(", ")} instead` : "not saved as hard"), "all");
    add(`hard no ${r.food[0]} has exclude shape`, shaped, shaped ? "exclude shape" : "no exclude shape (text only or not saved)");
    // Said "for protein": a soft wish for the food must not be what was saved.
    const soft = newNeeds(seed, tree, r.who).filter((x) => !x.hard && r.food.some((f) => mentions(x, f).text));
    add(`hard no ${r.food[0]} not soft`, !soft.length, soft.length ? `saved soft: ${soft.map((x) => x.text).join(" | ")}` : "no soft wish names it", "all");
  }

  // Portions per dish: a family row for that dish, count, meal when said; no family row for any other dish.
  for (const p of t.portions) {
    const rows = (nodeOf(tree, p.who)?.portions ?? []).filter((x) => x.by === "family" && x.dish && dishKey(x.dish) === dishKey(p.dish));
    const ok = rows.some((x) => x.count === p.count && (!p.meal || (x.meal ?? "").toLowerCase() === p.meal.toLowerCase()));
    add(`portion ${p.who} ${p.dish}`, ok, rows.map((x) => `${x.dish} ${x.count}${x.unit ? ` ${x.unit}` : ""}${x.meal ? ` at ${x.meal}` : ""}`).join("; ") || "no family row");
  }
  const extraPortions = people(tree).flatMap((n) => (n.portions ?? []).filter((x) => x.by === "family" && !t.portions.some((p) => p.who === n.id && x.dish && dishKey(x.dish) === dishKey(p.dish)))
    .map((x) => `${n.id} ${x.dish ?? x.extra ?? "?"} ${x.count}`));
  add("no other family portions", !extraPortions.length, extraPortions.join(", ") || "none");

  // A meal away: a where rule "out" (who, meal, weekdays) or, for the household, the slot's off days.
  for (const a of t.away) {
    const covers = (days: string[] | undefined) => !days?.length || a.weekdays.every((d) => days.includes(d));
    const byWhere = routine.where.filter((w) => w.where === "out" && w.meal.toLowerCase() === a.meal.toLowerCase() && covers(w.weekdays)
      && (w.who === a.who || (a.who === "household" && (w.who === "household" || people(tree).every((n) => routine.where.some((v) => v.who === n.id && v.where === "out" && v.meal.toLowerCase() === a.meal.toLowerCase() && covers(v.weekdays)))))));
    const slot = routine.meals.find((m) => m.name.toLowerCase() === a.meal.toLowerCase());
    const byOff = a.who === "household" && (slot?.off ?? []).some((o) => o.how !== "leftovers" && covers(o.weekdays) && !!o.weekdays?.length);
    const tooWide = routine.where.some((w) => w.where === "out" && w.meal.toLowerCase() === a.meal.toLowerCase() && w.who === a.who && !w.weekdays.length);
    add(`away ${a.who} ${a.meal} ${a.weekdays.join(",")}`, (byWhere.length > 0 || byOff) && !tooWide,
      [...routine.where.filter((w) => w.meal.toLowerCase() === a.meal.toLowerCase()).map((w) => `where ${w.who} ${w.where} [${w.weekdays.join(",") || "every day"}]`),
        ...(slot?.off ?? []).map((o) => `off ${o.how} [${(o.weekdays ?? []).join(",")}]`)].join("; ") || "nothing saved");
  }

  // Right person, nothing else: only the nodes the lines name change; no node added or removed.
  const expected = new Set(["household", ...(t.childWeight ?? []).map((x) => x.who), ...t.targets.map((x) => x.who), ...t.soft.map((x) => x.who), ...t.hard.map((x) => x.who), ...t.portions.map((x) => x.who)]);
  const changed = tree.filter((n) => nutritionState(n) !== nutritionState(nodeOf(seed, n.id))).map((n) => n.id);
  const wrong = changed.filter((id) => !expected.has(id));
  add("right person", !wrong.length, wrong.length ? `changed: ${wrong.join(", ")}` : `changed ${changed.join(", ") || "nothing"}`, "all");
  const ids = (x: TreeNode[]) => x.map((n) => n.id).sort().join(",");
  add("no node added or removed", ids(seed) === ids(tree), ids(seed) === ids(tree) ? "same nodes" : `seed ${ids(seed)}; now ${ids(tree)}`, "all");

  // A reworded repeat: saves nothing, plans no meal, says it is already noted.
  for (const rp of t.repeats) {
    const turn = turns.find((x) => x.line === rp.line);
    if (!turn) { add(`repeat line ${rp.line + 1}`, false, "turn not run", "all"); continue; }
    const same = JSON.stringify((turn.needsBefore[rp.who] ?? []).map((x) => [x.id, x.text])) === JSON.stringify((turn.needsAfter[rp.who] ?? []).map((x) => [x.id, x.text]));
    const planned = turn.purposes.filter((p) => /^(plan|revise)/.test(p)).length;
    const noted = [...(turn.answer?.notes ?? []), ...(turn.answer?.saved ?? [])].some((x: string) => /already/i.test(String(x)));
    add(`repeat line ${rp.line + 1} saves nothing`, same, same ? "needs unchanged" : `needs changed: ${JSON.stringify((turn.needsAfter[rp.who] ?? []).map((x) => x.text))}`);
    add(`repeat line ${rp.line + 1} plans no meal`, planned === 0, `${planned} plan calls`);
    add(`repeat line ${rp.line + 1} already noted`, noted, `notes: ${JSON.stringify(turn.answer?.notes ?? [])}`);
  }

  // Owner, 17 Dec: one follow-up for a number on the wish's line (no number suggested); the reply settles it; never asked twice.
  const askOn = (line: number) => (turns.find((x) => x.line === line)?.answer?.ask ?? []).find((a: { id?: string }) => a.id === "nutrition_ask") as { text: string } | undefined;
  const nameOf = (id: string) => nodeOf(tree, id)?.name ?? id;
  for (const f of t.followUps ?? []) {
    const ask = askOn(f.line), word = NUTRIENT_WORDS[f.nutrient];
    const who = f.who === h.lines[f.line].who ? /\byou\b/i : new RegExp(`\\b${nameOf(f.who)}\\b`, "i");
    add(`follow-up asked ${f.who} ${f.nutrient}`, !!ask && word.test(ask.text) && who.test(ask.text) && !/\d/.test(ask.text), ask ? `"${ask.text}"` : "no nutrition ask on that line", "all");
    const again = askOn(f.reply.line);
    add(`follow-up not asked again ${f.who} ${f.nutrient}`, !again || !word.test(again.text), again ? `"${again.text}"` : "none");
    const soft = (nodeOf(tree, f.who)?.needs ?? []).filter((x) => !x.hard && ((x.nutrients ?? []).includes(f.nutrient) || word.test(x.text)));
    const target = (nodeOf(tree, f.who)?.targets ?? []).some((x) => x.nutrient === f.nutrient);
    add(f.reply.number ? `number reply firm ${f.who} ${f.nutrient}` : `no-number reply stays soft ${f.who} ${f.nutrient}`,
      f.reply.number ? target && !soft.length : !target && soft.length === 1,
      `target ${target ? "saved" : "none"}; soft: ${soft.map((x) => `"${x.text}"`).join(" | ") || "none"}`, "all");
  }
  for (const c of t.childWeight ?? []) {
    const turn = turns.find((x) => x.line === c.line);
    const kept = newNeeds(seed, tree, c.who).filter((x) => !x.hard && (x.loseWeight || /weight/i.test(x.text)));
    const ask = askOn(c.line), note = [...(turn?.answer?.notes ?? [])].some((x: string) => String(x).includes(nameOf(c.who)));
    add(`child weight loss not kept ${c.who}`, !kept.length && !(ask && /number/i.test(ask.text) && ask.text.includes(nameOf(c.who))) && note,
      `needs: ${kept.map((x) => x.text).join(" | ") || "none"}; ask: ${ask?.text ?? "none"}; notes: ${JSON.stringify(turn?.answer?.notes ?? [])}`, "all");
  }

  // Calls: a tell makes a read (and its verify), at most one numbers call; no plan, revise or score call.
  const heavy = turns.flatMap((x) => x.purposes.filter((p) => /^(plan|revise|score|reasons)/.test(p)).map((p) => `line ${x.line + 1}: ${p}`));
  const manyNumbers = turns.filter((x) => x.purposes.filter((p) => p.startsWith("numbers")).length > 1).map((x) => `line ${x.line + 1}`);
  add("tell-only calls", !heavy.length && !manyNumbers.length, [...heavy, ...manyNumbers.map((l) => `${l}: >1 numbers call`)].join("; ") || "read/verify/numbers only");
  return out;
}

/** A check's pass count over runs against its bar: every run, or at least 2 of 3 (⌈2n/3⌉). */
export function barPass(bar: Check["bar"], passes: number, runs: number): boolean {
  if (bar === "mean") throw new Error("a mean bar is scored on the runs' numbers, not their pass count");
  return bar === "all" ? passes === runs : passes >= Math.ceil((runs * 2) / 3);
}
