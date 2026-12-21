// The numbers read: what one household measure of each home dish is made of, its main ingredients in raw grams (owner, 16 Dec:
// code sums the dish's numbers from them, core/ingredients.ts), in batched calls of at most 25 dishes, and in the same call a
// tracked person's usual portion of each dish on their plates the family has not told (round 6: per dish, no food kinds; fix I1:
// no call of its own). Code only reads, sums and cleans the answers; it never asks the family and never changes a plan. A dish the
// read says it does not know has its recipe searched on the web by its name alone, and is read again with what was found (fix b5).
import type { Ask, Asked } from "./ask";
import { norm, type CatalogNumbers } from "./catalog";
import { convert, MEASURES, NUTRIENTS, tracked, type Measure, type Numbers, type Portion, type DishNumbers } from "./nutrition";
import { leadMeasure } from "./measures";
import { COUNT } from "./shapes";
import { dishPer, ingredientKey, ingredientValues, memoryStore, type IngredientGrams, type IngredientSource } from "./ingredients";
import type { HouseholdFacts } from "./setup";
import { lifeStage, stagePortion, type LifeStage, type PortionStage, type Sex } from "./stages";
import type { Household } from "./types";

/** The most dishes one numbers call reads: more are split into calls asked at once. */
export const NUMBERS_BATCH = 25;

