// The week filled by code from the meals' templates (docs/2026-11-26-one-meaning-model-design.md §5.1–5.3, owner rules 1–8):
// the templates are the only place a family word's meaning lives, the library is history. For each slot-day a template is
// chosen (shares first, every template its turn, a template kept to days only on them, a pinned dish's day the template that
// holds it; the same template or kind of dish not back within a few days unless had that often), and each of its parts is
// filled with an item:
//   - a staple part: the family's usual item of that kind (their row had most at the meal), every time;
//   - a kind part ({kind, sub?, words?, dish?}): the family's items of it (their library rows of that kind at the meal; with no
//     `dish`, the catalog's items of the kind or sub-kind too, those called by their `words` first; with a `dish`, or words that
//     are one dish's whole name ("curd rice"), that dish first), least recently had first, shared across the meals, no item again until every one of theirs has come, never the
//     next day nor at two meals of a day, never twice on a plate, kept to their named dishes' words (how often, which days);
//     only when none of theirs fits and their words name no one dish, a brand-new item of the kind (sub-kind when given) from the catalog, while at least
//     OWN_SHARE of the week's non-staple items stay their own; else one of theirs comes back (the one had longest ago);
//   - a part of the family's own dishes ({items}) or a kind only they have: their dishes only, rotated;
//   - a linked part ({from, kind?, sub?}): the item the meal it links to has of that kind that day (its whole plate with no
//     kind), filled after that meal; never a repeat, never new, counted once for the cook. When that meal is not cooked that
//     day, the part picks its own item (a kind part of its kind; a whole plate: one of that meal's templates).
// A hard swap's item is a planned dish for its person (`for_people`), placed beside what it swaps (a linked box dish leaves
// that person's box). An extras add-on's people stay at the main meal. A cook's visit (her morning's meals) takes the templates
// that keep her dish count, the meals she makes then beyond her limit (her breakfast) costing nothing, and a box or add-on at
// her limit takes the dish of its kind her visit already has; a day still over it is said (unmet); no part is ever dropped for it.
// Nothing is ever matched by its words to the catalog: a dish's kind is its part's, its row's, or an exact catalog item's.
// Food rules: an item someone at the table may not eat (a known break) is passed over while another fits; when none does, it
// stays with `not_for` them and they get their own item for that part. A dish whose fit for a rule is not known is planned
// and asked (res.unknowns), never kept from anyone. A rule broken only by an ingredient the dish can be made without is a
// note, never a block (planChecks.leaveOutNotes). A protein food (egg, paneer: mainFoods cappedFoods) comes on a few days of
// the week at most, a plate of it with no count asking only those days. A meal whose plates all say how often and leave days
// free ("dosa every week") fills them with the meal's everyday dishes (sparseFillers); a catalog item comes by how common it
// is, never a rare one, and never one a young child does not eat at a child's meal; a person's goal kept nowhere that day gets
// a side (addGoalSides).
// Pure and deterministic: no database, no model, ties broken by date and slot.
import { plannable } from "./dishType";
import { CATALOG, catalogContains, catalogItem, catalogKind, norm, prepOf, suggestable, tierRank, suggestMeals, type CatalogItem, type MealKind, type MealTemplate, isItemsPart, isKindPart, isLinkedPart, mealKinds,
  type KindPart, type LinkedPart, type TemplatePart, plainPlates } from "./kinds";
import { FREQUENCY_GAP, INSTEAD_STEP, TEMPLATE_DAYS } from "./db/constants";
import { addDays, mondayOf, weekdayOf, type Weekday } from "./dates";
import { dishKey } from "./dishText";
import { eatsLight, goalSidesOf, isRichSide, keepsGoal, noteKeepsGoal } from "./score/factors";
import { cappedFoods, foodDays, kindFoods, mainFoods, templateFoods, weekFull } from "./mainFoods";
import { canonTag, factsOf, frequencyRange, guestForbids, guestsCan, isDropped, isStapleAt, leaveOutNotes, mainFeeds, notFor, oneMainAt, ownAddon, placeOfDish,
  readFor, ruleUnknowns, slotFacts, swapsAt, weekSlots, withParents, OWN_SHARE, type DishFacts, type Unknown, type Week } from "./planChecks";
import type { DishPlace } from "./targets";
import { madeWhenOut, presentAt, ruleHolds, slotDayKey, type PlanDay } from "./planDays";
import { ruleImpact } from "./ruleImpact";
import type { HistoryRow, LibraryDish, Rule, Slot } from "./slotStore";

/** One dish on a filled plate. `new`: a brand-new variant (the family never had it). `for_people`: only for these people (a swap's
 *  item); empty = the slot-day's people. `linked`: the item of the meal a linked part links to. */
export type FilledDish = { name: string; new: boolean; not_for: string[]; note: string | null; for_people: string[]; linked: boolean };
/** A cook's visit (§9.3): the meals she cooks in one go (her morning: Breakfast, Lunch and the boxes), on its days, at most `cap`
 *  distinct dishes. `free`: the meals she makes then beyond the limit (her breakfast where the limit is lunch's): a dish of
 *  theirs costs nothing again. `label`: the meals in words ("breakfast and lunch"); `cook` null: "the cook". */
export type Visit = { cook: string | null; meals: string[]; free?: string[]; days: Weekday[]; cap: number; label: string };
/** A brand-new variant placed: on which slot-day, its kind and catalog item, and the family's item of that kind it stands in for. */
export type PlacedNew = { dish: string; date: string; slot: string; kind: string; sub: string | null; like: string | null };
export type FillInput = {
  /** The week's slot-days; a fixed one (or a skipped one) is kept as it is and read for what was had. */
  days: PlanDay[];
  slots: Slot[];
  library: LibraryDish[];
  /** Each slot's history (slotHistory: its seed plates and the slot-days before the week), by slot name in lower case. */
  history: Map<string, HistoryRow[]>;
  rules: Rule[];
  /** The house's cuisine profile: regional items only within it. */
  cuisines?: readonly string[] | null;
  /** The family's new-dishes-a-week setting, when they set it; null: no cap but OWN_SHARE. */
  newCap?: number | null;
  /** What dishes contain, read this run (by dish key). */
  facts?: Map<string, DishFacts>;
  guestTags?: Map<string, string[]>;
  /** The cooks' visits whose dish limits the fill keeps where a template fits (makePlan visitsOf). */
  visits?: Visit[];
  /** The meals the family said to suggest dishes for, knowing none of theirs (make_plan suggest_new): a kind part's catalog
   *  items there are new, never counted as theirs. */
  suggested?: string[];
  /** The day the plan is made: a dish that needs the night before (kinds.ts prepOf) goes only on later days. */
  today?: string;
  /** Picks a slot-day's template among the ones the week's variety allows (makePlan: the meal score, score/choose.ts); none:
   *  the variety's first. */
  chooseTemplate?: (c: TemplateChoice) => number;
  /** The young children at home: a meal one of them eats gets no new dish a young child does not usually eat. */
  children?: string[];
  /** The foods the house's diet eats beside what its own dishes have (vegetarian with eggs: egg): new dishes may bring them. */
  eats?: string[];
  /** Each person's goals (high_protein, high_calorie), by name: a lunch or dinner that keeps none of them gets a side that does
   *  (GOAL_SIDES), on days none of that day's meals keeps it. */
  goals?: Map<string, string[]>;
};
/** A slot-day's template choice: the templates allowed, the variety's best first, and the templates given to the day's other
 *  meals so far. */
