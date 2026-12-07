// The read's changes applied to the household model: saved as the model gave them (no demotion, no drops). Code only gives a
// new node or need an id, stamps the day on the family's words, and keeps the JSON in its shape.
import { DEFAULT_BARS, type BarName, type Bars, type CookVisit, type Household, type Need, type PresenceChange, type Routine, type RoutineMeal, type SlotOff, type Said, type TreeNode, type Weights, type WhereRule } from "./types";

/** A list's changes: items added or changed (one with the id or key of an item there changes it; fields left out stay as
 *  they were), and the ids of items the family's words take away. An item not mentioned stays as it is. */
export type ListChanges<T> = { upsert?: Partial<T>[]; remove?: string[] };
/** What the read step returns to change. Each part is optional. Nothing is replaced wholesale. */
export type Changes = {
  tree?: { upsert?: Partial<TreeNode>[]; remove?: string[] };
  routine?: { slots?: ListChanges<RoutineMeal>; where?: ListChanges<WhereRule>; cooks?: ListChanges<CookVisit>; words?: { add?: string[]; remove?: string[] } };
  /** Needs on the tree's nodes: `node` is the node's id (or its name); a need's `id` changes that one. */
  needs?: { upsert?: (Partial<Need> & { node?: string })[]; remove?: string[] };
  weights?: Partial<Weights> | null;
  /** A pass bar moved a step, stricter or looser, with the family's words that show it. */
  bars?: BarMove[];
};
export type BarMove = { bar: BarName; way: "stricter" | "looser"; why: string };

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

const spans = <T extends { from: string; to: string }>(had: T[] | undefined, more: T[] | undefined, drop?: { from: string; to: string }[]): T[] => {
  const gone = (x: T) => arr<{ from: string; to: string }>(drop).some((d) => d?.from === x.from && d?.to === x.to);
  const out = (had ?? []).filter((x) => !gone(x));
  for (const x of arr<T>(more)) if (str(x?.from) && !out.some((y) => y.from === x.from && y.to === x.to)) out.push(x);
  return out;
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
    about: [...new Set([...(had?.about ?? []), ...strs(n.about)])],
    needs: had?.needs ?? [],
    presence: {
      usuallyHome: n.presence?.usuallyHome ?? had?.presence.usuallyHome ?? true,
      // Stays and times away are added to what is saved, each once.
      stays: spans(had?.presence.stays, n.presence?.stays, (n.presence as PresenceChange | undefined)?.drop),
      away: spans(had?.presence.away, n.presence?.away, (n.presence as PresenceChange | undefined)?.drop),
    },
    said,
  };
}

function applyTree(tree: TreeNode[], c: Changes["tree"], today: string): TreeNode[] {
  if (!c) return tree;
  const gone = new Set(strs(c.remove).filter((id) => id !== "household"));
  let out = tree.filter((n) => !gone.has(n.id));
  for (const u of arr<Partial<TreeNode>>(c.upsert)) {
    const had = out.find((n) => n.id === u.id);
    // A new node keeps the id the model gave it (its needs in this same read point to it), when that id is free.
    const taken = new Set(out.map((n) => n.id));
    const id = had?.id ?? (str(u.id) && !taken.has(slug(str(u.id))) ? slug(str(u.id)) : freshId(str(u.name) || "person", taken));
    const next = node(u, had, id, today);
    out = had ? out.map((n) => (n.id === id ? next : n)) : [...out, next];
  }
  return out;
}

const same = (a: unknown, b: unknown) => str(a).toLowerCase() === str(b).toLowerCase();

/** One list's changes applied: an item named by its id, else one with the same key, is changed (the fields given over the old);
 *  any other is added with a fresh id; the ids in remove are taken away. `open`: a saved item still waiting for its key's fields
 *  (a cook's visit with no meals yet), which the change fills. */