export const NUMBERS_SYSTEM = `You read what home-cooked dishes are made of, for a meal planner, as the family's own cuisine makes them.
For each dish name given, pick the household measure by how the dish is served and eaten, from this fixed list:
- piece: only what is eaten one at a time and counted: a flatbread, a dumpling, a pancake, an egg, a fritter or a fried slice, a
  filled bread or sandwich held in the hand, a chicken leg
- katori (150 ml): what is served by the ladle or spoon beside the meal: a curry, stew, lentils, cooked vegetables, yoghurt, a
  raita, a salad, a soup, a porridge eaten with a spoon, a dry breakfast of flattened rice or semolina, a sweet pudding, a snack
  eaten by the handful (chips, a savoury mix); a curry eaten with bread named as one dish is a katori (never a piece) of the curry
  with the bread counted in: the number of pieces actually served with one katori, usually 2, so twice one piece's flour and fat,
  never 1 by default
- big bowl (300 ml): cooked rice and every rice dish (plain, mixed or layered rice, a rice and lentil one-pot), noodles, pasta
- glass (250 ml): what is drunk from a glass: milk, buttermilk, lassi, juice, a malt or a thin porridge drunk
- cup (200 ml): tea and coffee
- tbsp (15 ml) or tsp (5 ml): a condiment eaten a little at a time beside a meal: a chutney, a pickle, a dry chutney powder, a
  sauce or a dip; and sugar, butter, ghee, honey or oil added at the table
Never a plate: a one-dish meal is a katori or a big bowl of it. Dishes of the same sort take the same measure. Answer: dish (the name as given), unit (one of ${MEASURES.join(", ")}),
weight_g: what ONE unit of the finished dish weighs as served, in grams (a katori, big bowl, glass or cup of a dish weighs about as many grams
as it holds millilitres; a piece, what one such piece as home cooks make it weighs), and ingredients: what that one unit is made of, only
its main ingredients that carry nutrition (grains and flours, dals and other pulses, milk and other dairy, oil, ghee and butter,
sugar and jaggery, nuts and seeds, vegetables and fruit, meat, fish and egg), each with its grams weighed raw, before cooking, as
bought (raw rice, dry dal), never cooked, and never named as a cooked food (a dish made from cooked or leftover rice is weighed as
the raw rice it was cooked from): the dry grain, flour and pulses in it (they take up water as they cook, so they weigh far less than the cooked dish), the raw
vegetables, meat and fish, the dairy as bought, and all the oil, ghee or butter one unit is cooked, fried or finished in. Leave out
spices, salt, water and pinches of herbs. Weigh one unit as a home kitchen makes it, not a restaurant's richer, denser one:
- a katori (150 ml) of a dal or a legume curry, of split dal or of whole beans, chickpeas or dried peas alike, takes about 20-25 g
  of dry pulse; a dal slow-simmered with butter and cream about 20 g of pulse with about 5 g of butter and 5 g of cream; a
  curry of sprouted beans or a vegetable-and-lentil stew soured with tamarind about 15 g; a thin lentil soup or a curry
  thickened with gram flour about 10-15 g; gram flour stirred thick into water as a dish of its own about 10 g (it swells to
  many times its weight). These grams are for a katori of the pulse dish alone, not for a rice or grain dish with pulse in it
- cooked rice weighs about three times its raw grain: a big bowl (300 ml) of plain rice is about 90 g raw, and of a flavoured,
  tempered or fried rice with vegetables or seasoning stirred in about 80-90 g; where rice shares the big bowl with dal or yoghurt,
  its grain and pulses together are about 50-60 g, and so for a rice-and-lentil one-pot (50-60 g of grain and pulses together, not
  each: with both in it, about 30 g of each); a katori of a savoury porridge of semolina or broken grain about 25-30 g; a big bowl
  of a rice-and-meat dish cooked or layered together holds about 60-70 g of raw rice and 70-80 g of raw meat, not a full plate's
  worth; a big bowl of noodles or pasta about 80-90 g of dry noodles or pasta
- a katori of a meat or fish curry holds about 50-80 g of raw meat or fish weighed without bone; an egg curry or scramble 1 to 1.5
  eggs. Name the meat as it is cooked, in the USDA table's words: the animal, the cut, "meat only" or "meat and skin" (chicken,
  meat only; chicken thigh, meat and skin; goat meat; lamb shoulder). Goat or mutton is domestic goat as cooked at home (goat
  meat, or goat mince for a mince), never lean game meat; lamb where the dish says lamb. No beef or pork unless the dish's name or
  its region clearly says so
- count the onion, tomato, potato and other vegetables a curry or a mixed dish is cooked with, often 30-90 g raw in a katori, each by
  its own name, never just "vegetables"
- a tablespoon of a chutney ground with water holds about 5 g of its coconut, nuts or pulses
- oil, ghee or butter: about 2-5 g in a katori of a home dal, legume curry, rice-and-lentil one-pot or gram-flour dish (twice that in its big bowl), 3-8 g in
  a katori of a vegetable, paneer, egg or meat curry, up to about 12 g in a dry fry or a slow-fried rich gravy
- a thin flatbread or a small fried puffed bread is 15-25 g of flour, a thick millet or stuffed one about 30-35 g, a soft bread
  roll about 35 g of bread (named as a bread roll); a deep-fried
  piece soaks up about a fifth of its flour's weight in oil.
Name each ingredient in plain generic American English, the name the USDA food table gives it, translating any local or regional
name; a flour by its grain and milling (whole wheat flour for atta, all-purpose flour for maida or refined flour, rice flour; maize flour
for a flatbread's corn flour, corn starch only for a thickener). A pulse cooked from dry is named as dried (dried peas, dried green
peas), never as the fresh vegetable of the same name; fresh or frozen peas stay green peas. Soya chunks or nuggets are defatted soy
flour. Name the specific pulse the dish implies (toor dal, moong dal, masoor dal, urad dal, chana dal, whole or
split), never a generic "lentils". Every dish has at least one ingredient.
man: a grown man's usual count of the dish at one home meal, in the unit you answer, by the measure's size: about 1 katori (150 ml)
of a curry, dal, vegetable or porridge; about 1 big bowl (300 ml) of rice or a rice dish, noodles or pasta, a one-dish rice
meal too (a big bowl holds two katoris); 1 glass of a drink; 1 cup of tea or coffee; 1-2 tbsp of a
condiment; of pieces, as many as he eats at that meal. A snack, a side or a drink beside the meal is a small portion.
Answer every dish given, by the name given. A name you do not know: your best reading of what the name says.
knows: true when you know how this dish is made, false when you do not know the dish and read it only from its name.
A name that gives a count of servings ("Four boiled eggs", never "Two-egg omelette" or "Five spice chicken"): answer per one of them.
People, when given: for each dish, portions: each listed person's usual count of that dish at one home meal, only for the dishes
listed for them, in the unit their dish gives (else the unit you answer); every dish carries portions then ([] for a dish no listed person has). Judge it from the dish and the person's life stage,
sized to the stage given and to the measure's size (a big bowl is 300 ml: a child's rice is about half of one), from the
man's portion you give: a toddler (up to 3) has about a third of a man's portion, a child (4 to 12) about half, a teen boy and a
man a full portion, a woman or a teen girl about three quarters, a teen or an adult (sex not known) about seven eighths, an elder
about two thirds; a person with no stage given: judge it from their relation and notes.
A dish given with usual (that person's life stage's usual count of it) for a person whose family said something about their
build or appetite (appetite): start from the usual count and judge theirs from those words, staying near it. A count of
pieces is how many such pieces the person eats at that meal: an adult eats several small fried, steamed or grilled pieces, not 1. A condiment is a small portion: a tablespoon
or two. Nuts, seeds and dried fruit are a small portion: a small handful, about 30 g (a quarter katori at most). A snack, a side or a
drink beside the day's meals is a small portion, never a meal's. A count
of servings the dish's name gives is that count. Take their needs and notes into account and keep to the counts they already said
(given as said). Never ask for weight or height. Each portion carries stage: the life stage you sized it for: the one given, else
yours (toddler, child, teen, adult or elder).`;

