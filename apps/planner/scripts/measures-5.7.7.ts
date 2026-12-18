// One-off (5.7.7, owner 18 Dec): the catalog's dishes in the measures picked by the type of food. The old 150 ml "bowl" becomes a
// katori (the same 150 ml) for every dish, except rice and the other dishes a big bowl holds (300 ml: the Rice, Pulao, Biryani,
// Khichdi, Flavoured rice, Fried rice, Noodles and Pasta kinds) and the drinks a glass holds (250 ml: the Buttermilk kind, and the
// malt and kanji that were a cup). Numbers and grams per unit scale with the millilitres; the man's portion is the same amount in
// the new unit, on the ¼ grid, a tie down (stages.ts roundPortion). The recipes (catalog-recipes.json) keep their grams per measure
// the same way, so a rebuild (scripts/build-catalog-numbers.ts) gives the same file. Run once: bun scripts/measures-5.7.7.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ML, type Measure } from "../server/core/nutrition";
import { roundPortion } from "../server/core/stages";

const NUMBERS = join(import.meta.dir, "..", "server", "catalog-numbers.json");
const RECIPES = join(import.meta.dir, "..", "server", "catalog-recipes.json");
const KINDS = join(import.meta.dir, "..", "server", "kinds.json");
const BIG = new Set(["Rice", "Pulao", "Biryani", "Khichdi", "Flavoured rice", "Fried rice", "Noodles", "Pasta"]);
const GLASS_KINDS = new Set(["Buttermilk"]);
const GLASS_DISHES = new Set(["Ragi malt", "Rice kanji"]);
const OLD_ML: Record<string, number> = { bowl: 150, cup: 200 };

const kinds = (JSON.parse(readFileSync(KINDS, "utf8")) as { kinds: { name: string; items: { name: string }[] }[] }).kinds;
const kindOf = new Map(kinds.flatMap((k) => k.items.map((i) => [i.name, k.name] as const)));
/** The new measure of a catalog dish kept in `unit`; null when it stays as it is. */
export function newMeasure(dish: string, unit: string): Measure | null {
  const kind = kindOf.get(dish) ?? "";
  if (unit === "bowl") return BIG.has(kind) ? "big bowl" : GLASS_KINDS.has(kind) || GLASS_DISHES.has(dish) ? "glass" : "katori";
  if (unit === "cup") return GLASS_KINDS.has(kind) || GLASS_DISHES.has(dish) ? "glass" : kind === "Cereal" ? "katori" : null;
  return null;
}
const r1 = (v: number) => Math.round(v * 10) / 10;

if (import.meta.main) {
  const counts: Record<string, number> = {};
  const nums = JSON.parse(readFileSync(NUMBERS, "utf8")) as { dishes: Record<string, { unit: string; per: Record<string, number>; ingredients: { grams: number }[]; man?: number }> };
  for (const [dish, d] of Object.entries(nums.dishes)) {
    const to = newMeasure(dish, d.unit);
    if (!to) continue;
    const f = ML[to]! / OLD_ML[d.unit]!;
    d.per = Object.fromEntries(Object.entries(d.per).map(([k, v]) => [k, r1(v * f)]));
    d.ingredients = d.ingredients.map((g) => ({ ...g, grams: r1(g.grams * f) }));
    if (typeof d.man === "number") d.man = roundPortion(d.man / f, to);
    counts[`${d.unit} -> ${to}`] = (counts[`${d.unit} -> ${to}`] ?? 0) + 1;
    d.unit = to;
  }
  writeFileSync(NUMBERS, `${JSON.stringify(nums, null, 0).replace(/,"(?=[^"]+":\{"(unit|source)")/g, ',\n"')}\n`);
  const recs = JSON.parse(readFileSync(RECIPES, "utf8")) as { dishes: Record<string, { measure: string; recipes: { yield: string; grams: Record<string, number> }[] }> };
  for (const [dish, d] of Object.entries(recs.dishes)) {
    const to = newMeasure(dish, d.measure);
    if (!to) continue;
    const f = ML[to]! / OLD_ML[d.measure]!;
    for (const r of d.recipes) {
      r.grams = Object.fromEntries(Object.entries(r.grams).map(([k, v]) => [k, r1(v * f)]));
      if (f !== 1) r.yield = `${r.yield} (grams per ${to} of ${ML[to]} ml: ${f} times the ${OLD_ML[d.measure]} ml measure read)`;
    }
    d.measure = to;
  }
  writeFileSync(RECIPES, `${JSON.stringify(recs, null, 0).replace(/^\{"about":(".*?"),"dishes":\{/, '{"about":$1,"dishes":{\n').replace(/,"(?=[^"]+":\{"measure")/g, ',\n"')}\n`);
  console.log(JSON.stringify(counts));
}
