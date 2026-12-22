// Dish-numbers eval (cuisine breadth, cheap): the planner's numbers read alone (core/numbers.ts readNumbers, as the planner asks it,
// on the fast tier = DeepSeek V4.1 Flash: each dish's ingredients in raw grams, then their values from a fresh ingredient table, the
// bundled USDA and CoFID sets, the web and the model, core/ingredients.ts) on the 45 dishes (nutrition/dishes.ts: North, South,
// East and West Indian; veg, egg, non-veg), with one person of each life stage asking a default portion of every dish. No
// planning. The bar is the recipe key (nutrition/recipes.ts, owner 16 Dec: home-cooking recipes' grams valued with the bundled
// USDA and CoFID foods, scored by nutrition/score-key.ts): each dish's per-unit kcal and protein within ±25% of the key's, in the
// key's measure (a volume answer converts through ml; a piece vs a volume is a unit miss and counts as wrong). Also by code: each
// stage's default portion in its band and the stages in order (toddler ≤ child ≤ adult, child ≤ teen); and the model's grams per
// kind of ingredient over the key's (eval-recipe-key.ts puts saved runs side by side).
//
//   bun evals/eval-dish-numbers.ts --fake          plumbing only, fake model, no paid call
//   bun evals/eval-dish-numbers.ts [--runs 3]       a numbers call per 25 dishes, one ingredients call a run (each run starts
//                                                   with an empty ingredient table); the web search is stubbed (no results);
//                                                   then the ingredient mapping and unknown-ingredient checks (two to four
//                                                   small calls; --no-checks skips them, --runs 0 runs only them)
//   --tier <tier>                                   the numbers call on another tier (e.g. balanced-reasoning), to compare
//
// Out: evals/results/dish-numbers-<timestamp>/report.md + results.json. Exit 1 unless every run answers and the MEAN of the runs
// meets score-key.ts KEY_BAR: kcal within ±25% of the key on ≥ 65% of the dishes and protein on ≥ 55% (a proposed bar, for the
// owner to set; on the mean so that run-to-run spread does not fail an unchanged prompt).
import { join } from "path";
import { askWith } from "../server/core/ask";
import { norm } from "../server/core/catalog";
import { readNumbers, type PortionPerson } from "../server/core/numbers";
import { ingredientKey, ingredientValues, memoryStore } from "../server/core/ingredients";
import { appModel, arg, flag, spend, type CallRow } from "./lib/model";
import { PROD_UPSTREAM, stubSearch } from "./lib/prod";
import { fakePlannerModel } from "./nutrition/fake";
import { DISHES, STAGES, scorePortions, type Stage } from "./nutrition/dishes";
import { save, SHA } from "./nutrition/harness";
import { KEY_BAR_LINE, KINDS, KIND_LABEL, keySummary, kindBias, meanKeyLine, meetsKeyBar, meetsKeyBarMean, scoreAgainstKey } from "./nutrition/score-key";
import type { Tier } from "../server/core/tiers";

const FAKE = flag("fake"), RUNS = Number(arg("runs") ?? 1), TIER = arg("tier") as Tier | undefined;
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
const OUT = arg("out") ?? join(import.meta.dir, "results", `dish-numbers-${FAKE ? "fake-" : ""}${stamp}`);
const AGES: Record<Stage, number> = { toddler: 2, child: 8, teen: 15, adult: 35, elder: 72 };
const dishes = DISHES.map((r) => r.dish);
// One generic person per stage (ids are the stage words; no names a family would use).
const people: PortionPerson[] = STAGES.map((s) => ({ id: s, name: s, relation: s, stage: s, age: AGES[s], about: [], needs: [], said: [], dishes: dishes.map((dish) => ({ dish })) }));

const calls: CallRow[] = [];
const model = FAKE ? fakePlannerModel(null, Object.fromEntries(STAGES.map((s) => [s, s]))) : appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: calls,
  retier: (req) => (TIER && req.purpose === "numbers" ? { ...req, tier: TIER } : req) });
