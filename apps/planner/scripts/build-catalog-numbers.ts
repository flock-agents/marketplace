// Builds server/catalog-numbers.json (owner, 16 Dec): the numbers of every catalog dish (kinds.json), shipped with the app, so a
// planned dish the catalog knows gets its numbers and default portions with no model call (core/numbers.ts readNumbers). Each dish
// goes through the planner's own numbers read once, as the planner asks it (core/numbers.ts, the fast tier, the current prompt):
// its unit, its main ingredients in raw grams per unit, the ingredients' values (core/ingredients.ts: the USDA and CoFID tables, the
// pick call, else the model's estimate: no web search here), the numbers summed per unit, and `man`: a man's usual portion (owner,
// 16 Dec: the one portion a dish holds; everyone else's is their life stage's share of it, server/core/stages.ts). A dish already in
// the file keeps its man portion (converted when its unit changed): the model's count is taken only for a dish new to the file, so a
// rebuild never undoes the man portions checked by hand.
//
//   bun scripts/build-catalog-numbers.ts [--cap 1] [--fresh] [--only "<dish>,<dish>"] [--repick "<ingredient>,<ingredient>"]
//
// The ingredient values a run found are kept in the file too, and the next run starts from them (--fresh: from none), so a re-run
// asks only for what is new. --only: read just these dishes again, the rest kept as they are. --repick: these ingredients' values
// are picked again (core/ingredients.ts); with no --only, no dish is read again. Every dish's numbers are then summed again from the ingredient values the file keeps, so
// an ingredient picked again changes every dish made with it, with no numbers call. A dish whose read failed or whose ingredient found no values is left out and listed; run again to
// fill it in. --cap: the most dollars the run may spend (it stops before the next batch past it). Needs the OpenRouter key the
// evals use (evals/lib/model.ts).
//
// Dishes with recipes (owner, 16 Dec: server/catalog-recipes.json, real recipes read once, as the eval key's) are built from them on
// every run, with no model call: the median grams per measure across the recipes (server/core/recipes.ts medianGrams), each name
// valued by its own food (server/core/recipe-foods.ts) and summed as the eval key sums (dishPer); unit = the recipes' measure; the
// man portion kept from the dish's entry before (converted when its unit changed, else dropped and listed). They are marked
// `source: "recipes"`, the rest `source: "model"` (a later live recipe search reads the model ones), and a model run never reads them.
//
//   bun scripts/build-catalog-numbers.ts --recipes     the recipe dishes only, no model call and no key needed
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import catalogJson from "../server/kinds.json";
import { askWith } from "../server/core/ask";
import { norm } from "../server/core/catalog";
import { readNumbers, type PortionPerson } from "../server/core/numbers";
import { dishPer, ingredientKey, ingredientValues, memoryStore, type IngredientValue } from "../server/core/ingredients";
import { convert, type Measure, type Numbers } from "../server/core/nutrition";
import { recipeFoodValues } from "../server/core/recipe-foods";
import { medianGrams, recipeNumbers, type Recipe } from "../server/core/recipes";
import { appModel, arg, flag, spend, type CallRow } from "../evals/lib/model";
import { commitSha, PROD_UPSTREAM } from "../evals/lib/prod";

/** One catalog dish's numbers per unit, where they are from (`recipes`: catalog-recipes.json; `model`: the numbers read), its
 *  ingredients per unit (raw grams, each with its value's source) and `man`: a man's usual count of units at one home meal (none:
 *  not known yet, listed when built). */
export type CatalogDishNumbers = { unit: Measure; source: "recipes" | "model"; per: Numbers; ingredients: { name: string; grams: number; source: string }[]; man?: number };
export type CatalogNumbersFile = { built: { at: string; commit: string; model: string; dishes: number; recipes: number; missing: string[] };
  dishes: Record<string, CatalogDishNumbers>; ingredients: Record<string, { source: string; food: string | null; per: Numbers }> };

