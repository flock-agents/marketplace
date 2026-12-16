// Who is who for portions in a home set up before the read kept it (upgrade 5.7.5; owner, 16 Dec: portions by life stage and sex):
// one small model call over each person's saved notes, the words said of them and their relation gives their age, sex, whether
// they are clearly an adult and their appetite words. The model judges; code only keeps a valid value where none is kept.
import type { Ask } from "./ask";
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
Answer every person given, by their id.`;

const NS = { type: ["string", "null"] };
export const WHO_SCHEMA = { type: "object", properties: { people: { type: "array", items: { type: "object", properties: {
  id: { type: "string" }, age: { type: ["number", "null"] }, sex: { type: ["string", "null"], enum: ["man", "woman", null] },
  adult: { type: ["boolean", "null"] }, elder: { type: ["boolean", "null"] }, appetite: NS }, required: ["id", "age", "sex", "adult", "elder", "appetite"] } } }, required: ["people"] };

/** What may be filled on a person: only fields they do not have. */
export type WhoFill = Partial<Pick<TreeNode, "age" | "sex" | "adult" | "elder" | "appetite">>;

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
export async function whoIsWho(ask: Ask, people: readonly TreeNode[], tree: readonly TreeNode[] = people): Promise<Map<string, WhoFill> | null> {
  if (!people.length) return new Map();
  const owner = tree.find((n) => n.kind === "person" && n.id === "self");
  const family = tree.filter((n) => n.kind === "person" && n.id !== "self").map((n) => `${n.name}: ${relationOf(n) ?? "relation not known"}`);
  const told = people.map((n) => ({ id: n.id, name: n.name, relation: relationOf(n), about: n.about, needs: (n.needs ?? []).map((x) => x.text),
    said: (n.said ?? []).filter((x) => x.quote).map((x) => ({ quote: x.quote, ...(x.by ? { by: x.by } : {}) })),
    ...(typeof n.age === "number" ? { age: n.age } : {}) }));
  const head = owner ? `Whoever set up the planner: ${owner.name}.${family.length ? ` The family, each with their relation to ${owner.name}: ${family.join("; ")}.` : ""}\n\n` : "";
  const r = await ask<{ people?: { id?: unknown; age?: unknown; sex?: unknown; adult?: unknown; elder?: unknown; appetite?: unknown }[] }>("people",
    { system: WHO_SYSTEM, user: `${head}People (JSON):\n${JSON.stringify(told)}`, schema: WHO_SCHEMA });
  if (!r.ok) return null;
  const out = new Map<string, WhoFill>();
  for (const x of Array.isArray(r.json?.people) ? r.json.people : []) {
    const n = people.find((p) => p.id === x?.id);
    if (!n || out.has(n.id)) continue;
    const fill: WhoFill = {};
    if (typeof n.age !== "number" && typeof x.age === "number" && Number.isFinite(x.age) && x.age >= 0 && x.age < 120) fill.age = x.age;
    if (!n.sex && (x.sex === "man" || x.sex === "woman")) fill.sex = x.sex;
    if (!n.adult && x.adult === true) fill.adult = true;
    if (!n.elder && x.elder === true) fill.elder = true;
    if (!n.appetite && typeof x.appetite === "string" && x.appetite.trim()) fill.appetite = x.appetite.trim();
    if (Object.keys(fill).length) out.set(n.id, fill);
  }
  return out;
}
