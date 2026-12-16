// The numbers read: what home dishes hold per one household measure (one batched call, at most 40 dishes a call), and a tracked
// person's usual portion of each dish on their plates, for the dishes the family has not told (round 6: per dish, no food kinds).
// Code only reads and cleans the answers; it never asks the family and never changes a plan.
import type { Ask, Asked } from "./ask";
import { norm } from "./catalog";
import { convert, MEASURES, NUTRIENTS, portionsMissing, type DishNumbers, type Measure, type Numbers, type Portion } from "./nutrition";
import { CHILD_AGE, type HouseholdFacts } from "./setup";
import type { Household, PlannedMeal } from "./types";

export const NUMBERS_BATCH = 40;

export const NUMBERS_SYSTEM = `You estimate the nutrition of Indian home-cooked dishes, for a meal planner. For each dish name given, answer
per ONE unit of the household measure that fits the dish, picked from this fixed list:
- piece: only countable items, a phulka, an idli, an egg
- bowl (150 ml): dal, sabzi, curd
- cup (200 ml): cooked rice, poha, biryani, tea, milk
- tbsp (15 ml) or tsp (5 ml): sugar, ghee, honey, oil added at the table
Never a plate: a one-dish meal is a bowl or a cup of it. Answer: dish (the name as given), unit (one of ${MEASURES.join(", ")}), and the numbers for one unit as plain estimates: ${NUTRIENTS.join(", ")} (kcal; grams for the rest).
Answer every dish given, by the name given. A name you do not know: your best reading of what the name says.`;

export const NUMBERS_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, unit: { type: "string", enum: [...MEASURES] },
  kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, fibre_g: { type: "number" } },
  required: ["dish", "unit", ...NUTRIENTS] } } }, required: ["dishes"] };

/** The family's numbers for a dish (said per one `unit`, some nutrients or all) over what is kept (`had`), to save as theirs: in the
 *  kept unit, their values converted to it (convert), the nutrients they did not give staying as kept. With nothing kept, or a unit
 *  that will not convert (a piece and a volume), they must give all five and a unit; else null (not kept). */
export function familyNumbers(had: DishNumbers | null, x: { unit?: Measure; per: Partial<Numbers> }): { unit: Measure; per: Numbers } | null {
  const whole = (unit: Measure | undefined) => (unit && NUTRIENTS.every((n) => typeof x.per[n] === "number") ? { unit, per: { ...x.per } as Numbers } : null);
  if (!had) return whole(x.unit);
  const theirs = x.unit ?? had.unit;
  // How many of their unit one kept unit holds: "200 kcal a bowl" kept per cup is 200 × 200/150.
  const f = convert(1, had.unit, theirs);
  if (f === null) return whole(theirs);
  const per = { ...had.per };
  for (const n of NUTRIENTS) { const v = x.per[n]; if (typeof v === "number") per[n] = v * f; }
  return { unit: had.unit, per };
}

const isMeasure = (v: unknown): v is Measure => (MEASURES as readonly string[]).includes(v as string);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

type NumbersRow = { dish: string; unit: Measure; per: Numbers };

async function readBatch(ask: Ask, dishes: readonly string[], notes: Readonly<Record<string, string>> = {}): Promise<Asked<NumbersRow[]>> {
  const said = dishes.filter((d) => notes[d]?.trim()).map((d) => `- ${d}: "${notes[d].trim()}"`);
  const user = `Dishes (JSON):\n${JSON.stringify(dishes)}${said.length ? `\n\nWhat the family says about how they make these (estimate with it):\n${said.join("\n")}` : ""}`;
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("numbers", { system: NUMBERS_SYSTEM, user, schema: NUMBERS_SCHEMA });
  if (!r.ok) return r;
  const byName = new Map(dishes.map((d) => [norm(d), d]));
  const out = new Map<string, NumbersRow>();
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = byName.get(norm(String(x?.dish ?? "")));
    if (!dish || out.has(dish) || !isMeasure(x.unit)) continue;
    const vals = NUTRIENTS.map((n) => num(x[n]));
    if (vals.some((v) => v === null)) continue;
    const per = Object.fromEntries(NUTRIENTS.map((n, i) => [n, vals[i]!])) as Numbers;
    out.set(dish, { dish, unit: x.unit, per });
  }
  return { ok: true, json: [...out.values()] };
}

/** The numbers of these dishes, by the names asked: one call for up to 40, more split into calls asked at once. A row with an
 *  unknown unit or a negative or non-number value is dropped. A failed call fails the whole read. `notes`: what the family said
 *  about how a dish is made ("our dal has paneer in it"), by the dish's name, for the estimate to take in. */
export async function readNumbers(ask: Ask, dishes: readonly string[], notes?: Readonly<Record<string, string>>): Promise<Asked<NumbersRow[]>> {
  const chunks: string[][] = [];
  for (let i = 0; i < dishes.length; i += NUMBERS_BATCH) chunks.push(dishes.slice(i, i + NUMBERS_BATCH));
  const rs = await Promise.all(chunks.map((c) => readBatch(ask, c, notes)));
  const bad = rs.find((r) => !r.ok);
  if (bad && !bad.ok) return bad;
  return { ok: true, json: rs.flatMap((r) => (r.ok ? r.json : [])) };
}

export type Stage = "toddler" | "child" | "teen" | "adult" | "elder";
/** A tracked person for the portions call: their stage and notes, the counts already said, and the dishes to fill (with each
 *  dish's unit, when its numbers are known). */
export type PortionPerson = { id: string; name: string; relation: string; stage: Stage | null; age: number | null; about: string[]; needs: string[]; said: Portion[];
  dishes?: { dish: string; unit: Measure }[] };

