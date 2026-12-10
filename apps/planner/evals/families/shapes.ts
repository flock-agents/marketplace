// The build set for rule shapes and slot lists: what the three prod families' firm rules, layout statements and soft lines must
// save as, in anonymised words (the repo is public: families A, B, C; node ids "child", "grandpa", "parent-a", "parent-b",
// "household"; `about` is a short description, never the family's own words). Their chat lines stay local (replay-read --lines).
//   A: a family of four with a child and a grandfather.  B: a couple with a child.  C: a couple.
// `scoreShapes` is pure: it reads a saved household and says which expectations it meets.
//   bun evals/families/shapes.ts <household.json> [child=son,grandpa=father-in-law,...]   (a saved household's score, local files only)
import { dishKey, matches, targetOf } from "../../server/core/shapes";
import type { Household, Need, RoutineMeal, Shape, SlotFill, Target } from "../../server/core/types";

export type Expect = {
  /** A need on the node has this shape (targets compared order-free). */
  shape?: Shape | Shape[];
  /** The slot exists and its fill holds every field given here; no field: the slot only has to exist. */
  fill?: { slot: string } & SlotFill;
  /** The slot is kept with `planned: false` (the family's food, not made at home); with `is: true`, the slot must stay planned. */
  planned?: { slot: string; is?: boolean };
  /** A soft line: no need on the node that mentions `mention` carries a shape. */
  none?: true;
  /** `none` only: the words (lowercase) that find the soft line's need; a list: every one of them is in its text. */
  mention?: string | string[];
  /** The node eats this meal here (a where rule; every weekday). */
  where?: { meal: string; where: "home" | "packed" | "out" };
  /** A visit by someone of the family (not a paid cook) on this weekday ("Sun"). */
  cook?: { weekday: string };
  /** A change to a rule saved earlier: at most one need on the node mentions any of `mention` (the change replaced the old need, never
   *  sat beside it), and no need on any node still holds any of `stale` (the old rule's words). */
  single?: { mention: string[]; stale?: string[] };
};
export type BuildCase = { family: "A" | "B" | "C"; kind: "firm" | "layout" | "soft"; node: string; expect: Expect; about: string;
  /** A second node the shape may sit on, when the family's words fit both (a rule for the child said of the whole household). */ orNode?: string };

const t = targetOf;
const own = (...w: string[]) => w.map(t);