export type TemplateChoice = { slot: Slot; date: string; candidates: number[]; day: { slot: Slot; template: MealTemplate }[] };
export type FillResult = {
  /** Each planned slot-day's plate, by slotDayKey. */ plates: Map<string, FilledDish[]>;
  placed: PlacedNew[];
  /** The catalog's items of a category the family named, placed (theirs, not new): to be kept in their library, once per meal. */ named: PlacedNew[];
  /** What the week falls short of: a part with nothing, a dish back sooner than usual, a cook's visit over her limit. */ unmet: string[]; log: string[];
  /** The dishes planned whose fit for someone's rule is not known: planned, and asked (one meaning model: unknown = ask). */ unknowns: Unknown[];
  /** Where every planned item sits, by dish key: its kind, sub-kind and catalog item (the part it filled, or its row). */ places: Map<string, DishPlace>;
  /** Each slot's templates and kinds as planned. */ templates: Map<string, MealTemplate[]>; kinds: Map<string, MealKind[]>;
  /** What the dishes checked contain (the run's reads with the catalog's), by dish key: the notes and the ingredients read it. */ facts: Map<string, DishFacts>;
  /** The catalog's items of the categories the family named (theirs), by dish key. */ ownItems?: Set<string>;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

// ── Staples held in a dish's name ──

const wordsOf = (x: string) => norm(x).split(" ").filter(Boolean);
/** Words a family puts around a category's name ("some dal", "any poriyal", "a different khichdi"): not the name. */
const FILLER = ["a", "an", "any", "some", "the", "different", "other", "plain", "simple"];
/** The main ingredients a staple kind's plain item is made of (Rice: rice; Roti: atta), from the catalog. */
const baseFoods = (base: string): string[] => { const k = catalogKind(base), it = k?.items.find((x) => x.name === k.bare) ?? k?.items.find((x) => x.tier === "everyday") ?? k?.items[0];
  return (it?.ingredients ?? []).filter((x) => x.main).map((x) => x.name); };
/** Does a dish hold that staple kind (round 15 audit: by catalog data, never its name's words): a whole dish or a main whose
 *  catalog item is made of it (rasam rice, bisi bele bath), or a dish of the family's whose every catalog item of its kind is
 *  (their "curd rice" of Flavoured rice). A sweet (rice kheer) or another flour's bread (akki roti) never does. */
function holdsBase(name: string, kind: string | null | undefined, base: string, tags: ReadonlySet<string> = new Set()): boolean {
  const k = kind ? catalogKind(kind) : null, foods = baseFoods(base);
  if (!k || sameKind(k.name, base) || k.part === "sweet" || !foods.length) return false;
  const made = (it: CatalogItem) => it.ingredients.some((x) => x.main && foods.includes(x.name));
  const hit = catalogItem(name);
  if (hit) return (k.part === "complete" || k.part === "main") && made(hit.item);
  // A dish of the family's: what its read says it is made of (rasam rice, their curd rice: rice), else every catalog item of a
  // whole or main kind of it.
  const tag = BASE_TAGS[norm(catalogKind(base)?.name ?? base)];
  return (!!tag && tags.has(tag)) || ((k.part === "complete" || k.part === "main") && k.items.length > 0 && k.items.every(made));
}
/** The content tag a staple kind's grain is (the read's tags of a family dish). */
const BASE_TAGS: Record<string, string> = { rice: "white_rice", roti: "wheat" };

// ── Items ──

type Place = { kind: string; sub: string | null };
/** A candidate for a part: a family item (a library row, their part's dish, or a catalog item of a category part of theirs)
 *  or a catalog variant. */
type Item = { name: string; key: string; kind: string; sub: string | null; family: boolean; idx: number; row?: LibraryDish; cuisine?: number;
  /** A catalog item (of a category part of the family's, when `family`). */ catalog?: boolean;
  /** A catalog item a category word makes theirs that is no everyday one of the kind (T3: "Oats idli" for their "idli"):
   *  planned only after one of their own or everyday items comes back. */ loose?: boolean };

/** A family dish's kind and sub-kind, as stored on its row (setup decided them); null when it has none. */
export function placeOf(row: Pick<LibraryDish, "kind" | "sub">): Place | null {
  return row.kind ? { kind: row.kind, sub: row.sub ?? null } : null;
}
/** The catalog item a family dish is, as stored on its row. */
export const catalogNameOf = (row: Pick<LibraryDish, "catalog_item">): string | null => row.catalog_item ?? null;
/** A library row the family has as their own: not disliked, not dropped, not a suggestion still untried. */
/** A row of the family's the plan may name: not disliked, dropped or an untried suggestion, and never a dish type (dishType.ts). */
const familyRow = (r: LibraryDish) => !r.disliked && !isDropped(r) && (!r.suggested || !r.untried) && plannable(r);
const sameKind = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && norm(a) === norm(b);
/** Does a dish's name say a catalog kind by its name or another name of it ("chawal" in "Rajma chawal" is Rice). */
const nameSays = (name: string, kind: string) => { const ws = ` ${norm(name)} `; return [kind, ...(catalogKind(kind)?.aka ?? [])].some((a) => ws.includes(` ${norm(a)} `)); };

/** The catalog's tags for an item, as the planner's: seafood is fish, and each tag with its parents. All of the catalog's
 *  tags are read. */
/** The tags that say what a diet is: meat, fish, eggs. */
const DIET_TAGS = ["egg", "chicken", "mutton", "pork", "beef", "fish", "prawn", "meat", "red_meat"];
const asPlanner = (t: string) => (t === "seafood" ? "fish" : canonTag(t));
export const CATALOG_READ = withParents([...CATALOG.tags, ...Object.values(CATALOG.parents), "meat", "red_meat", "nuts"].map(asPlanner));
function catalogFacts(item: string): DishFacts | null {
  const c = catalogContains(item);
  return c ? { tags: withParents(c.map(asPlanner)), read: new Set(CATALOG_READ) } : null;
}

// ── A meal's shape ──

/** The meals a plate of one category is eaten with bread or rice at. */
const LUNCH_DINNER = ["lunch", "dinner"];
/** Is a kind bread or rice (roti, bhakri, rice, mudde, puri: the catalog's staple part). */
const isBaseKind = (kind: string | null | undefined): boolean => !!kind && catalogKind(kind)?.part === "staple";
/** Is a main kind bread or rice of its own (appam, idiyappam, pulao): at least half its items have rice or wheat as a main
 *  ingredient. */
const carriesBase = (kind: string): boolean => {
  const items = catalogKind(kind)?.items ?? [];
  return items.filter((it) => it.contains_main.some((t) => t === "white_rice" || t === "wheat")).length * 2 >= items.length;
};

const MEAL_NAMES = ["breakfast", "lunch", "dinner", "tiffin", "snack"];
/** The catalog meal a slot is (where a new item may be suggested): its name, else by its place in the day. */
function mealOf(s: Slot, slots: Slot[]): string | null {
  const n = norm(s.name);
  if (MEAL_NAMES.includes(n)) return n;
  if (s.kind === "addon" && s.addon_of) { const m = slots.find((x) => same(x.name, s.addon_of!)); if (m && m !== s) return mealOf(m, slots); }
  // A person's own meal in place of a main meal (class 3) sits just after it: that meal.
  if (s.kind === "custom") { const own = slots.find((m) => m.kind === "main" && m.order + INSTEAD_STEP === s.order); if (own && own !== s) return mealOf(own, slots); }
  if (s.kind === "custom") return s.order <= 20 ? "tiffin" : s.order <= 45 ? "snack" : "dinner";
  return s.order <= 10 ? "breakfast" : s.order <= 30 ? "lunch" : "dinner";
}

/** The kinds of a slot's templates (kinds.ts mealKinds), read through `kindsOf` by the planner's own sites. */
const kindsOf = (s: Slot): MealKind[] => mealKinds(s.templates ?? []);
// deriveTemplates (a meal's templates read off its plates) moved to migrateMeaning.ts: it runs there once per install.

/** How many of `n` days each template has: a share in the family's words exactly ("2/week") or as its words' days (a part
 *  week its share of them), scaled down together when they ask for more days than there are; the days left spread evenly
 *  over the templates with none. Every template has its turn: with as many days as templates, each has at least one; with
 *  fewer, the ones had least recently (`lastHad`, by template: its latest date, "" for never; ties in their order) have one
 *  each. The templates read from one phrase (the same `said` and worded share: "Or sometimes gobi paratha, aloo paratha,
 *  etc.") have that phrase's days once, spread over them the same way, so a variant comes again only when all have come. */
/** A worded share kept to fewer than this many of the week's days comes by recency (F7 review ruling), and how many of its
 *  last days it may have been had on before it skips one. */
const RECENCY_DAYS = 3;
const RECENCY_BACK = { sometimes: 1, rarely: 1, usually: 2 } as const;
/** How many days before and after a meal's day the same meal, or a meal of the same kind of dish, is kept away (design 06
 *  point 7), unless the family has it more often than that. */
const REPEAT_GAP = 3;
/** Does a share come more often than REPEAT_GAP keeps (daily, usually, "3/week"): then only the next and previous day. */
function comesOften(share: MealTemplate["share"]): boolean {
  const days = shareDays(share, 7);
  return days !== null && days > Math.ceil(7 / (REPEAT_GAP + 1));
}
/** Was a share said once every so many weeks ("once every two weeks": FREQUENCY_GAP) last had within its gap before `from`. */
export const withinGap = (share: MealTemplate["share"] | null | undefined, last: string | undefined, from: string | undefined): boolean => {
  const gap = share ? FREQUENCY_GAP[share as keyof typeof FREQUENCY_GAP] : undefined;
  return !!gap && !!last && !!from && last < from && last > addDays(from, -gap);
};
/** `from`: the first day being planned: a share said once every so many weeks had within its gap before it has none. */
export function templateCounts(templates: MealTemplate[], n: number, lastHad?: readonly string[], from?: string, weekHad?: readonly number[]): number[] {
  const groups: number[][] = [];
  const byPhrase = new Map<string, number[]>();
  templates.forEach((t, i) => {
    // A count said of the phrase and split per dish ("rajma or chole twice a week": each 1/week) is each dish's own: the
    // phrase keeps the sum of its members' counts. Only a worded share ("sometimes") is the phrase's once.
    const said = t.share && t.share in TEMPLATE_DAYS && t.said ? norm(t.said) : "";
    if (!said) { groups.push([i]); return; }
    const k = `${t.share}|${said}`;
    const g = byPhrase.get(k);
    if (g) g.push(i); else { const ng = [i]; byPhrase.set(k, ng); groups.push(ng); }
  });
  const had = templates.map((_, i) => lastHad?.[i] ?? "");
  const groupHad = groups.map((g) => g.reduce((a, i) => (had[i] > a ? had[i] : a), ""));
  const counts = countEach(groups.map((g) => templates[g[0]]), n, groupHad, from, groups.map((g) => g.reduce((a, i) => a + (weekHad?.[i] ?? 0), 0)));
  const out = templates.map(() => 0);
  groups.forEach((g, j) => {
    const order = leastRecentFirst(g, had);
    for (let x = 0; x < counts[j]; x++) out[order[x % order.length]]++;
  });
  return out;
}

/** The days a share asks for of `n`: all for "daily", its words' part of the week, an exact count; null with no share. */
function shareDays(share: MealTemplate["share"], n: number): number | null {
  if (!share) return null;
  if (share in TEMPLATE_DAYS) return share === "daily" ? n : Math.min(n, Math.round((TEMPLATE_DAYS[share as keyof typeof TEMPLATE_DAYS] * n) / 7));
  const x = Number.parseInt(share, 10);
  return Number.isFinite(x) ? Math.min(n, x) : null;
}

/** templateCounts for templates each its own share (`lastHad` by template). */
/** `weekHad`: the days of the week planned before these that each template was had on: a count of the week ("1/week") or once
 *  every so many weeks is what they leave. */
function countEach(templates: MealTemplate[], n: number, lastHad: readonly string[], from?: string, weekHad: readonly number[] = []): number[] {
  const counted = (t: MealTemplate) => !!t.share && (!(t.share in TEMPLATE_DAYS) || t.share in FREQUENCY_GAP);
  const want = templates.map((t, i) => (withinGap(t.share, lastHad[i], from) ? 0 : counted(t) && weekHad[i] ? Math.max(0, (shareDays(t.share, 7) ?? 0) - weekHad[i]) : shareDays(t.share, n)));
  const turns = templates.map((_, i) => i).filter((i) => want[i] !== 0);
  if (n < turns.length) return fewerDays(turns, templates.length, n, lastHad);
  const out = want.map((x) => (x === 0 ? 0 : 1));
  let room = n - turns.length;
  // The shared days one at a time to the share furthest below its days (each in proportion when they ask for too many).
  for (; room > 0; room--) {
    const i = furthestBelow(want, out);
    if (i < 0) break;
    out[i]++;
  }
  // Days left go to the templates with no share, else those said in words ("sometimes"), never past an exact "2/week", nor to
  // one said once every so many weeks (once is its most).
  const free = want.map((x, i) => (x === null ? i : -1)).filter((i) => i >= 0);
  const worded = templates.map((t, i) => (t.share && t.share in TEMPLATE_DAYS && !(t.share in FREQUENCY_GAP) && want[i] !== 0 ? i : -1)).filter((i) => i >= 0);
  const spread = free.length ? free : worded.length ? worded : templates.map((_, i) => i);
  for (let j = 0; room > 0; j++, room--) out[spread[j % spread.length]]++;
  return out;
}

/** An add-on's days of `n` when every plate of it is said only now and then ("sometimes", "rarely", a count): the sum of their
 *  shares, at least one; null when one is had usually, daily or with no share (its every day). */
export function addonShare(s: Pick<Slot, "kind">, templates: readonly MealTemplate[], n: number): number | null {
  if (s.kind !== "addon" || !templates.length) return null;
  const days = templates.map((t) => (t.share === "usually" || t.share === "daily" ? null : shareDays(t.share ?? null, n)));
  if (days.some((x) => x === null)) return null;
  // A worded share said once of several plates ("curd rice when he's tired", with or without a pickle) is the phrase's once.
  const phrase = (t: MealTemplate) => (t.share && t.share in TEMPLATE_DAYS && t.said ? `${t.share}|${norm(t.said)}` : null);
  const once = templates.map((t, i) => (phrase(t) && templates.findIndex((u) => phrase(u) === phrase(t)) !== i ? 0 : (days as number[])[i]));
  return Math.max(1, Math.min(n, once.reduce((a, b) => a + b, 0)));
}

/** Fewer days than templates: one day each to the ones had least recently. */
function fewerDays(turns: number[], size: number, n: number, lastHad: readonly string[]): number[] {
  const out = Array.from({ length: size }, () => 0);
  for (const i of leastRecentFirst(turns, lastHad).slice(0, n)) out[i] = 1;
  return out;
}

/** Templates by index, the ones had least recently first (`had`: latest date, "" for never; ties in their order). */
const leastRecentFirst = (ix: number[], had: readonly string[]) => [...ix].sort((a, b) => had[a].localeCompare(had[b]) || a - b);

/** The template with a share whose days are furthest below what it asks for (by its share of them), -1 when all have them. */
function furthestBelow(want: (number | null)[], out: number[]): number {
  let best = -1, bestGap = 0;
  want.forEach((x, i) => {
    if (x === null || out[i] >= x) return;
    const gap = x / (out[i] + 0.5);
    if (gap > bestGap) { best = i; bestGap = gap; }
  });
  return best;
}

/** A main meal's plates read off its own dishes (it has no templates: a dish added after setup said it had none): each dish of
 *  theirs on a plate of its own, their staples there beside it. */
function ownPlates(rows: LibraryDish[]): MealTemplate[] {
  const staple = (r: LibraryDish) => !!r.kind && !!catalogKind(r.kind)?.staple;
  const staples = uniq(rows.filter(staple).map((r) => catalogKind(r.kind!)!.name)).map((kind) => ({ kind }));
  const own = rows.filter((r) => !staple(r)).map((r): MealTemplate => ({ parts: [...staples, r.kind ? { kind: r.kind, ...(r.sub ? { sub: r.sub } : {}), dish: r.name } : { items: [r.name] }] }));
  return own.length ? own : staples.length ? [{ parts: staples }] : [];
}
// ── A sparse meal's other days (owner, 28 Nov) ──
// "Uttapam or dosa every week" is one breakfast a week: the days the family's own plates leave free get the common everyday
// dishes of the meal in their cuisine (a breakfast: the meal's kinds with an everyday item of theirs; a lunch or dinner: the
// plain plate of their bread or rice, so a roti-sabzi home has a dal some days). Only when every plate of theirs says how
// often: a plate with no count takes the rest of the week, as before.

/** The days of a week a template asks for: its share's, else its days'; null when it says neither (it takes the rest). */
function daysAsked(t: MealTemplate): number | null {
  return t.share ? shareDays(t.share, 7) : t.days?.length ? t.days.length : null;
}
/** The days of a week the family's own plates of a meal leave free; 0 when one says no count. A plate of a capped food with no
 *  count ("omelets or boiled eggs") asks what that food's week has left beside its plates with one (FOOD_WEEK_DAYS in all). */
export function freeDays(templates: readonly MealTemplate[], capped: ReadonlySet<string> = new Set()): number {
  const asked = templates.map(daysAsked);
  const food = templates.map((t) => templateFoods(t).find((f) => capped.has(f)) ?? null);
  if (asked.some((x, i) => x === null && !food[i])) return 0;
  const counted = (f: string) => asked.reduce((n: number, x, i) => n + (food[i] === f ? x ?? 0 : 0), 0);
  const open = uniq(food.filter((f, i): f is string => !!f && asked[i] === null));
  return Math.max(0, 7 - asked.reduce((n: number, x) => n + (x ?? 0), 0) - open.reduce((n, f) => n + Math.max(0, foodDays(f) - counted(f)), 0));
}
/** Template days kept to each capped food's days (`budget`): while a food's templates (`foods`, by template) have more, a day of
 *  the one of them with most goes to the one of `open` (templates of no capped food) with fewest. */
export function keepFoodShare(counts: readonly number[], foods: readonly (readonly string[])[], budget: ReadonlyMap<string, number>, open: readonly number[]): number[] {
  const out = [...counts];
  if (!open.length) return out;
  for (const [f, most] of budget) {
    const ix = out.map((_, i) => i).filter((i) => foods[i].includes(f));
    for (let over = ix.reduce((n, i) => n + out[i], 0) - most; over > 0; over--) {
      const from = ix.reduce((a, i) => (out[i] > out[a] ? i : a), ix[0]), to = open.reduce((a, i) => (out[i] < out[a] ? i : a), open[0]);
      out[from]--; out[to]++;
    }
  }
  return out;
}
/** Is a catalog item of the family's cuisines: its own cuisines, else its kind's (an item of none is everyone's). */
const ofCuisines = (it: CatalogItem, kind: { cuisines: string[] }, cuisines: ReadonlySet<string>) =>
  (it.cuisines?.length ? it.cuisines : kind.cuisines).some((c) => cuisines.has(norm(c)));
/** One of a few filler days for a goal of the family's (`goals`) the meal's own plates keep none of (Tara's calories at an egg
 *  and dosa breakfast: a paratha some mornings), never all of them: with none of the first `free` keeping one, the first plate
 *  after them that does takes the last day. */
function withGoalDay(plates: string[][], free: number, templates: readonly MealTemplate[], goals: readonly string[]): string[][] {
  const first = plates.slice(0, free);
  const own = templates.flatMap((t) => t.parts).flatMap((p) => (isKindPart(p) ? [{ name: p.dish ?? p.kind, kind: p.kind }] : []));
  const open = goals.filter((g) => !own.some((d) => keepsGoal(g, d)));
  const keeps = (ks: string[]) => ks.some((k) => open.some((g) => keepsGoal(g, { name: k, kind: k })));
  const goal = free > 1 && !first.some(keeps) ? plates.slice(free).find(keeps) : undefined;
  return goal ? [...first.slice(0, -1), goal] : first;
}
/** The plates that fill a sparse meal's free days, at most `free` of them: for a breakfast, tiffin or snack each kind of the
 *  meal with an everyday item the family may be suggested (their cuisines, a diet they eat: `eats`), not one they have, one of
 *  them for a goal of theirs (`goals`, withGoalDay); for a lunch or dinner the meal's plain plates on their own bread or rice
 *  that they do not have already (a goal there gets its side: addGoalSides). */
export function sparseFillers(templates: readonly MealTemplate[], meal: string | null, cuisines: ReadonlySet<string>, eats: (it: CatalogItem) => boolean, free: number,
  goals: readonly string[] = []): MealTemplate[] {
  if (!free || !meal) return [];
  const kinds = new Set(templates.flatMap((t) => t.parts).flatMap((p) => (isKindPart(p) ? [norm(p.kind)] : [])));
  const has = (ks: string[]) => templates.some((t) => { const own = t.parts.flatMap((p) => (isKindPart(p) ? [norm(p.kind)] : [])); return own.length === ks.length && ks.every((k) => own.includes(norm(k))); });
  const plates = LUNCH_DINNER.includes(meal)
    ? (() => { const all = plainPlates(meal), theirs = all.filter((ks) => ks.some((k) => isBaseKind(k) && kinds.has(norm(k)))); return theirs.length ? theirs : all.slice(0, 1); })().filter((ks) => !has(ks)).slice(0, free)
    // A plate of one kind is a whole plate, never a side nor a curry of a base (U1/U2: "Onion sambar" alone for breakfast).
    : withGoalDay(CATALOG.kinds.filter((k) => !k.staple && k.part !== "side" && !ofBase(k.name) && !kinds.has(norm(k.name)) && suggestMeals({ kind: k.name }).includes(meal)
      && suggestable(k.name, { cuisines: [...cuisines] }).some((it) => it.tier === "everyday" && ofCuisines(it, k, cuisines) && eats(it) && suggestMeals({ kind: k.name, item: it.name }).includes(meal)))
      .map((k) => [k.name]), free, templates, goals);
  return plates.map((ks) => ({ parts: ks.map((kind) => ({ kind })), share: null, said: null }));
}

/** A kind that is a curry of a staple by its catalog name ("Rice curry"): eaten on that base, never a plate alone. */
const ofBase = (kind: string): boolean => { const ws = norm(kind).split(" "); return ws.length > 1 && CATALOG.kinds.some((s) => s.staple && ws.includes(norm(s.name))); };
/** The kinds of a meal's plain plates that are no staple (a poha at breakfast, a dal or sabzi at lunch). */
const plainKinds = (meal: string | null): string[] => uniq(plainPlates(meal).flat()).filter((k) => !catalogKind(k)?.staple);

/** The sub-kinds that are wet (the catalog's Gravy sub-kinds): a sabzi of one does not roll (§5.4, egg/cheese days). */
export const WET_SUBS = ["Curry", "Kofta", "Kurma", "Dalna", "Kerala curry", "Paneer"];

// ── The fill ──

export function fillWeek(input: FillInput): FillResult {
  const { library, rules } = input;
  const cuisines = new Set((input.cuisines ?? []).map(norm));
  const res: FillResult = { plates: new Map(), placed: [], named: [], unmet: [], log: [], unknowns: [], places: new Map(), templates: new Map(), kinds: new Map(), facts: new Map() };
  const slotByKey = new Map(input.slots.map((s) => [s.name.toLowerCase(), s]));

  // Each slot's shape: its own templates. A meal with none plans nothing (makePlan asks about it), but a main meal eaten at
  // home (owner, 27 Nov: never an empty breakfast): its dishes' own plates, else the meal's plain plate, its dishes new.
  /** The main meals planned from their meal's plain plate (nothing of theirs there): their catalog items are new. */
  const plainAt = new Set<string>();
  /** The parts of a sparse meal's filler plates of a kind the family does not have there: all their items are new. */
  const fillerParts = new WeakSet<TemplatePart>();
  /** What some dishes contain, with each tag's parents, and what the house's diet eats (`eats`). */
  const tagsWithDiet = (rows: LibraryDish[]) => new Set([...rows.flatMap((r) => [...withParents([...r.contains, ...(catalogContains(catalogNameOf(r) ?? "") ?? []).map(asPlanner)])]),
    ...(input.eats ?? []).map(asPlanner)]);
  /** The meat, fish and egg a home eats: its own dishes', and what its diet eats. */
  const homeTags = tagsWithDiet(library.filter(familyRow));
  const homeEats = (it: CatalogItem) => (catalogContains(it.name) ?? []).map(asPlanner).every((t) => !DIET_TAGS.includes(t) || homeTags.has(t));
  /** The protein foods the week keeps to FOOD_WEEK_DAYS (the family's words have none of them more often). */
  const capped = cappedFoods(input.slots.flatMap((s) => s.templates ?? []));
  /** Everyone's goals, for a sparse meal's filler day (sparseFillers). */
  const homeGoals = uniq([...(input.goals?.values() ?? [])].flat());
  /** A meal the family keeps to one main (planChecks oneMainAt): its own plates are the whole of it, no filler plate and no side
   *  that is a main (owner, 29 Nov). */
  const oneMain = (slot: string) => !!oneMainAt(rules, slot);
  const shaped = input.slots.map((s): Slot => {
    let templates = s.templates ?? [];
    if (!templates.length && s.kind === "main") {
      const swapItem = (r: LibraryDish) => rules.some((x) => x.hard && x.what === "swap" && x.gives?.type === "item" && dishKey(x.gives.item) === r.key);
      templates = ownPlates(library.filter((r) => familyRow(r) && !swapItem(r) && same(r.slot, s.name)));
      if (!templates.length) { templates = plainPlates(mealOf(s, input.slots)).map((ks) => ({ parts: ks.map((kind) => ({ kind })) })); plainAt.add(s.name.toLowerCase()); }
      res.log.push(`${s.name}: no templates; ${plainAt.has(s.name.toLowerCase()) ? "a plain plate of the meal" : "a plate of each of its dishes"}`);
    } else if (!templates.length && madeWhenOut(s, input.slots)) {
      // A person's own meal made at home while the family eats out: their family's food, as the main meal is plated.
      templates = input.slots.find((m) => same(m.name, s.addon_of!))?.templates ?? [];
      res.log.push(`${s.name}: made at home while ${s.addon_of} is out: its plates`);
    } else if (!templates.length) res.log.push(`${s.name}: no templates`);
    else if (s.kind === "main" && input.newCap !== 0 && !oneMain(s.name)) {
      const fill = sparseFillers(templates, mealOf(s, input.slots), cuisines, homeEats, freeDays(templates, capped), homeGoals);
      const theirs = new Set(templates.flatMap((t) => t.parts).flatMap((p) => (isKindPart(p) ? [norm(p.kind)] : [])));
      for (const p of fill.flatMap((t) => t.parts)) if (isKindPart(p) && !theirs.has(norm(p.kind))) fillerParts.add(p);
      if (fill.length) res.log.push(`${s.name}: its free days get ${fill.map((t) => t.parts.map((p) => (isKindPart(p) ? p.kind : "")).join(" + ")).join(", ")}`);
      templates = [...templates, ...fill];
    }
    res.templates.set(s.name.toLowerCase(), templates);
    res.kinds.set(s.name.toLowerCase(), mealKinds(templates));
    return { ...s, templates };
  });
  const shapeOf = (slot: string) => shaped.find((s) => same(s.name, slot))!;

  // The week as planChecks reads it; every item placed has its place (its part's kind, sub-kind and catalog item).
  const days = input.days.map((d) => ({ ...d, dishes: d.fixed ? [...d.dishes] : [] }));
  const w: Week = { days, slots: new Map(), rules, library, facts: new Map(input.facts ?? []), done: new Set(), newDishes: new Map(), places: res.places,
    ...(input.guestTags ? { guestTags: input.guestTags } : {}) };
  for (const s of shaped) w.slots.set(s.name.toLowerCase(), slotFacts(s, library, input.history.get(s.name.toLowerCase()) ?? []));
  const weekSlotList = weekSlots(w);

  /** What a dish contains, made ready before it is checked: a library dish's own read, and its catalog item's (by exact name:
   *  its row's catalog_item, else the dish's own name) for what that read left out. */
  const prepared = new Set<string>();
  const prep = (name: string) => {
    const key = dishKey(name);
    if (prepared.has(key)) return;
    prepared.add(key);
    const row = library.find((r) => r.key === key);
    const catName = catalogNameOf(row ?? { catalog_item: null }) ?? catalogItem(row?.name ?? name)?.item.name ?? null;
    const cat = catName ? catalogFacts(catName) : null;
    if (cat) {
      const base = w.facts.get(key) ?? (row ? { tags: withParents(row.contains), read: new Set(row.contains_read.map(canonTag)) } : null);
      w.facts.set(key, base ? { tags: new Set([...base.tags, ...[...cat.tags].filter((t) => !readFor(base.read, t))]), read: new Set([...base.read, ...cat.read]) } : cat);
    }
  };
  const dayOf = (d: PlanDay) => days.find((x) => x.date === d.date && same(x.slot, d.slot))!;
  const excluded = (d: PlanDay, who: string[], name: string) => { prep(name); return notFor(w, { ...dayOf(d), people: who }, name); };
  // Soft rules (design C3): never a block, a ranking weight. Someone at the table a should-avoid hits counts 2, a prefer-avoid 1;
  // someone who likes it (a prefer require) takes 1 off. Read as hard rules of their own week, so the same checks decide a hit.
  const softWeek = (keep: (r: Rule) => boolean, as?: Rule["what"]) => {
    const rs = rules.filter((r) => !r.hard && !r.frequency && keep(r)).map((r) => ({ ...r, hard: true, ...(as ? { what: as } : {}) }));
    return rs.length ? { ...w, rules: rs } : null;
  };
  const softWeeks: [Week | null, number][] = [[softWeek((r) => r.what === "avoid" && r.strength !== "prefer"), 2],
    [softWeek((r) => r.what === "avoid" && r.strength === "prefer"), 1], [softWeek((r) => r.what === "require" && r.strength === "prefer", "avoid"), -1]];
  const softScore = (d: PlanDay, who: string[], name: string): number =>
    softWeeks.reduce((n, [sw, weight]) => (sw ? n + weight * notFor(sw, { ...dayOf(d), people: who }, name).length : n), 0);

  // ── What was had: this week's fixed days and the history, for the rotation ──
  const usedDates = new Map<string, Set<string>>();          // key → dates this week
  const atSlotDay = new Map<string, Set<string>>();          // date|slot → keys
  const lastUsed = new Map<string, string>();                // key → latest date, then the order placed ("2026-12-01#0007")
  let seq = 0;
  /** The main foods had on each date (mainFoods), at any meal. */
  const foodsOn = new Map<string, Set<string>>();
  /** A dish's main foods by where it sits at a meal (the family's "Omelet" of Egg is egg). */
  const foodsAt = (slot: string, name: string) => { const pl = placeOfDish(w, slot, name); return mainFoods(name, pl.item, pl); };
  const eatFoods = (date: string, foods: string[]) => { const fs = foodsOn.get(date) ?? new Set<string>(); for (const f of foods) fs.add(f); foodsOn.set(date, fs); };
  /** How many of a dish's main foods were had that day or the day before (potato at breakfast keeps it from lunch's sabzi). */
  const foodRepeats = (date: string, foods: string[]) => foods.filter((f) => foodsOn.get(date)?.has(f) || foodsOn.get(addDays(date, -1))?.has(f)).length;
  const use = (date: string, slot: string, name: string) => {
    eatFoods(date, foodsAt(slot, name));
    const k = dishKey(name);
    usedDates.set(k, (usedDates.get(k) ?? new Set()).add(date));
    const sk = slotDayKey(date, slot);
    atSlotDay.set(sk, (atSlotDay.get(sk) ?? new Set()).add(k));
    const at = `${date}#${String(seq++).padStart(5, "0")}`;
    if ((lastUsed.get(k) ?? "") < at) lastUsed.set(k, at);
  };
  const planned = days.filter((d) => !d.fixed && !d.skip);
  const firstDate = planned.map((d) => d.date).sort()[0] ?? days[0]?.date ?? "";
  /** The dates each dish was had before the week (the history), by key. */
  const pastDates = new Map<string, string[]>();
  for (const [slot, rows] of input.history) for (const r of rows) if (r.date && r.date < firstDate && !r.skip) for (const x of r.dishes) {
    const k = dishKey(x.dish);
    pastDates.set(k, [...(pastDates.get(k) ?? []), r.date]);
    eatFoods(r.date, foodsAt(slot, x.dish));
    if ((lastUsed.get(k) ?? "") < r.date) lastUsed.set(k, r.date);
    const sk = slotDayKey(r.date, "?");
    atSlotDay.set(sk, (atSlotDay.get(sk) ?? new Set()).add(k));
  }
  for (const d of days.filter((x) => x.fixed && !x.skip)) for (const x of d.dishes) use(d.date, d.slot, x);
  /** The keys had on a date at any slot (the history's too). */
  const hadOn = (date: string, but?: string) => {
    const out = new Set<string>();
    for (const [sk, ks] of atSlotDay) if (sk.startsWith(`${date}|`) && sk !== (but ? slotDayKey(date, but) : "")) for (const k of ks) out.add(k);
    return out;
  };

  // ── Pools ──
  const rowAt = (slot: string, key: string) => library.find((r) => r.key === key && same(r.slot, slot)) ?? library.find((r) => r.key === key);
  /** A hard swap's item is its person's rule, never a dish of the meal (§9.4, G1): its row at a meal the swap is said at is no
   *  family row there (no pool, pin, staple or diet of the family's), unless that meal's templates name it (the family eats it too).
   *  The row stays for the swap itself (rowAt: its contents). By the saved rule's item key and the row's key, never by words. */
  const swapOnlyRow = (r: LibraryDish) => rules.some((x) => x.hard && x.what === "swap" && x.gives?.type === "item" && dishKey(x.gives.item) === r.key
      && (!x.slots?.length || x.slots.some((n) => same(n, r.slot))))
    && !(shaped.find((s) => same(s.name, r.slot))?.templates ?? []).some((t) => t.parts.some((p) =>
      (isItemsPart(p) && p.items.some((i) => dishKey(i) === r.key)) || (isKindPart(p) && !!p.dish && dishKey(p.dish) === r.key)));
  const famRows = library.filter((r) => familyRow(r) && !swapOnlyRow(r));
  /** Owner, round 17: a dish saved for one person is that person's dish. A row fills another meal's place only when its own meal
   *  is one the family shares: never a row of a person's own meal (a meal of named people that is no main meal), nor of a meal
   *  that no longer exists (an own meal whose rule went: its owner is unknown, so it is nobody's to share). By the slot's
   *  people, never by the dish's kind or name. */
  const sharedRow = (r: LibraryDish) => { const x = slotByKey.get(r.slot.toLowerCase()); return !!x && (x.kind === "main" || !x.usual_people.length); };
  const usableAt = (r: LibraryDish, s: Pick<Slot, "name">) => same(r.slot, s.name) || sharedRow(r);
  /** The catalog items the family's own dishes are (never offered to them as new). */
  const familyCatalog = new Set(library.flatMap((r) => { const m = catalogNameOf(r); return m ? [norm(m)] : []; }));
  /** The diet tags the family's own dishes have (their meat, fish and eggs). */
  const familyTags = tagsWithDiet(famRows);
  /** Does a young child eat this meal on any of the week's days. */
  const children = new Set((input.children ?? []).map((p) => p.toLowerCase()));
  const childAt = (s: Pick<Slot, "name">) => days.some((d) => same(d.slot, s.name) && d.people.some((p) => children.has(p.toLowerCase())));
  const noAgain = new Set(library.filter((r) => r.disliked || isDropped(r)).map((r) => r.key));
  /** The catalog's items of a kind (one sub-kind when given) for this family at this meal: regional only within their
   *  cuisines; the items called by the family's own words for the part (`said`: their "upma" is an upma, before a sabudana
   *  khichdi of the same kind) first, then their sub-kinds (`prefer`), then their cuisines, then everyday ones; never one of
   *  their dishes, nor one they disliked or dropped. A new item (not `family`) only of the catalog's meals for this meal and of
   *  no meat, fish or egg their own dishes never have. Ties rotate with the week. */
  const catalogPool = (s: Slot, kind: string, sub: string | null, prefer: string[], family: boolean, said: string[] = []): Item[] => {
    const ck = catalogKind(kind);
    if (!ck || ck.staple) return [];
    const meal = mealOf(s, input.slots);
    let items: CatalogItem[] = suggestable(ck.name, { sub, cuisines: [...cuisines], child: childAt(s) });
    // The catalog's meals decide only what the family left general (decided 18, 19).
    if (meal && !family && suggestMeals({ kind: ck.name, sub }).includes(meal)) items = items.filter((it) => suggestMeals({ kind: ck.name, item: it.name }).includes(meal));
    // An item brings no meat, fish or egg the family's own dishes never have (a pulao of a house whose only meat is a Sunday
    // chicken is never a mutton yakhni; their "pulao" is never a chicken pulao), unless every item of the part has it (their
    // "chicken" is chicken).
    const tagsOf = (it: CatalogItem) => (catalogContains(it.name) ?? []).map(asPlanner);
    const all = items.length ? DIET_TAGS.filter((t) => items.every((it) => tagsOf(it).includes(t))) : [];
    items = items.filter((it) => tagsOf(it).every((t) => !DIET_TAGS.includes(t) || familyTags.has(t) || all.includes(t)));
    items = items.filter((it) => !noAgain.has(dishKey(it.name)) && (family || (!familyCatalog.has(norm(it.name)) && !famRows.some((r) => r.key === dishKey(it.name)))));
    const off = items.length ? hash(`${firstDate}|${ck.name}|${sub ?? ""}`) % items.length : 0;
    const says = (name: string) => { const ws = wordsOf(name); return said.length > 0 && said.every((w) => ws.includes(w)); };
    const theirCuisine = (cs: readonly string[]) => cs.some((c) => cuisines.has(norm(c)));
    /** An item of no cuisine of its own is of its sub-kind's: a north family's sabzi comes before a bhaja of Bengal's. */
    const ofTheirs = (it: CatalogItem) => theirCuisine(it.cuisines?.length ? it.cuisines : ck.subs.find((sb) => sameKind(sb.name, it.sub))?.cuisines ?? []);
    return items.map((it, i) => ({ name: it.name, key: dishKey(it.name), kind: ck.name, sub: it.sub, family, catalog: true, idx: (i - off + items.length) % items.length,
      // The family's cuisines first, then an everyday item of no one cuisine, then another cuisine's.
      cuisine: ofTheirs(it) ? 2 : (it.cuisines ?? []).length ? 0 : 1, says: says(it.name), tier: tierRank(it) }))
      .sort((a, b) => Number(b.says) - Number(a.says) || Number(prefer.some((p) => sameKind(p, b.sub))) - Number(prefer.some((p) => sameKind(p, a.sub)))
        || (b.cuisine ?? 0) - (a.cuisine ?? 0) || a.tier - b.tier || a.idx - b.idx)
      .map(({ says: _, tier: __, ...x }, i) => ({ ...x, idx: i }));
  };
  /** The family's dishes of a kind (one sub-kind when given) at this meal: their library rows of it there (history and the
   *  dishes they named), their own sub-kinds first. Class 1: a family dish fills places only at the meal it was named for
   *  ("rasam rice" said of dinner never fills lunch's rasam); the rotation still counts it across the meals. */
  const rowsPool = (s: Slot, kind: string, sub: string | null, prefer: string[] = []): Item[] => {
    const seen = new Set<string>(), out: Item[] = [];
    for (const r of famRows.filter((x) => same(x.slot, s.name))) {
      if (seen.has(r.key)) continue;
      const pl = placeOf(r);
      if (!pl || !sameKind(pl.kind, kind) || (sub && !sameKind(pl.sub, sub))) continue;
      seen.add(r.key);
      out.push({ name: r.name, key: r.key, kind, sub: pl.sub, family: true, idx: out.length, row: r });
    }
    const theirs = prefer.length ? [...out.filter((x) => prefer.some((p) => sameKind(p, x.sub))), ...out.filter((x) => !prefer.some((p) => sameKind(p, x.sub)))] : out;
    return theirs.map((x, i) => ({ ...x, idx: i }));
  };
  const suggestedAt = (s: Pick<Slot, "name">) => (input.suggested ?? []).some((n) => same(n, s.name)) || plainAt.has(s.name.toLowerCase());
  /** The dish a kind part's words name: their whole name of one dish (the family's at the meal, else the catalog's), also when
   *  the part was read under another kind ("curd rice" read as a flavoured rice). A kind's own word ("idli", "upma") names none. */
  const wordsDish = (s: Slot, p: KindPart): string | null => {
    const w = p.words?.trim() ?? "";
    if (!w || sameKind(w, p.kind) || sameKind(w, p.sub)) return null;
    return famRows.find((r) => same(r.slot, s.name) && r.key === dishKey(w))?.name ?? catalogItem(w)?.item.name ?? null;
  };
  /** The one dish a kind part names: its `dish`, else the dish its words name. */
  const partDish = (s: Slot, p: KindPart): string | null => p.dish ?? wordsDish(s, p);
  /** The catalog's items a category word makes theirs, the uncommon ones marked loose (T3): with the word alone ("idli"), any
   *  item of the kind that is not an everyday one, when the kind has an everyday one here or a dish of theirs. A word that says more ("ragi
   *  idli") names its items: none loose. */
  const looseMarked = (cat: Item[], p: KindPart, said: string[], theirs: boolean): Item[] => {
    const kindWords = new Set([p.kind, p.sub ?? "", ...(catalogKind(p.kind)?.aka ?? [])].flatMap(wordsOf));
    const everyday = (x: Item) => catalogItem(x.name)?.item.tier === "everyday";
    // U2: their own row of the kind ("Idli") counts as the common one, so the catalog's others are still loose.
    if (said.some((w) => !kindWords.has(w)) || (!theirs && !cat.some(everyday))) return cat;
    return cat.map((x) => (everyday(x) ? x : { ...x, loose: true }));
  };
  /** A kind part's family pool (§5.1): their rows of it at the meal; then with a dish it names (partDish), that dish (theirs,
   *  even with no row) first; with none, the catalog's items of the kind or sub-kind, counted as theirs, those called by their
   *  `words` first. */
  const familyPool = (s: Slot, p: KindPart, prefer: string[] = []): Item[] => {
    const sub = p.sub ?? null;
    const rows = rowsPool(s, p.kind, sub, prefer);
    const dish = partDish(s, p);
    if (dish) {
      const key = dishKey(dish), hit = catalogItem(dish), row = famRows.find((r) => same(r.slot, s.name) && r.key === key), pl = row ? placeOf(row) : null;
      const own: Item = rows.find((x) => x.key === key) ?? (row ? { name: row.name, key, kind: pl?.kind ?? p.kind, sub: pl?.sub ?? sub, family: true, idx: 0, row }
        : { name: hit?.item.name ?? dish.trim(), key, kind: p.kind, sub: sub ?? hit?.item.sub ?? null, family: true, idx: 0, ...(hit ? { catalog: true } : {}) });
      return noAgain.has(key) ? rows : [own, ...rows.filter((x) => x.key !== key)].map((x, i) => ({ ...x, idx: i }));
    }
    // A meal they said to suggest for: nothing of the catalog is theirs there, it is all new.
    if (suggestedAt(s)) return rows;
    const said = wordsOf(p.words ?? "").filter((x) => !FILLER.includes(x));
    const seen = new Set(rows.map((x) => x.key));
    const cat = catalogPool(s, p.kind, sub, uniq([...prefer, ...(sub ? [sub] : [])]), true, said).filter((x) => !seen.has(x.key));
    return [...rows, ...looseMarked(cat, p, said, rows.length > 0)].map((x, i) => ({ ...x, idx: i }));
  };
  /** The brand-new items of a kind part: the catalog's items of its kind (its sub-kind when given: an "etc." stays inside it)
   *  outside the family pool; never a staple's or an own kind's. */
  const newPool = (s: Slot, kind: string, sub: string | null, prefer: string[] = [], fam: Item[] = []): Item[] => {
    const mk = kindsOf(s).find((k) => sameKind(k.name, kind));
    if (mk?.own || mk?.staple) return [];
    const theirs = new Set(fam.map((x) => x.key));
    return catalogPool(s, kind, sub, prefer, false).filter((x) => !theirs.has(x.key));
  };
  /** The family's usual item of a staple kind at a slot: their dish of it had most at this slot, else any of theirs (never one of
   *  another person's own meal), else the catalog's first. */
  const stapleOf = (s: Slot, kind: string): string => {
    // Class 6: one person's own meal (an add-on, or a meal of named people) keeps its dishes; the family's meal never takes them.
    const rows = famRows.filter((r) => sameKind(placeOf(r)?.kind, kind) && usableAt(r, s));
    const hist = input.history.get(s.name.toLowerCase()) ?? [];
    const count = (k: string) => hist.filter((h) => h.dishes.some((x) => dishKey(x.dish) === k)).length;
    const here = rows.filter((r) => same(r.slot, s.name)).sort((a, b) => count(b.key) - count(a.key));
    if (here.length) return here[0].name;
    if (rows.length) return rows[0].name;
    return catalogKind(kind)?.items[0]?.name ?? kind;
  };
  const stapleItem = (s: Slot, kind: string): Item => { const n = stapleOf(s, kind); return { name: n, key: dishKey(n), kind, sub: null, family: true, idx: 0 }; };

  /** The family's bread or rice at a meal, the one had most first, else its plain plate's (roti): what a one-category lunch or
   *  dinner is eaten with. */
  const basesOf = (s: Slot): string[] => {
    const hist = input.history.get(s.name.toLowerCase()) ?? [];
    const count = (k: string) => hist.filter((h) => h.dishes.some((x) => dishKey(x.dish) === k)).length;
    const own = famRows.filter((r) => same(r.slot, s.name) && isBaseKind(placeOf(r)?.kind)).sort((a, b) => count(b.key) - count(a.key));
    return own.length ? uniq(own.map((r) => r.name)) : plainPlates(mealOf(s, input.slots)).flat().filter(isBaseKind).slice(0, 1).map((k) => stapleOf(s, k));
  };
  /** Does a shared lunch or dinner plate hold one category alone ("just sabzi", a dal by itself): every dish but a side is of
   *  one main kind that is no bread or rice of its own, and none holds a staple in its name ("rajma chawal"). Never breakfast. */
  const needsBase = (s: Slot, plate: Plate): boolean => {
    if (s.kind !== "main" || !LUNCH_DINNER.includes(mealOf(s, input.slots) ?? "")) return false;
    const mains = plate.filter((x) => catalogKind(x.kind ?? "")?.part !== "side");
    const kind = mains[0]?.kind;
    return !!kind && catalogKind(kind)?.part === "main" && !carriesBase(kind) && mains.every((x) => sameKind(x.kind, kind))
      && !mains.some((x) => CATALOG.kinds.some((b) => b.staple && holdsBase(x.name, x.kind, b.name, factsOf(w, s.name, x.name).tags)));
  };
  const isStaplePart = (s: Slot, p: TemplatePart) => isKindPart(p) && (!!kindsOf(s).find((k) => sameKind(k.name, p.kind))?.staple || !!catalogKind(p.kind)?.staple);
  /** A non-staple part's candidates: the family's items of it, and the brand-new variants (of the family's own sub-kinds first:
   *  the meal's, else those of their items). A linked part has none here (not filled yet). */
  const poolsOf = (s: Slot, p: TemplatePart) => {
    const kp = isKindPart(p) ? p : null;
    const kind = kp ? kp.kind : null;
    const sub = kp ? kp.sub ?? null : null;
    const mk = kind ? kindsOf(s).find((x) => sameKind(x.name, kind)) : undefined;
    const fam: Item[] = !kp
      ? !isItemsPart(p) ? [] : p.items.map((n, i) => { const r = rowAt(s.name, dishKey(n)); const pl = r ? placeOf(r) : null; return { name: n.trim(), key: dishKey(n), kind: pl?.kind ?? n, sub: pl?.sub ?? null, family: true, idx: i, row: r }; })
      : fillerParts.has(kp) ? [] : familyPool(s, kp, sub ? [] : mk?.subs ?? []);
    // A part whose words name one dish ("curd rice", "ragi dosa") has no new one of its kind: they named the dish.
    const neu: Item[] = !kp || mk?.own || !!wordsDish(s, kp) ? [] : newPool(s, kind!, sub, sub ? [] : mk?.subs?.length ? mk.subs : uniq(fam.map((x) => x.sub).filter((x): x is string => !!x)), fam);
    // A filler day of a meal (their plates leave it free) gets the kind's everyday dishes, never an uncommon one (U2: Oats upma;
    // N3: once the everyday Idli was planned a week before, the next week fell back to Rava, Oats and Ragi idli). The everyday
    // ones come back before any other.
    if (fillerParts.has(p) && kind) {
      const everyday = (x: Item) => catalogItem(x.name)?.item.tier === "everyday";
      const usual = catalogPool(s, kind, sub, [], true).filter(everyday);
      if (usual.length) return { kind, sub, fam: usual, neu: [], free: true };
    }
    return { kind, sub, fam, neu, free: fillerParts.has(p) };
  };
  /** The catalog items the family's category parts make theirs (lead's rule, 25 Nov), by dish key. */
  w.ownItems = new Set(shaped.filter((s) => !suggestedAt(s)).flatMap((s) => (s.templates ?? []).flatMap((t) => t.parts)
    .flatMap((p) => (isKindPart(p) && !partDish(s, p) && !isStaplePart(s, p) && !fillerParts.has(p) ? suggestable(p.kind, { sub: p.sub ?? null, cuisines: [...cuisines], child: childAt(s) }).map((it) => dishKey(it.name)) : []))));

  // ── The family's own words on a dish (its days, how often) at a meal ──
  // Owner rule 3: "the family's own words still limit". A day or count said of a dish they named (its library row) limits
  // every placement that stands for it at that meal: the dish itself, and an item put in a part whose every item of theirs is
  // held by such words (a new variant there stands for their dish too), and so the template that part is in. A template's
  // own words (its share, its days) choose its days below.
  type Limit = { row: LibraryDish; days: string[] | null; max: number | null };
  const limitOf = (r: LibraryDish): Limit | null => {
    const days = r.days?.length ? r.days : null;
    // "usually" and "daily" say how often at least, never a most.
    const range = r.frequency && r.frequency !== "daily" && r.frequency !== "usually" ? frequencyRange(r.frequency) : null;
    return days || range ? { row: r, days, max: range ? range[1] : null } : null;
  };
  /** A dish said once every so many weeks ("aloo gobi once every two weeks") had within that gap before a date, this week or before. */
  const tooSoon = (r: LibraryDish, date: string) => [...(pastDates.get(r.key) ?? []), ...(usedDates.get(r.key) ?? [])].some((d) => withinGap(r.frequency, d, date));
  /** The rows of the family's words at this meal that hold an item: its own named row there. A catalog item of a category
   *  part is free of any dish's words. */
  const wordsFor = (slot: string, it: Item): Limit[] =>
    it.catalog && !it.row ? [] : famRows.filter((r) => r.key === it.key && same(r.slot, slot)).map(limitOf).filter((x): x is Limit => !!x);
  /** A part's limits: the words that hold every item of the family's that fills it (a staple: its usual item); none when one
   *  of their items is free of such words. */
  const partLimits = (s: Slot, p: TemplatePart): Limit[] => {
    if (isLinkedPart(p)) return [];
    const items: Item[] = isStaplePart(s, p)
      ? [stapleItem(s, (p as { kind: string }).kind)]
      : poolsOf(s, p).fam;
    if (!items.length) return [];
    const out = new Map<string, Limit>();
    for (const it of items) { const ls = wordsFor(s.name, it); if (!ls.length) return []; for (const l of ls) out.set(l.row.key, l); }
    return [...out.values()];
  };
  // Class 2 (lead, 26 Nov: "uthappam sometimes" is 2–3 uthappam a week in all): a count said of a dish holds across the day's
  // meals. Each meal keeps its own count, and all the meals where the family said a count of it share the most they said
  // ("kadhi sometimes" at lunch and "khichdi and kadhi twice a week" at dinner: at most 3 kadhi days in all). A meal where the
  // family has the dish with no such words is free of them (no row of words there, nothing counted).
  /** The most days a week the family's words allow a dish (by its key) at any meal; Infinity when none says. */
  const mostOf = (key: string): number => {
    const ms = famRows.filter((r) => r.key === key).map((r) => limitOf(r)?.max).filter((x): x is number => x != null);
    return ms.length ? Math.max(...ms) : Infinity;
  };
  const usesOf = (uses: Map<string, Set<string>>, k: string, date: string) => [...(uses.get(k) ?? [])].filter((x) => x !== date).length;
  /** Do a row's words still allow it at this meal on a date: its days, its count at this meal, and the count across the meals. */
  const wordsAllow = (slot: string, l: Limit, date: string, uses: Map<string, Set<string>>) => (!l.days || l.days.includes(weekdayOf(date))) && !tooSoon(l.row, date)
    && (l.max == null || (usesOf(uses, `${slot.toLowerCase()}|${l.row.key}`, date) < l.max && usesOf(uses, `*|${l.row.key}`, date) < mostOf(l.row.key)));
  /** The words of a part that still allow it on a date; null when none does. `uses`: the dates each row's words were used, by
   *  slot|row key at its meal and *|row key across the meals. */
  const openLimit = (slot: string, lims: Limit[], date: string, uses: Map<string, Set<string>>): Limit | null =>
    lims.find((l) => wordsAllow(slot, l, date, uses)) ?? null;
  const markLimit = (slot: string, l: Limit, date: string, uses: Map<string, Set<string>>) => {
    for (const k of [`${slot.toLowerCase()}|${l.row.key}`, `*|${l.row.key}`]) uses.set(k, (uses.get(k) ?? new Set()).add(date));
  };
  /** The family's worded row that holds an item at a meal: the item's own row (at this meal, else at another: a dish they spoke
   *  of elsewhere keeps its words). */
  const saidRowsAt = (slot: string, it: Item): Limit[] => {
    if (!it.family || (it.catalog && !it.row)) return [];
    const r = rowAt(slot, it.key);
    const l = r ? limitOf(r) : null;
    return l ? [l] : [];
  };
  const limitUse = new Map<string, Set<string>>();   // as filled
  const planUse = new Map<string, Set<string>>();    // as templates are given, every meal together
  // The week's fixed days count for the family's words too.
  for (const d of days.filter((x) => x.fixed && !x.skip)) for (const x of d.dishes) {
    const r = rowAt(d.slot, dishKey(x));
    const l = r ? limitOf(r) : null;
    if (l) { markLimit(d.slot, l, d.date, limitUse); markLimit(d.slot, l, d.date, planUse); }
  }

  // ── The cooks' visits (§9.3) ──
  const visits = input.visits ?? [];
  /** The meals a slot's linked parts link to (lower case). */
  const linkSources = (s: Slot): string[] => uniq((s.templates ?? []).flatMap((t) => t.parts).filter(isLinkedPart).map((p) => p.from.toLowerCase()));
  /** Is a slot cooked in a visit: one of its meals, an add-on of one, or a box linked to one. */
  const inVisit = (v: Visit, slot: string): boolean => {
    const x = slotByKey.get(slot.toLowerCase());
    if (!x) return false;
    const of = (n: string) => v.meals.some((m) => same(m, n));
    return of(x.name) || (!!x.addon_of && of(x.addon_of)) || linkSources(x).some(of);
  };
  const visitsAt = (slot: string, date: string) => visits.filter((v) => v.days.includes(weekdayOf(date)) && inVisit(v, slot));
  const inFree = (v: Visit, slot: string) => (v.free ?? []).some((m) => same(m, slot));
  // Owner decision OD6 (26 Nov): a cook's visit cap counts the dishes she COOKS. Not counted: a staple (rice, roti, plain paratha,
  // curd: a staple kind), a simple extra that needs no cooking (boiled eggs, salad, fruit: the catalog's `capFree` items and kinds),
  // and, in an `extras` add-on only, a family's own dish the catalog does not know ("4 eggs": a simple extra); a catalogued cooked
  // dish there (Egg bhurji) counts. A linked dish counts once, as the other meal's. Judged by the dish's saved place or catalog
  // facts, never by matching its words; elsewhere a dish with no catalog facts counts as cooked.
  const capFreeItem = (name: string, extras = false): boolean => {
    const row = library.find((r) => r.key === dishKey(name));
    const hit = catalogItem(row?.catalog_item ?? name);
    return hit ? !!hit.item.capFree || !!hit.kind.staple : extras && !row?.kind;
  };
  // A kind part is free only when EVERY item of the kind is (Salad; not Fruit: its custard is cooked).
  const capFreeKind = (kind: string | null | undefined): boolean => { const k = kind ? catalogKind(kind) : null; return !!k && k.items.length > 0 && k.items.every((i) => i.capFree); };
  /** The parts a template has the cook make: every part but a linked one, a staple one, or a no-cook one. */
  const cookedParts = (t: MealTemplate, s: Slot) => t.parts.filter((p) => !isLinkedPart(p) && !(isKindPart(p) && (!!catalogKind(p.kind)?.staple || !!kindsOf(s).find((k) => sameKind(k.name, p.kind))?.staple || capFreeKind(p.kind)))
    && !(isItemsPart(p) && p.items.length > 0 && p.items.every((n) => capFreeItem(n, s.extras))));
  /** Does a dish of a slot need cooking by the cook: not a staple or a no-cook item or kind (by its place), nor an extras add-on's dish the catalog does not know. */
  const needsCook = (slotName: string, dish: string): boolean => {
    const extras = !!slotByKey.get(slotName.toLowerCase())?.extras;
    if (isStapleAt(w, slotName, dish)) return false;
    const pl = placeOfDish(w, slotName, dish);
    if (pl.kind && catalogKind(pl.kind)?.staple) return false;   // a catalog item of a staple kind (Curd, Rice) the library does not hold
    if (extras && !pl.item && !pl.kind) return false;   // the family's own simple extra ("4 eggs")
    return !(pl.item ? !!catalogItem(pl.item)?.item.capFree : capFreeKind(pl.kind)) && !(pl.item === null && capFreeItem(dish));
  };
  const visitLoad = new Map<string, number>();   // visit index|date → dishes of the templates given so far
  const loadOf = (v: Visit, date: string) => visitLoad.get(`${visits.indexOf(v)}|${date}`) ?? 0;
  /** The distinct dishes a visit has the cook make on a date as planned so far: none of a free meal's (made then anyway). */
  const visitDishes = (v: Visit, date: string): Set<string> => {
    const on = days.filter((x) => x.date === date && !x.skip);
    const free = new Set(on.filter((x) => inFree(v, x.slot)).flatMap((x) => x.dishes.map(dishKey)));
    return new Set(on.filter((x) => inVisit(v, x.slot)).flatMap((x) => x.dishes.filter((n) => needsCook(x.slot, n)).map(dishKey)).filter((k) => !free.has(k)));
  };

  // ── Templates for each slot's days ──
  const tplOf = new Map<string, number>();   // slotDayKey → template index
  /** An add-on's days left without its dish (said only now and then): its person eats the family's meal, unless that cannot feed them. */
  const spareAddon = new Set<string>();
  /** Each slot's templates' capped foods, by template. */
  const tplFoods = new Map(shaped.map((s) => [s.name.toLowerCase(), (s.templates ?? []).map((t) => templateFoods(t).filter((f) => capped.has(f)))]));
  /** The days a capped food comes: had or placed at any meal, or brought by a template given to a slot-day. */
  const foodDates = (f: string) => new Set([...[...foodsOn].flatMap(([date, fs]) => (fs.has(f) ? [date] : [])),
    ...planned.flatMap((d) => { const i = tplOf.get(slotDayKey(d.date, d.slot)); return i !== undefined && tplFoods.get(d.slot.toLowerCase())![i].includes(f) ? [d.date] : []; })]);
  /** How many of some foods are capped with their week full on a date: another day of them is too many (FOOD_WEEK_DAYS). */
  const fullFoods = (foods: readonly string[], date: string) => foods.filter((f) => capped.has(f) && weekFull(foodDates(f), date, foodDays(f))).length;
  /** How many of some capped foods come the day before, that day or the day after. */
  const nearFoods = (foods: readonly string[], date: string) => foods.filter((f) => { const ds = foodDates(f); return [-1, 0, 1].some((k) => ds.has(addDays(date, k))); }).length;
  const fillDates = new Set(days.map((d) => d.date));
  /** A base (rice, a bread) the family said how often of on every plate of it at the home's shared meals ("rice maybe once a
   *  week"): its days across all those meals, both of a day counted, are at most the most they said (O8). Shares only. */
  const baseKinds = (t: MealTemplate) => t.parts.flatMap((p) => (isKindPart(p) && isBaseKind(p.kind) ? [norm(p.kind)] : []));
  const mainSlots = shaped.filter((x) => x.kind === "main" && x.templates?.length);
  const baseBudget = new Map<string, number>();
  for (const k of uniq(mainSlots.flatMap((x) => x.templates!.flatMap(baseKinds)))) {
    const plates = mainSlots.flatMap((x) => x.templates!.filter((t) => baseKinds(t).includes(k)));
    // Every plate with it says a count a week; one without (a usual plate of it, or none said) leaves it free.
    const counts = plates.map((t) => (t.share && !["usually", "daily"].includes(t.share) ? frequencyRange(t.share)?.[1] ?? null : null));
    if (counts.every((n) => n !== null)) baseBudget.set(k, Math.max(1, ...(counts as number[])));
  }
  /** The days of the week of `date` a base comes at a shared meal, by the templates given so far. */
  const baseDays = (k: string, date: string) => { const monday = mondayOf(date);
    return new Set(planned.filter((d) => mondayOf(d.date) === monday && mainSlots.some((x) => same(x.name, d.slot))).flatMap((d) => {
      const x = mainSlots.find((y) => same(y.name, d.slot))!, i = tplOf.get(slotDayKey(d.date, d.slot));
      return i !== undefined && baseKinds(x.templates![i]).includes(k) ? [d.date] : []; })); };
  /** Would this template bring a base past what the family said: another day of it that week, or a second meal of it that day. */
  const baseOver = (s: Slot, t: MealTemplate, date: string) => s.kind === "main" && baseKinds(t).some((k) => {
    const n = baseBudget.get(k);
    if (n === undefined) return false;
    const ds = baseDays(k, date);
    const over = ds.has(date) || ds.size >= n;
    const key = `${date}|${s.name}|${k}`;
    if (over && !baseTold.has(key)) { baseTold.add(key); ruleImpact({ stage: "plan", rule: "fillWeek.baseBudget", quote: `${date} ${s.name}`, before: `${k} plate`, after: null, effect: "dropped" }); }
    return over;
  });
  const baseTold = new Set<string>();
  /** The kinds of dish a template brings, its staples left out. */
  const dishKinds = (s: Slot, t: MealTemplate) => t.parts.flatMap((p) => (isKindPart(p) && !isStaplePart(s, p) ? [norm(p.kind)] : []));
  /** The kinds of dish given to a slot-day so far. */
  const kindsGiven = (date: string, s: Slot) => { const i = tplOf.get(slotDayKey(date, s.name)); return i === undefined ? [] : dishKinds(s, s.templates![i]); };
  /** The dishes a template adds to a visit's load on a date: its cooked parts, but for a box or add-on none of a kind the
   *  visit's other meals or its free ones have that day (it can take their dish: idli at breakfast and in the tiffin is one). */
  const cookedIn = (v: Visit, t: MealTemplate, s: Slot, date: string) => {
    const shared = s.kind === "main" ? [] : shaped.filter((o) => o !== s && (inVisit(v, o.name) || inFree(v, o.name))).flatMap((o) => kindsGiven(date, o));
    return cookedParts(t, s).filter((p) => !(isKindPart(p) && shared.includes(norm(p.kind)))).length;
  };
  const pinsOf = new Map<string, LibraryDish[]>();
  const holds = (t: MealTemplate, r: LibraryDish) => t.parts.some((p) => (isItemsPart(p) ? p.items.some((x) => dishKey(x) === r.key)
    : isLinkedPart(p) ? false : sameKind(p.kind, placeOf(r)?.kind) && (!p.sub || sameKind(p.sub, placeOf(r)?.sub))));
  /** The templates given to a date's other meals so far. */
  const dayTemplates = (date: string, s: Slot) => shaped.flatMap((o) => { const i = o === s ? undefined : tplOf.get(slotDayKey(date, o.name)); return i === undefined ? [] : [{ slot: o, template: o.templates![i] }]; });
  /** A template kept to days ("bread omelette on Sundays") comes only on them. */
  const onDay = (t: MealTemplate, date: string) => (t.days?.length ? (t.days as string[]).includes(weekdayOf(date)) : !ownDayOnly(t, date));
  /** An add-on on a day its main meal is not cooked (eaten out, ordered in) has only its own dish of that weekday, when it has
   *  one ("oats for dad on Sunday", the day they order in): never its everyday plate cooked for one person. */
  const ownDayOnly = (t: MealTemplate, date: string): boolean => {
    const s = shaped.find((x) => x.templates?.includes(t));
    if (s?.kind !== "addon" || !s.addon_of || !(s.templates ?? []).some((x) => (x.days as string[] | undefined)?.includes(weekdayOf(date)))) return false;
    return !!days.find((x) => x.date === date && same(x.slot, s.addon_of!))?.skip;
  };
  /** Does a planned plate hold a template's parts: a dish of each category (its sub-kind when named; a bread or rice also in a
   *  dish's name, "Rajma chawal"), each family word's dish. */
  const plateFits = (s: Slot, t: MealTemplate, dishes: readonly string[]) => t.parts.every((p) => isLinkedPart(p) ? true : isItemsPart(p) ? p.items.some((x) => dishes.some((n) => dishKey(n) === dishKey(x)))
    : dishes.some((n) => { const pl = placeOfDish(w, s.name, n); return (sameKind(pl.kind, p.kind) && (!p.sub || sameKind(pl.sub, p.sub))) || (isStaplePart(s, p) && nameSays(n, p.kind)); }));
  /** How many of the week's days planned before (a setup's plan in two parts: Monday to Wednesday, then the rest) each template
   *  was had on, by the fullest it fits: a share said as a count of the week is what they leave of it (owner, 29 Nov: rice once a
   *  week came on Monday and again on Thursday). */
  const weekHad = (s: Slot, ts: MealTemplate[], mine: PlanDay[]): number[] => {
    const monday = mondayOf(mine[0].date), out = ts.map(() => 0);
    for (const d of days.filter((x) => x.fixed && !x.skip && same(x.slot, s.name) && x.dishes.length && mondayOf(x.date) === monday && !mine.some((m) => m.date === x.date))) {
      const best = ts.map((t, i) => (plateFits(s, t, d.dishes) ? i : -1)).filter((i) => i >= 0).sort((a, b) => ts[b].parts.length - ts[a].parts.length)[0];
      if (best !== undefined) out[best]++;
    }
    return out;
  };
  // The meals in their order of the day, so a visit's later meal sees what its earlier ones were given.
  for (const s of [...shaped].sort((a, b) => a.order - b.order)) {
    const ts = s.templates ?? [];
    const mine = planned.filter((d) => same(d.slot, s.name)).sort((a, b) => a.date.localeCompare(b.date));
    if (!ts.length || !mine.length) continue;
    // Each template's limited parts (the family's words above), and the week's uses of those words as templates are given.
    const tplLimits = ts.map((t) => t.parts.map((p) => partLimits(s, p)).filter((ls) => ls.length));
    // A template no one at the table could eat that day (an egg breakfast while the visitors who keep eggs off the table stay)
    // gives its turn to a day it can have.
    const eatable = new Map<string, boolean>();
    const someoneEats = (i: number, date: string) => {
      const key = `${i}|${date}`, d = mine.find((x) => x.date === date);
      if (!d?.people.length) return true;
      if (!eatable.has(key)) eatable.set(key, ts[i].parts.every((p) => isLinkedPart(p) || isStaplePart(s, p) || (() => {
        const { fam, neu } = poolsOf(s, p);
        return [...fam, ...neu].some((it) => excluded(d, d.people, it.name).length < d.people.length);
      })()));
      return eatable.get(key)!;
    };
    const allowed = (i: number, date: string) => onDay(ts[i], date) && tplLimits[i].every((ls) => !!openLimit(s.name, ls, date, planUse)) && someoneEats(i, date)
      && !baseOver(s, ts[i], date);
    const mark = (i: number, date: string) => { for (const ls of tplLimits[i]) { const l = openLimit(s.name, ls, date, planUse); if (l) markLimit(s.name, l, date, planUse); } };
    // A template kept to days, or made for a dish kept to days ("pongal on Sundays": a part whose every item is held to days),
    // comes only on those days; the week's other days are spread over the rest.
    const pinnedOnly = ts.map((t, i) => !!t.days?.length || tplLimits[i].some((ls) => ls.every((l) => !!l.days)) || t.parts.some((p) => {
      if (isStaplePart(s, p) || isLinkedPart(p)) return false;
      const { fam } = poolsOf(s, p);
      return fam.length > 0 && fam.every((x) => !!x.row?.days?.length);
    }));
    const free = ts.map((_, i) => i).filter((i) => !pinnedOnly[i]);
    // When each template was last had: the latest of the dishes it names that its phrase's other templates do not name, or of its
    // capped food (paneer in a sabzi was the paneer plate's turn too).
    const foods = tplFoods.get(s.name.toLowerCase())!;
    const named = ts.map((t) => new Set(t.parts.flatMap((p) => (isItemsPart(p) ? p.items : isKindPart(p) && p.dish ? [p.dish] : []).map(dishKey))));
    const phrase = (t: MealTemplate) => (t.share && t.said ? `${t.share}|${norm(t.said)}` : null);
    const lastHad = ts.map((t, i) => {
      const mates = ts.flatMap((u, j) => (j !== i && phrase(t) && phrase(u) === phrase(t) ? [named[j]] : []));
      const own = [...named[i]].filter((k) => !mates.length || !mates.every((m) => m.has(k)));
      const latest = (a: string, l: string) => (l > a ? l : a);
      return foods[i].reduce((a, f) => [...foodDates(f)].reduce(latest, a), own.reduce((a, k) => latest(a, (lastUsed.get(k) ?? "").slice(0, 10)), ""));
    });
    const had = weekHad(s, ts, mine);
    let left = free.length && free.length < ts.length
      ? (() => { const c = templateCounts(free.map((i) => ts[i]), mine.length, free.map((i) => lastHad[i]), mine[0]?.date, free.map((i) => had[i])), out = ts.map(() => 0); free.forEach((i, j) => { out[i] = c[j]; }); return out; })()
      : templateCounts(ts, mine.length, lastHad, mine[0]?.date, had);
    // A template whose part is held to a count ("chapati and a kurma twice a week") comes at most that often; its other days go
    // to the templates free of such words.
    const most = tplLimits.map((parts) => Math.min(Infinity, ...parts.map((ls) => (ls.every((l) => l.max != null) ? ls.reduce((n, l) => n + l.max!, 0) : Infinity))));
    const open = free.filter((i) => most[i] === Infinity);
    for (const i of free) {
      if (left[i] <= most[i] || !open.length || open.includes(i)) continue;
      for (let x = left[i] - most[i], j = 0; x > 0; x--, j++) { left[open[j % open.length]]++; left[i]--; }
    }
    // A capped food's templates have no more days than its share of the week (FOOD_WEEK_DAYS of 7), less the days the meals given
    // before this one bring it; their other days go to the templates of no capped food.
    const share = (f: string) => Math.min(mine.length, Math.ceil((foodDays(f) * mine.length) / 7));
    const budget = new Map(uniq(foods.flat()).map((f) => [f, Math.max(0, share(f) - [...foodDates(f)].filter((x) => fillDates.has(x)).length)]));
    left = keepFoodShare(left, foods, budget, free.filter((i) => !foods[i].length && most[i] === Infinity));
    // A worded share kept to fewer than RECENCY_DAYS of the week's days ("on saturdays we make egg curry sometimes") comes by
    // recency, never by count: a count of one day rounds to every week. "sometimes"/"rarely": not when it was had on its last
    // day before; "usually": not when it was had on each of its last 2 days. Its skipped days go to the other templates.
    const byRecency = ts.map((t) => !!t.days?.length && !!t.share && t.share in RECENCY_BACK && mine.filter((d) => onDay(t, d.date)).length < RECENCY_DAYS);
    for (let i = 0; i < ts.length; i++) if (byRecency[i]) left[i] = 0;
    const hadTpl = (i: number, date: string) => tplOf.get(slotDayKey(date, s.name)) === i || (named[i].size > 0 && [...hadOn(date)].some((k) => named[i].has(k)));
    const due = (i: number, date: string) => {
      const back = RECENCY_BACK[ts[i].share as keyof typeof RECENCY_BACK], prev: string[] = [];
      for (let k = 1; prev.length < back && k <= 7 * (back + 1); k++) { const x = addDays(date, -k); if (onDay(ts[i], x)) prev.push(x); }
      return prev.length < back || !prev.every((x) => hadTpl(i, x));
    };
    const weight = [...left];
    // A pinned dish's day takes the template that holds it; a template kept to days takes its days (its share of them).
    const keptTpl = ts.map((t, i) => (t.days?.length ? i : -1)).filter((i) => i >= 0);
    // Its share of its days in the whole week, less the days of the week planned before it had it (Z2: "sometimes sandwich on
    // weekdays" planned 3 days at a time gave sandwiches on 5 of 7 mornings): a "sometimes" one comes a day or two a week.
    const weekOnDays = (t: MealTemplate) => (t.days?.length ?? 7);
    const keptLeft = new Map(keptTpl.map((i) => [i, ts[i].share && !byRecency[i]
      ? Math.min(mine.filter((d) => onDay(ts[i], d.date)).length, Math.max(0, (shareDays(ts[i].share ?? null, weekOnDays(ts[i])) ?? 0) - (had[i] ?? 0))) : Infinity]));
    /** Does a template take a cook's visit that day past her limit (§9.3): 1 when it does. */
    const over = (i: number, date: string) => Number(visitsAt(s.name, date).some((v) => loadOf(v, date) + cookedIn(v, ts[i], s, date) > v.cap));
    for (const d of mine) {
      const pins = famRows.filter((r) => same(r.slot, s.name) && r.days?.includes(weekdayOf(d.date)));
      if (pins.length) pinsOf.set(slotDayKey(d.date, s.name), pins);
      let i = pins.length ? ts.findIndex((t) => onDay(t, d.date) && holds(t, pins[0])) : -1;
      if (i < 0) {
        // Of the templates kept to the day, one that keeps the cook's limit first.
        const fits = keptTpl.filter((j) => onDay(ts[j], d.date) && (keptLeft.get(j) ?? 0) > 0 && allowed(j, d.date) && (!byRecency[j] || due(j, d.date)));
        i = fits.find((j) => !over(j, d.date)) ?? fits[0] ?? -1;
      }
      if (i < 0) continue;
      if (keptLeft.has(i)) keptLeft.set(i, keptLeft.get(i)! - 1);
      tplOf.set(slotDayKey(d.date, s.name), i);
      mark(i, d.date);
      if (left[i] > 0) left[i]--;
      else { const j = left.indexOf(Math.max(...left)); if (left[j] > 0) left[j]--; }
    }
    // The rest by their counts (a smooth weighted round), never one the family's words keep from that day. Variety first: a
    // template had within REPEAT_GAP days of the day (the nearer, the later it comes), then one sharing a kind of dish with a
    // plate there or at another meal that day or the next or previous, come last. One the family has more often than that
    // keeps off only the next and previous day.
    const gapOf = ts.map((t) => (comesOften(t.share) ? 1 : REPEAT_GAP));
    const around = (date: string, gap: number) => Array.from({ length: gap }, (_, k) => [addDays(date, -k - 1), addDays(date, k + 1)]);
    /** How near the template was had to the day: 0 when not within its gap, its gap for the next or previous day. */
    const repeatNear = (i: number, date: string) => {
      const k = around(date, gapOf[i]).findIndex((xs) => xs.some((x) => hadTpl(i, x)));
      return k < 0 ? 0 : gapOf[i] - k;
    };
    /** The plates within the template's gap at this meal, and at the other meals that day and the next and previous, that share
     *  a kind of dish with it. */
    const kindsNear = (i: number, date: string) => {
      if (gapOf[i] === 1) return 0;
      const mine = dishKinds(s, ts[i]);
      const shares = (ks: string[]) => ks.some((k) => mine.includes(k));
      const here = around(date, gapOf[i]).flat().filter((x) => shares(kindsGiven(x, s))).length;
      const others = shaped.filter((o) => o !== s && o.templates?.length);
      return here + [addDays(date, -1), date, addDays(date, 1)].reduce((n, x) => n + others.filter((o) => shares(kindsGiven(x, o))).length, 0);
    };
    const cur = ts.map(() => 0);
    // A person's own dish beside the family's meal said only now and then ("curd rice when he's tired", C1): on its share of the
    // days, the others none (they eat the family's meal). Never its every day.
    // Its share is the week's (K3, round 15: a plan of 3 days then one of 4 gave it 3 days, two of them running): the days of the
    // week it already has count, and it never comes the day before or after one.
    const hadDays = days.filter((x) => x.fixed && same(x.slot, s.name) && !x.skip && x.dishes.length).map((x) => x.date);
    const weekShare = addonShare(s, ts, 7);
    const addonDays = weekShare === null ? null : Math.max(0, weekShare - hadDays.length);
    const open0 = mine.filter((d) => !tplOf.has(slotDayKey(d.date, s.name)) && (weekShare === null || !hadDays.some((h) => h === addDays(d.date, -1) || h === addDays(d.date, 1))));
    const addonWant = addonDays === null ? open0.length : Math.min(addonDays, Math.max(0, addonDays - (mine.length - mine.filter((d) => !tplOf.has(slotDayKey(d.date, s.name))).length)));
    // Spread over the week, never two days running.
    const spread = (xs: typeof open0, n: number) => { const out: typeof open0 = []; for (const x of xs) if (out.length < n && !out.some((y) => y.date === addDays(x.date, -1) || y.date === addDays(x.date, 1))) out.push(x); return out; };
    const addonOn = addonDays === null ? new Set(open0.map((d) => d.date)) : new Set(spread(Array.from({ length: Math.min(addonWant, open0.length) }, (_, j) => open0[Math.floor(((j + 0.5) * open0.length) / Math.max(1, addonWant))]).concat(open0), Math.min(addonWant, open0.length)).map((d) => d.date));
    // An own meal of one whole dish (curd rice when he's tired) is their meal those days: they are not at the family's too (K1).
    if (s.kind === "addon" && ts.length && ts.every((t) => t.parts.length === 1 && isKindPart(t.parts[0]) && catalogKind((t.parts[0] as KindPart).kind)?.part === "complete"))
      for (const date of addonOn) { const m = days.find((x) => x.date === date && !x.fixed && same(x.slot, s.addon_of ?? "")); if (m) { const before = m.people.length; m.people = m.people.filter((p) => !s.usual_people.some((u) => same(u, p)));
        if (m.people.length < before) ruleImpact({ stage: "plan", rule: "invariant.oneMeal", quote: `${date} ${m.slot}`, before: s.usual_people, after: `at ${s.name}`, effect: "changed" }); } }
    for (const d of mine) {
      const k = slotDayKey(d.date, s.name);
      if (tplOf.has(k)) continue;
      if (!addonOn.has(d.date)) { spareAddon.add(k); ruleImpact({ stage: "plan", rule: "fillWeek.addonShare", quote: `${d.date} ${s.name}`, before: "its own dish", after: null, effect: "dropped" }); continue; }
      let cand = ts.map((_, i) => i).filter((i) => left[i] > 0 && allowed(i, d.date));
      if (!cand.length) cand = ts.map((_, i) => i).filter((i) => allowed(i, d.date) && !pinnedOnly[i]);
      if (!cand.length) cand = ts.map((_, i) => i).filter((i) => left[i] > 0 && onDay(ts[i], d.date));
      if (!cand.length) { const any = [ts.findIndex((t, i) => onDay(t, d.date) && !byRecency[i]), ts.findIndex((t) => onDay(t, d.date))].find((x) => x >= 0) ?? -1; if (any >= 0) tplOf.set(k, any); else res.log.push(`${weekdayOf(d.date)} ${s.name}: no template for that day`); continue; }
      for (const i of cand) cur[i] += weight[i];
      const total = cand.reduce((n, i) => n + weight[i], 0);
      // A template that can have fewer of the days left (an egg breakfast before the visitors come) takes its turn first.
      const daysLeft = (i: number) => mine.filter((x) => x.date >= d.date && !tplOf.has(slotDayKey(x.date, s.name)) && allowed(i, x.date)).length;
      // One whose capped food's week is full, then one whose capped food comes the day before, that day or the day after, come
      // after one that is neither.
      // A template that keeps the cook's visit within her limit that day comes before one that does not (§9.3).
      const byTurn = (a: number, b: number) => over(a, d.date) - over(b, d.date) || fullFoods(foods[a], d.date) - fullFoods(foods[b], d.date)
        || nearFoods(foods[a], d.date) - nearFoods(foods[b], d.date) || repeatNear(a, d.date) - repeatNear(b, d.date)
        || kindsNear(a, d.date) - kindsNear(b, d.date) || Number(left[b] > 0 && daysLeft(b) <= left[b]) - Number(left[a] > 0 && daysLeft(a) <= left[a]) || cur[b] - cur[a] || a - b;
      // The cook's limit is the family's word: when no template whose turn it is keeps it, another of the meal's that does
      // comes before its turn. The meal score picks among those that keep it, when any does.
      const keeps = (is: number[]) => is.filter((i) => !over(i, d.date));
      const within = keeps(cand).length ? keeps(cand) : keeps(ts.map((_, i) => i).filter((i) => allowed(i, d.date) && !pinnedOnly[i]));
      const ordered = (within.length ? within : cand).sort(byTurn);
      const chosen = input.chooseTemplate?.({ slot: s, date: d.date, candidates: ordered, day: dayTemplates(d.date, s) });
      const pick = chosen !== undefined && ordered.includes(chosen) ? chosen : ordered[0];
      cur[pick] -= total;
      if (left[pick] > 0) left[pick]--;
      tplOf.set(k, pick);
      mark(pick, d.date);
    }
    for (const d of mine) {
      const i = tplOf.get(slotDayKey(d.date, s.name));
      if (i !== undefined) for (const v of visitsAt(s.name, d.date)) visitLoad.set(`${visits.indexOf(v)}|${d.date}`, loadOf(v, d.date) + cookedIn(v, ts[i], s, d.date));
    }
  }
  /** Each slot-day's template as first given (before a day's own change: a wet sabzi's roll day, a template that cannot fill). */
  const firstTpl = new Map(tplOf);

  // OWN_SHARE: the week's non-staple places, of which at most the rest are new.
  let places = 0;
  for (const d of planned) {
    const s = shapeOf(d.slot), i = tplOf.get(slotDayKey(d.date, d.slot));
    if (i !== undefined) places += s.templates![i].parts.filter((p) => !isStaplePart(s, p) && !isLinkedPart(p)).length;
  }
  const newMax = Math.floor(places * (1 - OWN_SHARE));
  let newCount = 0;
  const distinctNew = new Set<string>();
  const newOnDay = new Map<string, number>();

  // ── Choosing an item ──
  type Opts = { repeat: boolean; next: boolean; zero: boolean };
  /** `free`: new items of a sparse meal's filler part, which the family's week needs (no new-dish budget). */
  type Step = { items: Item[]; isNew: boolean; share: boolean; free?: boolean } & Opts;
  // Another item before a `not_for` (contract rule 6): every step where everyone can eat it first, then those where someone
  // cannot (they get their own item for that part); a brand-new variant past OWN_SHARE, and one of theirs again on the next
  // day, last.
  const stepsFor = (all: Item[], neu: Item[], free = false): Step[] => {
    // Their own and everyday items, a repeat of them too, before an uncommon catalog item of their word (T3).
    const fam = all.filter((x) => !x.loose), loose = all.filter((x) => x.loose);
    const ahead: Step[] = loose.length ? [{ items: fam, isNew: false, share: false, repeat: true, next: false, zero: true }] : [];
    return [...stepsOf(fam.length ? fam : all, neu, free, ahead), ...(loose.length && fam.length ? stepsOf(all, neu, free, []) : [])];
  };
  const stepsOf = (fam: Item[], neu: Item[], free: boolean, ahead: Step[]): Step[] => [
    { items: fam, isNew: false, share: false, repeat: false, next: false, zero: true }, ...ahead,
    { items: neu, isNew: true, share: true, free, repeat: false, next: false, zero: true },
    { items: fam, isNew: false, share: false, repeat: true, next: false, zero: true },
    { items: fam, isNew: false, share: false, repeat: false, next: false, zero: false },
    { items: neu, isNew: true, share: true, free, repeat: false, next: false, zero: false },
    { items: fam, isNew: false, share: false, repeat: true, next: false, zero: false },
    { items: neu, isNew: true, share: false, free, repeat: false, next: false, zero: false },
    { items: fam, isNew: false, share: false, repeat: true, next: true, zero: false },
  ];
  /** One person's own meal (Nana's ragi dosa or oats) has their own dishes again before anything new: its steps with the
   *  family's repeat ahead of the first new one. */
  const ownFirst = (s: Slot, steps: Step[]): Step[] => {
    if (s.kind === "main" || !s.usual_people.length) return steps;
    const again = steps.findIndex((st) => !st.isNew && st.repeat && !st.next), first = steps.findIndex((st) => st.isNew);
    return again > first && first >= 0 ? [...steps.slice(0, first), steps[again], ...steps.slice(first).filter((_, i) => i + first !== again)] : steps;
  };
  /** `for`: only for these people (a swap's item); `linked`: the linked meal's item. */
  type Plate = { name: string; key: string; part: number; staple: boolean; isNew: boolean; kind: string | null; sub: string | null; for: string[]; linked: boolean }[];
  const newAllowed = (d: PlanDay, share: boolean, feeding: boolean) => {
    if (d.new_dishes_allowed === 0) return false;
    if (d.new_dishes_allowed != null && (newOnDay.get(slotDayKey(d.date, d.slot)) ?? 0) >= d.new_dishes_allowed) return false;
    if (feeding) return true;
    // A meal they said to suggest for is all new by their word: the weekly cap (its default included) does not hold there.
    if (input.newCap != null && distinctNew.size >= input.newCap && !suggestedAt({ name: d.slot })) return false;
    return !share || newCount < newMax;
  };
  /** May an item go on this plate today: not on it already, not on the day the plan is made when it needs the night before, within the family's own words for it (its days, how often), not
   *  at another meal today, not yesterday (unless `next`), not had this week (unless `repeat`). */
  const fits = (s: Slot, d: PlanDay, plate: Plate, it: Item, o: Opts, loose = false): boolean => {
    if (plate.some((x) => x.key === it.key)) return false;
    if (noAgain.has(it.key)) return false;
    if (d.not?.some((x) => dishKey(x) === it.key)) return false;
    const row = it.family ? rowAt(s.name, it.key) : undefined;
    if (input.today && d.date <= input.today && prepOf({ name: it.name, ...(row ?? it.row) })) return false;
    if (row?.days?.length && !row.days.includes(weekdayOf(d.date))) return false;
    // The family's words on it (its own row's): their count at this meal and across the meals (class 2).
    if (!loose && saidRowsAt(s.name, it).some((l) => l.max != null && !wordsAllow(s.name, { ...l, days: null }, d.date, limitUse))) return false;
    if (loose) return true;
    if (s.kind !== "addon" && hadOn(d.date, s.name).has(it.key)) return false;
    // An add-on's dish had at another meal that day comes only after another fits (round 13: curd rice in the tiffin, at
    // lunch and at his own dinner on one day).
    if (s.kind === "addon" && !o.repeat && hadOn(d.date, s.name).has(it.key)) return false;
    if (!o.next && hadOn(addDays(d.date, -1)).has(it.key)) return false;
    if (!o.repeat && usedDates.get(it.key)?.size) return false;
    // Nor one had in the last few days before the week (W3: a re-plan of Monday next to last week's days); further back the
    // least recently had comes first (lastUsed).
    if (!o.repeat && s.kind !== "addon" && (pastDates.get(it.key) ?? []).some((p) => p >= addDays(d.date, -REPEAT_GAP))) return false;
    // An add-on's dish the family said how often of comes back the next day only when they have it every day or most days
    // (class 5: "milk every day" at her own dinner is there every day, whatever kind of meal it is).
    if (o.next && s.kind === "addon" && ((row?.frequency && row.frequency !== "daily" && row.frequency !== "usually") || row?.days?.length) && hadOn(addDays(d.date, -1)).has(it.key)) return false;
    return true;
  };
  /** An item's main foods by where it would sit. */
  const foodsOf = (s: Slot, it: Item) => { const pl = placeOfItem(s, it); return mainFoods(it.name, pl?.item, pl ?? it); };
  /** The best item of the steps for `who` (the slot-day's people, or one person being fed); one whose main food was had that day
   *  or the day before comes after one whose was not, and then one whose capped food's week is full. */
  const choose = (s: Slot, d: PlanDay, plate: Plate, steps: Step[], who: string[], feeding: boolean, must?: (name: string) => boolean): { it: Item; ex: string[] } | null => {
    const samePart = (it: Item) => plate.filter((x) => sameKind(x.kind, it.kind) && !x.staple);
    // Everyone at the meal counts for the plate (contract rule 6: an item someone there may not eat is passed over while another
    // fits), the people fed at their own meal beside it too: that meal is a fallback for them, never a reason to give the
    // shared plate an item they cannot eat (h4: French toast for the whole breakfast while egg-free toasts fitted).
    const beside = feeding ? [] : dayOf(d).people.filter((p) => !who.includes(p));
    for (const st of steps) {
      if (!st.items.length || (st.isNew && !newAllowed(d, st.share, feeding || !!st.free))) continue;
      const ok = st.items.filter((it) => fits(s, d, plate, it, st) && (!must || must(it.name)))
        .map((it) => { const fs = foodsOf(s, it); return { it, ex: excluded(d, who, it.name), also: beside.length ? excluded(d, beside, it.name).length : 0,
          soft: softScore(d, [...who, ...beside], it.name), food: foodRepeats(d.date, fs), week: fullFoods(fs, d.date) }; })
        .filter((x) => (st.zero ? !x.ex.length : !who.length || x.ex.length < who.length));
      if (!ok.length) continue;
      ok.sort((a, b) => a.ex.length - b.ex.length || a.also - b.also || a.soft - b.soft || a.food - b.food || a.week - b.week
        || Number(samePart(a.it).some((x) => sameKind(x.sub, a.it.sub))) - Number(samePart(b.it).some((x) => sameKind(x.sub, b.it.sub)))
        || (usedDates.get(a.it.key)?.size ?? 0) - (usedDates.get(b.it.key)?.size ?? 0)
        || (lastUsed.get(a.it.key) ?? "").localeCompare(lastUsed.get(b.it.key) ?? "") || a.it.idx - b.it.idx);
      return ok[0];
    }
    return null;
  };
  /** The family's item of the kind a new variant stands in for: their dish of it at this meal (a part's `dish`, else a row),
   *  of its sub-kind first, the one had most recently. */
  const likeOf = (s: Slot, it: Item): string | null => {
    const dishes = uniq((s.templates ?? []).flatMap((t) => t.parts).flatMap((p) => (isKindPart(p) && p.dish && sameKind(p.kind, it.kind) ? [p.dish] : [])));
    const fam: Item[] = [...dishes.map((n, i): Item => ({ name: n, key: dishKey(n), kind: it.kind, sub: catalogItem(n)?.item.sub ?? null, family: true, idx: i })),
      ...rowsPool(s, it.kind, null).filter((x) => !dishes.some((n) => dishKey(n) === x.key)).map((x) => ({ ...x, idx: x.idx + dishes.length }))];
    const best = [...fam].sort((a, b) => Number(sameKind(b.sub, it.sub)) - Number(sameKind(a.sub, it.sub)) || (lastUsed.get(b.key) ?? "").localeCompare(lastUsed.get(a.key) ?? "") || a.idx - b.idx)[0];
    return best?.name ?? null;
  };
  /** Where an item sits: its part's kind (or its row's) with its sub-kind and catalog item (its row's catalog_item, else the
   *  catalog item of its exact name); a dish of an {items} part with no kind known: the catalog item of its exact name, if any. */
  const placeOfItem = (s: Slot, it: Item): DishPlace | null => {
    const item = it.catalog ? it.name : it.row?.catalog_item ?? catalogItem(it.name)?.item.name ?? null;
    if (it.row?.kind) return { kind: it.row.kind, sub: it.row.sub ?? it.sub, item };
    if (catalogKind(it.kind) || kindsOf(s).some((k) => sameKind(k.name, it.kind))) return { kind: it.kind, sub: it.sub, item };
    const hit = catalogItem(it.name);
    return hit ? { kind: hit.kind.name, sub: hit.item.sub ?? null, item: hit.item.name } : null;
  };
  const put = (s: Slot, d: PlanDay, plate: Plate, it: Item, part: number, staple: boolean, forPeople: string[] = []) => {
    const place = res.places.has(it.key) ? null : placeOfItem(s, it);
    if (place) res.places.set(it.key, place);
    for (const l of saidRowsAt(s.name, it)) markLimit(s.name, l, d.date, limitUse);
    plate.push({ name: it.name, key: it.key, part, staple, isNew: !it.family, kind: it.kind, sub: it.sub, for: forPeople, linked: false });
    use(d.date, s.name, it.name);
    dayOf(d).dishes.push(it.name);
    // Recorded once per meal: library rows are per slot (§5.3), so an item at a second meal is theirs there too.
    if (it.family && it.catalog && !res.named.some((x) => dishKey(x.dish) === it.key && same(x.slot, s.name))) res.named.push({ dish: it.name, date: d.date, slot: s.name, kind: it.kind, sub: it.sub, like: null });
    if (!it.family) {
      newCount++;
      distinctNew.add(it.key);
      newOnDay.set(slotDayKey(d.date, d.slot), (newOnDay.get(slotDayKey(d.date, d.slot)) ?? 0) + 1);
      res.placed.push({ dish: it.name, date: d.date, slot: s.name, kind: it.kind, sub: it.sub, like: likeOf(s, it) });
    }
  };
  const label = (d: PlanDay) => `${weekdayOf(d.date)} ${d.slot}`;
  /** The non-staple kinds of a slot, for a person's own item from another part. */
  const otherKinds = (s: Slot, but: string | null) => kindsOf(s).filter((k) => !k.staple && !catalogKind(k.name)?.staple && !sameKind(k.name, but));
  /** The family's items of a kind across the meal's parts of it (each part's family pool). */
  const kindPool = (s: Slot, kind: string): Item[] => {
    const seen = new Set<string>();
    return (s.templates ?? []).flatMap((t) => t.parts).filter((p): p is KindPart => isKindPart(p) && sameKind(p.kind, kind))
      .flatMap((p) => familyPool(s, p)).filter((x) => !seen.has(x.key) && !!seen.add(x.key)).map((x, i) => ({ ...x, idx: i }));
  };
  /** A person (or the guests: `must`) fed where the plate has nothing for them: their own item for the part, else one of
   *  another part of this meal, else any dish of theirs here, else a plain dal or sabzi. */
  const feed = (s: Slot, d: PlanDay, plate: Plate, who: string[], part: number, fam: Item[], neu: Item[], kind: string | null, must?: (name: string) => boolean): boolean => {
    const tries: Step[][] = [stepsFor(fam, neu)];
    for (const k of otherKinds(s, kind)) tries.push(stepsFor(kindPool(s, k.name), []));
    const here: Item[] = famRows.filter((r) => same(r.slot, s.name) && !isStapleAt(w, s.name, r.name))
      .map((r, i) => ({ name: r.name, key: r.key, kind: placeOf(r)?.kind ?? r.name, sub: placeOf(r)?.sub ?? null, family: true, idx: i, row: r }));
    tries.push(stepsFor(here, []));
    for (const k of otherKinds(s, kind)) tries.push(stepsFor([], newPool(s, k.name, null)));
    // The meal's plain kinds last: a plain dal or sabzi at lunch or dinner; at a main breakfast a poha, upma, idli or paratha
    // (owner, 27 Nov: a main meal at home is never empty); never a new kind in a tiffin. One pool, so the days take turns
    // (a dal one day, a sabzi the next), never the first kind every day.
    const meal = mealOf(s, input.slots);
    if (s.kind === "main" || LUNCH_DINNER.includes(meal ?? "")) tries.push(stepsFor([], plainKinds(meal).flatMap((k) => newPool({ ...s, templates: [] }, k, null))));
    for (const steps of tries) {
      const got = choose(s, d, plate, steps, who, true, must);
      if (got) { put(s, d, plate, got.it, part, false); return true; }
    }
    return false;
  };

  /** Does an add-on have anything to give: a template with a part (a meal with none plans nothing). */
  const canFeed = (slot: string) => (shapeOf(slot).templates ?? []).some((t) => t.parts.length);

  // ── Day by day, the meals in their order; a meal with a linked part after the meal it links to ──
  const order = (d: PlanDay) => slotByKey.get(d.slot.toLowerCase())?.order ?? 99;
  const rank = new Map<string, number>();
  const rankOf = (slot: string, seen: Set<string> = new Set()): number => {
    const key = slot.toLowerCase(), x = slotByKey.get(key);
    if (!x) return 99;
    if (rank.has(key)) return rank.get(key)!;
    if (seen.has(key)) return x.order;
    seen.add(key);
    const r = Math.max(x.order, ...linkSources(x).map((f) => rankOf(f, seen) + 0.5));
    rank.set(key, r);
    return r;
  };
  const todo = [...planned].sort((a, b) => a.date.localeCompare(b.date) || rankOf(a.slot) - rankOf(b.slot) || order(a) - order(b) || a.slot.localeCompare(b.slot));
  /** Each filled slot-day's plate as placed (its items' kinds), by slotDayKey: what a linked part reads. */
  const filled = new Map<string, Plate>();
  /** What a meal has that day for a linked part: its plate (the dishes for everyone), a fixed day's dishes by their saved place;
   *  null when it is not cooked that day (no slot-day, skipped, nothing on it). */
  /** The day a link of `s` to another meal reads: that day, but a meal later in the day is the night before's (R2: lunch "the
   *  dinner's" is last night's dinner, never the same dish twice in a day; a planned leftover is the family's own word, kept). */
  const linkDay = (date: string, from: string, s: Pick<Slot, "order">): string => {
    const src = shaped.find((x) => same(x.name, from));
    return src && src.kind === "main" && src.order > s.order ? addDays(date, -1) : date;
  };
  const sourceOf = (date: string, from: string): Plate | null => {
    const sd = days.find((x) => x.date === date && same(x.slot, from));
    if (!sd || sd.skip) return null;
    const pl = filled.get(slotDayKey(date, from))?.filter((x) => !x.for.length)
      ?? (sd.fixed ? sd.dishes.map((n) => { const pc = placeOfDish(w, from, n); return { name: n, key: dishKey(n), part: 0, staple: isStapleAt(w, from, n), isNew: false, kind: pc.kind, sub: pc.sub, for: [], linked: false }; }) : null);
    return pl?.length ? pl : null;
  };
  /** Another meal's dish on a plate as it is there: not used again (no repeat), never new, the cook makes it once. */
  const putLinked = (d: PlanDay, plate: Plate, x: Plate[number], part: number) => {
    if (plate.some((y) => y.key === x.key)) return;
    plate.push({ ...x, part, isNew: false, for: [], linked: true });
    dayOf(d).dishes.push(x.name);
  };
  /** For a box or add-on part at its cook's limit that day: the dish of its kind another meal of her visit (or one she makes
   *  then anyway) has, that someone at its table eats; none: null. */
  const visitShared = (d: PlanDay, s: Slot, p: KindPart, eaters: string[]): Plate[number] | null => {
    for (const v of visitsAt(s.name, d.date).filter((x) => visitDishes(x, d.date).size >= x.cap)) {
      const x = shaped.filter((o) => o !== s && (inVisit(v, o.name) || inFree(v, o.name))).flatMap((o) => sourceOf(d.date, o.name) ?? [])
        .find((y) => sameKind(y.kind, p.kind) && (!p.sub || sameKind(y.sub, p.sub)) && (!eaters.length || excluded(d, eaters, y.name).length < eaters.length));
      if (x) return x;
    }
    return null;
  };
  /** The item a linked part to kind K reads is wet (§5.4): its saved place's sub-kind is a Gravy sub-kind, or its catalog item is
   *  a gravy. */
  const wetAt = (date: string, p: LinkedPart): boolean => {
    const x = (sourceOf(date, p.from) ?? []).find((y) => sameKind(y.kind, p.kind) && (!p.sub || sameKind(y.sub, p.sub)));
    if (!x) return false;
    const pc = placeOfDish(w, p.from, x.name);
    return WET_SUBS.some((ws) => sameKind(ws, pc.sub)) || (!!pc.item && catalogItem(pc.item)?.kind.name === "Gravy");
  };
  /** A slot-day's plate as planned: each dish with whom it is not for and its notes; the plate kept for the meals linked to it.
   *  Dishes from `from` on are checked for what is not known of them (once each). */
  /** Does the family's meal an add-on goes with feed each of its people that day: a dish beside the staples each may eat (its
   *  plate as just filled; a meal kept as it was, as saved). */
  const mainFedHere = (s: Slot, d: PlanDay): boolean => {
    const k = s.addon_of ? slotDayKey(d.date, s.addon_of) : null, plate = k ? filled.get(k) : undefined;
    if (!plate) return mainFeeds(w, dayOf(d));
    return d.people.every((p) => plate.some((x) => !x.staple && (!x.for.length || x.for.some((q) => same(q, p))) && !excluded(d, [p], x.name).length));
  };
  const keepPlate = (d: PlanDay, k: string, plate: Plate, from = 0) => {
    const row = dayOf(d);
    // A dish for some people only is checked for them.
    const rowFor = (x: Plate[number]) => (x.for.length ? { ...row, people: x.for } : row);
    res.plates.set(k, plate.map((x) => ({ name: x.name, new: x.isNew, not_for: notFor(w, rowFor(x), x.name), note: leaveOutNotes(w, rowFor(x), x.name).join("; ") || null,
      for_people: [...x.for], linked: x.linked })));
    filled.set(k, plate);
    // A dish whose fit for someone's rule is not known is planned and asked: once per placement, per person and ingredient.
    for (const x of plate.slice(from)) { prep(x.name); res.unknowns.push(...ruleUnknowns(w, rowFor(x), x.name)); }
  };
  /** Does a dish at a meal hold one of a require's items, by what it contains (its saved contents, else its catalog item's). */
  const holdsItem = (r: Rule, slot: string, name: string) => { prep(name); return r.items!.some((i) => factsOf(w, slot, name).tags.has(canonTag(i))); };
  /** A require of a person whose own add-on of that meal comes later that day (H12): met when a dish of that add-on holds its
   *  item, else fed on the meal's plate once the add-on is filled (or found to have nothing). */
  type Waiting = { r: Rule; who: string; s: Slot; d: PlanDay; k: string; plate: Plate; part: number; addon: PlanDay };
  const waiting: Waiting[] = [];
  const ownHolds = (x: Pick<Waiting, "r" | "who" | "addon">, names: string[]) =>
    names.some((n) => holdsItem(x.r, x.addon.slot, n) && !excluded(x.addon, [x.who], n).length);
  const settle = (x: Waiting) => {
    waiting.splice(waiting.indexOf(x), 1);
    if (ownHolds(x, (filled.get(slotDayKey(x.addon.date, x.addon.slot)) ?? []).map((y) => y.name))) return;
    const from = x.plate.length;
    if (feed(x.s, x.d, x.plate, [x.who], x.part, [], [], null, (n) => holdsItem(x.r, x.s.name, n))) keepPlate(x.d, x.k, x.plate, from);
    else res.unmet.push(`${label(x.d)}: no dish with ${x.r.items!.join(" or ")} for ${x.who}`);
  };
  for (const d of todo) {
    const s = shapeOf(d.slot);
    const k = slotDayKey(d.date, s.name);
    let ti = tplOf.get(k);
    // A spare day of a now-and-then add-on: its own dish only when the family's meal cannot feed its person.
    if (ti === undefined && spareAddon.has(k) && !mainFedHere(s, d)) {
      ruleImpact({ stage: "plan", rule: "fillWeek.mainFedHere", quote: `${d.date} ${s.name}`, before: null, after: "its own dish (the family's meal cannot feed them)", effect: "added" }); ti = (s.templates ?? []).findIndex((t) => onDay(t, d.date)); if (ti < 0) ti = undefined; else tplOf.set(k, ti); }
    const plate: Plate = [];
    const people = d.people;
    // The people fed at their own add-on that day are not fed here.
    // (Only an add-on that has something to give: one with no dish of theirs and no template feeds nobody.)
    // An extras add-on (Ravi's eggs and salad beside the home lunch) keeps its people at the main meal.
    const atTable = s.kind === "addon" ? people : people.filter((p) => { const a = ownAddon(w, dayOf(d), p); return !a || !canFeed(a.slot) || !!slotByKey.get(a.slot.toLowerCase())?.extras; });
    if (ti === undefined) {
      // A main meal at home with no template for that day still has a plate: a dish of theirs here, else a plain one, new.
      if (s.kind === "main" && atTable.length && feed(s, d, plate, atTable, 0, [], [], null)) { res.log.push(`${label(d)}: no template that day; another dish instead`); keepPlate(d, k, plate); }
      else res.plates.set(k, []);
      continue;
    }
    // Egg/cheese days (§5.4): in a meal with a part linked to another's kind, a template of its own with a share (the "sometimes"
    // roll) comes on the days that kind's item there is wet, its days taken from the other days it was given.
    {
      const ts = s.templates!;
      const linkOf = (i: number) => ts[i].parts.find((p): p is LinkedPart => isLinkedPart(p) && !!p.kind);
      const linkedTs = ts.map((_, i) => i).filter((i) => !!linkOf(i) && onDay(ts[i], d.date));
      const alts = ts.map((_, i) => i).filter((i) => !!ts[i].share && !ts[i].parts.some(isLinkedPart) && onDay(ts[i], d.date));
      if (linkedTs.length && alts.length) {
        const mineDays = planned.filter((x) => same(x.slot, s.name));
        const given = (i: number) => mineDays.filter((x) => x.date < d.date && tplOf.get(slotDayKey(x.date, s.name)) === i).length;
        const lt = linkOf(linkedTs.includes(ti) ? ti : linkedTs[0])!;
        if (linkedTs.includes(ti) && wetAt(d.date, lt)) {
          const alt = [...alts].sort((a, b) => given(a) - given(b) || a - b)[0];
          res.log.push(`${label(d)}: its ${lt.from} ${lt.kind} is wet; template ${alt + 1} instead`);
          ti = alt; tplOf.set(k, ti);
        } else if (alts.includes(ti) && !wetAt(d.date, lt)) {
          const share = mineDays.filter((x) => alts.includes(firstTpl.get(slotDayKey(x.date, s.name)) ?? -1)).length;
          if (mineDays.filter((x) => x.date < d.date && alts.includes(tplOf.get(slotDayKey(x.date, s.name)) ?? -1)).length >= share) {
            res.log.push(`${label(d)}: its share of template ${ti + 1} went to a wet day; template ${linkedTs[0] + 1} instead`);
            ti = linkedTs[0]; tplOf.set(k, ti);
          }
        }
      }
    }
    // A template that cannot be filled that day (fish on a day the house keeps vegetarian, a breakfast whose items are all
    // kept from someone), or only with an item had yesterday, gives way to another of the meal's: the one had least this
    // week, never yesterday's when another fits. A plate is never left bare of what its template promised.
    const wordsAllow = (p: TemplatePart) => { const ls = partLimits(s, p); return !ls.length || !!openLimit(s.name, ls, d.date, limitUse); };
    /** An {items} part that is the meal's everyday dish (a box's paratha): its dishes are had daily by the family's words, or its
     *  template is the meal's usual one (no share, no days) beside templates that each come only "sometimes" (a share). A repeat
     *  of it never moves the template; any other part keeps "never the next day". */
    const everyday = (i: number, p: TemplatePart) => isItemsPart(p) && (p.items.every((n) => rowAt(s.name, dishKey(n))?.frequency === "daily")
      || (!s.templates![i].share && !s.templates![i].days?.length && s.templates!.length > 1 && s.templates!.every((o, j) => j === i || !!o.share)));
    const can = (i: number, fresh: boolean) => onDay(s.templates![i], d.date) && s.templates![i].parts.every((p) => isLinkedPart(p) || (wordsAllow(p) && (isStaplePart(s, p) || (() => {
      const { fam, neu, kind, sub, free } = poolsOf(s, p);
      if ((pinsOf.get(k) ?? []).some((r) => fam.some((x) => x.key === r.key) || (!!kind && sameKind(placeOf(r)?.kind, kind) && (!sub || sameKind(placeOf(r)?.sub, sub))))) return true;
      // The meal's everyday fixed dish ("paratha" in the box every day) never moves the template for a repeat of it.
      return !!choose(s, d, [], stepsFor(fam, neu, free).filter((st) => !fresh || !st.next || everyday(i, p)), atTable, false);
    })())));
    if (!can(ti, true)) {
      const had = (i: number) => planned.filter((x) => same(x.slot, s.name) && x.date < d.date && tplOf.get(slotDayKey(x.date, s.name)) === i).length;
      const yesterday = tplOf.get(slotDayKey(addDays(d.date, -1), s.name));
      const others = s.templates!.map((_, i) => i).filter((i) => i !== ti)
        .sort((a, b) => Number(a === yesterday) - Number(b === yesterday) || had(a) - had(b) || a - b);
      const other = others.find((i) => can(i, true)) ?? (can(ti, false) ? undefined : others.find((i) => can(i, false)));
      if (other !== undefined) { res.log.push(`${label(d)}: template ${ti + 1} cannot be filled that day without a repeat; template ${other + 1} instead`); ti = other; tplOf.set(k, ti); }
    }
    const t = s.templates![ti];
    /** A base part (roti, rice: a staple the catalog plates a meal on) the family's words allow that day. */
    const isBaseFree = (q: TemplatePart) => isStaplePart(s, q) && catalogKind((q as KindPart).kind)?.part === "staple" && wordsAllow(q);
    const pins = [...(pinsOf.get(k) ?? [])];
    /** The parts left with nothing: said unless another dish fills the plate below. */
    const missing: string[] = [];
    /** Fill one part on this plate. `ps`: the meal whose items fill it (a linked part's own meal when that meal is not cooked
     *  that day); the dish is still this slot-day's. */
    const fillPart = (p: KindPart | TemplatePart, part: number, ps: Slot = s) => {
      // A staple: their usual item, every time; a person who may not eat it gets another of its kind.
      const lims = partLimits(ps, p), lim = lims.length ? openLimit(ps.name, lims, d.date, limitUse) : null;
      if (isStaplePart(ps, p)) {
        const kind = (p as { kind: string }).kind;
        // Their staple kept to its words ("chapati twice a week"): past them, another of theirs of its kind free of such words.
        const other = lims.length && !lim ? famRows.find((r) => same(r.slot, ps.name) && sameKind(placeOf(r)?.kind, kind) && !limitOf(r)) : undefined;
        // Past them with another base on the plate ("roti every day, rice once a week" on one plate): left off, the other base
        // that day's, never their rice every day.
        if (lims.length && !lim && !other && ps === s && t.parts.some((q, j) => j !== part && isBaseFree(q))) {
          res.log.push(`${label(d)}: its ${kind} kept to the family's words; left off`);
          return;
        }
        const name = other?.name ?? stapleOf(ps, kind);
        const it: Item = { name, key: dishKey(name), kind, sub: null, family: true, idx: 0 };
        if (plate.some((x) => x.key === it.key)) return;
        if (lims.length && !lim && !other) res.log.push(`${label(d)}: ${name} past the family's words for it (no other ${kind} of theirs)`);
        put(s, d, plate, it, part, true);
        if (lim && !other) markLimit(ps.name, lim, d.date, limitUse);
        for (const who of excluded(d, atTable, name)) {
          if (plate.some((x) => x.part === part && x.key !== it.key && !excluded(d, [who], x.name).length)) continue;
          const alts: Item[] = uniq([...famRows.filter((r) => sameKind(placeOf(r)?.kind, kind) && usableAt(r, ps)).map((r) => r.name), ...(catalogKind(kind)?.items ?? []).map((i) => i.name)])
            .map((n, i) => ({ name: n, key: dishKey(n), kind, sub: null, family: true, idx: i }));
          const got = choose(s, d, plate, [{ items: alts, isNew: false, share: false, repeat: true, next: true, zero: true }], [who], true);
          if (got) put(s, d, plate, got.it, part, true);
        }
        return;
      }
      const { kind, sub, fam, neu, free } = poolsOf(ps, p);
      // A pinned dish of this part, on its day.
      const pin = ps !== s ? undefined : pins.find((r) => fam.some((x) => x.key === r.key) || (!isKindPart(p) ? false : sameKind(placeOf(r)?.kind, kind) && (!sub || sameKind(placeOf(r)?.sub, sub))));
      let got: { it: Item; ex: string[] } | null = null;
      if (pin) {
        pins.splice(pins.indexOf(pin), 1);
        const it: Item = fam.find((x) => x.key === pin.key) ?? { name: pin.name, key: pin.key, kind: kind ?? pin.name, sub: placeOf(pin)?.sub ?? null, family: true, idx: 0, row: pin };
        if (!plate.some((x) => x.key === it.key)) got = { it, ex: excluded(d, atTable, it.name) };
      }
      // A part the family's words keep from this day (its days, or its count reached): left off, never filled by something
      // standing in for their dish.
      if (!pin && lims.length && !lim) { res.log.push(`${label(d)}: its ${sub ?? kind ?? "own dish"} kept to the family's words; left off`); return; }
      // A box or add-on at its cook's limit takes that dish of her visit's other meals (idli at breakfast and in the tiffin).
      const shared = !got && ps === s && s.kind !== "main" && isKindPart(p) ? visitShared(d, s, p, atTable) : null;
      if (shared) { putLinked(d, plate, shared, part); return; }
      got ??= choose(s, d, plate, ownFirst(ps, stepsFor(fam, neu, free)), atTable, false);
      if (!got) {
        if (s.kind !== "addon") missing.push(`${label(d)}: nothing for its ${sub ?? kind ?? "own dish"}`);
        return;
      }
      // Said only where the part had another item to give: a part whose one dish it is (a box's Paratha every day it runs)
      // has it every day, as the family said.
      const only = !neu.length && fam.every((x) => x.key === got!.it.key);
      if (got.it.family && usedDates.get(got.it.key)?.has(addDays(d.date, -1)) && s.kind !== "addon" && !pin && !only) res.unmet.push(`${label(d)}: ${got.it.name} comes back sooner than usual`);
      put(s, d, plate, got.it, part, false);
      if (lims.length) { const l = wordsFor(ps.name, got.it).find((x) => lims.some((y) => y.row.key === x.row.key)) ?? lim; if (l) markLimit(ps.name, l, d.date, limitUse); }
      // Their own item for this part, for each person the item is not for.
      for (const who of got.ex) {
        if (!atTable.includes(who)) continue;
        if (plate.some((x) => x.part === part && !excluded(d, [who], x.name).length)) continue;
        feed(s, d, plate, [who], part, fam, neu, kind);
      }
    };
    t.parts.forEach((p, part) => {
      if (!isLinkedPart(p)) { fillPart(p, part); return; }
      // A linked part: the item the meal it links to has of its kind that day (its whole plate with no kind), as it is there:
      // not used again (no repeat), never new, the cook makes it once.
      // That meal was filled without this slot-day's people at its table: an item that is a known break for every one of them
      // here is not theirs (an unknown is kept and asked, §5.2); the part then picks its own item, as on a day it is not cooked.
      const theirs = (x: Plate[number]) => !atTable.length || excluded(d, atTable, x.name).length < atTable.length;
      const hits = (sourceOf(linkDay(d.date, p.from, s), p.from) ?? []).filter((x) => !p.kind || (sameKind(x.kind, p.kind) && (!p.sub || sameKind(x.sub, p.sub))));
      const take = (p.kind ? hits.slice(0, 1) : hits).filter(theirs);
      if (take.length) { for (const x of take) putLinked(d, plate, x, part); return; }
      // That meal is not cooked that day (eaten out, ordered in, or no item of the kind): the part picks its own item, of that
      // meal's items (Review Focus 1): a kind part of its kind; a whole plate, one of that meal's templates.
      const ps = slotByKey.get(p.from.toLowerCase()) ? shapeOf(p.from) : s;
      res.log.push(`${label(d)}: ${p.from} is not cooked that day; its ${p.sub ?? p.kind ?? "plate"} picked on its own`);
      if (p.kind) { fillPart({ kind: p.kind, ...(p.sub ? { sub: p.sub } : {}) }, part, ps); return; }
      const pts = (ps.templates ?? []).map((_, i) => i).filter((i) => onDay(ps.templates![i], d.date) && !ps.templates![i].parts.some(isLinkedPart));
      const had = (i: number) => planned.filter((x) => same(x.slot, ps.name) && tplOf.get(slotDayKey(x.date, ps.name)) === i).length;
      // Never a plate whose base is past what the family said this week (rice once a week: O8, R3), unless it is all there is.
      const inBudget = pts.filter((i) => !baseOver(s, ps.templates![i], d.date));
      const pick = (inBudget.length ? inBudget : pts).sort((a, b) => had(a) - had(b) || a - b)[0];
      if (pick === undefined) { res.unmet.push(`${label(d)}: nothing for its ${p.from} plate`); return; }
      for (const q of ps.templates![pick].parts) fillPart(q, part, ps);
    });
    // A pinned dish no template part holds: on the plate beside.
    for (const pin of pins) if (!plate.some((x) => x.key === pin.key)) put(s, d, plate, { name: pin.name, key: pin.key, kind: placeOf(pin)?.kind ?? pin.name, sub: null, family: true, idx: 0, row: pin }, t.parts.length, false);
    // A dish the family has every day (or usually) at this meal comes on its days whatever the template (class 2).
    const mineDays = planned.filter((x) => same(x.slot, s.name)).map((x) => x.date).sort();
    const nth = mineDays.indexOf(d.date);
    for (const r of famRows.filter((x) => same(x.slot, s.name) && (x.frequency === "daily" || x.frequency === "usually"))) {
      const want = r.frequency === "daily" ? mineDays.length : Math.round((TEMPLATE_DAYS.usually * mineDays.length) / 7);
      const on = Math.floor(((nth + 1) * want) / mineDays.length) > Math.floor((nth * want) / mineDays.length);
      if (!on || (r.days?.length && !r.days.includes(weekdayOf(d.date)))) continue;
      const pl = placeOf(r);
      // Already there, or an item of its kind is (oats idli on an idli morning); or a template of the meal that holds it
      // has the family's share for it ("idli most days": the template comes that often).
      if (plate.some((x) => x.key === r.key || (!!pl && sameKind(x.kind, pl.kind) && (!pl.sub || !catalogKind(pl.kind) || catalogKind(pl.kind)!.subs.length < 2 || sameKind(x.sub, pl.sub))))) continue;
      if ((s.templates ?? []).some((tp) => tp.share === r.frequency && holds(tp, r))) continue;
      const pool: Item[] = [{ name: r.name, key: r.key, kind: pl?.kind ?? r.name, sub: pl?.sub ?? null, family: true, idx: 0, row: r }];
      const got = choose(s, d, plate, [{ items: pool, isNew: false, share: false, repeat: true, next: true, zero: false }], atTable, false);
      if (got) put(s, d, plate, got.it, t.parts.length, false);
    }
    // A hard swap's item is a planned dish for its person (§9.4): beside what it swaps, on this plate, used (rotation, never the
    // next day) and cooked. An item: that item, even one they disliked (Review Focus 5); a kind: the family's item of it had
    // longest ago, else a catalog item, new. A linked dish it swaps leaves that person's box.
    const at = { ...dayOf(d), people: atTable };
    for (const x of plate.filter((y) => !y.for.length)) for (const sw of swapsAt(w, at, x.name)) {
      const who = atTable.find((p) => same(p, sw.who));
      if (!who) continue;
      const g = sw.gives;
      if (g.type === "ingredient") continue;
      let it: Item | null = null;
      if (g.type === "item") {
        const key = dishKey(g.item), row = rowAt(s.name, key), hit = catalogItem(g.item);
        it = { name: row?.name ?? hit?.item.name ?? g.item.trim(), key, kind: row?.kind ?? g.kind ?? hit?.kind.name ?? g.item.trim(), sub: row?.sub ?? hit?.item.sub ?? null,
          family: true, idx: 0, ...(row ? { row } : {}) };
      } else {
        const sub = g.type === "sub" ? g.sub : null, seen = new Set<string>();
        const fam: Item[] = famRows.filter((r) => sameKind(placeOf(r)?.kind, g.kind) && (!sub || sameKind(placeOf(r)?.sub, sub)) && usableAt(r, s) && !seen.has(r.key) && !!seen.add(r.key))
          .map((r, i) => ({ name: r.name, key: r.key, kind: g.kind, sub: placeOf(r)?.sub ?? null, family: true, idx: i, row: r }));
        it = choose(s, d, plate, stepsFor(fam, catalogPool(s, g.kind, sub, [], false)), [who], true)?.it ?? null;
      }
      if (!it) { res.unmet.push(`${label(d)}: nothing to give ${who} in place of ${x.name}`); continue; }
      const given = it;
      if (!plate.some((y) => y.key === given.key && (!y.for.length || y.for.some((p) => same(p, who))))) put(s, d, plate, given, x.part, false, [who]);
      if (x.linked) {
        x.for = (x.for.length ? x.for : atTable).filter((p) => !same(p, who));
        if (!x.for.length) {
          plate.splice(plate.indexOf(x), 1);
          const ds = dayOf(d).dishes, i = ds.findIndex((n) => dishKey(n) === x.key);
          if (i >= 0) ds.splice(i, 1);
        }
      }
    }
    // Still nothing beside the staples where the template had more (no template could be filled that day): the family's own
    // dish of this meal had longest ago, or one of another part's kind. Nobody's meal is ever empty.
    // A main meal's plate is never empty, whatever its template (every dish of it kept from the people there), nor bread or
    // rice alone (a family that named only "roti" for lunch gets a dal or sabzi with it, new: a full plate, said as new).
    if (s.kind !== "addon" && atTable.length && !plate.some((x) => !x.staple) && (t.parts.some((p) => !isStaplePart(s, p) && !isLinkedPart(p)) || s.kind === "main")) {
      const had = plate.length ? "only its bread or rice" : "nothing of its template";
      if (feed(s, d, plate, atTable, t.parts.length, [], [], null)) { res.log.push(`${label(d)}: ${had} that day; another dish beside`); missing.length = 0; }
      else if (s.kind === "main") res.unmet.push(`${label(d)}: nothing to plan`);
    }
    res.unmet.push(...missing);
    // An add-on day with nothing: fine where its people eat the main meal's dishes; else one of its dishes comes back (its fixed
    // dishes, or its own items of a part's kind), one its people may eat first.
    if (s.kind === "addon" && !plate.length && !mainFeeds(w, dayOf(d))) {
      const fam = uniq((s.templates ?? []).flatMap((x) => x.parts).flatMap((p) => (isItemsPart(p) ? p.items : isLinkedPart(p) ? [] : rowsPool(s, p.kind, p.sub ?? null).map((x) => x.name))))
        .map((n, i): Item => ({ name: n, key: dishKey(n), kind: n, sub: null, family: true, idx: i }));
      const near = fam.filter((it) => fits(s, d, plate, it, { repeat: true, next: true, zero: false }, true))
        .sort((a, b) => excluded(d, d.people, a.name).length - excluded(d, d.people, b.name).length
          || (lastUsed.get(a.key) ?? "").localeCompare(lastUsed.get(b.key) ?? "") || a.idx - b.idx)[0];
      if (near) { put(s, d, plate, near, 0, false); res.unmet.push(`${label(d)}: ${near.name} comes back sooner than usual`); }
    }
    // Nobody left with nothing: each person has an item beside the staples they can eat (where the plate has more than staples).
    if (s.kind !== "addon" && plate.length) {
      const mains = plate.filter((x) => !x.staple);
      for (const who of atTable) {
        const can = plate.filter((x) => (!x.for.length || x.for.some((p) => same(p, who))) && !excluded(d, [who], x.name).length);
        if (can.length && (!mains.length || can.some((x) => !x.staple))) continue;
        if (!feed(s, d, plate, [who], t.parts.length, [], [], null)) res.unmet.push(`${label(d)}: ${who} has nothing to eat there`);
      }
      // A require kept: one dish with its item for its person.
      for (const r of rules.filter((x) => x.hard && x.what === "require" && x.items?.length && x.who && atTable.some((p) => same(p, x.who!)) && ruleHolds(x, d.date, s, s.name, weekSlotList, presentAt(dayOf(d))))) {
        const who = atTable.find((p) => same(p, r.who!))!;
        const has = (name: string) => holdsItem(r, s.name, name);
        if (plate.some((x) => has(x.name) && !excluded(d, [who], x.name).length)) continue;
        // Their own add-on of this meal that day (an extras add-on beside it) meets it when a dish of it holds the item (H12):
        // known now when that day is fixed or already filled, else once it is filled.
        const addon = ownAddon(w, dayOf(d), who);
        if (addon) {
          const ak = slotDayKey(addon.date, addon.slot);
          const theirs = addon.fixed ? addon.dishes : filled.get(ak)?.map((x) => x.name);
          if (!theirs) { waiting.push({ r, who, s, d, k, plate, part: t.parts.length, addon }); continue; }
          if (ownHolds({ r, who, addon }, theirs)) continue;
        }
        if (!feed(s, d, plate, [who], t.parts.length, [], [], null, has)) res.unmet.push(`${label(d)}: no dish with ${r.items!.join(" or ")} for ${who}`);
      }
      // The guests: a dish of theirs beside the staples.
      if (guestForbids(w, dayOf(d)).length) {
        const theirs = (name: string) => { prep(name); return guestsCan(w, dayOf(d), name); };
        if (!plate.some((x) => !x.staple && theirs(x.name)) && !feed(s, d, plate, [], t.parts.length, [], [], null, theirs)) res.unmet.push(`${label(d)}: the guests have nothing of their own`);
      }
    }
    // A one-category lunch or dinner gets the family's bread or rice beside it, one everyone there may eat: a full plate.
    if (atTable.length && needsBase(s, plate)) {
      const base = basesOf(s).find((n) => !excluded(d, atTable, n).length);
      if (base) {
        put(s, d, plate, { name: base, key: dishKey(base), kind: placeOfDish(w, s.name, base).kind ?? base, sub: null, family: true, idx: 0 }, t.parts.length, true);
        res.log.push(`${label(d)}: one category alone; ${base} beside it`);
      }
    }
    // A dish that already holds a staple of the plate ("rasam rice", "curd rice", "rajma chawal") takes that plain staple's
    // place: never "Rice" beside "Rasam rice".
    for (const x of [...plate]) {
      const base = x.staple && x.kind ? catalogKind(x.kind)?.name ?? null : null;
      if (!base || !plate.some((y) => y !== x && y.key !== x.key && holdsBase(y.name, y.kind, base, factsOf(w, s.name, y.name).tags))) continue;
      plate.splice(plate.indexOf(x), 1);
      const ds = dayOf(d).dishes, at = ds.findIndex((n) => dishKey(n) === x.key);
      if (at >= 0) ds.splice(at, 1);
    }
    keepPlate(d, k, plate);
    for (const x of waiting.filter((y) => slotDayKey(y.addon.date, y.addon.slot) === k)) settle(x);
  }
  // A require still waiting on an add-on that was never filled (no template that day): its add-on gave nothing.
  for (const x of [...waiting]) settle(x);
  addGoalSides();
  // ── A person's goals on the plate (owner, 28 Nov: "extra protein like paneer or dal on the side") ──
  /** A side for the people at a lunch or dinner whose goals neither that day's meals nor the day before's keep (GOAL_SIDES):
   *  every other day at most, on a plate of one dish beside its bread or rice (the day's later meal first), the side that
   *  keeps the most of their goals and came least this week (as a side or not: paneer in a sabzi is paneer), theirs or new;
   *  never one whose food was had that day or the day before, nor one whose capped food's week is full. It is everyone's
   *  when everyone there may eat it, else for those it keeps a goal of; a cook's visit at her limit takes none. */
  function addGoalSides(): void {
    const goals = input.goals ?? new Map<string, string[]>();
    const allGoals = (p: string) => [...goals].find(([n]) => same(n, p))?.[1] ?? [];
    /** A person's goals a side keeps, and the sides that keep one for them (light ones for a light eater: goalSidesOf). */
    // A goal their own serving note keeps ("a little extra ghee on her chapati" is more calories) takes no dish to plan.
    const noted = (p: string, g: string) => input.rules.some((r) => r.what === "note" && !r.hard && !!r.who && same(r.who, p) && noteKeepsGoal(g, r));
    const goalsOf = (p: string) => allGoals(p).filter((g) => goalSidesOf(g, allGoals(p)).length && !notedOnce(p, g));
    const told = new Set<string>();
    /** A goal kept by the person's note, recorded once a run. */
    const notedOnce = (p: string, g: string) => { const n = noted(p, g); if (n && !told.has(`${p}|${g}`)) { told.add(`${p}|${g}`); ruleImpact({ stage: "plan", rule: "fillWeek.noteKeepsGoal", quote: p, before: `${g} side dishes`, after: null, effect: "dropped" }); } return n; };
    const sidesOf = (x: { p: string; g: string }) => goalSidesOf(x.g, allGoals(x.p));
    const plateAt = (d: PlanDay) => filled.get(slotDayKey(d.date, d.slot)) ?? [];
    const kept = (g: string, p: string, d: PlanDay) => plateAt(d).some((x) => (!x.for.length || x.for.some((y) => same(y, p))) && keepsGoal(g, x) && !excluded(d, [p], x.name).length);
    const optionKey = (o: { kind: string; sub?: string }) => `${o.kind}|${o.sub ?? ""}`;
    /** The days of the week a side's kind (its sub-kind when given) or its food came, at any meal. */
    const came = (o: { kind: string; sub: string | null }) => {
      const fs = kindFoods(o.kind, o.sub), its = (slot: string, n: string) => { const pl = placeOfDish(w, slot, n);
        return (sameKind(pl.kind, o.kind) && (!o.sub || sameKind(pl.sub, o.sub))) || foodsAt(slot, n).some((f) => fs.includes(f)); };
      return uniq(days.filter((d) => !d.skip && d.dishes.some((n) => its(d.slot, n))).map((d) => d.date)).length;
    };
    const mainMeal = (slot: string) => { const x = shaped.find((y) => same(y.name, slot)); return x?.kind === "main" && LUNCH_DINNER.includes(mealOf(x, input.slots) ?? ""); };
    /** Was a goal kept for a person on a date: a dish of theirs that keeps it at a lunch or dinner, planned now, fixed, or had
     *  before the week (its dishes for everyone there). */
    const keptOn = (g: string, p: string, date: string) => days.some((d) => d.date === date && !d.skip && mainMeal(d.slot) && d.people.some((x) => same(x, p))
      && (filled.has(slotDayKey(d.date, d.slot)) ? kept(g, p, d) : d.dishes.some((n) => keepsGoal(g, { name: n, kind: placeOfDish(w, d.slot, n).kind }))))
      || [...input.history].some(([slot, rows]) => mainMeal(slot) && rows.some((r) => r.date === date && !r.skip && r.dishes.some((x) => keepsGoal(g, { name: x.dish, kind: placeOfDish(w, slot, x.dish).kind }))));
    for (const date of uniq(planned.map((d) => d.date)).sort()) {
      // A plate of one dish beside its bread or rice takes a side; a fuller one is enough cooking already.
      const meals = planned.filter((d) => d.date === date && mainMeal(d.slot) && plateAt(d).filter((x) => !x.staple).length === 1).sort((a, b) => order(b) - order(a));
      /** The goals of a person at a meal kept neither by the day's meals nor the day before (a side every other day at most). */
      const unkept = (d: PlanDay) => d.people.flatMap((p) => goalsOf(p).filter((g) => !keptOn(g, p, date) && !keptOn(g, p, addDays(date, -1))).map((g) => ({ p, g })));
      meals.some((d) => giveSide(d, unkept(d)));
    }
    function giveSide(d: PlanDay, want: { p: string; g: string }[]): boolean {
      const s = shapeOf(d.slot);
      if (!want.length || visitsAt(s.name, d.date).some((v) => visitDishes(v, d.date).size + 1 > v.cap)) return false;
      const options = uniq(want.flatMap(sidesOf).map(optionKey)).map((k) => { const [kind, sub] = k.split("|"); return { kind, sub: sub || null,
        covers: want.filter((x) => sidesOf(x).some((o) => optionKey(o) === k)) }; })
        .filter((o) => { const fs = kindFoods(o.kind, o.sub); return !fullFoods(fs, d.date) && !foodRepeats(d.date, fs) && (!oneMain(d.slot) || catalogKind(o.kind)?.part !== "main"); })
        // A side that fits the plate: never a curry of another base (a rice curry beside roti), never another cuisine's (round 15:
        // a South rice-curry side at a North roti dinner).
        .filter((o) => { const base = plateAt(d).find((x) => x.staple)?.kind ?? null;
          const ownBase = ofBase(o.kind) ? CATALOG.kinds.find((k) => k.staple && norm(o.kind).split(" ").includes(norm(k.name)))?.name ?? null : null;
          const k = catalogKind(o.kind), sb = o.sub ? k?.subs.find((x) => sameKind(x.name, o.sub)) : undefined, cs = sb?.cuisines?.length ? sb.cuisines : k?.cuisines ?? [];
          const fits = (!ownBase || !base || sameKind(ownBase, base)) && (!cuisines.size || !cs.length || cs.some((c) => cuisines.has(norm(c))));
          if (!fits) ruleImpact({ stage: "plan", rule: "fillWeek.sideFits", quote: `${d.date} ${d.slot}`, before: `${o.kind}${o.sub ? `/${o.sub}` : ""} on the side`, after: null, effect: "dropped" });
          return fits; })
        // A rich side never comes to a table where someone eats light (C3: four paneer gravies for "high protein, low calorie"):
        // the one who wants more has it in their portion.
        .filter((o) => { const keep = !isRichSide(o) || !d.people.some((p) => eatsLight(allGoals(p)));
          if (!keep) ruleImpact({ stage: "plan", rule: "factors.isRichSide", quote: `${d.date} ${d.slot}`, before: `${o.kind}${o.sub ? `/${o.sub}` : ""} on the side`, after: null, effect: "dropped" });
          return keep; })
        .map((o) => ({ ...o, came: came(o) }))
        .sort((a, b) => (b.covers.length - b.came) - (a.covers.length - a.came) || a.came - b.came);
      const plate = plateAt(d);
      for (const o of options) {
        // Curd is a staple: their usual one.
        const fam = catalogKind(o.kind)?.staple ? [stapleItem(s, o.kind)] : rowsPool(s, o.kind, o.sub), neu = catalogPool(s, o.kind, o.sub, [], false).filter((x) => !fam.some((y) => y.key === x.key));
        const got = choose(s, d, plate, stepsFor(fam, neu, true), uniq(o.covers.map((x) => x.p)), true);
        if (!got) continue;
        // Everyone's when everyone there may eat it; else theirs whose goal it keeps.
        const it = got.it, all = !excluded(d, d.people, it.name).length;
        const forWhom = all ? [] : d.people.filter((p) => goalsOf(p).some((g) => keepsGoal(g, it)) && !excluded(d, [p], it.name).length);
        put(s, d, plate, it, Math.max(-1, ...plate.map((x) => x.part)) + 1, false, forWhom);
        keepPlate(d, slotDayKey(d.date, d.slot), plate, plate.length - 1);
        res.log.push(`${label(d)}: ${it.name} on the side${forWhom.length ? ` for ${forWhom.join(", ")}` : ""}`);
        return true;
      }
      return false;
    }
  }

  // A cook's visit over her limit on a day no template kept it (§9.3, OD6): said, never a part dropped. Every distinct dish she
  // COOKS in the visit's meals that day counts (a box's own item, a swap item; not a staple or no-cook item, nor a dish of a meal
  // she makes then anyway); a linked or shared dish is the other meal's, once.
  for (const v of visits) {
    const dates = uniq(planned.filter((x) => inVisit(v, x.slot)).map((x) => x.date)).filter((x) => v.days.includes(weekdayOf(x))).sort();
    for (const date of dates) {
      const n = visitDishes(v, date).size;
      if (n > v.cap) res.unmet.push(`${weekdayOf(date)} ${v.label}: ${n} dishes to cook, more than ${v.cook ? `${v.cook}'s` : "the cook's"} ${v.cap}`);
    }
  }
  res.unmet = uniq(res.unmet);
  res.facts = w.facts;
  res.ownItems = w.ownItems;
  return res;
}

/** A filled plate kept to the meal's plates (A5, B1; Ravi, 29 Nov: "three dals ... just do one dal"): of the dishes for everyone,
 *  one whole dish at most, and of each other kind (dal, sabzi, a rice curry) no more than the meal's fullest plate of that kind
 *  has (one when none has it); a box no more dishes than its fullest plate. The staples
 *  (roti, rice, curd) and a dish for some people only (a swap's, a person's own) are never cut, nor the own dish of those a
 *  dish is not for. The first ones stay. */
export function withinPlate(plate: readonly FilledDish[], s: Pick<Slot, "kind" | "templates">, placeOf: (name: string) => DishPlace | null | undefined, where = ""): FilledDish[] {
  const kept = keptToPlate(plate, s, placeOf);
  if (kept.length < plate.length) ruleImpact({ stage: "plan", rule: "fillWeek.withinPlate", quote: where, before: plate.map((x) => x.name), after: kept.map((x) => x.name), effect: "dropped" });
  return kept;
}
/** The dishes of a plate within what the meal's plates hold (pure: withinPlate logs what it leaves out). */
export function keptToPlate(plate: readonly FilledDish[], s: Pick<Slot, "kind" | "templates">, placeOf: (name: string) => DishPlace | null | undefined): FilledDish[] {
  const kept = partsKept(plate, s, placeOf);
  // A whole rice dish is its own rice (Q2: "Rice, Lemon rice"): the plain rice beside it goes.
  const riceDish = (x: FilledDish) => { const kind = placeOf(x.name)?.kind; return !x.for_people.length && !!kind && catalogKind(kind)?.part === "complete"
    && !!catalogItem(x.name)?.item.contains_main?.includes("white_rice"); };
  const plainRice = (x: FilledDish) => { const k = catalogKind(placeOf(x.name)?.kind ?? ""); return !!k?.staple && !x.for_people.length && norm(k.name) === "rice"; };
  return kept.some(riceDish) ? kept.filter((x) => !plainRice(x)) : kept;
}
function partsKept(plate: readonly FilledDish[], s: Pick<Slot, "kind" | "templates">, placeOf: (name: string) => DishPlace | null | undefined): FilledDish[] {
  const templates = s.templates ?? [];
  const most = (kind: string) => Math.max(1, ...templates.map((t) => t.parts.filter((p) => isKindPart(p) && norm(p.kind) === kind).length));
  const cooked = (t: MealTemplate) => t.parts.filter((p) => !(isKindPart(p) && catalogKind(p.kind)?.staple)).length;
  const boxMax = s.kind === "main" || !templates.length ? Infinity : Math.max(1, ...templates.map(cooked));
  const seen = new Map<string, number>();
  // A dish some cannot eat has their own beside it, of any kind: one more for each such dish.
  let spare = plate.filter((x) => x.not_for.length).length, wholes = 0, total = 0;
  return plate.filter((x) => {
    const kind = placeOf(x.name)?.kind ?? null, k = kind ? catalogKind(kind) : null;
    if (x.for_people.length || x.linked || !kind || k?.staple) return true;
    const key = norm(kind), n = (seen.get(key) ?? 0) + 1;
    const whole = k?.part === "complete";
    const over = n > most(key) || (whole && wholes >= 1) || total >= boxMax;
    if (over && !(spare > 0 && !x.not_for.length && spare--)) return false;
    seen.set(key, n);
    if (whole) wholes++;
    total++;
    return true;
  });
}