const NUMBERS_ON = TIER ? `${TIER} (${(PROD_UPSTREAM as Record<string, string>)[TIER]}, reasoning ${TIER === "fast" ? "off" : TIER === "best" ? "medium" : "low"})` : `fast (${PROD_UPSTREAM.fast}, reasoning off)`;
const t0 = Date.now();
const runs = [];
const search = stubSearch();
const sourceOf = (s: string) => s.split(":")[0];
for (let run = 1; run <= RUNS; run++) {
  const store = memoryStore(), logs: string[] = [], before = calls.length;
  const r = await readNumbers(askWith(model), dishes, undefined, people, { store, search, log: (l) => logs.push(l) });
  const used = calls.slice(before);
  const sources = { distinct: {} as Record<string, number>, uses: {} as Record<string, number> };
  for (const v of store.rows.values()) sources.distinct[sourceOf(v.source)] = (sources.distinct[sourceOf(v.source)] ?? 0) + 1;
  const meta = { logs, sources, calls: Object.fromEntries([...new Set(used.map((c) => c.purpose))].map((p) => [p, used.filter((c) => c.purpose === p).length])),
    cost: used.reduce((a, c) => a + c.cost, 0), ingredients: [...store.rows.values()].map((v) => ({ name: v.name, source: v.source, food: v.food ?? null, per: v.per })) };
  if (!r.ok) { runs.push({ run, ok: false, error: `${r.code} ${r.message}`, rows: [], ...meta }); continue; }
  for (const x of r.json) for (const g of x.ingredients) { const s = sourceOf(g.source ?? "none"); sources.uses[s] = (sources.uses[s] ?? 0) + 1; }
  const rows = DISHES.map((row) => {
    const got = r.json.find((x) => norm(x.dish) === norm(row.dish));
    if (!got) return { dish: row.dish, region: row.region, diet: row.diet, answered: false as const, key: scoreAgainstKey(row.dish, null, null) };
    const portions = Object.fromEntries((got.counts ?? []).map((c) => [c.who, c.count])) as Partial<Record<Stage, number>>;
    if (!got.per) return { dish: row.dish, region: row.region, diet: row.diet, answered: false as const, ingredients: got.ingredients, key: scoreAgainstKey(row.dish, null, null) };
    const s = scorePortions(row, got.unit, portions);
    const key = scoreAgainstKey(row.dish, got.unit, got.per, got.ingredients);
    return { dish: row.dish, region: row.region, diet: row.diet, answered: true as const, unit: got.unit, rowUnit: row.unit, per: got.per, ingredients: got.ingredients, ...s, key };
  });
  runs.push({ run, ok: true, rows, ...meta });
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");
const sign = (n: number | null) => (n === null ? "" : ` (${n > 0 ? "+" : ""}${n}%)`);
/** A row's key cell: the model's number in the key's measure, its distance from the key (bold off the key), and the key's. */
const keyCell = (x: any, what: "kcal" | "protein") => {
  const k = x.key, ok = what === "kcal" ? k.kcalOk : k.proteinOk, key = what === "kcal" ? Math.round(k.key.kcal) : k.key.protein_g.toFixed(1);
  return !k.got ? `– [${key}]` : `${ok ? "" : "**"}${k.got[what]}${sign(what === "kcal" ? k.kcalPct : k.proteinPct)}${ok ? "" : "**"} [${key}]`;
};
const lines = [`# Dish-numbers eval — ${new Date().toISOString().slice(0, 16)}`, "",
  `commit ${SHA.sha}${SHA.dirty ? " (uncommitted changes)" : ""}; ${FAKE ? "FAKE model (plumbing only)" : `numbers on ${NUMBERS_ON}`}; ${DISHES.length} dishes; ${RUNS} run(s); ${((Date.now() - t0) / 1000).toFixed(0)} s; spend $${spend.cost.toFixed(4)} (${spend.calls} calls)`,
  `web search STUBBED (no results; ${search.asked.length} searches asked): an ingredient no table food is gets the model's own estimate`,
  `bar, on the mean of the runs: ${KEY_BAR_LINE} (a dish not answered or in a unit that does not convert counts as off the key)`, ""];
const sums: ReturnType<typeof keySummary>[] = [];
let pass = runs.length > 0;
for (const r of runs) {
  if (!r.ok) { pass = false; lines.push(`## Run ${r.run}: the numbers call FAILED (${(r as { error?: string }).error})`, ""); continue; }
  const rows = r.rows as any[];
  const m = r as unknown as { sources: { distinct: Record<string, number>; uses: Record<string, number> }; calls: Record<string, number>; cost: number; logs: string[] };
  const nCalls = Object.values(m.calls).reduce((a, b) => a + b, 0);
  const ans = rows.filter((x) => x.answered), n = rows.length, units = ans.filter((x) => x.unitOk).length;
  const scores = rows.map((x) => x.key), sum = keySummary(scores), bias = kindBias(scores);
  const portionCells = ans.flatMap((x) => Object.values(x.portions ?? {}).filter(Boolean)) as { ok: boolean }[];
  const ordered = ans.filter((x) => x.unitOk && !x.order.length).length;
  sums.push(sum);
  lines.push(`## Run ${r.run}${meetsKeyBar(sum) ? "" : " (this run below the bar; the bar is on the mean)"}`, "",
    `answered ${ans.length}/${n}; unit convertible ${units}/${n}; **kcal within ±25% of the key ${sum.kcal}/${sum.n} (${pct(sum.kcal, sum.n)})**; **protein ${sum.protein}/${sum.n} (${pct(sum.protein, sum.n)})**; both ${sum.both}/${sum.n} (${pct(sum.both, sum.n)}); ` +
    `stage portions in band ${portionCells.filter((c) => c.ok).length}/${portionCells.length}; stages in order on ${ordered}/${ans.length} dishes`, "",
    `grams model ÷ key by kind: ` + KINDS.filter((k) => k !== "other").map((k) => `${KIND_LABEL[k]} ${bias[k].median ?? "–"}`).join(", "),
    `ingredients (distinct, saved): ${Object.entries(m.sources.distinct).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}; ingredient uses in dishes: ${Object.entries(m.sources.uses).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
    `calls: ${Object.entries(m.calls).map(([k, v]) => `${k} ${v}`).join(", ")} (${(nCalls / n).toFixed(2)} a dish); $${m.cost.toFixed(4)} ($${(m.cost / n).toFixed(5)} a dish)`, "",
    "| by | dishes | kcal on the key | protein on the key |", "|---|---|---|---|",
    ...[...new Set(rows.map((x) => x.region)), ...new Set(rows.map((x) => x.diet))].map((g) => {
      const xs = rows.filter((x) => x.region === g || x.diet === g);
      return `| ${g} | ${xs.length} | ${pct(xs.filter((x) => x.key.kcalOk).length, xs.length)} | ${pct(xs.filter((x) => x.key.proteinOk).length, xs.length)} |`;
    }), "",
    "| dish | region | diet | unit (key's) | kcal (vs key) [key] | protein g (vs key) [key] | " + STAGES.join(" | ") + " | order | ingredients (g) |", "|---|---|---|---|---|---|" + STAGES.map(() => "---").join("|") + "|---|---|",
    ...rows.map((x) => !x.answered ? `| ${x.dish} | ${x.region} | ${x.diet} | NOT ANSWERED ||||||||| ${(x.ingredients ?? []).map((g: any) => `${g.name} ${g.grams}`).join(", ")} |`
      : `| ${x.dish} | ${x.region} | ${x.diet} | ${x.unit} (${x.rowUnit}) | ${x.unitOk ? keyCell(x, "kcal") : "unit miss"} | ${x.unitOk ? keyCell(x, "protein") : "–"} | ` +
        STAGES.map((s) => { const c = x.portions?.[s]; return c ? `${c.ok ? "" : "**"}${c.count}${c.ok ? "" : "**"}` : "–"; }).join(" | ") + ` | ${x.order?.join("; ") || "ok"} | ${x.ingredients.map((g: any) => `${g.name} ${g.grams}${g.source ? ` (${g.source.split(":")[0]})` : ""}`).join(", ")} |`), "",
    ...m.logs.map((l) => `- ${l}`), "");
}
if (!meetsKeyBarMean(sums)) pass = false;
lines.splice(5, 0, `**${meanKeyLine(sums)}: ${meetsKeyBarMean(sums) ? "meets the bar" : "BELOW the bar"}**`);
// Two cheap checks of the ingredient step alone (core/ingredients.ts ingredientValues on an empty table, the web search stubbed):
// (1) mapping: each name, as a cook says it and in the generic English the numbers call is told to write, against the foods of
// either table (USDA, CoFID) a person would accept; (2) the unknown path: names unlikely to be in either, and where each ended up.
const MAPPING: { said: string; english: string; ok: RegExp }[] = [
  { said: "sooji", english: "semolina", ok: /semolina/i }, { said: "rava", english: "semolina", ok: /semolina/i },
  { said: "toor dal", english: "pigeon peas", ok: /^pigeon ?peas.*mature seeds, raw|^beans, pigeon peas, (dahl|whole), dried, raw/i }, { said: "arhar dal", english: "split pigeon peas", ok: /^pigeon ?peas.*mature seeds, raw|^beans, pigeon peas, dahl, dried, raw/i },
  { said: "besan", english: "chickpea flour", ok: /chickpea flour|^flour, gram/i }, { said: "atta", english: "whole wheat flour", ok: /flour.*whole[- ](wheat|grain)|whole[- ](wheat|grain).*flour|^flour, chapati, brown|^flour, wheat, wholemeal/i },
  { said: "kothimbir", english: "coriander leaves", ok: /coriander.*leaves/i }, { said: "methi leaves", english: "fenugreek leaves", ok: /^fenugreek leaves/i },
  { said: "paneer", english: "paneer", ok: /^paneer|^cheese, paneer/i }, { said: "ghee", english: "ghee", ok: /ghee/i },
  { said: "dahi", english: "plain yogurt", ok: /^yogurt, (plain|greek, plain|whole milk, plain)/i }, { said: "gur", english: "jaggery", ok: /jaggery/i },
  { said: "poha", english: "flattened rice", ok: /^rice flakes/i }, { said: "maida", english: "all-purpose flour", ok: /all-purpose|^flour, wheat, white, plain/i },
  { said: "sabudana", english: "tapioca pearls", ok: /^tapioca, (pearl|raw)|^sago/i }, { said: "rajma", english: "kidney beans", ok: /^beans, kidney.*(raw|mature seeds$)|^beans, red kidney, dried, raw/i },
  { said: "chana dal", english: "split chickpeas", ok: /^chickpeas.*(dry|raw)|^beans, chick peas, kabuli, split, dried, raw/i }, { said: "grated coconut", english: "grated coconut", ok: /^nuts, coconut meat, (raw|dried \(desiccated\), not sweetened)|^coconut, (flesh only, fresh|desiccated)/i },
  { said: "mustard oil", english: "mustard oil", ok: /^oil, mustard|^mustard oil/i }, { said: "ragi flour", english: "finger millet flour", ok: /millet|^ragi/i },
];
const UNKNOWN = ["kokum", "moringa leaves", "jackfruit seeds"];
const checks: Record<string, unknown> = {};
if (!flag("no-checks")) {
  const ask = askWith(model);
  const fromTable = (source: string) => source.startsWith("usda:") || source.startsWith("cofid:");
  const right = (m: (typeof MAPPING)[number], v: { source: string; food?: string | null } | undefined) => !!v?.food && fromTable(v.source) && m.ok.test(v.food);
  lines.push("## Ingredient mapping (search + pick, empty table, web search stubbed)", "", "| as said | picked | right | English | picked | right |", "|---|---|---|---|---|---|");
  const said = await ingredientValues(ask, MAPPING.map((m) => m.said), { store: memoryStore(), search });
  const english = await ingredientValues(ask, MAPPING.map((m) => m.english), { store: memoryStore(), search });
  const rows = MAPPING.map((m) => { const a = said.get(ingredientKey(m.said)), b = english.get(ingredientKey(m.english));
    return { ...m, ok: String(m.ok), said: { name: m.said, source: a?.source ?? null, food: a?.food ?? null, right: right(m, a) }, english: { name: m.english, source: b?.source ?? null, food: b?.food ?? null, right: right(m, b) } }; });
  const shown = (x: { source: string | null; food: string | null }) => (x.source && fromTable(x.source) ? `${x.food} (${x.source.split(":")[0]})` : x.source ?? "not found");
  for (const r of rows) lines.push(`| ${r.said.name} | ${shown(r.said)} | ${r.said.right ? "yes" : "**no**"} | ${r.english.name} | ${shown(r.english)} | ${r.english.right ? "yes" : "**no**"} |`);
  lines.push("", `**right: as said ${rows.filter((r) => r.said.right).length}/${rows.length}; in English ${rows.filter((r) => r.english.right).length}/${rows.length}**`, "");
  const unknown = await ingredientValues(ask, UNKNOWN, { store: memoryStore(), search });
  lines.push("## Unknown-ingredient path (web search stubbed: no results)", "", "| ingredient | ended up | food | kcal | protein | carbs | fat | fibre (per 100 g) |", "|---|---|---|---|---|---|---|---|",
    ...UNKNOWN.map((n) => { const v = unknown.get(ingredientKey(n)); return v ? `| ${n} | ${v.source.split(":")[0]} | ${v.food ?? "–"} | ${v.per.kcal} | ${v.per.protein_g} | ${v.per.carbs_g} | ${v.per.fat_g} | ${v.per.fibre_g} |` : `| ${n} | not found ||||||| `; }), "");
  checks.mapping = rows;
  checks.unknown = UNKNOWN.map((n) => ({ name: n, ...(unknown.get(ingredientKey(n)) ?? { source: null }) }));
}
lines.push("Key and its recipes: evals/nutrition/recipes.ts (per-recipe site, link and yield note); portion bands: evals/nutrition/dishes.ts. Portion counts are in the key's unit.");
save(OUT, lines, { kind: "dish-numbers", fake: FAKE, commit: SHA, model: FAKE ? "fake" : NUMBERS_ON, runs, checks, calls, spend });
console.log(`${lines.slice(0, 12).join("\n")}\nsaved ${OUT}/report.md and results.json`);
process.exit(pass ? 0 : 1);
