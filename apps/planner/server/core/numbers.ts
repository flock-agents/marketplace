// The numbers read: what home dishes hold per one household measure (one batched call, at most 40 dishes a call), and in the same
// call a tracked person's usual portion of each dish on their plates the family has not told (round 6: per dish, no food kinds;
// fix I1: no call of its own).
// Code only reads and cleans the answers; it never asks the family and never changes a plan.
import type { Ask, Asked } from "./ask";
import { norm } from "./catalog";
import { convert, MEASURES, NUTRIENTS, type Measure, type Numbers, type Portion, type DishNumbers } from "./nutrition";
import { CHILD_AGE, type HouseholdFacts } from "./setup";
import type { Household } from "./types";

export const NUMBERS_BATCH = 40;

export const NUMBERS_SYSTEM = `You estimate the nutrition of home-cooked dishes, for a meal planner, as the family's own cuisine makes them.
For each dish name given, answer per ONE unit of the household measure that fits the dish, picked from this fixed list:
- piece: only countable items, a flatbread, a dumpling, an egg, a chicken thigh
- bowl (150 ml): a curry, stew, lentils, cooked vegetables, yoghurt
- cup (200 ml): cooked rice, pasta, porridge, a one-pot meal, tea, milk
- tbsp (15 ml) or tsp (5 ml): sugar, butter, honey, oil added at the table
Never a plate: a one-dish meal is a bowl or a cup of it. Answer: dish (the name as given), unit (one of ${MEASURES.join(", ")}), and the numbers for one unit as plain estimates: ${NUTRIENTS.join(", ")} (kcal; grams for the rest).
Answer every dish given, by the name given. A name you do not know: your best reading of what the name says.
A name that gives a count of servings ("Four boiled eggs", never "Two-egg omelette" or "Five spice chicken"): answer per one of them.
People, when given: for each dish, portions: each listed person's usual count of that dish at one home meal, only for the dishes
listed for them, in the unit their dish gives (else the unit you answer). Judge it from the dish and the person's life stage: a
toddler (up to 3) has about a quarter to a third of an adult's portion, a child (4 to 12) about half, a teen and an adult a full
portion, an elder a little less than an adult; a person with no stage is an adult. A count of servings the dish's name gives
is that count. Take their needs and notes into account and keep to the counts they already said (given as said). Never ask for
weight or height.`;

export const NUMBERS_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, unit: { type: "string", enum: [...MEASURES] },
  portions: { type: "array", items: { type: "object", properties: { id: { type: "string" }, count: { type: "number", exclusiveMinimum: 0 } }, required: ["id", "count"] } },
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

/** `counts`: the people's portions of it asked with it (`readNumbers` people), each in their dish's unit or else this row's. */
type NumbersRow = { dish: string; unit: Measure; per: Numbers; counts?: { who: string; count: number }[] };

async function readBatch(ask: Ask, dishes: readonly string[], notes: Readonly<Record<string, string>> = {}, people: readonly PortionPerson[] = []): Promise<Asked<NumbersRow[]>> {
  const said = dishes.filter((d) => notes[d]?.trim()).map((d) => `- ${d}: "${notes[d].trim()}"`);
  const here = new Set(dishes.map(norm));
  const who = people.map((p) => ({ ...p, dishes: (p.dishes ?? []).filter((x) => here.has(norm(x.dish))) })).filter((p) => p.dishes.length);
  const user = `Dishes (JSON):\n${JSON.stringify(dishes)}${said.length ? `\n\nWhat the family says about how they make these (estimate with it):\n${said.join("\n")}` : ""}`
    + (who.length ? `\n\nPeople (JSON):\n${JSON.stringify(who)}` : "");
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
    const counts = (Array.isArray(x.portions) ? x.portions : []).flatMap((c: { id?: unknown; count?: unknown }) => {
      const id = String(c?.id ?? ""), count = num(c?.count);
      return count && who.some((p) => p.id === id && p.dishes.some((y) => norm(y.dish) === norm(dish))) ? [{ who: id, count }] : [];
    });
    out.set(dish, { dish, unit: x.unit, per, ...(counts.length ? { counts } : {}) });
  }
  return { ok: true, json: [...out.values()] };
}

/** The numbers of these dishes, by the names asked: one call for up to 40, more split into calls asked at once. A row with an
 *  unknown unit or a negative or non-number value is dropped. A failed call fails the whole read. `notes`: what the family said
 *  about how a dish is made ("our dal has paneer in it"), by the dish's name, for the estimate to take in. `people`: tracked people
 *  with the dishes (among these) to give their usual portion of, by life stage, in the same call (`counts` on each row). */
export async function readNumbers(ask: Ask, dishes: readonly string[], notes?: Readonly<Record<string, string>>, people?: readonly PortionPerson[]): Promise<Asked<NumbersRow[]>> {
  const chunks: string[][] = [];
  for (let i = 0; i < dishes.length; i += NUMBERS_BATCH) chunks.push(dishes.slice(i, i + NUMBERS_BATCH));
  const rs = await Promise.all(chunks.map((c) => readBatch(ask, c, notes, people)));
  const bad = rs.find((r) => !r.ok);
  if (bad && !bad.ok) return bad;
  return { ok: true, json: rs.flatMap((r) => (r.ok ? r.json : [])) };
}

export type Stage = "toddler" | "child" | "teen" | "adult" | "elder";
/** A tracked person for the portions asked with the numbers: their stage and notes, the counts already said, and the dishes to
 *  fill (with each dish's unit, when its numbers are known). */
export type PortionPerson = { id: string; name: string; relation: string; stage: Stage | null; age: number | null; about: string[]; needs: string[]; said: Portion[];
  dishes?: { dish: string; unit?: Measure }[] };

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

/** The household with these model portions added, by person id (the rows the numbers read gave). */
export const withPortions = (h: Household, added: ReadonlyMap<string, readonly Portion[]>): Household => (added.size
  ? { ...h, tree: h.tree.map((n) => (added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...added.get(n.id)!] } : n)) } : h);
