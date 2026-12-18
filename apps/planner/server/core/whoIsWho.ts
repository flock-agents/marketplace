// Who is who for portions in a home set up before the read kept it (upgrade 5.7.5; owner, 16 Dec: portions by life stage and sex):
// one small model call over each person's saved notes, the words said of them and their relation gives their age, sex, whether
// they are clearly an adult and their appetite words. The model judges; code only keeps a valid value where none is kept.
import type { Ask } from "./ask";
import { MEASURES, type Measure, type Portion } from "./nutrition";
import type { TreeNode } from "./types";

export const WHO_SYSTEM = `You read, for a family meal planner's portion sizes, who each person of a family is, from what the family said about them.
You are given who set up the planner and each person of the family with their relation to them, then the people to read: each
with their id, their name, their relation to whoever set up the planner ("set up the planner" for that person; null when not
known), their notes (about), their food needs and the words said of them, with who said them. For each person answer:
- age: their age in years when what was said gives it (a baby under one: 0). A school year said is an age: class or grade N is
  about N + 5 years. null when nothing said gives one; never guess an age from anything else.
- sex: man or woman (a boy or a girl too), when their relation, the relation words of the others, the words said of them (he,
  she, "my wife") or their name make it clear. Relation words go both ways: being someone's wife makes that someone her husband,
  a man; being someone's husband makes that someone his wife, a woman. null when not clear.
- adult: true when no age is given but they are clearly grown up: whoever set up the planner, anyone married (a spouse), a parent,
  a grandparent; null otherwise.
- elder: true when no age is given and they are of the grandparents' generation: a grandparent, a parent-in-law (a spouse's
  parent), or an adult's own parent (the mother or father of whoever set up the planner or of their spouse); null otherwise.
- appetite: what was said about their build or appetite, in the family's words ("eats a lot", "a small eater", "tall"); null
  when nothing was said.
- counts: each count of a dish the family stated for this person in their food needs or the words said of them, also a hedged one
  ("about two", "maybe one", "just one"): { dish (their word for it), meal (one of the family's meals given, when the words name
  it; else null), count, unit (piece; katori 150 ml for dal, sabzi, curd; big bowl 300 ml for rice, biryani, noodles,
  pasta; glass 250 ml for milk, buttermilk, lassi, juice; cup 200 ml for chai, coffee; tbsp or tsp), quote (their words) }. [] when none. Never a count you work out,
  nor one said of someone else.
Answer every person given, by their id.`;

const NS = { type: ["string", "null"] };
export const WHO_SCHEMA = { type: "object", properties: { people: { type: "array", items: { type: "object", properties: {
  id: { type: "string" }, age: { type: ["number", "null"] }, sex: { type: ["string", "null"], enum: ["man", "woman", null] },
  adult: { type: ["boolean", "null"] }, elder: { type: ["boolean", "null"] }, appetite: NS,
  counts: { type: "array", items: { type: "object", properties: { dish: { type: "string" }, meal: NS, count: { type: "number" }, unit: { type: "string", enum: [...MEASURES] }, quote: { type: "string" } },
    required: ["dish", "meal", "count", "unit", "quote"] } } }, required: ["id", "age", "sex", "adult", "elder", "appetite", "counts"] } } }, required: ["people"] };

/** What may be filled on a person: only fields they do not have. */
export type WhoFill = Partial<Pick<TreeNode, "age" | "sex" | "adult" | "elder" | "appetite">>;
/** What the call read of a person: the fields to fill, and the counts the family stated for them in their saved needs or quotes
 *  (portions leftover A, owner 17 Dec), as family portion rows (unit and meal as said), to add where they have no family row. */
export type WhoRead = { fill: WhoFill; counts: Portion[] };

/** The people to read: those with a field missing (missingWho), and those with saved needs or words said of them, whose counts
 *  the family may have stated before portions were kept. */
export const toReadWho = (tree: readonly TreeNode[]): TreeNode[] => {
  const missing = new Set(missingWho(tree).map((n) => n.id));
  return tree.filter((n) => n.kind === "person" && (missing.has(n.id) || (n.needs ?? []).length > 0 || (n.said ?? []).some((x) => x.quote)));
};

/** The people of a tree with a field the stage needs missing: age or sex, or, with no age, the elder word (owner, 17 Dec: a home
 *  where 5.7.5 filled only the sex of an owner's parent). */
export const missingWho = (tree: readonly TreeNode[]): TreeNode[] =>
  tree.filter((n) => n.kind === "person" && (typeof n.age !== "number" || !n.sex) && !(typeof n.age !== "number" && n.sex && n.elder));

