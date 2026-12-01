// The read's changes applied to the household model: saved as the model gave them (no demotion, no drops). Code only gives a
// new node or requirement an id, stamps the day on the family's words, and keeps the JSON in its shape.
import type { CookVisit, Household, Requirement, Routine, RoutineMeal, Said, TreeNode, Weights, WhereRule } from "./types";

/** What the read step returns to change. Each part is optional; a routine list given replaces that list. */
export type Changes = {
  tree?: { upsert?: Partial<TreeNode>[]; remove?: string[] };
  routine?: Partial<Routine>;
  requirements?: { upsert?: Partial<Requirement>[]; remove?: string[] };
  weights?: Partial<Weights> | null;
};

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

/** An id not yet taken, from a name. */
export function freshId(name: string, taken: ReadonlySet<string>): string {
  const base = slug(name);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const saidOf = (v: unknown, today: string): Said => {
  const o = (v ?? {}) as Partial<Said>;
  return { quote: str(o.quote), by: str(o.by) || null, on: str(o.on) || today };
};

function node(n: Partial<TreeNode>, had: TreeNode | undefined, id: string, today: string): TreeNode {
  // The same words said by the same person are kept once (the model sends a node's words back with each change).
  const said: Said[] = [];
  for (const x of [...(had?.said ?? []), ...arr<Said>(n.said).map((s) => saidOf(s, today))])
    if (x.quote && !said.some((y) => y.quote === x.quote && (y.by ?? null) === (x.by ?? null))) said.push(x);
  return {
    id,
    kind: n.kind ?? had?.kind ?? "group",
    name: str(n.name) || had?.name || id,
    parent: n.parent !== undefined ? n.parent : had?.parent ?? "household",
    about: n.about ? strs(n.about) : had?.about ?? [],
    presence: { ...(n.presence ?? had?.presence ?? {}), usuallyHome: n.presence?.usuallyHome ?? had?.presence.usuallyHome ?? true },
    said,
  };
}

function applyTree(tree: TreeNode[], c: Changes["tree"], today: string): TreeNode[] {
  if (!c) return tree;
  const gone = new Set(strs(c.remove).filter((id) => id !== "household"));
  let out = tree.filter((n) => !gone.has(n.id));
  for (const u of arr<Partial<TreeNode>>(c.upsert)) {
    const had = out.find((n) => n.id === u.id);
    const id = had?.id ?? freshId(str(u.name) || "person", new Set(out.map((n) => n.id)));
    const next = node(u, had, id, today);
    out = had ? out.map((n) => (n.id === id ? next : n)) : [...out, next];
  }
  return out;
}

function applyRoutine(r: Routine, c: Changes["routine"]): Routine {
  if (!c) return r;
  return {
    meals: c.meals ? arr<RoutineMeal>(c.meals) : r.meals,
    where: c.where ? arr<WhereRule>(c.where) : r.where,
    cooks: c.cooks ? arr<CookVisit>(c.cooks) : r.cooks,
    words: c.words ? strs(c.words) : r.words,
  };
}

function requirement(u: Partial<Requirement>, had: Requirement | undefined, id: string, today: string): Requirement {
  return {
    id,
    text: str(u.text) || had?.text || "",
    who: u.who ? strs(u.who) : had?.who ?? [],
    meals: u.meals ? strs(u.meals) : had?.meals ?? [],
    days: u.days !== undefined ? str(u.days) || null : had?.days ?? null,
    from: u.from !== undefined ? str(u.from) || null : had?.from ?? null,
    to: u.to !== undefined ? str(u.to) || null : had?.to ?? null,
    hard: typeof u.hard === "boolean" ? u.hard : had?.hard ?? false,
    said: u.said ? saidOf(u.said, today) : had?.said ?? { quote: "", by: null, on: today },
  };
}

function applyRequirements(list: Requirement[], c: Changes["requirements"], today: string): Requirement[] {
  if (!c) return list;
  const gone = new Set(strs(c.remove));
  let out = list.filter((r) => !gone.has(r.id));
  for (const u of arr<Partial<Requirement>>(c.upsert)) {
    const had = out.find((r) => r.id === u.id);
    const id = had?.id ?? freshId(str(u.text) || "rule", new Set(out.map((r) => r.id)));
    const next = requirement(u, had, id, today);
    out = had ? out.map((r) => (r.id === id ? next : r)) : [...out, next];
  }
  return out;
}

function applyWeights(w: Weights, c: Changes["weights"]): Weights {
  if (!c) return w;
  const num = (v: unknown, d: number) => (typeof v === "number" && v >= 0 ? v : d);
  return { plates: num(c.plates, w.plates), effort: num(c.effort, w.effort), variety: num(c.variety, w.variety), requirements: num(c.requirements, w.requirements) };
}

/** The household with the read's changes in, as given. Pure. */
export function applyChanges(h: Household, c: Changes, today: string): Household {
  return {
    tree: applyTree(h.tree, c.tree, today),
    routine: applyRoutine(h.routine, c.routine),
    requirements: applyRequirements(h.requirements, c.requirements, today),
    weights: applyWeights(h.weights, c.weights),
  };
}

/** Does this change set change anything at all. */
export const changesAnything = (c: Changes): boolean =>
  !!(c.tree?.upsert?.length || c.tree?.remove?.length || (c.routine && Object.keys(c.routine).length) || c.requirements?.upsert?.length || c.requirements?.remove?.length || c.weights);
