// Who is who for portions in a home set up before the read kept it (upgrade 5.7.5; owner, 16 Dec: portions by life stage and sex):
// one small model call over each person's saved notes, the words said of them and their relation gives their age, sex, whether
// they are clearly an adult and their appetite words. The model judges; code only keeps a valid value where none is kept.
import type { Ask } from "./ask";
import type { TreeNode } from "./types";

export const WHO_SYSTEM = `You read, for a family meal planner's portion sizes, who each person of a family is, from what the family said about them.
Each person comes with their id (their relation to whoever set up the planner, "self" for that person, else their name), their
name, their notes (about), their food needs and the words said of them. For each person answer:
- age: their age in years when what was said gives it (a baby under one: 0); null when it does not. Never guess an age.
- sex: man or woman (a boy or a girl too), when their relation, the words said of them (he, she) or their name make it clear;
  null when not clear.
- adult: true when no age is given but they are clearly grown up (a spouse, a parent, a grandparent); null otherwise.
- appetite: what was said about their build or appetite, in the family's words ("eats a lot", "a small eater", "tall"); null
  when nothing was said.
Answer every person given, by their id.`;

const NS = { type: ["string", "null"] };
export const WHO_SCHEMA = { type: "object", properties: { people: { type: "array", items: { type: "object", properties: {
  id: { type: "string" }, age: { type: ["number", "null"] }, sex: { type: ["string", "null"], enum: ["man", "woman", null] },
  adult: { type: ["boolean", "null"] }, appetite: NS }, required: ["id", "age", "sex", "adult", "appetite"] } } }, required: ["people"] };

/** What may be filled on a person: only fields they do not have. */
export type WhoFill = Partial<Pick<TreeNode, "age" | "sex" | "adult" | "appetite">>;

/** The people of a tree with age or sex missing (the fields the stage needs). */
export const missingWho = (tree: readonly TreeNode[]): TreeNode[] =>
  tree.filter((n) => n.kind === "person" && (typeof n.age !== "number" || !n.sex));

/** One call for these people: what to fill on each, by id (only fields they lack, only valid values). Null: the call failed. */
export async function whoIsWho(ask: Ask, people: readonly TreeNode[]): Promise<Map<string, WhoFill> | null> {
  if (!people.length) return new Map();
  const told = people.map((n) => ({ id: n.id, name: n.name, about: n.about, needs: (n.needs ?? []).map((x) => x.text), said: (n.said ?? []).map((x) => x.quote).filter(Boolean),
    ...(typeof n.age === "number" ? { age: n.age } : {}) }));
  const r = await ask<{ people?: { id?: unknown; age?: unknown; sex?: unknown; adult?: unknown; appetite?: unknown }[] }>("people",
    { system: WHO_SYSTEM, user: `People (JSON):\n${JSON.stringify(told)}`, schema: WHO_SCHEMA });
  if (!r.ok) return null;
  const out = new Map<string, WhoFill>();
  for (const x of Array.isArray(r.json?.people) ? r.json.people : []) {
    const n = people.find((p) => p.id === x?.id);
    if (!n || out.has(n.id)) continue;
    const fill: WhoFill = {};
    if (typeof n.age !== "number" && typeof x.age === "number" && Number.isFinite(x.age) && x.age >= 0 && x.age < 120) fill.age = x.age;
    if (!n.sex && (x.sex === "man" || x.sex === "woman")) fill.sex = x.sex;
    if (!n.adult && x.adult === true) fill.adult = true;
    if (!n.appetite && typeof x.appetite === "string" && x.appetite.trim()) fill.appetite = x.appetite.trim();
    if (Object.keys(fill).length) out.set(n.id, fill);
  }
  return out;
}