const OUT = join(import.meta.dir, "..", "server", "catalog-numbers.json");
const RECIPES = join(import.meta.dir, "..", "server", "catalog-recipes.json");
/** A catalog dish's recipes (catalog-recipes.json): its household measure, 1-3 recipes' grams per measure, `few` when fewer were
 *  found than wanted. */
export type CatalogRecipes = { measure: Measure; recipes: Recipe[]; few?: true };
export type CatalogRecipesFile = { about: string; dishes: Record<string, CatalogRecipes> };

/** The man portion of an entry before (`prev`) in `unit`: kept, or converted when the unit changed (`flag` says so; a piece against
 *  a volume does not convert: dropped). None before: none. */
export function keptMan(prev: CatalogDishNumbers | undefined, unit: Measure): { man?: number; flag?: string } {
  if (!prev || typeof prev.man !== "number") return { flag: "no entry before: no man portion" };
  if (prev.unit === unit) return { man: prev.man };
  const c = convert(prev.man, prev.unit, unit);
  return c === null ? { flag: `unit ${prev.unit} -> ${unit}: man portion dropped (no conversion)` }
    : { man: Math.max(0.25, Math.round(c * 4) / 4), flag: `unit ${prev.unit} -> ${unit}: man portion converted` };
}
/** A dish's entry from its recipes: median grams valued by the recipe foods, unit the recipes' measure, the man portion of its
 *  entry before kept (keptMan). null: a recipe name with no food. */
export function recipeEntry(r: CatalogRecipes, prev: CatalogDishNumbers | undefined): { entry: CatalogDishNumbers; flag?: string } | null {
  const values = recipeFoodValues(), grams = medianGrams(r.recipes), per = recipeNumbers(grams, values);
  if (!per) return null;
  const ingredients = Object.entries(grams).map(([name, g]) => ({ name, grams: g, source: values.get(ingredientKey(name))!.source }));
  const { man, flag } = keptMan(prev, r.measure);
  return { entry: { unit: r.measure, source: "recipes", per, ingredients, ...(man !== undefined ? { man } : {}) }, ...(flag ? { flag } : {}) };
}
/** Dishes a numbers read is given at once (it asks 25 a call, those at once). */
const CHUNK = 50;