/** The life stages the numbers read answers for a person it judged (round 7 fix I1: the read-back names it). */
export const JUDGED_STAGES = ["child", "adult", "elder"] as const;
/** The stages a portion may come back with (any stage it may be given: a schema with fewer made every call with a teen or a toddler
 *  fail, the invalid_output of run 2), and the one kept for a person it judged: a toddler as a child's portion, a teen, a man or a
 *  woman as an adult's. A person given a stage keeps that one (stages.ts: code computed it; live run 7). */
const STAGE_KEPT: Record<PortionStage, (typeof JUDGED_STAGES)[number]> = { toddler: "child", child: "child", "teen girl": "adult", "teen boy": "adult", teen: "adult",
  woman: "adult", man: "adult", adult: "adult", elder: "elder" };
export const NUMBERS_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, knows: { type: "boolean" }, unit: { type: "string", enum: [...MEASURES] }, weight_g: { type: "number" },
  ingredients: { type: "array", items: { type: "object", properties: { name: { type: "string" }, grams: { type: "number" } }, required: ["name", "grams"] } },
  man: { type: "number", exclusiveMinimum: 0 },
  portions: { type: "array", items: { type: "object", properties: { id: { type: "string" }, count: { type: "number", exclusiveMinimum: 0 },
    stage: { type: "string", enum: Object.keys(STAGE_KEPT) } }, required: ["id", "count", "stage"] } } },
  required: ["dish", "knows", "unit", "weight_g", "ingredients", "man"] } } }, required: ["dishes"] };
/** The schema when people are asked: every row must carry portions (live run 6: optional, the model left them off every row of
 *  a call that asked several people, reproduced at 25 dishes and at 8; with one person it gave them). */
const NUMBERS_SCHEMA_PEOPLE = { ...NUMBERS_SCHEMA, properties: { dishes: { ...NUMBERS_SCHEMA.properties.dishes, items: {
  ...NUMBERS_SCHEMA.properties.dishes.items, required: [...NUMBERS_SCHEMA.properties.dishes.items.required, "portions"] } } } };
/** How much of each answer the planner log keeps. */
const ANSWER_LOGGED = 800;

/** The family's numbers for a dish (said per one `unit`, some nutrients or all) over what is kept (`had`), to save as theirs: in the
 *  kept unit, their values converted to it (convert), the nutrients they did not give staying as kept. With nothing kept, or a unit
 *  that will not convert (a piece and a volume), they must give all five and a unit; else null (not kept). */
export function familyNumbers(had: DishNumbers | null, x: { unit?: Measure; per: Partial<Numbers> }): { unit: Measure; per: Numbers } | null {
  const whole = (unit: Measure | undefined) => (unit && NUTRIENTS.every((n) => typeof x.per[n] === "number") ? { unit, per: { ...x.per } as Numbers } : null);
  if (!had) return whole(x.unit);
  const theirs = x.unit ?? had.unit;
  // How many of their unit one kept unit holds: "200 kcal a katori" kept per cup is 200 × 200/150.
  const f = convert(1, had.unit, theirs);
  if (f === null) return whole(theirs);
  const per = { ...had.per };
  for (const n of NUTRIENTS) { const v = x.per[n]; if (typeof v === "number") per[n] = v * f; }
  return { unit: had.unit, per };
}