function applyList<T extends { id?: string }>(list: T[], c: ListChanges<T> | undefined, key: (x: Partial<T>) => string, label: (x: Partial<T>) => string,
  kept: (keyof T)[] = [], merge: (had: T, u: Partial<T>) => T = (had, u) => ({ ...had, ...u }),
  open: (had: T, u: Partial<T>, byId: boolean) => boolean = () => false): T[] {
  if (!c) return list;
  const gone = new Set(strs(c.remove));
  let out = list.filter((x) => !gone.has(x.id ?? "") && !gone.has(key(x)));
  for (const u of arr<Partial<T>>(c.upsert)) {
    // An id names a saved item only when the fields that make it what it is agree: the same id on a different person, meal or
    // place is a new item, never an overwrite of the old one.
    const byId = u.id ? out.find((x) => x.id === u.id && (key({ ...x, ...u }) === key(x) || open(x, u, true))) : undefined;
    // An id that names nothing saved (the model's own new id) is no id for filling an open item.
    const named = !!u.id && out.some((x) => x.id === u.id);
    const had = byId ?? out.find((x) => key(x) === key(u)) ?? out.find((x) => open(x, named ? u : { ...u, id: undefined }, false));
    // A change by key keeps the key's own spelling (a slot's name as the family first wrote it).
    const keep = !byId && had ? Object.fromEntries(kept.map((f) => [f, had[f]])) : {};
    // A change says only what changes: a field it leaves empty (null, or an empty list) keeps what was saved.
    const given = Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));
    if (had) { out = out.map((x) => (x === had ? merge(had, { ...given, ...keep, id: had.id } as Partial<T>) : x)); continue; }
    out = [...out, { ...u, id: freshId(label(u) || "item", new Set(out.map((x) => x.id ?? ""))) } as T];
  }
  return out;
}

/** A slot's change: its off days are added to the saved ones (each once), and `off_drop` takes saved ones away. */
function mergeSlot(had: RoutineMeal, u: Partial<RoutineMeal> & { off_drop?: SlotOff[] }): RoutineMeal {
  const k = (o: SlotOff) => JSON.stringify([o.how, [...(o.weekdays ?? [])].sort(), [...(o.dates ?? [])].sort()]);
  const drop = new Set(arr<SlotOff>(u.off_drop).map(k));
  const off = [...(had.off ?? []), ...arr<SlotOff>(u.off)].filter((o, n, all) => !drop.has(k(o)) && all.findIndex((x) => k(x) === k(o)) === n);
  const { off_drop: _d, ...rest } = u;
  return { ...had, ...rest, off };
}

function applyRoutine(r: Routine, c: Changes["routine"]): Routine {
  if (!c) return r;
  const words = c.words ? [...r.words.filter((w) => !strs(c.words!.remove).includes(w)), ...strs(c.words.add).filter((w) => !r.words.includes(w))] : r.words;
  return {
    // A slot is known by its name, in any case; its name is the family's own.
    meals: applyList(r.meals, c.slots, (x) => str(x.name).toLowerCase(), (x) => str(x.name), ["name"], mergeSlot),
    where: applyList(r.where, c.where, (x) => [x.who, x.meal, x.where].map((v) => str(v).toLowerCase()).join("|"), (x) => `${str(x.who)} ${str(x.meal)}`),
    // A visit saved before its meals were said ("we have a cook") is filled by the next change for it: by its id, or by the
    // same cook's name when no id (or a new one) is given. A visit's id with the same cook edits it, its meals too ("she makes
    // lunch and dinner only" corrects the visit saved as breakfast and lunch, never adds one beside it).
    cooks: applyList(r.cooks, c.cooks, (x) => [x.cook, ...(x.meals ?? []).map(str).sort()].map((v) => str(v).toLowerCase()).join("|"), (x) => `${str(x.cook)} ${str(x.at)}`,
      [], undefined, (had, u, byId) => (byId ? !had.meals?.length || u.cook === undefined || same(had.cook, u.cook) : !had.meals?.length && !u.id && same(had.cook, u.cook))),
    words,
  };
}

function need(u: Partial<Need>, had: Need | undefined, id: string, today: string): Need {
  return {
    id,
    text: str(u.text) || had?.text || "",
    meals: u.meals ? strs(u.meals) : had?.meals ?? [],
    days: u.days !== undefined ? str(u.days) || null : had?.days ?? null,
    from: u.from !== undefined ? str(u.from) || null : had?.from ?? null,
    to: u.to !== undefined ? str(u.to) || null : had?.to ?? null,
    hard: typeof u.hard === "boolean" ? u.hard : had?.hard ?? false,
    ...((u.everyone ?? had?.everyone) ? { everyone: true } : {}),
    scope: u.scope === "range" || u.scope === "plate" ? u.scope : had?.scope ?? "plate",
    ...((u.when !== undefined ? strs(u.when) : had?.when ?? []).length ? { when: u.when !== undefined ? strs(u.when) : had!.when } : {}),
    said: u.said ? saidOf(u.said, today) : had?.said ?? { quote: "", by: null, on: today },
  };
}

