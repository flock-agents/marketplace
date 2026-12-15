// The numbers read: what Indian home dishes hold per one household measure (one batched call, at most 40 dishes a call), and
// the usual home portions of a person by kind, for people the family has not told. Code only reads and cleans the answers; it
// never asks the family and never changes a plan.
import type { Ask, Asked } from "./ask";
import { norm } from "./catalog";
import { convert, MEASURES, NUTRIENTS, PORTION_KINDS, type DishNumbers, type Measure, type Numbers, type Portion, type PortionKind } from "./nutrition";
import { CHILD_AGE, type HouseholdFacts } from "./setup";
import type { Household } from "./types";

export const NUMBERS_BATCH = 40;

export const NUMBERS_SYSTEM = `You estimate the nutrition of Indian home-cooked dishes, for a meal planner. For each dish name given, answer
per ONE unit of the household measure that fits the dish, picked from this fixed list:
- piece: only countable items, a phulka, an idli, an egg
- bowl (150 ml): dal, sabzi, curd
- cup (200 ml): cooked rice, poha, biryani, tea, milk
- tbsp (15 ml) or tsp (5 ml): sugar, ghee, honey, oil added at the table
Never a plate: a one-dish meal is a bowl or a cup of it. Answer: dish (the name as given), kind (what part of a meal it is: ${PORTION_KINDS.join(", ")}),
unit (one of ${MEASURES.join(", ")}), and the numbers for one unit as plain estimates: ${NUTRIENTS.join(", ")} (kcal; grams for the rest).
Answer every dish given, by the name given. A name you do not know: your best reading of what the name says.`;

export const NUMBERS_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, kind: { type: "string", enum: [...PORTION_KINDS] }, unit: { type: "string", enum: [...MEASURES] },
  kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, fibre_g: { type: "number" } },
  required: ["dish", "kind", "unit", ...NUTRIENTS] } } }, required: ["dishes"] };

/** The measure a kind of food is usually counted in. */
export const NATURAL_UNIT: Record<PortionKind, Measure> = { bread: "piece", pieces: "piece", sweet: "piece", rice: "cup", one_dish: "cup", drink: "cup", dal_curry: "bowl", dry_sabzi: "bowl", side: "bowl" };

/** The family's numbers for a dish (said per one `unit`, some nutrients or all) over what is kept (`had`), to save as theirs: in the
 *  kept unit, their values converted to it (convert), the nutrients they did not give staying as kept. With nothing kept, or a unit
 *  that will not convert (a piece and a volume), they must give all five and a kind; else null (not kept). */
export function familyNumbers(had: DishNumbers | null, x: { kind?: PortionKind; unit?: Measure; per: Partial<Numbers> }): { kind: PortionKind; unit: Measure; per: Numbers } | null {
  const whole = (kind: PortionKind | undefined, unit: Measure | undefined) =>
    kind && unit && NUTRIENTS.every((n) => typeof x.per[n] === "number") ? { kind, unit, per: { ...x.per } as Numbers } : null;
  if (!had) return whole(x.kind, x.unit ?? (x.kind ? NATURAL_UNIT[x.kind] : undefined));
  const theirs = x.unit ?? had.unit;
  // How many of their unit one kept unit holds: "200 kcal a bowl" kept per cup is 200 × 200/150.
  const f = convert(1, had.unit, theirs);
  if (f === null) return whole(x.kind ?? had.kind, theirs);
  const per = { ...had.per };
  for (const n of NUTRIENTS) { const v = x.per[n]; if (typeof v === "number") per[n] = v * f; }
  return { kind: x.kind ?? had.kind, unit: had.unit, per };
}

const isKind = (v: unknown): v is PortionKind => (PORTION_KINDS as readonly string[]).includes(v as string);
const isMeasure = (v: unknown): v is Measure => (MEASURES as readonly string[]).includes(v as string);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

type NumbersRow = { dish: string; kind: PortionKind; unit: Measure; per: Numbers };