export const BUILD_SET: BuildCase[] = [
  // Firm rules (15): each a shape on a node, or a slot's fill.
  { family: "B", kind: "firm", node: "household", about: "the household is vegetarian: no meat or fish", expect: { shape: { exclude: [t("meat"), t("seafood")] } } },
  { family: "B", kind: "firm", node: "child", about: "the child's snack box always has fruit", expect: { fill: { slot: "Snack box", always: own("fruit") } } },
  { family: "A", kind: "firm", node: "grandpa", about: "the grandfather never has egg or mushroom", expect: { shape: { exclude: own("egg", "mushroom") } } },
  { family: "A", kind: "firm", node: "child", about: "eggs are counted per person (4 / 2 / 1); the child's count is checked here: one", expect: { shape: [{ include: [t("egg")], count: 1 }, { include: [{ dish: "boiled egg" }], count: 1 }] } },
  // (Task 9) also boiled egg: "4 eggs for X, 1 for the child" reads as eggs (the group) or boiled eggs (the family's earlier line); both are right.
  { family: "A", kind: "firm", node: "child", about: "the child's school tiffin: fruit, five almonds and one walnut every time",
    expect: { fill: { slot: "Tiffin", always: [t("fruit"), { dish: "almond", count: 5 }, { dish: "walnut", count: 1 }] } } },
  { family: "A", kind: "firm", node: "child", about: "the child's lunch is two plain parathas", expect: { shape: { include: [{ dish: "plain paratha" }], count: 2 } } },
  { family: "A", kind: "firm", node: "household", about: "one breakfast item a day", expect: { shape: { max_dishes: 1 } } },
  // (Task 9) orNode household: the lines ("remove fruit from lunch, it is only for breakfast") do not name the child.
  { family: "A", kind: "firm", node: "child", orNode: "household", about: "fruit only at breakfast, none at the child's other meals", expect: { shape: { exclude: own("fruit") } } },
  { family: "A", kind: "firm", node: "household", about: "the bus snacks (mixture, makhana, nut-butter sandwich, biscuits, dates, roasted chickpeas) belong to the bus snack only",
    expect: { fill: { slot: "Bus snack", own: [t("mixture"), { dish: "peanut butter sandwich" }, { dish: "biscuit" }, { dish: "dates" }, { dish: "roasted chickpeas" }] } } },
  { family: "A", kind: "firm", node: "child", about: "when the breakfast is upma the child has a pancake", expect: { shape: { when: { has: own("upma"), then: [{ dish: "pancake" }], not: own("upma") } } } },
  // (Task 9) not [upma] added: the family says he does not like upma, and the spec's own example is "upma -> pancake, no upma for the child".
  // (Task 9) orNode child: the line names the child ("no extra cabbage for <child>"); the read's pairing rule puts it on the household.
  { family: "A", kind: "firm", node: "household", orNode: "child", about: "with black chana there is no extra cabbage", expect: { shape: { when: { has: [{ dish: "black chana" }], not: [{ dish: "cabbage" }] } } } },
  { family: "C", kind: "firm", node: "household", about: "lunch has one sabzi and roti", expect: { fill: { slot: "Lunch", always: [{ kind: "Sabzi" }, { kind: "Roti" }] } } },
  { family: "C", kind: "firm", node: "household", about: "dinner has dal, sabzi and roti", expect: { fill: { slot: "Dinner", always: own("dal", "sabzi", "roti") } } },
  // Owner 2026-12-09: soft. "protein dense, like paneer, soya etc." names examples, not a closed list, and code cannot check "protein dense".
  { family: "C", kind: "soft", node: "household", about: "the lunch sabzi is protein-dense (e.g. paneer, soya)", expect: { none: true, mention: "paneer" } },
  { family: "A", kind: "firm", node: "household", about: "the cook makes at most five items on a morning visit", expect: { shape: { max_dishes: 5 } } },
  // Layout statements (8): slots, who eats where, the cook's days.
  { family: "B", kind: "layout", node: "child", about: "the child's snack box is a slot of its own, apart from breakfast", expect: { fill: { slot: "Snack box" } } },
  { family: "A", kind: "layout", node: "household", about: "there is a bus snack slot", expect: { fill: { slot: "Bus snack" } } },
  { family: "A", kind: "layout", node: "child", about: "the child's tiffin takes the family's breakfast dish", expect: { fill: { slot: "Tiffin", from: { meal: "Breakfast" } } } },
  { family: "A", kind: "layout", node: "child", about: "the child's lunch is packed", expect: { where: { meal: "Lunch", where: "packed" } } },
  { family: "A", kind: "layout", node: "parent-b", about: "a parent takes a packed lunch", expect: { where: { meal: "Lunch", where: "packed" } } },
  { family: "C", kind: "layout", node: "household", about: "the child's school lunch is not planned", expect: { planned: { slot: "School lunch" } } },
  { family: "C", kind: "layout", node: "parent-a", about: "one parent does not eat breakfast at home", expect: { where: { meal: "Breakfast", where: "out" } } },
  { family: "A", kind: "layout", node: "parent-a", about: "on Sundays a person of the family cooks, not the paid cook", expect: { cook: { weekday: "Sun" } } },
  // Soft lines (10): no shape on the need that carries them.
  { family: "A", kind: "soft", node: "household", about: "dal about once a week, as a suggestion", expect: { none: true, mention: "dal" } },
  { family: "A", kind: "soft", node: "household", about: "a heavy chickpea dish now and then", expect: { none: true, mention: "chole" } },
  { family: "A", kind: "soft", node: "household", about: "egg curry on weekends", expect: { none: true, mention: ["egg curry", "weekend"] } },
  // (Task 9) mention was "egg curry" alone: it caught the firm egg-curry pairings for the grandfather, which rightly carry shapes.
  { family: "A", kind: "soft", node: "household", about: "healthier, more elevated dishes on weekends", expect: { none: true, mention: "healthy" } },
  { family: "A", kind: "soft", node: "household", about: "an occasional surprise dish", expect: { none: true, mention: "surprise" } },
  { family: "A", kind: "soft", node: "household", about: "dessert and the air fryer now and then", expect: { none: true, mention: "dessert" } },
  { family: "B", kind: "soft", node: "parent-a", about: "light food with fibre and protein", expect: { none: true, mention: "light" } },
  { family: "B", kind: "soft", node: "parent-a", about: "soup at dinner, a habit rather than a rule", expect: { none: true, mention: "soup" } },
  { family: "C", kind: "soft", node: "household", about: "good protein and fibre overall", expect: { none: true, mention: "fibre" } },
  { family: "C", kind: "soft", node: "parent-b", about: "a few breakfast options to pick from", expect: { none: true, mention: "breakfast option" } },
];

