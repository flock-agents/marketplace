// Builds server/catalog-numbers.json (owner, 16 Dec): the numbers of every catalog dish (kinds.json), shipped with the app, so a
// planned dish the catalog knows gets its numbers and default portions with no model call (core/numbers.ts readNumbers). Each dish
// goes through the planner's own numbers read once, as the planner asks it (core/numbers.ts, the fast tier, the current prompt):
// its unit, its main ingredients in raw grams per unit, the ingredients' values (core/ingredients.ts: the USDA and INDB tables, the
// pick call, else the model's estimate: no web search here), the numbers summed per unit, and the default portion per life stage
// (one generic person per stage, as eval-dish-numbers.ts asks it).
//
//   bun scripts/build-catalog-numbers.ts [--cap 1] [--fresh] [--only "<dish>,<dish>"] [--repick "<ingredient>,<ingredient>"]
//
// The ingredient values a run found are kept in the file too, and the next run starts from them (--fresh: from none), so a re-run
// asks only for what is new. --only: read just these dishes again, the rest kept as they are. --repick: these ingredients' values
// are picked again (core/ingredients.ts); with no --only, no dish is read again. Every dish's numbers are then summed again from the ingredient values the file keeps, so
// an ingredient picked again changes every dish made with it, with no numbers call. A dish whose read failed or whose ingredient found no values is left out and listed; run again to
// fill it in. --cap: the most dollars the run may spend (it stops before the next batch past it). Needs the OpenRouter key the
// evals use (evals/lib/model.ts).
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import catalogJson from "../server/kinds.json";
import { askWith } from "../server/core/ask";
import { norm } from "../server/core/catalog";
import { readNumbers, type PortionPerson, type Stage } from "../server/core/numbers";
import { dishPer, ingredientKey, ingredientValues, memoryStore, type IngredientValue } from "../server/core/ingredients";
import type { Measure, Numbers } from "../server/core/nutrition";
import { appModel, arg, flag, spend, type CallRow } from "../evals/lib/model";
import { commitSha, PROD_UPSTREAM } from "../evals/lib/prod";

/** One catalog dish's numbers per unit, its ingredients per unit (raw grams, each with its value's source) and the default count
 *  of units per life stage. */
export type CatalogDishNumbers = { unit: Measure; per: Numbers; ingredients: { name: string; grams: number; source: string }[]; portions: Partial<Record<Stage, number>> };
export type CatalogNumbersFile = { built: { at: string; commit: string; model: string; dishes: number; missing: string[] };
  dishes: Record<string, CatalogDishNumbers>; ingredients: Record<string, { source: string; food: string | null; per: Numbers }> };

const OUT = join(import.meta.dir, "..", "server", "catalog-numbers.json");
const STAGES: Stage[] = ["toddler", "child", "teen", "adult", "elder"];
const AGES: Record<Stage, number> = { toddler: 2, child: 8, teen: 15, adult: 35, elder: 72 };
/** Dishes a numbers read is given at once (it asks 25 a call, those at once). */
const CHUNK = 50;