async function readBatch(ask: Ask, dishes: readonly string[], notes: Readonly<Record<string, string>> = {}): Promise<Asked<NumbersRow[]>> {
  const said = dishes.filter((d) => notes[d]?.trim()).map((d) => `- ${d}: "${notes[d].trim()}"`);
  const user = `Dishes (JSON):\n${JSON.stringify(dishes)}${said.length ? `\n\nWhat the family says about how they make these (estimate with it):\n${said.join("\n")}` : ""}`;
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("numbers", { system: NUMBERS_SYSTEM, user, schema: NUMBERS_SCHEMA });
  if (!r.ok) return r;
  const byName = new Map(dishes.map((d) => [norm(d), d]));
  const out = new Map<string, NumbersRow>();
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = byName.get(norm(String(x?.dish ?? "")));
    if (!dish || out.has(dish) || !isKind(x.kind)) continue;
    const vals = NUTRIENTS.map((n) => num(x[n]));
    if (vals.some((v) => v === null)) continue;
    const per = Object.fromEntries(NUTRIENTS.map((n, i) => [n, vals[i]!])) as Numbers;
    out.set(dish, { dish, kind: x.kind, unit: isMeasure(x.unit) ? x.unit : NATURAL_UNIT[x.kind], per });
  }
  return { ok: true, json: [...out.values()] };
}

/** The numbers of these dishes, by the names asked: one call for up to 40, more split into calls asked at once. A row with an
 *  unknown kind or a negative or non-number value is dropped. A failed call fails the whole read. `notes`: what the family said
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
export type PortionPerson = { id: string; name: string; relation: string; stage: Stage | null; age: number | null; about: string[]; needs: string[]; said: Portion[] };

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

export const PORTIONS_SYSTEM = `You say how much of each kind of food a person has at an Indian home meal, for a meal planner's nutrition
numbers. For each person give a count for EVERY kind (${PORTION_KINDS.join(", ")}): the amount they would have if that kind were served
(it is used only when the plan has that kind). Counts are in the kind's usual measure: bread and pieces and sweet in pieces, rice, one_dish
and drink in cups (200 ml), dal_curry, dry_sabzi and side in bowls (150 ml). An adult has about: 3 rotis or phulkas (bread, in pieces),
1 cup rice, 1 bowl dal or curry, 1 bowl dry sabzi, half a bowl side, 1.5 cups one_dish, 2 to 4 pieces (idli and the like), 1 cup drink,
1 piece sweet. Scale from that by stage: a toddler (up to 3) has about a quarter to a third of an adult, a child (4 to 12) about half,
a teen and an adult the full amount, an elder a little less than an adult; a person with no stage is an adult. Take what the person's
needs and notes say into account (a person who takes no sugar in drinks still gets a drink count), and never contradict what they (or
the family) already said: their said portions are given, keep to them and fill in only what is not said. Never ask for weight or height.`;

const kindCount = { type: "number", exclusiveMinimum: 0 };
export const PORTIONS_SCHEMA = { type: "object", properties: { people: { type: "array", items: { type: "object", properties: {
  id: { type: "string" },
  portions: { type: "object", properties: Object.fromEntries(PORTION_KINDS.map((k) => [k, kindCount])), required: [...PORTION_KINDS] } },
  required: ["id", "portions"] } } }, required: ["people"] };

/** Usual home portions per person, kind rows only (`by: "model"`, no meal); a kind the answer misses or gives a count that is not
 *  positive is dropped (and logged). Never asks the family. */
export async function defaultPortions(ask: Ask, people: PortionPerson[]): Promise<Asked<Record<string, Portion[]>>> {
  if (!people.length) return { ok: true, json: {} };
  const r = await ask<{ people?: { id?: unknown; portions?: Record<string, unknown> }[] }>("portions",
    { system: PORTIONS_SYSTEM, user: `People (JSON):\n${JSON.stringify(people)}`, schema: PORTIONS_SCHEMA });
  if (!r.ok) return r;
  const ids = new Set(people.map((p) => p.id));
  const out: Record<string, Portion[]> = {};
  for (const x of Array.isArray(r.json?.people) ? r.json.people : []) {
    const id = String(x?.id ?? "");
    if (!ids.has(id)) continue;
    const got = x.portions && typeof x.portions === "object" ? x.portions : {};
    const rows: Portion[] = [], dropped: string[] = [];
    for (const kind of PORTION_KINDS) {
      const c = got[kind];
      if (typeof c === "number" && Number.isFinite(c) && c > 0) rows.push({ kind, count: c, unit: NATURAL_UNIT[kind], by: "model" });
      else dropped.push(kind);
    }
    if (dropped.length) console.warn(`default portions: no usable count for ${id}: ${dropped.join(", ")}`);
    out[id] = rows;
  }
  return { ok: true, json: out };
}