/** Needs onto their nodes. A need for a node the tree lacks makes that node (a person by that name), so a need is never
 *  widened to the whole household. */
function applyNeeds(tree: TreeNode[], c: Changes["needs"], today: string): TreeNode[] {
  if (!c) return tree;
  const gone = new Set(strs(c.remove));
  let out = tree.map((n) => ({ ...n, needs: n.needs.filter((x) => !gone.has(x.id)) }));
  for (const u of arr<Partial<Need> & { node?: string }>(c.upsert)) {
    const ref = str(u.node) || "household";
    let at = out.find((n) => n.id === ref) ?? out.find((n) => n.name.toLowerCase() === ref.toLowerCase());
    if (!at) { at = node({ kind: "person", name: ref }, undefined, freshId(ref, new Set(out.map((n) => n.id))), today); out = [...out, at]; }
    const all = out.flatMap((n) => n.needs);
    const had = all.find((x) => x.id === u.id) ?? at.needs.find((x) => same(x.text, u.text));
    const id = had?.id ?? freshId(str(u.text) || "need", new Set(all.map((x) => x.id)));
    const next = need(u, had, id, today);
    out = out.map((n) => ({ ...n, needs: n.id === at!.id ? [...n.needs.filter((x) => x.id !== id), next] : n.needs.filter((x) => x.id !== id) }));
  }
  return out;
}

function applyWeights(w: Weights, c: Changes["weights"]): Weights {
  if (!c) return w;
  const num = (v: unknown, d: number) => (typeof v === "number" && v >= 0 ? v : d);
  return { plates: num(c.plates, w.plates), effort: num(c.effort, w.effort), variety: num(c.variety, w.variety), needs: num(c.needs, w.needs) };
}

/** One step of each bar, and how far it may go: levels are 0 to 4, a need's bar is a chance. */
const BAR_STEP: Record<BarName, { step: number; min: number; max: number }> = {
  plate: { step: 0.5, min: 1, max: 3.5 }, effort: { step: 0.5, min: 1, max: 3.5 }, variety: { step: 0.5, min: 1, max: 3.5 }, need: { step: 0.1, min: 0.3, max: 0.8 },
};

/** The bars moved a step each as the read said, its reason kept. */
function applyBars(b: Bars, moves: Changes["bars"]): Bars {
  let out = { ...DEFAULT_BARS, ...b, why: [...(b?.why ?? [])] };
  for (const m of arr<Partial<BarMove>>(moves)) {
    const r = m.bar && BAR_STEP[m.bar];
    if (!r || (m.way !== "stricter" && m.way !== "looser")) continue;
    const next = out[m.bar!] + (m.way === "stricter" ? r.step : -r.step);
    out = { ...out, [m.bar!]: Math.round(Math.min(r.max, Math.max(r.min, next)) * 100) / 100, why: [...out.why, `${m.bar} ${m.way}: ${str(m.why)}`] };
  }
  return out;
}

/** Needs the read wrote inside a node it changed are that node's needs, as if written under needs. */
function withNodeNeeds(c: Changes): Changes["needs"] {
  const inNodes = arr<Partial<TreeNode>>(c.tree?.upsert).flatMap((n) => arr<Partial<Need> | string>(n.needs)
    .map((x) => ({ ...(typeof x === "string" ? { text: x } : x), node: str(n.id) || str(n.name) })));
  return inNodes.length ? { ...c.needs, upsert: [...arr<Partial<Need> & { node?: string }>(c.needs?.upsert), ...inNodes] } : c.needs;
}

/** The household with the read's changes in, as given. Pure. */
export function applyChanges(h: Household, c: Changes, today: string): Household {
  return {
    tree: applyNeeds(applyTree(h.tree, c.tree, today), withNodeNeeds(c), today),
    routine: applyRoutine(h.routine, c.routine),
    weights: applyWeights(h.weights, c.weights),
    bars: applyBars(h.bars, c.bars),
  };
}

