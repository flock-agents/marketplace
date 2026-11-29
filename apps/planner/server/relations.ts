// The household's relations with no name yet (owner, 29 Nov). Flock's household facts may list a relation it knows only by its
// word ("spouse", "kid" aged 5, "parents", "siblings", "friends"): that row is no person. It is never saved, never counted at a
// meal and never asked about; when one named person is clearly that relation (the family's daughter Evaani is the kid), the
// relation's facts (its age) are theirs and its word names them. Data only: the words are Flock's labels, no meaning is read.

import { RELATION_WORDS } from "./db/constants";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const relationOf = (word: string) => RELATION_WORDS.find((r) => r.words.some((w) => same(w, word.replace(/^(?:my|our|the)\s+/i, ""))));

/** Is a name only a relation's word ("kid", "spouse", "my parents"): no person's name. */
export const isRelationWord = (name: string): boolean => !!relationOf(name);

/** Is a name the word of a relation that is one person ("kid", "spouse"): never a person's name, so never saved as one. A
 *  relation of many ("my parents") may be a group the family names (a visit of "Parents"). */
export const isOneRelation = (name: string): boolean => { const r = relationOf(name); return !!r && !r.many; };

/** A person as the household or the planner holds them. */
export type Named = { name: string; relationship?: string | null; group?: string | null; age?: number | null };

/** The one named person a relation's word is (`named`, the relation rows left out), else null: their relationship is of it
 *  ("daughter" for kid), or, for a child relation, they are the one child. Never one of a relation of many people. */
export function relationPerson(word: string, named: readonly Named[]): string | null {
  const r = relationOf(word);
  if (!r || r.many) return null;
  const people = named.filter((p) => !isRelationWord(p.name));
  const byKin = people.filter((p) => !!p.relationship && r.kin.some((k) => same(k, p.relationship!)));
  if (byKin.length) return byKin.length === 1 ? byKin[0].name : null;
  const byGroup = r.group ? people.filter((p) => same(p.group ?? "", r.group!)) : [];
  return byGroup.length === 1 ? byGroup[0].name : null;
}

/** The household facts' people with the relation rows taken out: a relation that is one named person (`also`: the planner's
 *  people too) lays its age and group on them, and its word is one they are called by (a nickname), so the readers write
 *  them by name. Any other fact is kept as sent. */
export function withoutRelations(facts: unknown, also: readonly Named[] = []): unknown {
  if (!isObject(facts)) return facts;
  const key = "household.people" in facts ? "household.people" : "people" in facts ? "people" : null;
  const list = key && Array.isArray(facts[key]) ? (facts[key] as unknown[]).filter(isObject) : null;
  if (!key || !list || !list.some((p) => isRelationWord(str(p.name)))) return facts;
  const named = list.filter((p) => !isRelationWord(str(p.name))).map((p) => ({ ...p }));
  const all: Named[] = [...named.map((p) => ({ name: str(p.name), relationship: str(p.relation ?? p.relationship) || null, group: str(p.group) || null })),
    ...also.filter((a) => !named.some((p) => same(str(p.name), a.name)))];
  for (const rel of list.filter((p) => isRelationWord(str(p.name)))) {
    const who = relationPerson(str(rel.name), all);
    if (!who) continue;
    // The person it is, from the planner's people when the facts list them not (their relation's facts are theirs now).
    let p = named.find((x) => same(str(x.name), who));
    if (!p) { const a = also.find((x) => same(x.name, who))!; p = { name: a.name, ...(a.relationship ? { relationship: a.relationship } : {}), ...(a.group ? { group: a.group } : {}),
      ...(typeof a.age === "number" ? { age: a.age } : {}) }; named.push(p); }
    if (typeof rel.age === "number" && typeof p.age !== "number") p.age = rel.age;
    const group = relationOf(str(rel.name))?.group;
    if (group && !str(p.group)) p.group = group;
    const nicks = Array.isArray(p.nicknames) ? p.nicknames : [];
    p.nicknames = [...nicks, { name: str(rel.name), by: "household" }];
  }
  return { ...facts, [key]: named };
}

/** The relations the facts list with no name, in a few words each ("kid, 5"): for a read to know them, never as people. */
export function unnamedOf(facts: unknown): string[] {
  const list = isObject(facts) ? facts["household.people"] ?? facts.people : null;
  return (Array.isArray(list) ? list.filter(isObject) : []).filter((p) => isRelationWord(str(p.name)))
    .map((p) => `${str(p.name)}${typeof p.age === "number" ? `, ${p.age}` : ""}`);
}