if (import.meta.main) {
  const cap = Number(arg("cap") ?? 1), only = arg("only")?.split(",").map((s) => norm(s)).filter(Boolean);
  const repick = new Set((arg("repick")?.split(",") ?? []).map(ingredientKey).filter(Boolean));
  const kinds = (catalogJson as unknown as { kinds: { name: string; items: { name: string }[] }[] }).kinds;
  const all = kinds.flatMap((k) => k.items.map((it) => it.name));
  const before: CatalogNumbersFile | null = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
  const seed: IngredientValue[] = flag("fresh") || !before ? [] : Object.entries(before.ingredients).filter(([name]) => !repick.has(ingredientKey(name)))
    .map(([name, v]) => ({ name, per: v.per, source: v.source, food: v.food, at: before.built.at }));
  const store = memoryStore(seed);
  const dishes: Record<string, CatalogDishNumbers> = only || repick.size ? { ...(before?.dishes ?? {}) } : {};
  const todo = only ? all.filter((d) => only.includes(norm(d))) : repick.size ? [] : all;
  const calls: CallRow[] = [];
  const ask = askWith(appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: calls }));
  const people = (names: string[]): PortionPerson[] => STAGES.map((s) => ({ id: s, name: s, relation: s, stage: s, age: AGES[s], about: [], needs: [], said: [], dishes: names.map((dish) => ({ dish })) }));
  const logs: string[] = [];
  const read = async (names: string[]) => {
    for (let i = 0; i < names.length; i += CHUNK) {
      if (spend.cost >= cap) { console.log(`stopped: $${spend.cost.toFixed(4)} spent, the cap is $${cap}`); return; }
      const part = names.slice(i, i + CHUNK);
      const r = await readNumbers(ask, part, undefined, people(part), { store, log: (l) => logs.push(l) });
      if (!r.ok) { console.log(`batch ${i / CHUNK + 1}: failed (${r.code})`); continue; }
      for (const x of r.json) {
        if (!x.per || x.ingredients.some((g) => !g.source)) continue;
        const portions = Object.fromEntries((x.counts ?? []).map((c) => [c.who, c.count])) as Partial<Record<Stage, number>>;
        dishes[x.dish] = { unit: x.unit, per: x.per, ingredients: x.ingredients.map((g) => ({ name: g.name, grams: g.grams, source: g.source! })), portions };
      }
      console.log(`batch ${i / CHUNK + 1}/${Math.ceil(names.length / CHUNK)}: ${r.json.filter((x) => dishes[x.dish]).length}/${part.length} dishes; $${spend.cost.toFixed(4)} so far`);
    }
  };
  await read(todo);
  // One more read for the dishes left out (a failed call, a row dropped, an ingredient with no values).
  const left = todo.filter((d) => !dishes[d]);
  if (left.length) { console.log(`again for ${left.length}: ${left.join(", ")}`); await read(left); }
  // The ingredients picked again that no dish read again named: picked on their own.
  const again = [...repick].filter((k) => !store.rows.has(k));
  if (again.length) await ingredientValues(ask, again, { store, log: (l) => logs.push(l) });
  // Every dish summed again from the ingredient values kept (a dish one of whose ingredients has none left is read again next run).
  for (const [d, x] of Object.entries(dishes)) {
    const values = store.get(x.ingredients.map((g) => g.name));
    const per = dishPer(x.ingredients, values);
    if (!per) { delete dishes[d]; continue; }
    dishes[d] = { ...x, per, ingredients: x.ingredients.map((g) => ({ ...g, source: values.get(ingredientKey(g.name))!.source })) };
  }
  const missing = all.filter((d) => !dishes[d]);
  const used = new Set(Object.values(dishes).flatMap((d) => d.ingredients.map((g) => ingredientKey(g.name))));
  const ingredients = Object.fromEntries([...store.rows.values()].filter((v) => used.has(v.name)).sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((v) => [v.name, { source: v.source, food: v.food ?? null, per: v.per }]));
  const file: CatalogNumbersFile = { built: { at: new Date().toISOString(), commit: commitSha().sha, model: `numbers and ingredients on fast (${PROD_UPSTREAM.fast}, reasoning off); no web search`, dishes: Object.keys(dishes).length, missing },
    dishes: Object.fromEntries(all.filter((d) => dishes[d]).map((d) => [d, dishes[d]])), ingredients };
  writeFileSync(OUT, `${JSON.stringify(file, null, 0).replace(/,"(?=[^"]+":\{"(unit|source)")/g, ',\n"')}\n`);
  writeFileSync(join(import.meta.dir, "..", "evals", "results", `catalog-numbers-${file.built.at.slice(0, 19).replace(/[-:T]/g, "")}.log`), [...logs, `calls: ${JSON.stringify(calls)}`].join("\n"));
  console.log(`${file.built.dishes}/${all.length} dishes; ${Object.keys(ingredients).length} ingredients; missing ${missing.length}${missing.length ? ` (${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""})` : ""}; spend $${spend.cost.toFixed(4)} (${spend.calls} calls); ${OUT}`);
}