if (import.meta.main) {
  const cap = Number(arg("cap") ?? 1), only = arg("only")?.split(",").map((s) => norm(s)).filter(Boolean);
  const repick = new Set((arg("repick")?.split(",") ?? []).map(ingredientKey).filter(Boolean));
  const kinds = (catalogJson as unknown as { kinds: { name: string; items: { name: string }[] }[] }).kinds;
  const all = kinds.flatMap((k) => k.items.map((it) => it.name));
  const before: CatalogNumbersFile | null = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
  const recipes = (JSON.parse(readFileSync(RECIPES, "utf8")) as CatalogRecipesFile).dishes, onlyRecipes = flag("recipes");
  const seed: IngredientValue[] = flag("fresh") || !before ? [] : Object.entries(before.ingredients).filter(([name]) => !repick.has(ingredientKey(name)))
    .map(([name, v]) => ({ name, per: v.per, source: v.source, food: v.food, at: before.built.at }));
  const store = memoryStore(seed);
  // A model run keeps the model dishes it does not read; the recipe dishes are built again below, from their recipes.
  const dishes: Record<string, CatalogDishNumbers> = only || repick.size || onlyRecipes
    ? Object.fromEntries(Object.entries(before?.dishes ?? {}).filter(([d, x]) => !recipes[d] && x.source !== "recipes").map(([d, x]) => [d, { ...x, source: "model" as const }])) : {};
  const todo = (onlyRecipes ? [] : only ? all.filter((d) => only.includes(norm(d))) : repick.size ? [] : all).filter((d) => !recipes[d]);
  const calls: CallRow[] = [];
  const ask = askWith(appModel({ upstream: PROD_UPSTREAM, prodTiers: true, sink: calls }));
  // One generic man: his count is a new dish's man portion (a dish in the file keeps its own).
  const people = (names: string[]): PortionPerson[] => [{ id: "man", name: "man", relation: "man", stage: "man", age: 35, about: [], needs: [], said: [], sex: "man", dishes: names.map((dish) => ({ dish })) }];
  const logs: string[] = [];
  const read = async (names: string[]) => {
    for (let i = 0; i < names.length; i += CHUNK) {
      if (spend.cost >= cap) { console.log(`stopped: $${spend.cost.toFixed(4)} spent, the cap is $${cap}`); return; }
      const part = names.slice(i, i + CHUNK);
      const r = await readNumbers(ask, part, undefined, people(part), { store, log: (l) => logs.push(l) });
      if (!r.ok) { console.log(`batch ${i / CHUNK + 1}: failed (${r.code})`); continue; }
      for (const x of r.json) {
        if (!x.per || x.ingredients.some((g) => !g.source)) continue;
        const kept = keptMan(before?.dishes[x.dish], x.unit), asked = x.counts?.find((c) => c.who === "man")?.count;
        const man = kept.man ?? asked;
        dishes[x.dish] = { unit: x.unit, source: "model", per: x.per, ingredients: x.ingredients.map((g) => ({ name: g.name, grams: g.grams, source: g.source! })), ...(man !== undefined ? { man } : {}) };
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
  // Every model dish summed again from the ingredient values kept (a dish one of whose ingredients has none left is read again next run).
  for (const [d, x] of Object.entries(dishes)) {
    const values = store.get(x.ingredients.map((g) => g.name));
    const per = dishPer(x.ingredients, values);
    if (!per) { delete dishes[d]; continue; }
    dishes[d] = { ...x, per, ingredients: x.ingredients.map((g) => ({ ...g, source: values.get(ingredientKey(g.name))!.source })) };
  }
  // The recipe dishes, from their recipes (no call), the man portion from their entry before.
  const flags: string[] = [];
  for (const [d, r] of Object.entries(recipes)) {
    if (!all.includes(d)) { flags.push(`${d}: not a catalog dish, skipped`); continue; }
    const e = recipeEntry(r, before?.dishes[d]);
    if (!e) { flags.push(`${d}: a recipe name with no food, skipped`); continue; }
    if (e.flag) flags.push(`${d}: ${e.flag}`);
    dishes[d] = e.entry;
  }
  const missing = all.filter((d) => !dishes[d]);
  const used = new Set(Object.values(dishes).filter((d) => d.source === "model").flatMap((d) => d.ingredients.map((g) => ingredientKey(g.name))));
  const ingredients = Object.fromEntries([...store.rows.values()].filter((v) => used.has(v.name)).sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((v) => [v.name, { source: v.source, food: v.food ?? null, per: v.per }]));
  const nRecipes = Object.values(dishes).filter((d) => d.source === "recipes").length;
  const file: CatalogNumbersFile = { built: { at: new Date().toISOString(), commit: commitSha().sha, model: `${nRecipes} dishes from recipes (catalog-recipes.json, no call); the rest: numbers and ingredients on fast (${PROD_UPSTREAM.fast}, reasoning off), no web search`, dishes: Object.keys(dishes).length, recipes: nRecipes, missing },
    dishes: Object.fromEntries(all.filter((d) => dishes[d]).map((d) => [d, dishes[d]])), ingredients };
  writeFileSync(OUT, `${JSON.stringify(file, null, 0).replace(/,"(?=[^"]+":\{"(unit|source)")/g, ',\n"')}\n`);
  if (calls.length || logs.length) writeFileSync(join(import.meta.dir, "..", "evals", "results", `catalog-numbers-${file.built.at.slice(0, 19).replace(/[-:T]/g, "")}.log`), [...logs, `calls: ${JSON.stringify(calls)}`].join("\n"));
  for (const f of flags) console.log(`recipes: ${f}`);
  console.log(`${file.built.dishes}/${all.length} dishes (${nRecipes} from recipes); ${Object.keys(ingredients).length} ingredients; missing ${missing.length}${missing.length ? ` (${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""})` : ""}; spend $${spend.cost.toFixed(4)} (${spend.calls} calls); ${OUT}`);
}