/** A node upsert that changes the saved node (same id) in nothing but its words (said) and its facts not about food (about):
 *  it brings said or about, and once applied the node's kind, name, parent, presence and needs are as saved. Stored, but no
 *  plan change. */
const wordsOrAboutOnly = (n: Partial<TreeNode>, h: Household): boolean => {
  if (!(Array.isArray(n.said) && n.said.length) && !(Array.isArray(n.about) && n.about.length)) return false;
  if (arr(n.needs).length) return false;
  const had = h.tree.find((x) => x.id === n.id);
  if (!had) return false;
  const now = node(n, had, had.id, "");
  // A stored node may leave out its parent (the household's) or its spans: compared as the empty values they stand for.
  const key = (t: TreeNode, parent: string | null | undefined) => JSON.stringify([t.kind, t.name, parent ?? null, t.presence.usuallyHome,
    t.presence.stays ?? [], t.presence.away ?? [], t.needs]);
  return key(had, had.parent) === key(now, n.parent !== undefined ? n.parent : had.parent);
};

/** A routine change with any item in any of its lists (an answer of only empty lists changes nothing). */
const routineChanges = (r: Changes["routine"]): boolean => !!r && Object.values(r).some((l) =>
  !!l && Object.values(l as Record<string, unknown>).some((x) => Array.isArray(x) && x.length > 0));

/** A need upsert that saves the need already there, on the same node, with the same content: only its quote may differ. */
const needUnchanged = (u: Partial<Need> & { node?: string }, h: Household): boolean => {
  const ref = str(u.node) || "household";
  const at = h.tree.find((n) => n.id === ref) ?? h.tree.find((n) => n.name.toLowerCase() === ref.toLowerCase());
  if (!at) return false;
  const had = h.tree.flatMap((n) => n.needs).find((x) => x.id === u.id) ?? at.needs.find((x) => same(x.text, u.text));
  if (!had || !at.needs.includes(had)) return false;
  const { said: _a, ...was } = had;
  const { said: _b, ...now } = need(u, had, had.id, "");
  return JSON.stringify(was) === JSON.stringify(now);
};

/** Does this change set change anything the plan stands on. `h`: the household before the changes; with it, a saved node sent
 *  back with only a quote of their words or facts not about food, or a need sent back as it is saved, is not a change (it is
 *  still stored, and used by the next real re-plan). Without it every upsert counts. */
export const changesAnything = (c: Changes, h?: Household): boolean =>
  !!(c.tree?.upsert?.some((n) => !h || !wordsOrAboutOnly(n, h)) || c.tree?.remove?.length || routineChanges(c.routine)
    || c.needs?.upsert?.some((u) => !h || !needUnchanged(u, h)) || c.needs?.remove?.length || c.weights || c.bars?.length);

/** Relation words by kin and, where the word says it, by sex: a speaker Flock knows as "spouse" is a node kept as "husband". */
const KIN: Record<string, { kin: string; sex?: "m" | "f" }> = {
  spouse: { kin: "spouse" }, partner: { kin: "spouse" }, husband: { kin: "spouse", sex: "m" }, hubby: { kin: "spouse", sex: "m" }, wife: { kin: "spouse", sex: "f" },
  child: { kin: "child" }, kid: { kin: "child" }, toddler: { kin: "child" }, baby: { kin: "child" }, son: { kin: "child", sex: "m" }, boy: { kin: "child", sex: "m" },
  daughter: { kin: "child", sex: "f" }, girl: { kin: "child", sex: "f" },
  parent: { kin: "parent" }, father: { kin: "parent", sex: "m" }, dad: { kin: "parent", sex: "m" }, daddy: { kin: "parent", sex: "m" }, papa: { kin: "parent", sex: "m" },
  mother: { kin: "parent", sex: "f" }, mom: { kin: "parent", sex: "f" }, mum: { kin: "parent", sex: "f" }, mummy: { kin: "parent", sex: "f" }, mommy: { kin: "parent", sex: "f" },
  "parent-in-law": { kin: "parent-in-law" }, "father-in-law": { kin: "parent-in-law", sex: "m" }, "mother-in-law": { kin: "parent-in-law", sex: "f" },
  sibling: { kin: "sibling" }, brother: { kin: "sibling", sex: "m" }, sister: { kin: "sibling", sex: "f" },
};
/** A relation as its one word: "my husband", "Husband", "mother in law" → "husband", "mother-in-law"; "" when it is none of KIN. */
export const relationWord = (v: unknown): string => {
  const w = str(v).toLowerCase().replace(/^(my|our|the|their|her|his)\s+/, "").replace(/[.!?]+$/, "").trim().replace(/\s+/g, "-");
  return KIN[w] ? w : "";
};
const sameKin = (a: string, b: string): boolean => {
  const x = KIN[a], y = KIN[b];
  return !!x && !!y && x.kin === y.kin && (!x.sex || !y.sex || x.sex === y.sex);
};