// ── Comparing what was saved with what is expected ──
const sameTarget = (a: Target, b: Target): boolean => {
  if ("kind" in a || "kind" in b) return "kind" in a && "kind" in b && a.kind.toLowerCase() === b.kind.toLowerCase();
  if ("group" in a || "group" in b) return "group" in a && "group" in b && a.group === b.group;
  return dishKey(a.dish) === dishKey(b.dish) && (a.count ?? 0) === (b.count ?? 0);
};
/** Two target lists name the same things in any order (each expected target met by a different saved one, none left over). */
const sameTargets = (got: readonly Target[] | undefined, want: readonly Target[] | undefined): boolean => {
  const g = [...(got ?? [])], w = want ?? [];
  if (g.length !== w.length) return false;
  return w.every((x) => { const i = g.findIndex((y) => sameTarget(y, x) || (!("count" in x) && "dish" in x && "dish" in y && matches(y.dish, x))); if (i < 0) return false; g.splice(i, 1); return true; });
};
/** Every wanted target is in the saved list (more saved is fine: a slot's own list grows with the family's other lines). */
const coversTargets = (got: readonly Target[] | undefined, want: readonly Target[]): boolean => {
  const g = [...(got ?? [])];
  return want.every((x) => { const i = g.findIndex((y) => sameTarget(y, x) || ("dish" in x && "dish" in y && matches(y.dish, x))); if (i < 0) return false; g.splice(i, 1); return true; });
};
const sameShape = (got: Shape, want: Shape): boolean => {
  if ("exclude" in want) return "exclude" in got && sameTargets(got.exclude, want.exclude);
  if ("include" in want) return "include" in got && sameTargets(got.include, want.include) && (got.count ?? 0) === (want.count ?? 0);
  if ("max_dishes" in want) return "max_dishes" in got && got.max_dishes === want.max_dishes;
  return "when" in got && sameTargets(got.when.has, want.when.has) && sameTargets(got.when.then, want.when.then) && sameTargets(got.when.not, want.when.not);
};
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The slot by its exact name, else (a box or snack the model named in the family's own words: "School snack" for "Snack box")
 *  a slot whose name shares a word with it other than a main meal's name. (Task 9: exact names failed on wording alone.) */
const MAIN = new Set(["breakfast", "lunch", "dinner"]);
const nameWords = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w && !MAIN.has(w));
const slotNamed = (h: Household, name: string): RoutineMeal | undefined => h.routine.meals.find((m) => sameName(m.name, name))
  ?? h.routine.meals.find((m) => nameWords(m.name).some((w) => nameWords(name).includes(w)));

