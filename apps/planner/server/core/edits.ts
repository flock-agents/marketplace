// The read's changes applied to the household model: saved as the model gave them (no demotion, no drops). Code only gives a
// new node or need an id, stamps the day on the family's words, and keeps the JSON in its shape.
import { addDays } from "../dates";
import { withWishedMeals, type Wish } from "./mealsNamed";
import { forIds } from "./presence";
import { renamedIn, unnamedWords } from "./names";
import { dishKey, validFill, validShape } from "./shapes";
import { NUTRIENTS, trackingOf, withTracking, type Measure, type Nutrient, type NutritionTarget, type Numbers, type Portion } from "./nutrition";
import { DEFAULT_BARS, type BarName, type Bars, type CookVisit, type Household, type Need, type PresenceChange, type Routine, type RoutineMeal, type SlotOff, type Said, type TreeNode, type Weights, type WhereRule } from "./types";

/** A list's changes: items added or changed (one with the id or key of an item there changes it; fields left out stay as
 *  they were), and the ids of items the family's words take away. An item not mentioned stays as it is. */
export type ListChanges<T> = { upsert?: Partial<T>[]; remove?: string[] };
/** What the read step returns to change. Each part is optional. Nothing is replaced wholesale. */
export type Changes = {
  tree?: { upsert?: Partial<TreeNode>[]; remove?: string[] };
  routine?: { slots?: ListChanges<RoutineMeal>; where?: ListChanges<WhereRule>; cooks?: ListChanges<CookVisit>; words?: { add?: string[]; remove?: string[] };
    /** One meal for everyone, from now on (`on`, with their words), or back to the default (`on` false). Code writes it from the
     *  read's one_meal, never the read's own routine. */
    oneMeal?: { on: boolean; said?: Partial<Said> } | null };
  /** Needs on the tree's nodes: `node` is the node's id (or its name); a need's `id` changes that one. */
  needs?: { upsert?: (Partial<Need> & { node?: string })[]; remove?: string[] };
  weights?: Partial<Weights> | null;
  /** A pass bar moved a step, stricter or looser, with the family's words that show it. */
  bars?: BarMove[];
  /** Tracking (the family's one switch: on or off for everyone), what people have of each dish (counts they said), their
   *  targets, and a dish's numbers as they said them. `node` is a person's id or name (a group's or the household's: every person
   *  under it). Everything saved here is the family's word. */
  nutrition?: {
    track?: boolean;
    portions?: { upsert?: (Omit<Portion, "by"> & { node: string })[]; remove?: PortionRemoval[] };
    targets?: { upsert?: (Partial<NutritionTarget> & { node: string })[]; remove?: string[] };
    /** stated: their words gave a number (else per is the read's own estimate); fits: as DishContentsSaid. */
    dishes?: { dish: string; fits?: string[]; unit?: Measure; per: Partial<Numbers>; stated?: boolean; quote: string }[];
  };
};
export type PortionRemoval = { node: string; dish: string; extra?: string; meal?: string | null };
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
    // What the family said about food numbers stays on a person whatever else a node upsert changes.
    ...(had?.nutrition ? { nutrition: had.nutrition } : {}),
    ...(had?.portions ? { portions: had.portions } : {}),
    // What the family added to one of their meals (owner, 18 Dec) is never the read's to change.
    ...(had?.added ? { added: had.added } : {}),
    ...(had?.targets ? { targets: had.targets } : {}),
    // A person's age as the read gave it, else as kept.
    ...(typeof n.age === "number" && Number.isFinite(n.age) && n.age >= 0 ? { age: n.age } : typeof had?.age === "number" ? { age: had.age } : {}),
    // Who is who for portions (owner, 16 Dec), as the read gave it, else as kept.
    ...(n.sex === "man" || n.sex === "woman" ? { sex: n.sex } : had?.sex ? { sex: had.sex } : {}),
    ...(n.adult === true ? { adult: true } : had?.adult ? { adult: true } : {}),
    ...((n as { elder?: unknown }).elder === true ? { elder: true } : had?.elder ? { elder: true } : {}),
    ...(str(n.appetite) ? { appetite: str(n.appetite) } : had?.appetite ? { appetite: had.appetite } : {}),
  };
}

/** Every node's stored lines that name `was` by its placeholder ("Husband doesn't eat onion", about "husband's office in
 *  Whitefield") with `name` in its place: each need's text and each about line. The family's own words (said, a need's said) and
 *  the setup chat stay as they were said. A line that changes nothing is kept as it was (the same object). */
function renamedLines(tree: TreeNode[], was: Pick<TreeNode, "id" | "name">, name: string): TreeNode[] {
  return tree.map((n) => {
    const needs = (n.needs ?? []).map((x) => { const text = renamedIn(x.text ?? "", was, name); return text === (x.text ?? "") ? x : { ...x, text }; });
    const about = (n.about ?? []).map((a) => renamedIn(a, was, name));
    const same = needs.every((x, i) => x === n.needs?.[i]) && about.every((a, i) => a === n.about?.[i]);
    return same ? n : { ...n, needs, about };
  });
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
    // A person known only by a placeholder ("Husband", "my little one") who gets their name now: the saved needs' words that
    // name them by the placeholder take the name ("Husband doesn't eat onion" → "Rohan doesn't eat onion"). The family's own
    // quotes (said) stay as they were said.
    if (had && had.kind === "person" && unnamedWords(had) && !unnamedWords(next) && next.name !== had.name) out = renamedLines(out, had, next.name);
  }
  return out;
}

const same = (a: unknown, b: unknown) => str(a).toLowerCase() === str(b).toLowerCase();