/** Each speaker Flock relays with their relation to whoever set the planner up (owner, 7 Dec: Ekta's "my husband" was saved
 *  as a node "husband"; when Viru, added as her spouse, wrote in the Family group, a second node "Viru" was made). A speaker
 *  the tree does not know by name, when one person node is still known only by a word of that relation, gives that node their
 *  name; its id stays. Plumbing, before the read, so the read finds them saved. Two such nodes, or none: unchanged. */
export function nameSpeakers(h: Household, lines: readonly { who: string; relation?: string }[], assistant: string): Household {
  let tree = h.tree;
  for (const l of lines) {
    const who = str(l.who), rel = relationWord(l.relation);
    if (!who || !rel || who === assistant || who === "Family") continue;
    if (tree.some((n) => same(n.name, who) || n.id === slug(who))) continue;
    const kept = tree.filter((n) => n.kind === "person" && relationWord(n.name) && sameKin(rel, relationWord(n.name)));
    const exact = kept.filter((n) => relationWord(n.name) === rel);
    const at = exact.length === 1 ? exact[0] : kept.length === 1 ? kept[0] : null;
    if (at) tree = tree.map((n) => (n === at ? { ...n, name: who } : n));
  }
  return tree === h.tree ? h : { ...h, tree };
}

/** The family's words behind each quote go under whoever said them (owner, 7 Dec: Viru's line in the family group was saved as
 *  Ekta's, the setup person's). Plumbing, by text: a quote found in a line takes that line's speaker as `by` (null for a line
 *  from no one known, "Family"); a quote found only in the assistant's lines is no family quote and is dropped; a node's quote
 *  from a line of at most two words ("Yo", "Viru hi", "ok") is dropped, as nothing of the household. The lines are searched
 *  in order: the new ones first. A quote found in no line keeps what the read wrote. */
export const QUOTE_MIN_WORDS = 3;
export function attributeQuotes(c: Changes, lines: readonly { who: string; text: string }[], assistant: string): Changes {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9ऀ-෿]+/g, " ").trim();
  const source = (quote: string) => {
    const q = norm(quote);
    if (!q) return null;
    return lines.find((l) => l.who !== assistant && norm(l.text).includes(q)) ?? lines.find((l) => l.who !== assistant && q.includes(norm(l.text)) && norm(l.text))
      ?? (lines.some((l) => l.who === assistant && norm(l.text).includes(q)) ? "assistant" as const : null);
  };
  const fix = (s: Partial<Said> | undefined, node: boolean): Partial<Said> | null => {
    if (!s || !str(s.quote)) return s ?? null;
    const from = source(str(s.quote));
    if (from === "assistant") return null;
    if (!from) return s;
    if (node && norm(from.text).split(" ").length < QUOTE_MIN_WORDS) return null;
    return { ...s, by: from.who === "Family" ? null : from.who };
  };
  const tree = c.tree?.upsert ? { ...c.tree, upsert: c.tree.upsert.map((n) => (Array.isArray(n.said)
    ? { ...n, said: n.said.map((s) => fix(s, true)).filter((s): s is Said => !!s) } : n)) } : c.tree;
  const needs = c.needs?.upsert ? { ...c.needs, upsert: c.needs.upsert.map((u) => {
    if (!u.said) return u;
    const s = fix(u.said, false);
    return s ? { ...u, said: s as Said } : (({ said: _s, ...rest }) => rest)(u);
  }) } : c.needs;
  return { ...c, ...(tree ? { tree } : {}), ...(needs ? { needs } : {}) };
}