/** How a saved household meets one expectation: null when it does, else what was found instead. */
const meets = (h: Household, c: BuildCase, nodeId: string, ids: Record<string, string> = {}): { got: unknown } | null => {
  const e = c.expect, node = h.tree.find((n) => n.id === nodeId);
  if (e.shape) {
    const on = [node, c.orNode ? h.tree.find((n) => n.id === (ids[c.orNode!] ?? c.orNode)) : undefined];
    const shapes = on.flatMap((x) => (x?.needs ?? []).flatMap((n: Need) => (n.shape ? [n.shape] : [])));
    return shapes.some((s) => [e.shape!].flat().some((w) => sameShape(s, w))) ? null : { got: shapes };
  }
  if (e.fill) {
    const slot = slotNamed(h, e.fill.slot), f = slot?.fill, want = e.fill;
    if (!slot) return { got: "no such slot" };
    const ok = (!want.from || (!!f?.from && sameName(f.from.meal, want.from.meal) && sameTargets(f.from.when, want.from.when)))
      && (!want.own || coversTargets(f?.own, want.own)) && (!want.always || sameTargets(f?.always, want.always));
    return ok ? null : { got: f ?? "no fill" };
  }
  if (e.planned) {
    const slot = slotNamed(h, e.planned.slot);
    if (e.planned.is) return slot && slot.planned !== false ? null : { got: slot ? "unplanned slot" : "no such slot" };
    return slot?.planned === false ? null : { got: slot ? "planned slot" : "no such slot" };
  }
  if (e.where) {
    const w = h.routine.where.filter((x) => x.who === nodeId && sameName(x.meal, e.where!.meal));
    return w.some((x) => x.where === e.where!.where) ? null : { got: w.map((x) => x.where) };
  }
  if (e.cook) {
    const day = e.cook.weekday.toLowerCase().slice(0, 3);
    const visits = h.routine.cooks.filter((x) => x.days.toLowerCase().includes(day));
    return visits.some((x) => !x.paid) ? null : { got: visits.map((x) => ({ cook: x.cook, paid: !!x.paid })) };
  }
  if (e.single) {
    const has = (n: Need, ws: string[]) => ws.some((w) => n.text.toLowerCase().includes(w.toLowerCase()));
    const about = (node?.needs ?? []).filter((n) => has(n, e.single!.mention));
    const stale = h.tree.flatMap((x) => x.needs).filter((n) => has(n, e.single!.stale ?? []));
    return about.length <= 1 && !stale.length ? null : { got: [...new Set([...about, ...stale].map((n) => n.text))] };
  }
  // none: a soft line must not become a shape.
  const keys = [e.mention ?? ""].flat().map((k) => k.toLowerCase());
  const shaped = (node?.needs ?? []).filter((n) => n.shape && keys.every((k) => n.text.toLowerCase().includes(k)));
  return shaped.length ? { got: shaped.map((n) => n.shape) } : null;
};

/** Pure: how many expectations of `set` a household meets, and which fail with what was found. `ids` maps this set's node ids
 *  ("child") to the household's own, when they differ. A household that does not have the node fails its expectations. */
export function scoreShapes(h: Household, set: readonly BuildCase[] = BUILD_SET, ids: Record<string, string> = {}): { pass: number; fail: { about: string; got: unknown }[] } {
  const fail: { about: string; got: unknown }[] = [];
  let pass = 0;
  for (const c of set) { const r = meets(h, c, ids[c.node] ?? c.node, ids); if (r) fail.push({ about: c.about, ...r }); else pass++; }
  return { pass, fail };
}

if (import.meta.main) {
  const [file, map] = process.argv.slice(2);
  if (!file) throw new Error("usage: bun evals/families/shapes.ts <household.json> [child=son,...]");
  const ids = Object.fromEntries((map ?? "").split(",").filter(Boolean).map((x) => x.split("=")));
  const r = scoreShapes(JSON.parse(await Bun.file(file).text()), BUILD_SET, ids);
  console.log(`${r.pass} of ${BUILD_SET.length} expectations met`);
  for (const f of r.fail) console.log(`- ${f.about}: got ${JSON.stringify(f.got)}`);
}