const isMeasure = (v: unknown): v is Measure => (MEASURES as readonly string[]).includes(v as string);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** A dish read: its unit, its ingredients per unit (each with where its values came from), and `per`, the numbers summed from
 *  them (null while an ingredient has no values: the dish is not counted, and is read again the next time). `counts`: the people's
 *  portions of it asked with it (`readNumbers` people), each in their dish's unit or else this row's. */
export type NumbersRow = { dish: string; unit: Measure; per: Numbers | null; ingredients: IngredientGrams[]; counts?: { who: string; count: number; stage?: Stage }[] };
/** `unknown`: the read said it does not know how the dish is made (its recipe is searched: readNumbers). */
type ReadRow = Omit<NumbersRow, "per"> & { unknown?: true };

/** One numbers call. `portionOnly`: the dishes whose numbers are known (the catalog's, by normalised name, with its unit): only
 *  their portions are taken, so a row of one with no ingredients or no unit still gives its counts (it is never read for numbers). */
async function readBatch(ask: Ask, dishes: readonly string[], notes: Readonly<Record<string, string>> = {}, people: readonly PortionPerson[] = [],
  portionOnly: ReadonlyMap<string, Measure> = new Map(), log?: (l: string) => void, found: Readonly<Record<string, string>> = {}): Promise<Asked<ReadRow[]>> {
  const said = dishes.filter((d) => notes[d]?.trim()).map((d) => `- ${d}: "${notes[d].trim()}"`);
  const here = new Set(dishes.map(norm));
  const who = people.map((p) => ({ ...p, dishes: (p.dishes ?? []).filter((x) => here.has(norm(x.dish))) })).filter((p) => p.dishes.length);
  // Each person as the read is told: their stage as code computed it (a woman, never just an adult: live run 7), their sex and
  // appetite words only when known.
  const told = who.map(({ sex, appetite, ...p }) => ({ ...p, stage: p.stage && p.stage !== "infant" ? p.stage : null, ...(sex ? { sex } : {}), ...(appetite ? { appetite } : {}) }));
  const web = dishes.filter((d) => found[d]?.trim()).map((d) => `- ${d}:\n${found[d].trimEnd()}`);
  const user = `Dishes (JSON):\n${JSON.stringify(dishes)}${said.length ? `\n\nWhat the family says about how they make these (read the ingredients with it):\n${said.join("\n")}` : ""}`
    + (web.length ? `\n\nWhat a web search found about how these are made (read the ingredients from it):\n${web.join("\n")}` : "")
    + (who.length ? `\n\nPeople (JSON):\n${JSON.stringify(told)}` : "");
  const schema = who.length ? NUMBERS_SCHEMA_PEOPLE : NUMBERS_SCHEMA;
  // One more try on a failed call (a schema miss is already retried by Flock's model call once).
  let r = await ask<{ dishes?: Record<string, unknown>[] }>("numbers", { system: NUMBERS_SYSTEM, user, schema });
  if (!r.ok) r = await ask<{ dishes?: Record<string, unknown>[] }>("numbers", { system: NUMBERS_SYSTEM, user, schema });
  if (!r.ok) return r;
  log?.(`numbers: answer ${JSON.stringify(r.json).slice(0, ANSWER_LOGGED)}`);
  const byName = new Map(dishes.map((d) => [norm(d), d]));
  const out = new Map<string, ReadRow>();
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = byName.get(norm(String(x?.dish ?? "")));
    if (!dish || out.has(dish)) continue;
    const known = portionOnly.get(norm(dish));
    if (!known && !isMeasure(x.unit)) continue;
    const ingredients = (Array.isArray(x.ingredients) ? x.ingredients : []).flatMap((g: { name?: unknown; grams?: unknown }) => {
      const name = String(g?.name ?? "").trim(), grams = num(g?.grams);
      return name && grams ? [{ name, grams }] : [];
    });
    if (!known && !ingredients.length) continue;
    // A dish no catalog knows (evals 18 Dec, concern 2): a person with a stage, and no words about their appetite, gets their stage's
    // share of the man's portion the read gives, in their dish's measure, as a catalog dish's (stages.ts stagePortion); else the
    // model's count for them.
    // A dish whose own name says its measure ("One bowl tomato soup") is read in it (the family's words), its grams and man's
    // count moved to it by millilitres; a measure that will not convert keeps the model's.
    const given = x.unit as Measure, named = known ? null : leadMeasure(norm(dish).replace(COUNT, ""));
    const f = named && named !== given ? convert(1, named, given) : null;
    if (f !== null) for (const g of ingredients) g.grams = Math.round(g.grams * f * 10) / 10;
    const unit = known ?? (f !== null ? named! : given), man = known ? null : f !== null && num(x.man) ? Math.round((num(x.man)! / f) * 100) / 100 : num(x.man);
    const byStage = (p: (typeof who)[number]): number | null => {
      if (!man || !p.stage || p.stage === "infant" || p.appetite) return null;
      return stagePortion(man, unit, p.stage, p.dishes.find((z) => norm(z.dish) === norm(dish))?.unit ?? unit);
    };
    const staged = who.flatMap((p) => { const count = p.dishes.some((z) => norm(z.dish) === norm(dish)) ? byStage(p) : null; return count ? [{ who: p.id, count, stage: p.stage as Stage }] : []; });
    const counts = [...staged, ...(Array.isArray(x.portions) ? x.portions : []).flatMap((c: { id?: unknown; count?: unknown; stage?: unknown }) => {
      const id = String(c?.id ?? ""), count = num(c?.count), p = who.find((y) => y.id === id && y.dishes.some((z) => norm(z.dish) === norm(dish)));
      if (!count || !p || staged.some((y) => y.who === id)) return [];
      const stage: Stage | undefined = p.stage && p.stage !== "infant" ? p.stage : STAGE_KEPT[c?.stage as PortionStage];
      return [{ who: id, count, ...(stage ? { stage } : {}) }];
    })];
    out.set(dish, { dish, unit, ingredients: known ? [] : ingredients, ...(counts.length ? { counts } : {}), ...(!known && x.knows === false ? { unknown: true as const } : {}) });
  }
  return { ok: true, json: [...out.values()] };
}