/** One list's changes applied: an item named by its id, else one with the same key, is changed (the fields given over the old);
 *  any other is added with a fresh id; the ids in remove are taken away. `open`: a saved item still waiting for its key's fields
 *  (a cook's visit with no meals yet), which the change fills. */
function applyList<T extends { id?: string }>(list: T[], c: ListChanges<T> | undefined, key: (x: Partial<T>) => string, label: (x: Partial<T>) => string,
  kept: (keyof T)[] = [], merge: (had: T, u: Partial<T>) => T = (had, u) => ({ ...had, ...u }),
  open: (had: T, u: Partial<T>, byId: boolean) => boolean = () => false,
  beside: (had: T, u: Partial<T>) => boolean = () => false): T[] {
  if (!c) return list;
  const gone = new Set(strs(c.remove));
  let out = list.filter((x) => !gone.has(x.id ?? "") && !gone.has(key(x)));
  for (const u of arr<Partial<T>>(c.upsert)) {
    // An id names a saved item only when the fields that make it what it is agree: the same id on a different person, meal or
    // place is a new item, never an overwrite of the old one.
    const byId = u.id ? out.find((x) => x.id === u.id && (key({ ...x, ...u }) === key(x) || open(x, u, true))) : undefined;
    // An id that names nothing saved (the model's own new id) is no id for filling an open item.
    const named = !!u.id && out.some((x) => x.id === u.id);
    // An item for fewer days than a saved one with the same key sits beside it (beside), never overwriting the other days.
    const had = byId ?? out.find((x) => key(x) === key(u) && !beside(x, u)) ?? out.find((x) => open(x, named ? u : { ...u, id: undefined }, false));
    // A change by key keeps the key's own spelling (a slot's name as the family first wrote it).
    const keep = !byId && had ? Object.fromEntries(kept.map((f) => [f, had[f]])) : {};
    // A change says only what changes: a field it leaves empty (null, or an empty list) keeps what was saved.
    const given = Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));
    if (had) { out = out.map((x) => (x === had ? merge(had, { ...given, ...keep, id: had.id } as Partial<T>) : x)); continue; }
    out = [...out, { ...u, id: freshId(label(u) || "item", new Set(out.map((x) => x.id ?? ""))) } as T];
  }
  return out;
}

const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayIndexes = (weekdays: readonly string[] | undefined): number[] =>
  [...new Set((weekdays ?? []).map((d) => SHORT_DAYS.findIndex((w) => w.toLowerCase() === String(d).trim().slice(0, 3).toLowerCase())).filter((i) => i >= 0))].sort((a, b) => a - b);
/** A meal's days in short: "every day", "Mon–Fri", "Sat, Sun". */
export function mealDaysText(weekdays: readonly string[] | undefined): string {
  const idx = dayIndexes(weekdays);
  if (!idx.length || idx.length === 7) return "every day";
  const run = idx.length >= 3 && idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  return run ? `${SHORT_DAYS[idx[0]]}–${SHORT_DAYS[idx[idx.length - 1]]}` : idx.map((i) => SHORT_DAYS[i]).join(", ");
}

/** One change's slots of the same name made one. Slots are saved by name, so two of them (live 11 Dec: the read sent
 *  Breakfast Mon–Fri "idli or dosa" and Breakfast Sat, Sun "poha or upma") left only the second, and weekday breakfast was
 *  lost. The days are joined; each part's usual food is kept, with its days when the parts differ ("idli or dosa (Mon–Fri);
 *  poha or upma (Sat, Sun)"); lists are joined; any other field is the last part's that says it. */
export function oneSlotPerName<T extends Partial<RoutineMeal>>(given: T[]): T[] {
  const groups: T[][] = [];
  for (const u of given) {
    const g = str(u.name) ? groups.find((x) => str(x[0].name).toLowerCase() === str(u.name).toLowerCase()) : undefined;
    if (g) g.push(u); else groups.push([u]);
  }
  return groups.map((parts) => {
    if (parts.length === 1) return parts[0];
    const said = (v: unknown) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length);
    const one = parts.reduce((a, p) => ({ ...a, ...Object.fromEntries(Object.entries(p).filter(([, v]) => said(v))) }), {} as Record<string, unknown>);
    for (const f of ["for", "dates", "except", "off"] as const) {
      const all = parts.flatMap((p) => arr<unknown>(p[f]));
      if (all.length) one[f] = all.filter((x, n) => all.findIndex((y) => JSON.stringify(y) === JSON.stringify(x)) === n);
    }
    const days = dayIndexes(parts.flatMap((p) => arr<string>(p.weekdays)));
    if (days.length) one.weekdays = days.map((i) => SHORT_DAYS[i]);
    const foods = parts.filter((p) => str(p.usual).trim());
    const distinct = [...new Set(foods.map((p) => str(p.usual).trim().toLowerCase()))];
    if (distinct.length > 1) one.usual = foods.map((p) => (arr<string>(p.weekdays).length ? `${str(p.usual).trim()} (${mealDaysText(arr<string>(p.weekdays))})` : str(p.usual).trim())).join("; ");
    one.id = parts.find((p) => p.id)?.id ?? one.id;
    return one as T;
  });
}

/** A slot's change: its off days are added to the saved ones (each once), and `off_drop` takes saved ones away. */
function mergeSlot(had: RoutineMeal, u: Partial<RoutineMeal> & { off_drop?: SlotOff[] }): RoutineMeal {
  const k = (o: SlotOff) => JSON.stringify([o.how, [...(o.weekdays ?? [])].sort(), [...(o.dates ?? [])].sort()]);
  const drop = new Set(arr<SlotOff>(u.off_drop).map(k));
  const off = [...(had.off ?? []), ...arr<SlotOff>(u.off)].filter((o, n, all) => !drop.has(k(o)) && all.findIndex((x) => k(x) === k(o)) === n);
  const { off_drop: _d, ...rest } = u;
  return { ...had, ...rest, off };
}