/** A person's relation to whoever set up the planner, as their id says it (read.ts: a person's id is that relation when it was
 *  said, else their name): "set up the planner" for them, "father in law" for "father-in-law"; null for an id that is only the
 *  person's name. */
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const relationOf = (n: TreeNode): string | null => (n.id === "self" ? "set up the planner" : n.id === slug(n.name) ? null : n.id.replace(/-/g, " "));

/** One call for these people: what to fill on each, by id (only fields they lack, only valid values). Null: the call failed.
 *  `tree`: the whole family, for who set up the planner and how everyone relates to them (live run 7: the owner, given only as
 *  "self", got no sex although his wife was in the family). */
export async function whoIsWho(ask: Ask, people: readonly TreeNode[], tree: readonly TreeNode[] = people, meals: readonly string[] = []): Promise<Map<string, WhoRead> | null> {
  if (!people.length) return new Map();
  const owner = tree.find((n) => n.kind === "person" && n.id === "self");
  const family = tree.filter((n) => n.kind === "person" && n.id !== "self").map((n) => `${n.name}: ${relationOf(n) ?? "relation not known"}`);
  const told = people.map((n) => ({ id: n.id, name: n.name, relation: relationOf(n), about: n.about, needs: (n.needs ?? []).map((x) => x.text),
    said: (n.said ?? []).filter((x) => x.quote).map((x) => ({ quote: x.quote, ...(x.by ? { by: x.by } : {}) })),
    ...(typeof n.age === "number" ? { age: n.age } : {}) }));
  const head = (owner ? `Whoever set up the planner: ${owner.name}.${family.length ? ` The family, each with their relation to ${owner.name}: ${family.join("; ")}.` : ""}\n` : "")
    + (meals.length ? `The family's meals: ${meals.join(", ")}.\n` : "") + (owner || meals.length ? "\n" : "");
  const r = await ask<{ people?: { id?: unknown; age?: unknown; sex?: unknown; adult?: unknown; elder?: unknown; appetite?: unknown; counts?: unknown }[] }>("people",
    { system: WHO_SYSTEM, user: `${head}People (JSON):\n${JSON.stringify(told)}`, schema: WHO_SCHEMA });
  if (!r.ok) return null;
  const out = new Map<string, WhoRead>();
  for (const x of Array.isArray(r.json?.people) ? r.json.people : []) {
    const n = people.find((p) => p.id === x?.id);
    if (!n || out.has(n.id)) continue;
    const fill: WhoFill = {};
    if (typeof n.age !== "number" && typeof x.age === "number" && Number.isFinite(x.age) && x.age >= 0 && x.age < 120) fill.age = x.age;
    if (!n.sex && (x.sex === "man" || x.sex === "woman")) fill.sex = x.sex;
    if (!n.adult && x.adult === true) fill.adult = true;
    if (!n.elder && x.elder === true) fill.elder = true;
    if (!n.appetite && typeof x.appetite === "string" && x.appetite.trim()) fill.appetite = x.appetite.trim();
    const counts = statedCounts(n, x.counts);
    if (Object.keys(fill).length || counts.length) out.set(n.id, { fill, counts });
  }
  return out;
}

/** The counts read for a person as family rows: a dish named, a count above 0 (and a real one), a known unit; the meal as said; who
 *  said it from the saved quote or need its words come from (plumbing: the words found in it). */
function statedCounts(n: TreeNode, raw: unknown): Portion[] {
  const low = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const sources = [...(n.said ?? []), ...(n.needs ?? []).map((x) => x.said)].filter((x) => x?.quote);
  return (Array.isArray(raw) ? raw : []).flatMap((c: { dish?: unknown; meal?: unknown; count?: unknown; unit?: unknown; quote?: unknown }) => {
    const dish = typeof c?.dish === "string" ? c.dish.trim() : "", count = Number(c?.count);
    if (!dish || !Number.isFinite(count) || count <= 0 || count > 20) return [];
    const unit: Measure = (MEASURES as readonly string[]).includes(String(c.unit)) ? (c.unit as Measure) : "piece";
    const meal = typeof c.meal === "string" && c.meal.trim() ? c.meal.trim() : null;
    const quote = typeof c.quote === "string" ? c.quote.trim() : "";
    const from = quote ? sources.find((x) => low(x.quote).includes(low(quote))) : undefined;
    return [{ dish, ...(meal ? { meal } : {}), count, unit, by: "family" as const, said: { quote, by: from?.by ?? null } }];
  });
}