/** The numbers of these dishes, by the names asked. A dish the catalog knows (`src.catalog`: by name or aka) and the family said
 *  nothing about how they make: its numbers from the catalog's (catalog-numbers.json), with no call; a person's portion of it from the catalog's
 *  usual count for their life stage (in their dish's unit), else asked with the rest. The rest: one call for up to 25, more split
 *  into calls asked at once, each tried twice.
 *  A row with an unknown unit or no ingredients is dropped. A failed call leaves its dishes out (read again the next time); only
 *  when every call failed does the read fail. Then each ingredient's values (core/ingredients.ts ingredientValues: the table, then
 *  USDA, the web and the model, in one batch for the whole read), and each dish's numbers summed from them. `notes`: what the
 *  family said about how a dish is made ("our dal has paneer in it"), by the dish's name, for the read to take in. `people`:
 *  tracked people with the dishes (among these) to give their usual portion of, by life stage, in the same call (`counts` on each
 *  row). `src`: the ingredient table and search, and the catalog's numbers (none: a table in memory, no search, no catalog). */
export async function readNumbers(ask: Ask, dishes: readonly string[], notes?: Readonly<Record<string, string>>, people?: readonly PortionPerson[],
  src: IngredientSource = { store: memoryStore() }): Promise<Asked<NumbersRow[]>> {
  const known = new Map<string, CatalogNumbers>();
  for (const d of dishes) { const c = notes?.[d]?.trim() || !src.catalog ? null : src.catalog(d); if (c) known.set(norm(d), c); }
  // The catalog's portion for the person's stage (their stage's share of the man's, stages.ts), in their dish unit, with no call
  // (owner, 16 Dec). A person with no stage, or a unit that will not convert, is asked; so is one the family said something about
  // their build or appetite, from their stage's usual count. An infant is not planned: never asked, never counted.
  const counts = new Map<string, NonNullable<NumbersRow["counts"]>>();
  const askPeople = (people ?? []).filter((p) => p.stage !== "infant").map((p) => ({ ...p, dishes: (p.dishes ?? []).flatMap((x) => {
    const c = known.get(norm(x.dish));
    if (!c) return [x];
    const unit = x.unit ?? c.unit, count = p.stage && c.man > 0 ? stagePortion(c.man, c.unit, p.stage, unit) : null;
    if (!count) return [{ dish: x.dish, unit }];
    if (p.appetite) return [{ dish: x.dish, unit, usual: count }];
    counts.set(norm(x.dish), [...(counts.get(norm(x.dish)) ?? []), { who: p.id, count, stage: p.stage! }]);
    return [];
  }) })).filter((p) => p.dishes?.length);
  const asked = new Set(askPeople.flatMap((p) => p.dishes!.map((x) => norm(x.dish))));
  const toAsk = dishes.filter((d) => !known.has(norm(d)) || asked.has(norm(d)));
  if (known.size) src.log?.(`numbers: from the catalog ${dishes.filter((d) => known.has(norm(d))).join(", ")}${toAsk.some((d) => known.has(norm(d))) ? ` (asked only for portions: ${toAsk.filter((d) => known.has(norm(d))).join(", ")})` : ""}`);
  const fromCatalog = (d: string, c: CatalogNumbers, more: NumbersRow["counts"] = []): NumbersRow => {
    const all = [...(counts.get(norm(d)) ?? []), ...more];
    return { dish: d, unit: c.unit, per: { ...c.per }, ingredients: c.ingredients.map((g) => ({ ...g })), ...(all.length ? { counts: all } : {}) };
  };
  if (!toAsk.length) return { ok: true, json: dishes.filter((d) => known.has(norm(d))).map((d) => fromCatalog(d, known.get(norm(d))!)) };
  const portionOnly = new Map(toAsk.filter((d) => known.has(norm(d))).map((d) => [norm(d), known.get(norm(d))!.unit]));
  const batches = (names: readonly string[], who: readonly PortionPerson[]) => {
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += NUMBERS_BATCH) chunks.push(names.slice(i, i + NUMBERS_BATCH));
    return Promise.all(chunks.map((c) => readBatch(ask, c, notes, who, portionOnly, src.log)));
  };
  const rs = await batches(toAsk, askPeople);
  const failed = rs.filter((r) => !r.ok);
  if (failed.length && failed.length === rs.length && !known.size) return failed[0] as Extract<Asked<never>, { ok: false }>;
  if (failed.length) src.log?.(`numbers: ${failed.length} of ${rs.length} calls failed: their dishes are read again the next time`);
  const rows = rs.flatMap((r) => (r.ok ? r.json : []));
  // A count asked and not answered (on a call that answered) is asked once more, for those dishes and people only (live run 6).
  const answered = new Set(rs.flatMap((r, i) => (r.ok ? chunkOf(toAsk, i).map(norm) : [])));
  const has = (who: string, dish: string) => rows.some((x) => norm(x.dish) === norm(dish) && x.counts?.some((c) => c.who === who));
  const missingOf = () => askPeople.map((p) => ({ ...p, dishes: p.dishes!.filter((x) => answered.has(norm(x.dish)) && !has(p.id, x.dish)) })).filter((p) => p.dishes.length);
  const again = missingOf();
  if (again.length) {
    const names = toAsk.filter((d) => again.some((p) => p.dishes.some((x) => norm(x.dish) === norm(d))));
    for (const r of await batches(names, again)) if (r.ok) for (const x of r.json) for (const c of x.counts ?? []) {
      if (has(c.who, x.dish) || !again.some((p) => p.id === c.who && p.dishes.some((y) => norm(y.dish) === norm(x.dish)))) continue;
      const row = rows.find((y) => norm(y.dish) === norm(x.dish));
      if (row) row.counts = [...(row.counts ?? []), c];
      else rows.push({ ...x, counts: [c] });
    }
    for (const p of missingOf()) src.log?.(`numbers: portions missing for ${p.name}: ${p.dishes.map((x) => x.dish).join(", ")}`);
  }
  // A dish the read does not know how is made (fix b5): one web search for its recipe, with only the dish's name (never anything
  // about the family), then the same read again for it with what the search found. Never for a dish the family said how they make,
  // nor without a search on this Flock. A dish once read is kept in the dish book, so it is never searched again.
  const unsure = rows.filter((x) => x.unknown && !notes?.[x.dish]?.trim() && !known.has(norm(x.dish)));
  if (unsure.length && src.search) {
    const search = src.search;
    const pages: Record<string, string> = {};
    await Promise.all(unsure.map(async (x) => {
      const s = await search({ objective: `How ${x.dish} is made: its recipe's ingredients`, search_queries: [`${x.dish} recipe ingredients`], num: 5 })
        .catch((e) => ({ ok: false as const, code: "unavailable", message: String(e) }));
      if (s.ok && s.results.length) pages[x.dish] = s.results.slice(0, 5).map((y) => `  ${y.title}: ${y.snippet}`).join("\n");
      else src.log?.(`numbers: no recipe found for ${x.dish} (${s.ok ? "no results" : s.code})`);
    }));
    const names = Object.keys(pages);
    const again = names.length ? await readBatch(ask, names, notes, [], portionOnly, src.log, pages) : null;
    if (again?.ok) for (const y of again.json) {
      const at = rows.findIndex((r) => norm(r.dish) === norm(y.dish));
      if (at >= 0 && y.ingredients.length) rows[at] = { ...y, ...(rows[at]!.counts ? { counts: rows[at]!.counts } : {}) };
    }
    if (names.length) src.log?.(`numbers: recipe searched for ${names.join(", ")}${again && !again.ok ? ` (read again failed: ${again.code})` : ""}`);
  }
  const read = rows.filter((x) => !known.has(norm(x.dish)));
  const values = read.length ? await ingredientValues(ask, read.flatMap((x) => x.ingredients.map((g) => g.name)), src) : new Map();
  return { ok: true, json: [
    ...dishes.filter((d) => known.has(norm(d))).map((d) => fromCatalog(d, known.get(norm(d))!, rows.find((x) => norm(x.dish) === norm(d))?.counts)),
    ...read.map(({ unknown: _, ...x }) => {
      const per = dishPer(x.ingredients, values);
      return { ...x, per, ingredients: x.ingredients.map((g) => { const v = values.get(ingredientKey(g.name)); return v ? { ...g, source: v.source } : g; }) };
    }) ] };
}