/** The slots after a change. A fill is kept only when valid (else dropped, the slot kept as it was); `fill: null` clears the
 *  saved one; `planned` is kept only as false, and any other given value clears it. (edits.ts has no log channel: a dropped
 *  fill is not logged.) */
function slotsOf(list: RoutineMeal[], c: ListChanges<RoutineMeal> | undefined): RoutineMeal[] {
  if (!c) return list;
  const given = oneSlotPerName(arr<Partial<RoutineMeal> & { fill?: unknown; planned?: unknown }>(c.upsert));
  const clean = given.map((u) => {
    const { fill, planned, ...rest } = u;
    const f = fill === undefined || fill === null ? null : validFill(fill);
    return { ...rest, ...(f ? { fill: f } : {}), ...(planned === false ? { planned: false as const } : {}) } as Partial<RoutineMeal>;
  });
  let out = applyList(list, { ...c, upsert: clean }, (x) => str(x.name).toLowerCase(), (x) => str(x.name), ["name"], mergeSlot);
  for (const u of given) {
    const clearFill = u.fill === null || (u.fill !== undefined && !validFill(u.fill));
    const clearPlanned = u.planned !== undefined && u.planned !== false;
    if (!clearFill && !clearPlanned) continue;
    out = out.map((m) => {
      if (str(m.name).toLowerCase() !== str(u.name).toLowerCase()) return m;
      const { fill, planned, ...rest } = m;
      return { ...rest, ...(!clearFill && fill ? { fill } : {}), ...(!clearPlanned && planned === false ? { planned } : {}) } as RoutineMeal;
    });
  }
  return out;
}

/** The slots with one more for every meal this change names through a cook's visit or someone's where entry and no slot has
 *  ("she makes breakfast and lunch", "we all eat lunch at home"; live 10 Dec: no Lunch slot, so no lunch was ever planned).
 *  Only the meals named in this change: a slot removed earlier is never brought back by a later, unrelated change, and one
 *  removed in this change stays removed. */
function slotsNamed(meals: RoutineMeal[], c: NonNullable<Changes["routine"]>): RoutineMeal[] {
  const removed = new Set(strs(c.slots?.remove).map((x) => x.toLowerCase()));
  const named = [
    ...arr<Partial<CookVisit>>(c.cooks?.upsert).flatMap((v) => strs(v.meals)),
    // Only a meal eaten at home or packed from home is one to plan; "eats lunch out" names no meal the house makes.
    ...arr<Partial<WhereRule>>(c.where?.upsert).filter((w) => w.where === "home" || w.where === "packed").map((w) => str(w.meal)),
  ].map((x) => x.trim()).filter(Boolean);
  const out = [...meals];
  for (const name of named) {
    const k = name.toLowerCase();
    if (removed.has(k) || out.some((m) => str(m.name).toLowerCase() === k || str(m.id).toLowerCase() === k)) continue;
    out.push({ id: k.replace(/[^a-z0-9]+/g, "-"), name } as RoutineMeal);
  }
  return out;
}

function applyRoutine(r: Routine, c: Changes["routine"], today: string): Routine {
  if (!c) return r;
  const words = c.words ? [...r.words.filter((w) => !strs(c.words!.remove).includes(w)), ...strs(c.words.add).filter((w) => !r.words.includes(w))] : r.words;
  return {
    // A slot is known by its name, in any case; its name is the family's own.
    meals: slotsNamed(slotsOf(r.meals, c.slots), c),
    // A where entry for fewer days than the saved one (a day or an occasion) sits beside it; the saved days stay as they are.
    where: applyList(r.where, c.where, (x) => [x.who, x.meal, x.where].map((v) => str(v).toLowerCase()).join("|"), (x) => `${str(x.who)} ${str(x.meal)}`,
      [], undefined, undefined, (had, u) => { const n = (w?: string[]) => (w?.length ? w.length : 7); return !!u.weekdays?.length && n(u.weekdays) < n(had.weekdays); }),
    // A visit saved before its meals were said ("we have a cook") is filled by the next change for it: by its id, or by the
    // same cook's name when no id (or a new one) is given. A visit's id with the same cook edits it, its meals too ("she makes
    // lunch and dinner only" corrects the visit saved as breakfast and lunch, never adds one beside it).
    cooks: applyList(r.cooks, c.cooks, (x) => [x.cook, ...(x.meals ?? []).map(str).sort()].map((v) => str(v).toLowerCase()).join("|"), (x) => `${str(x.cook)} ${str(x.at)}`,
      [], undefined, (had, u, byId) => (byId ? !had.meals?.length || u.cook === undefined || same(had.cook, u.cook) : !had.meals?.length && !u.id && same(had.cook, u.cook))),
    words,
    ...oneMealOf(r.oneMeal, c.oneMeal, today),
  };
}

/** The routine's one-meal field after a change: set with their words on `on`, gone on `on` false, kept as saved otherwise (a
 *  routine saved before 5.3.2 has none: the default). */
function oneMealOf(had: Routine["oneMeal"], c: NonNullable<Changes["routine"]>["oneMeal"], today: string): Pick<Routine, "oneMeal"> {
  // Said again when saved: nothing changes, their first words stay.
  if (c && typeof c.on === "boolean") return c.on ? { oneMeal: had ?? { said: saidOf(c.said, today) } } : {};
  return had ? { oneMeal: had } : {};
}