const ELDER_IDS = ["father", "mother", "father-in-law", "mother-in-law", "grandfather", "grandmother", "grandpa", "grandma", "dadi", "dada", "nani", "nana", "appa", "amma", "my dad", "my mom", "my father-in-law", "my mother-in-law"];
const stageOf = (age: number): Stage => (age <= 3 ? "toddler" : age <= 12 ? "child" : age <= 17 ? "teen" : age <= 64 ? "adult" : "elder");

/** The people the household tracks, with the stage the family's words and Flock's facts give: Flock's age (or its child group),
 *  else an age in `about`, else an elder relation, else null. */
export function portionPeople(h: Household, facts: HouseholdFacts | null): PortionPerson[] {
  const low = (v: string) => v.trim().toLowerCase();
  return h.tree.filter((n) => n.kind === "person" && n.nutrition?.on).map((n) => {
    const f = facts?.people.find((p) => low(p.name) === low(n.name) || low(p.name) === low(n.id));
    let age: number | null = f?.age ?? null;
    let stage: Stage | null = age !== null ? stageOf(age) : f?.child ? "child" : null;
    if (stage === null) {
      for (const a of n.about) {
        const m = CHILD_AGE.exec(a);
        if (!m) continue;
        const years = m[1] ?? m[2];
        age = years === undefined ? 0 : Number(years);
        stage = stageOf(age);
        break;
      }
    }
    if (stage === null && (ELDER_IDS.includes(low(n.id)) || ELDER_IDS.includes(low(n.name)))) stage = "elder";
    return { id: n.id, name: n.name, relation: n.id, stage, age, about: n.about, needs: (n.needs ?? []).map((x) => x.text), said: n.portions ?? [] };
  });
}

export const PORTIONS_SYSTEM = `You say how much of each given dish a person usually has at one home meal, for a meal planner's
nutrition numbers. For each person and each dish listed for them, give the count in the unit given for that dish (a piece, a bowl of
150 ml, a cup of 200 ml, a tbsp or a tsp). Judge it from the dish itself and the person's life stage: a toddler (up to 3) has about a
quarter to a third of an adult's portion, a child (4 to 12) about half, a teen and an adult a full portion, an elder a little less than
an adult; a person with no stage is an adult. Take what their needs and notes say into account, and never contradict a count they (or
the family) already said: their said portions are given; keep to them. Never ask for weight or height.`;

export const PORTIONS_SCHEMA = { type: "object", properties: { people: { type: "array", items: { type: "object", properties: {
  id: { type: "string" },
  portions: { type: "array", items: { type: "object", properties: { dish: { type: "string" }, count: { type: "number", exclusiveMinimum: 0 } }, required: ["dish", "count"] } } },
  required: ["id", "portions"] } } }, required: ["people"] };

/** A tracked person's usual portion of each dish asked for them (`dishes`), in that dish's unit (`by: "model"`, no meal); a dish the
 *  answer misses, or a count that is not positive, is dropped (so it stays not counted, and is asked again later). Never asks the
 *  family. One call for everyone given. */
export async function defaultPortions(ask: Ask, people: PortionPerson[]): Promise<Asked<Record<string, Portion[]>>> {
  if (!people.length) return { ok: true, json: {} };
  const r = await ask<{ people?: { id?: unknown; portions?: { dish?: unknown; count?: unknown }[] }[] }>("portions",
    { system: PORTIONS_SYSTEM, user: `People (JSON):\n${JSON.stringify(people)}`, schema: PORTIONS_SCHEMA });
  if (!r.ok) return r;
  const out: Record<string, Portion[]> = {};
  for (const x of Array.isArray(r.json?.people) ? r.json.people : []) {
    const p = people.find((y) => y.id === String(x?.id ?? ""));
    if (!p) continue;
    const got = Array.isArray(x.portions) ? x.portions : [];
    out[p.id] = (p.dishes ?? []).flatMap(({ dish, unit }) => {
      const c = got.find((g) => norm(String(g?.dish ?? "")) === norm(dish))?.count;
      return typeof c === "number" && Number.isFinite(c) && c > 0 ? [{ dish, count: c, unit, by: "model" as const }] : [];
    });
  }
  return { ok: true, json: out };
}

/** The default portions a plan still needs (round 6): each tracked person's dishes on their home plates with numbers and no portion
 *  (nutrition.ts portionsMissing), in one call for everyone, kept as model rows. A failed call keeps nothing: those dishes stay not
 *  counted and are asked again the next time. `added`: the rows kept, by person id. */
export async function fillPortions(ask: Ask, h: Household, plan: readonly PlannedMeal[], numbersOf: (dish: string) => DishNumbers | null, facts: HouseholdFacts | null,
  log: (l: string) => void = () => {}): Promise<{ household: Household; added: Map<string, Portion[]> }> {
  const added = new Map<string, Portion[]>();
  const missing = portionsMissing(plan, h, numbersOf);
  if (!missing.size) return { household: h, added };
  const people = portionPeople(h, facts).filter((p) => missing.has(p.id)).map((p) => ({ ...p, dishes: [...missing.get(p.id)!].map(([dish, unit]) => ({ dish, unit })) }));
  const got = await defaultPortions(ask, people);
  if (!got.ok) { log(`default portions not read (${got.code}): those dishes stay not counted, asked again next time`); return { household: h, added }; }
  for (const [id, rows] of Object.entries(got.json)) if (rows.length) added.set(id, rows);
  log(`default portions assumed: ${[...added].map(([id, rows]) => `${id} ${rows.map((r) => r.dish).join(", ")}`).join("; ") || "none"}`);
  return { household: { ...h, tree: h.tree.map((n) => (added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...added.get(n.id)!] } : n)) }, added };
}