/** The names the `i`th call of a read is given (NUMBERS_BATCH a call, in order). */
const chunkOf = (names: readonly string[], i: number): readonly string[] => names.slice(i * NUMBERS_BATCH, (i + 1) * NUMBERS_BATCH);

/** A person's life stage for portions (stages.ts). */
export type Stage = LifeStage;
/** A tracked person for the portions asked with the numbers: their stage and notes, the counts the family said (their own portion
 *  rows only: never a model's default nor a revise round's one-meal change, which the read must not take as said), and the dishes
 *  to fill (with each dish's unit, when its numbers are known). */
export type PortionPerson = { id: string; name: string; relation: string; stage: Stage | null; age: number | null; about: string[]; needs: string[]; said: Portion[];
  /** Their sex and what the family said about their build or appetite, as the model read them (read.ts, upgrade 5.7.5). */
  sex?: Sex | null; appetite?: string | null;
  /** `usual`: their stage's catalog count, given when their appetite words are theirs to judge it from. */
  dishes?: { dish: string; unit?: Measure; usual?: number }[] };

/** The people of the house when tracking is on, each with the stage their age and sex give (stages.ts lifeStage; owner, 16 Dec): the
 *  age from Flock's facts, else the one the planner's read kept on the person (live run 6); the sex, and whether someone with no age
 *  is clearly an adult, as the model read them; else Flock's child group; else null: the numbers read judges it from their relation
 *  and notes (round 7 S6: no kin-word list or age regex in code). Their sex and appetite words go with them. */
export function portionPeople(h: Household, facts: HouseholdFacts | null): PortionPerson[] {
  const low = (v: string) => v.trim().toLowerCase();
  return tracked(h).map((n) => {
    const f = facts?.people.find((p) => low(p.name) === low(n.name) || low(p.name) === low(n.id));
    const age: number | null = f?.age ?? (typeof n.age === "number" ? n.age : null);
    const stage = lifeStage({ age, sex: n.sex ?? null, adult: n.adult ?? null, elder: n.elder ?? null, child: f?.child ?? null });
    return { id: n.id, name: n.name, relation: n.id, stage, age, about: n.about, needs: (n.needs ?? []).map((x) => x.text), said: (n.portions ?? []).filter((r) => r.by === "family"),
      ...(n.sex ? { sex: n.sex } : {}), ...(n.appetite ? { appetite: n.appetite } : {}) };
  });
}

/** The household with these model portions added, by person id (the rows the numbers read gave). */
export const withPortions = (h: Household, added: ReadonlyMap<string, readonly Portion[]>): Household => (added.size
  ? { ...h, tree: h.tree.map((n) => (added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...added.get(n.id)!] } : n)) } : h);