/** A need's yes/no tag from the read (its JSON name or the stored one); not given keeps the saved one. */
const flag = (u: object, key: string, json: string, had: boolean | undefined): boolean => {
  const v = (u as Record<string, unknown>)[key] ?? (u as Record<string, unknown>)[json];
  return typeof v === "boolean" ? v : !!had;
};

function need(u: Partial<Need>, had: Need | undefined, id: string, today: string): Need {
  const hard = typeof u.hard === "boolean" ? u.hard : had?.hard ?? false;
  // A shape rides only on a hard need and only when valid; none given keeps the saved one, null clears it. (No log channel here:
  // a dropped shape is not logged.)
  const shape = u.shape === null ? null : u.shape !== undefined ? validShape(u.shape) ?? null : had?.shape ?? null;
  // The nutrients a soft wish is about, as the read tagged them; none given keeps the saved ones.
  const nutrients = Array.isArray(u.nutrients) ? NUTRIENTS.filter((k) => u.nutrients!.includes(k)) : had?.nutrients ?? [];
  return {
    id,
    text: str(u.text) || had?.text || "",
    meals: u.meals ? strs(u.meals) : had?.meals ?? [],
    // A list where the text is wanted ("days": ["Mon"]) is read as its items.
    days: u.days !== undefined ? (Array.isArray(u.days) ? strs(u.days).join(", ") : str(u.days)) || null : had?.days ?? null,
    from: u.from !== undefined ? str(u.from) || null : had?.from ?? null,
    to: u.to !== undefined ? str(u.to) || null : had?.to ?? null,
    hard,
    ...(hard && shape ? { shape } : {}),
    ...((u.everyone ?? had?.everyone) ? { everyone: true } : {}),
    ...(!hard && nutrients.length ? { nutrients } : {}),
    // A wish about weight or hunger, as the read tagged it (lose_weight, hungry); none given keeps the saved one.
    ...(!hard && flag(u, "loseWeight", "lose_weight", had?.loseWeight) ? { loseWeight: true as const } : {}),
    ...(!hard && flag(u, "hungry", "hungry", had?.hungry) ? { hungry: true as const } : {}),
    scope: u.scope === "range" || u.scope === "plate" ? u.scope : had?.scope ?? "plate",
    // when null is absent: the saved one stays.
    ...((u.when != null ? strs(u.when) : had?.when ?? []).length ? { when: u.when != null ? strs(u.when) : had!.when } : {}),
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

/** The people a reference names: a person by id or name, else every person under that group (the household: everyone). */
function peopleOf(tree: readonly TreeNode[], ref: unknown): TreeNode[] {
  const r = str(ref) || "household";
  const at = tree.find((n) => n.id === r) ?? tree.find((n) => n.name.toLowerCase() === r.toLowerCase());
  if (!at) return [];
  if (at.kind === "person") return [at];
  const under = (id: string): string[] => tree.filter((n) => n.parent === id).flatMap((n) => [n.id, ...under(n.id)]);
  const ids = new Set(at.kind === "household" ? tree.map((n) => n.id) : under(at.id));
  return tree.filter((n) => n.kind === "person" && ids.has(n.id));
}

const lc = (v: unknown) => str(v).toLowerCase();
/** The same row: the same dish, extra and meal (no meal: any meal). */
const sameRow = (a: Pick<Portion, "dish" | "extra" | "meal">, b: Pick<Portion, "dish" | "extra" | "meal">): boolean =>
  dishKey(a.dish ?? "") === dishKey(b.dish ?? "") && lc(a.extra) === lc(b.extra) && lc(a.meal) === lc(b.meal);

/** The family's tracking switch onto the household node; portions and targets onto people. A count the family says replaces the
 *  person's row for the same dish, extra and meal; with tracking off it is kept all the same (the plan is told it). A target is
 *  replaced whole by its id. */
function applyNutrition(tree: TreeNode[], c: Changes["nutrition"], today: string): TreeNode[] {
  if (!c) return tree;
  let out = tree;
  const edit = (ref: unknown, f: (n: TreeNode) => TreeNode) => {
    const ids = new Set(peopleOf(out, ref).map((n) => n.id));
    if (ids.size) out = out.map((n) => (ids.has(n.id) ? f(n) : n));
  };
  if (typeof c.track === "boolean") out = withTracking({ tree: out } as Household, c.track).tree;
  for (const u of arr<Omit<Portion, "by"> & { node: string }>(c.portions?.upsert)) {
    if (!(typeof u?.count === "number" && u.count > 0) || !str(u.dish)) continue;
    const row: Portion = { dish: str(u.dish), ...(str(u.extra) ? { extra: str(u.extra) } : {}),
      ...(str(u.meal) ? { meal: str(u.meal) } : {}), count: u.count, ...(u.unit ? { unit: u.unit } : {}), by: "family", ...(u.said ? { said: saidOf(u.said, today) } : {}) };
    edit(u.node, (n) => ({ ...n, portions: [...(n.portions ?? []).filter((r) => !(r.by === "family" && sameRow(r, row))), row] }));
  }
  for (const x of arr<PortionRemoval>(c.portions?.remove)) {
    if (!str(x?.dish)) continue;
    // A removal names a dish, its extra if any, and a meal (none given: every meal's row).
    const hit = (p: Portion) => p.by === "family" && sameRow({ ...p, meal: null }, { dish: x.dish, extra: x.extra, meal: null }) && (x.meal === undefined || lc(p.meal) === lc(x.meal));
    edit(x.node, (n) => ({ ...n, portions: (n.portions ?? []).filter((p) => !hit(p)) }));
  }
  const gone = new Set(strs(c.targets?.remove));
  if (gone.size) out = out.map((n) => (n.targets?.some((t) => gone.has(t.id)) ? { ...n, targets: n.targets.filter((t) => !gone.has(t.id)) } : n));
  for (const u of arr<Partial<NutritionTarget> & { node: string }>(c.targets?.upsert)) {
    if (!NUTRIENTS.includes(u?.nutrient as Nutrient)) continue;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
    const min = num(u.min), max = num(u.max);
    if (min === undefined && max === undefined) continue;
    for (const p of peopleOf(out, u.node)) {
      const id = `${p.id}:${u.nutrient}`; // a person has one target per nutrient: a restatement replaces it, whatever id came with it
      const row: NutritionTarget = { id, nutrient: u.nutrient as Nutrient, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), said: saidOf(u.said, today) };
      out = out.map((n) => (n.id === p.id ? { ...n, targets: [...(n.targets ?? []).filter((t) => t.id !== id), row] } : n));
    }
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

/** The meals each new wish is for, and whose it is. One said for a date or a stretch is for those dates. */
function wishesOf(tree: readonly TreeNode[], needs: Changes["needs"]): Wish[] {
  return arr<Partial<Need> & { node?: string }>(needs?.upsert).filter((n) => strs(n.meals).length).map((n) => {
    const ref = str(n.node).trim().toLowerCase();
    const who = tree.find((t) => t.kind === "person" && (t.id.toLowerCase() === ref || t.name.trim().toLowerCase() === ref));
    const dates: string[] = [];
    for (let d = str(n.from); d && n.to && d <= n.to && dates.length < 14; d = addDays(d, 1)) dates.push(d);
    return { text: str(n.text), meals: strs(n.meals), person: who?.id ?? null, ...(dates.length ? { dates } : {}) };
  });
}

/** A person already in the tree: by name first (case-insensitive; two relation words count as one name when they are the same
 *  word), then by relation (an id that is that relation, else a name that is that relation's word). Null when none. */
export function findPerson(tree: readonly TreeNode[], p: { name: string; relation: string }): TreeNode | null {
  const people = tree.filter((n) => n.kind === "person");
  const name = str(p.name), nameWord = relationWord(name), rel = relationWord(p.relation) || str(p.relation).toLowerCase();
  // A relation match gives way to a name that differs: two real names (not relation words) are two people.
  const named = (n: TreeNode) => !!name && !nameWord && !!n.name && !relationWord(n.name) && n.name.toLowerCase() !== n.id && !same(n.name, name);
  const byName = name ? people.find((n) => same(n.name, name) || (!!nameWord && relationWord(n.name) === nameWord)) : undefined;
  if (byName) return byName;
  const byRel = rel ? people.find((n) => n.id === rel) ?? people.find((n) => relationWord(n.name) === rel) ?? null : null;
  return byRel && named(byRel) ? null : byRel;
}

/** The one person still known only by a placeholder ("Husband", "my toddler", or their id) whose relation is `rel`'s kin: the
 *  one of exactly that word when there is one, else the only one of that kin (a "daughter" named for the one unnamed "toddler").
 *  Two or more: null, never a guess (the child-name question asks). */
export function unnamedOfKin(tree: readonly TreeNode[], rel: string): TreeNode | null {
  if (!rel) return null;
  const kinOf = (n: TreeNode) => relationWord(n.id.replace(/-\d+$/, "")) || relationWord(n.name);
  const kept = tree.filter((n) => n.kind === "person" && unnamedWords(n) && kinOf(n) && sameKin(rel, kinOf(n)));
  const exact = kept.filter((n) => kinOf(n) === rel);
  return exact.length === 1 ? exact[0]! : exact.length === 0 && kept.length === 1 ? kept[0]! : null;
}

/** A new person in an upsert (an id the tree lacks) who is one already saved takes that one's id, in the upsert and in every
 *  need and where item of the same changes (owner, 8 Dec: "my dad" from Manish made a second Appa). A new person with a real
 *  name whose id is a relation (the read's "husband" / "daughter") and no saved person of that name is the one saved person
 *  still known only by a placeholder of that relation (unnamedOfKin), renamed in place: their id stays (owner, 17 Dec: no
 *  second person when a name arrives). */
function resolvePeople(tree: readonly TreeNode[], c: Changes): Changes {
  const to = new Map<string, string>();
  for (const u of arr<Partial<TreeNode>>(c.tree?.upsert)) {
    const id = str(u.id);
    if (!id || tree.some((n) => n.id === id) || to.has(id)) continue;
    if (u.kind !== "person" && !(u.kind === undefined && relationWord(id))) continue;
    const at = findPerson(tree, { name: str(u.name), relation: relationWord(id) })
      ?? (str(u.name) && !unnamedWords({ id: "", name: str(u.name) }) ? unnamedOfKin(tree, relationWord(id.replace(/-\d+$/, ""))) : null);
    if (at) to.set(id, at.id);
  }
  return to.size ? renameIds(c, to) : c;
}

/** Ids changed to others in the tree upserts, the needs' nodes and the where rules' people of one set of changes. */
function renameIds(c: Changes, to: ReadonlyMap<string, string>): Changes {
  const at = (v: unknown) => to.get(str(v)) ?? v;
  return { ...c,
    ...(c.tree?.upsert ? { tree: { ...c.tree, upsert: c.tree.upsert.map((u) => (to.has(str(u.id)) ? { ...u, id: to.get(str(u.id)) } : u)) } } : {}),
    ...(c.needs?.upsert ? { needs: { ...c.needs, upsert: c.needs.upsert.map((u) => (u.node !== undefined && to.has(str(u.node)) ? { ...u, node: at(u.node) as string } : u)) } } : {}),
    ...(c.routine?.where?.upsert ? { routine: { ...c.routine, where: { ...c.routine.where, upsert: c.routine.where.upsert.map((u) => (to.has(str(u.who)) ? { ...u, who: at(u.who) as string } : u)) } } } : {}),
    ...(c.nutrition ? { nutrition: renameNutrition(c.nutrition, at) } : {}) };
}
const renameNutrition = (n: NonNullable<Changes["nutrition"]>, at: (v: unknown) => unknown): NonNullable<Changes["nutrition"]> => {
  const m = <T extends { node: string }>(l: T[] | undefined) => l?.map((x) => ({ ...x, node: at(x.node) as string }));
  return { ...n,
    ...(n.portions ? { portions: { ...n.portions, ...(n.portions.upsert ? { upsert: m(n.portions.upsert) } : {}), ...(n.portions.remove ? { remove: m(n.portions.remove) } : {}) } } : {}),
    ...(n.targets?.upsert ? { targets: { ...n.targets, upsert: m(n.targets.upsert) } } : {}) };
};

/** The household with the read's changes in, as given. Pure. */
export function applyChanges(h: Household, c0: Changes, today: string): Household {
  const c = resolvePeople(h.tree, c0);
  const tree = applyNutrition(applyNeeds(applyTree(h.tree, c.tree, today), withNodeNeeds(c), today), c.nutrition, today);
  const said = applyRoutine(h.routine, c.routine, today);
  // A wish for a meal they do not have yet adds it (mealsNamed.ts); one taken away in this same change stays away.
  const gone = new Set(strs(c.routine?.slots?.remove).map((x) => x.toLowerCase()));
  const routine = { ...said, meals: withWishedMeals(said.meals, wishesOf(tree, withNodeNeeds(c)).map((w) => ({ ...w, meals: w.meals.filter((m) => !gone.has(m.trim().toLowerCase())) }))).meals };
  return {
    // Whatever else the household carries (how it was loaded, for the store's save: householdStore.ts) goes with it.
    ...h,
    tree,
    // A slot's `for` is saved as node ids (a name the read wrote, "Chirag", is his node); entries that are no one are dropped, and
    // a slot left with none is everyone's (final review I4).
    routine: { ...routine, meals: routine.meals.map((m) => {
      if (!m.for?.length) return m;
      const ids = forIds(tree, m.for);
      if (ids.length === m.for.length && ids.every((x, n) => x === m.for![n])) return m;
      const { for: _f, ...rest } = m;
      return ids.length ? { ...rest, for: ids } : rest;
    }) },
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

/** A need as compared for a change: shaped as need() saves it (its key order, scope and hard filled in, an empty when left out),
 *  its words said left out. A need stored before need() shaped it compares equal to itself sent back (fix round 2). */
export const needShape = (n: Partial<Need> & { id: string }): string => { const { said: _s, ...x } = need(n, undefined, n.id, ""); return JSON.stringify(x); };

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
    || c.needs?.upsert?.some((u) => !h || !needUnchanged(u, h)) || c.needs?.remove?.length || c.weights || c.bars?.length || nutritionChanges(c.nutrition, h));

/** Tracking turned on or off, or targets or counts that change what a person's plates add up to while tracking is on (counts said
 *  while it is off only reach the next plan). Without the household every such change counts. Dish numbers alone change no plan. */
const nutritionChanges = (n: Changes["nutrition"], h?: Household): boolean => {
  if (!n) return false;
  if (typeof n.track === "boolean") return !h || !!trackingOf(h)?.on !== n.track;
  const refs = [...arr<{ node: string }>(n.portions?.upsert), ...arr<{ node: string }>(n.portions?.remove), ...arr<{ node: string }>(n.targets?.upsert)];
  if (!refs.length && !n.targets?.remove?.length) return false;
  return !h || !!n.targets?.remove?.length || (!!trackingOf(h)?.on && refs.some((r) => peopleOf(h.tree, r.node).length > 0));
};

/** The changes with every removal taken out (people, needs, meals, where rules, cook visits, routine words): what a restart
 *  ("lets start the meal planning from start") may change. Upserts stay; `dropped` counts what was taken out. */
export function withoutRemovals(c: Changes): { changes: Changes; dropped: number } {
  let dropped = 0;
  const drop = <T extends { remove?: string[] }>(x: T | undefined): T | undefined => {
    if (!x?.remove?.length) return x;
    dropped += x.remove.length;
    const { remove: _r, ...rest } = x;
    return rest as T;
  };
  const routine = c.routine ? { ...c.routine, slots: drop(c.routine.slots), where: drop(c.routine.where), cooks: drop(c.routine.cooks), words: drop(c.routine.words) } : c.routine;
  if (routine) for (const k of ["slots", "where", "cooks", "words"] as const) if (routine[k] === undefined) delete routine[k];
  const out: Changes = { ...c, ...(c.tree ? { tree: drop(c.tree) } : {}), ...(c.needs ? { needs: drop(c.needs) } : {}), ...(routine ? { routine } : {}) };
  // One meal for everyone turned off is a removal too ("Removed: one meal for everyone").
  if (out.routine?.oneMeal && out.routine.oneMeal.on === false) { const { oneMeal: _o, ...rest } = out.routine; out.routine = rest; dropped++; }
  return { changes: out, dropped };
}

/** Relation words by kin and, where the word says it, by sex: a speaker Flock knows as "spouse" is a node kept as "husband". */
const KIN: Record<string, { kin: string; sex?: "m" | "f" }> = {
  spouse: { kin: "spouse" }, partner: { kin: "spouse" }, husband: { kin: "spouse", sex: "m" }, hubby: { kin: "spouse", sex: "m" }, wife: { kin: "spouse", sex: "f" },
  child: { kin: "child" }, kid: { kin: "child" }, toddler: { kin: "child" }, baby: { kin: "child" }, son: { kin: "child", sex: "m" }, boy: { kin: "child", sex: "m" },
  daughter: { kin: "child", sex: "f" }, girl: { kin: "child", sex: "f" }, "little-one": { kin: "child" }, infant: { kin: "child" }, newborn: { kin: "child" },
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

/** Each speaker Flock relays with their relation to whoever set the planner up (owner, 7 Dec: Jaya's "my husband" was saved
 *  as a node "husband"; when Navi, added as her spouse, wrote in the Family group, a second node "Navi" was made). A speaker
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
    // Their placeholder in the saved needs' words takes their name too (as applyTree does).
    if (at) tree = renamedLines(tree.map((n) => (n === at ? { ...n, name: who } : n)), at, who);
  }
  return tree === h.tree ? h : { ...h, tree };
}

/** The family's words behind each quote go under whoever said them (owner, 7 Dec: Navi's line in the family group was saved as
 *  Jaya's, the setup person's). Plumbing, by text: a quote found in a line takes that line's speaker as `by` (null for a line
 *  from no one known, "Family"); a quote found only in the assistant's lines is no family quote and is dropped; a node's quote
 *  from a line of at most two words ("Yo", "Navi hi", "ok") is dropped, as nothing of the household. The lines are searched
 *  in order: the new ones first. A quote found in no line keeps what the read wrote. */
export const QUOTE_MIN_WORDS = 3;
/** A quote's words as compared with the lines: lower case, letters and digits, single spaces. */
export const quoteWords = (t: string): string => t.toLowerCase().replace(/[^a-z0-9ऀ-෿]+/g, " ").trim();
/** The line a quote comes from: the first family line holding it (or held whole in it), "assistant" when only the assistant's lines
 *  hold it, null when no line does. Plumbing, by text. */
export function quoteSource<L extends { who: string; text: string }>(quote: string, lines: readonly L[], assistant: string): L | "assistant" | null {
  const norm = quoteWords;
  const q = norm(quote);
  if (!q) return null;
  return lines.find((l) => l.who !== assistant && norm(l.text).includes(q)) ?? lines.find((l) => l.who !== assistant && q.includes(norm(l.text)) && norm(l.text))
    ?? (lines.some((l) => l.who === assistant && norm(l.text).includes(q)) ? "assistant" as const : null);
}
/** The family's own words for a fact about a dish, when the quote the model wrote is no family line's (a paraphrase, or the
 *  assistant's words; quoteSource): the shortest span of a family line that names the dish, a sentence or a clause of it
 *  ("since the satti soru already has egg in it"). A dish is named by its words, or its last words ("Egg Satti Soru": "satti
 *  soru"). Null when the quote is a family line's, or no family line names the dish. Plumbing, by text. */
export function dishSpan<L extends { who: string; text: string }>(quote: string, lines: readonly L[], assistant: string, dishes: readonly string[],
  /** The lines a span is taken from (the new ones); `lines` when not given. */ from: readonly L[] = lines): { text: string; who: string } | null {
  const src = quote.trim() ? quoteSource(quote, lines, assistant) : null;
  if (src && src !== "assistant") return null;
  const names = [...new Set(dishes.flatMap((d) => { const w = quoteWords(d).split(" ").filter(Boolean); return w.map((_, n) => w.slice(n).join(" ")).filter((x, n) => n === 0 || x.split(" ").length >= 2 || w.length === 1); }))].filter(Boolean);
  let best: { text: string; who: string } | null = null;
  for (const l of from) {
    if (l.who === assistant) continue;
    const spans = l.text.split(/[.!?;\n]+/).flatMap((s) => [s, ...s.split(",")]).map((s) => s.trim()).filter(Boolean);
    for (const sp of spans) if (names.some((n) => ` ${quoteWords(sp)} `.includes(` ${n} `)) && (!best || sp.length < best.text.length)) best = { text: sp, who: l.who };
  }
  return best;
}
export function attributeQuotes(c: Changes, lines: readonly { who: string; text: string }[], assistant: string): Changes {
  const norm = quoteWords;
  const source = (quote: string) => quoteSource(quote, lines, assistant);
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
  const said = <T extends { said?: Said }>(l: T[] | undefined): T[] | undefined => l?.map((u) => {
    if (!u.said) return u;
    const s = fix(u.said, false);
    return s ? { ...u, said: s as Said } : (({ said: _s, ...rest }) => rest as T)(u);
  });
  const nutrition = c.nutrition && (c.nutrition.portions?.upsert || c.nutrition.targets?.upsert) ? { ...c.nutrition,
    ...(c.nutrition.portions?.upsert ? { portions: { ...c.nutrition.portions, upsert: said(c.nutrition.portions.upsert) } } : {}),
    ...(c.nutrition.targets?.upsert ? { targets: { ...c.nutrition.targets, upsert: said(c.nutrition.targets.upsert) } } : {}) } : c.nutrition;
  return { ...c, ...(tree ? { tree } : {}), ...(needs ? { needs } : {}), ...(nutrition ? { nutrition } : {}) };
}

/** A person's relation to whoever set up the planner, from the speaker's relation to them (`speaker`) and the relation word of who
 *  the speaker named (`said`): the husband's "father" is "father-in-law", his "wife" is "self", his "self" is "husband".
 *  "" when it is not known (no speaker relation, or a pair the table does not hold). */
export function ownerRelation(speaker: string, said: string): string {
  const s = relationWord(speaker), w = str(said).toLowerCase() === "self" ? "self" : relationWord(said);
  if (!s || !w || !KIN[s]) return "";
  const sk = KIN[s].kin, wk = w === "self" ? "self" : KIN[w].kin, sex = w === "self" ? undefined : KIN[w].sex;
  if (wk === "self") return s;
  if (sk === "spouse") {
    if (wk === "spouse") return "self";
    if (wk === "child") return w;
    if (wk === "parent") return sex === "m" ? "father-in-law" : sex === "f" ? "mother-in-law" : "parent-in-law";
    if (wk === "parent-in-law") return sex === "m" ? "father" : sex === "f" ? "mother" : "parent";
  }
  return "";
}

type Said1 = { who: string; relation?: string; text: string };
const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9ऀ-෿]+/g, " ").trim();

/** A new person the speaker named by their own word ("my dad" said by the husband: node "father") is the owner's relation to
 *  them ("father-in-law"). Only when the new lines are all from one speaker with a known relation, and the id is the very word
 *  that speaker used (an id already in the owner's terms, "father-in-law" for "my dad", is left). Their needs and where rules
 *  of the same changes follow the new id. */
export function ownerIds(c: Changes, lines: readonly Said1[]): Changes {
  // Only the family's lines count; one from the owner (no relation) or from no one known means whose "my dad" it is is not settled.
  const said = lines.filter((l) => l.who !== "Assistant");
  const rels = [...new Set(said.map((l) => relationWord(l.relation)).filter(Boolean))];
  if (rels.length !== 1 || said.some((l) => !relationWord(l.relation))) return c;
  const spoken = [...said.map((l) => l.text).join(" ").toLowerCase().matchAll(/\b(?:my|our)\s+([a-z]+(?:[- ]in[- ]law)?)/g)].map((m) => relationWord(m[1])).filter(Boolean);
  const to = new Map<string, string>();
  for (const u of arr<Partial<TreeNode>>(c.tree?.upsert)) {
    const id = str(u.id), r = relationWord(id);
    if (!id || !r || to.has(id) || !spoken.some((w) => KIN[w].kin === KIN[r].kin && sameKin(r, w))) continue;
    const mine = ownerRelation(rels[0], r);
    if (mine && mine !== id) to.set(id, mine);
  }
  return to.size ? renameIds(c, to) : c;
}

/** What a speaker says of themselves ("I also take my four eggs") goes on their own entry: a need the read put on the owner
 *  ("self") or on no node, whose quote is a line of a speaker with a known relation, said in the first person and naming no
 *  one else (no person of the tree, no relation word: "I want Yash to have milk", "Lata and I don't eat onion"). */
/** Words that make a first-person line about more than the speaker: a group, or a third person. */
const GROUP_WORDS = new Set(["we", "us", "our", "everyone", "all", "family", "house", "he", "she", "they", "him", "her", "them"]);
export function ownNeeds(c: Changes, lines: readonly Said1[], tree: readonly TreeNode[]): Changes {
  if (!c.needs?.upsert?.length) return c;
  const upsert = c.needs.upsert.map((u) => {
    const q = words(str(u.said?.quote));
    if (!q || u.everyone || !/\b(i|i m|i ve|i ll|me|myself)\b/.test(q)) return u;
    const ref = str(u.node);
    if (ref && ref !== "self" && ref !== "household") return u;
    const line = lines.find((l) => relationWord(l.relation) && words(l.text).includes(q));
    if (!line) return u;
    const me = tree.find((n) => n.kind === "person" && same(n.name, line.who)) ?? tree.find((n) => n.kind === "person" && n.id === relationWord(line.relation));
    if (!me || me.id === "self" || ref === me.id) return u;
    const toks = q.split(" ");
    const others = tree.filter((n) => n.kind === "person" && n !== me).flatMap((n) => words(n.name).split(" ")).filter((w) => w.length > 1 && !relationWord(w));
    if (toks.some((t) => relationWord(t) || others.includes(t) || GROUP_WORDS.has(t))) return u;
    return { ...u, node: me.id };
  });
  return { ...c, needs: { ...c.needs, upsert } };
}

/** Nutrition on no one (no node by its id or name, here or in this change's tree) is logged and dropped, never put on the
 *  owner (final review I6). Whose "I" or "my" it is, is the read's to say: the line's speaker (read.ts). */
export function knownNutrition(c: Changes, tree: readonly TreeNode[], log: (l: string) => void = () => {}): Changes {
  const n = c.nutrition;
  if (!n || !(n.portions?.upsert?.length || n.targets?.upsert?.length)) return c;
  const nodes = [...tree, ...arr<Partial<TreeNode>>(c.tree?.upsert)];
  const known = (ref: string) => nodes.some((x) => str(x.id) === ref || same(str(x.name), ref));
  const kept = <T extends { node: string }>(list: T[] | undefined, what: string): T[] | undefined =>
    list?.filter((u) => known(str(u.node) || "household") || (log(`nutrition ${what} for ${JSON.stringify(str(u.node))} is on no one: dropped`), false));
  const portions = n.portions?.upsert ? { ...n.portions, upsert: kept(n.portions.upsert, "count") } : n.portions;
  const targets = n.targets?.upsert ? { ...n.targets, upsert: kept(n.targets.upsert, "target") } : n.targets;
  return { ...c, nutrition: { ...n, ...(portions ? { portions } : {}), ...(targets ? { targets } : {}) } };
}
