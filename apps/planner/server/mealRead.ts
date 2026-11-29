// The family's meals as categories (design 06, owner 27 Nov): the meals read names each meal the family eats as a combination
// of the catalog's categories (kinds), with the dishes they named in each and how often. Whether words are one plate of many
// parts (a thali, "rice, sambar, rasam, poriyal, curd") or a list of options is the read's judgement; code only guards against
// options glued onto one plate (two dishes that are each a meal by themselves) and a staple alone at a shared meal, and turns
// each meal into a template. New words only add a meal or a dish: a saved meal changes only on a clear change request.
import { ONE_DAY_WORDS, type Frequency } from "./db/constants";
import type { Weekday } from "./dates";
import { dishKey, plainWords } from "./dishText";
import type { Db } from "./family";
import { catalogKind, catalogSub, matchDish, norm, isKindPart, type CatalogKind, type MealTemplate, type TemplatePart } from "./kinds";
import { HOUSE, listProfiles, type DietProfile } from "./profiles";
import { noteText } from "./notes";
import { listRules, listSlots } from "./slotStore";
import { ruleImpact } from "./ruleImpact";

/** One category of a meal: a catalog kind (and sub-kind) or the family's own word, the dishes they named in it, their words. */
export type MealPart = { kind: string; sub: string | null; dishes: string[]; words: string };
/** One meal the family eats at a slot: its categories, and how often or on which days in their words (`often`). `oneDay`: told
 *  only as what one day's meal was ("for dinner we had pasta"): a meal they have now and then, never one taking the week. */
export type ReadMeal = { slot: string; parts: MealPart[]; frequency: Frequency | null; days: Weekday[] | null; often: string; quote: string; oneDay?: true;
  /** A side said of one dish: that dish's category ("Pasta"); its parts go on that dish's plates (asSide, sideOn). */ sideOf?: string };

/** The catalog's parts of a plate that go beside its mains: sides, drinks and sweets. */
const SIDE_PARTS = ["side", "drink", "sweet"];

type Role = "base" | "side" | "main";

/** The catalog kind a part is: its kind by name, else the kind its words or first dish name; null for the family's own. */
export function partKind(p: Pick<MealPart, "kind" | "dishes" | "words">): CatalogKind | null {
  const named = [p.kind, p.words, ...p.dishes].map((w) => matchDish(w)?.kind).find(Boolean);
  return catalogKind(p.kind) ?? (named ? catalogKind(named) : null);
}

/** A part's place on a plate: a base (bread or rice), a side (curd, salad, chutney, a drink), else a main. */
function roleOf(p: MealPart): Role {
  const k = partKind(p);
  if (!k) return "main";
  if (k.part === "staple") return "base";
  return SIDE_PARTS.includes(k.part) || k.staple ? "side" : "main";
}

const isWhole = (p: MealPart): boolean => partKind(p)?.part === "complete";

/** A meal as plates the planner can fill. A plate of many parts stays whole (a thali: dal, kadhi, rotli, rice, farsan). Only
 *  options glued onto one plate are split: two or more dishes that are each a meal by themselves (pasta, dosa, noodles) are
 *  one meal each with the sides, and what is left (its curries with their bread or rice) is one more meal when it has a main. */
export function splitMeal(m: ReadMeal): ReadMeal[] {
  const wholes = m.parts.filter(isWhole);
  if (wholes.length < 2) return listedCurries(m);
  const sides = m.parts.filter((p) => roleOf(p) === "side");
  const rest = m.parts.filter((p) => !isWhole(p));
  const restMeal = rest.some((p) => roleOf(p) === "main") ? [rest] : [];
  const firstOf = (ps: MealPart[]) => m.parts.indexOf(ps[0]);
  return [...wholes.map((w) => [w, ...sides]), ...restMeal].sort((a, b) => firstOf(a) - firstOf(b)).map((parts) => ({ ...m, parts }));
}

/** The catalog's wet mains, the curries eaten with rice or bread: on one plate the family has one of them (or two different
 *  ones, a thali's dal and kadhi), never a list of the same kind. */
const WET = ["Rice curry", "Dal", "Gravy"];
/** A list cue in the family's words: "sambar, rasam, kootu et cetera", "like", "or", "some". */
const LIST_CUE = /\b(?:et ?cetera|etc|or|like|such as|some|any|one of)\b|\//i;
/** A plate holding a list of curries of one kind ("rice plus some sambar, rasam, kootu, vatakuzhambu, et cetera, and dal":
 *  live run 29 Nov saved all six on one plate) is one meal per curry, each with the plate's rice or bread, sides and other
 *  parts. A list is three or more wet mains with one kind said twice, or two of one kind said with a list cue; two different
 *  curries (dal and kadhi) stay one plate. */
export function listedCurries(m: ReadMeal): ReadMeal[] {
  const wet = m.parts.filter((p) => { const k = partKind(p); return !!k && WET.includes(k.name); });
  const kinds = wet.map((p) => partKind(p)!.name), repeated = kinds.some((k, i) => kinds.indexOf(k) !== i);
  if (!repeated || !(wet.length >= 3 || LIST_CUE.test(`${m.quote} ${m.often}`))) return [m];
  const rest = m.parts.filter((p) => !wet.includes(p));
  return wet.map((w) => ({ ...m, parts: m.parts.filter((p) => p === w || rest.includes(p)) }));
}

/** A meal of staples alone (rice, roti, curd): no shared meal, the staple goes with the family's other plates. */
export const stapleAlone = (m: ReadMeal): boolean => m.parts.every((p) => !!partKind(p)?.staple);

/** A staple alone said with how often ("rice maybe once a week") as the meal it is: the staple with the plain main its plain
 *  plate has it with (kinds.ts plainPlates: rice with dal). Null when it has no how-often, or no plain plate has the staple. */
function withPlainMain(m: ReadMeal, plates: string[][]): ReadMeal | null {
  if (!m.frequency && !m.days?.length) return null;
  const has = (plate: string[]) => m.parts.some((p) => plate.some((k) => norm(k) === norm(partKind(p)?.name ?? p.kind)));
  const main = plates.find(has)?.find((k) => !catalogKind(k)?.staple);
  return main ? { ...m, parts: [...m.parts, { kind: main, sub: null, dishes: [], words: "" }] } : null;
}

/** The meals of one slot as checked: split to the shape; at a shared meal (`shared`: its plain plates, kinds.ts plainPlates;
 *  null at one person's own) a staple alone said with how often is the plate of it with the plain main, one said without is
 *  dropped. `dropped`: what was left out, in words. The same meal said twice is one meal when saved (addTemplates). */
export function checkMeals(meals: ReadMeal[], shared: string[][] | null): { meals: ReadMeal[]; dropped: string[] } {
  const out: ReadMeal[] = [], dropped: string[] = [];
  for (const m of meals.flatMap(splitMeal)) {
    const meal = shared && stapleAlone(m) ? withPlainMain(m, shared) : m;
    if (!meal) dropped.push(`${m.slot} "${m.quote}": ${m.parts.map((p) => p.kind).join(", ")} alone is no meal`);
    else if (meal.parts.length) out.push(meal);
  }
  return { meals: out, dropped };
}

/** The family's dish a part is filled first from: the saved name of a dish they named in it, when it is a named dish of the
 *  part's kind (never a category word, never a staple). Given by the caller, who knows each dish's place. */
export type DishOf = (kind: string, name: string) => string | null;

/** A meal as a template: each catalog category a kind part (its sub-kind when the catalog has more than one and the read named
 *  one; its first named dish of the kind, as saved), the family's own word a part of its dishes. */
export function templateOf(m: ReadMeal, dishOf: DishOf): MealTemplate {
  const parts = m.parts.map((p): TemplatePart => {
    const k = partKind(p);
    // Their words without a voice note's filler ("dosa, uh, uttapam" is "dosa, uttapam").
    const words = noteText(p.words || p.dishes.join(" or ") || p.kind);
    if (!k) return { items: p.dishes.length ? p.dishes : [words] };
    const sub = k.subs.length > 1 ? catalogSub(k.name, p.sub) : null;
    const dish = k.staple ? null : p.dishes.map((d) => dishOf(k.name, d)).find(Boolean) ?? null;
    return { kind: k.name, ...(sub ? { sub } : {}), words: words.toLowerCase(), ...(dish ? { dish } : {}) };
  });
  // One day's meal comes now and then (owner, 29 Nov: a one-off is "sometimes" at most), its share no words of theirs: a later
  // how often of it stands (addTemplates).
  return { parts, share: occasional(m.frequency ?? (m.oneDay ? ONE_DAY_SHARE : null), m.quote), said: m.frequency || m.days ? m.quote || null : null, ...(m.days?.length ? { days: m.days } : {}) };
}
/** Words that make a meal now and then, whatever else they say ("we usually give him curd rice when he's tired": some days). */
const OCCASIONAL = /\b(?:sometimes|some days|at times|now and then|once in a while|occasionally|a couple of times|when (?:he|she|they|we|i)(?: is| are|s|re| am|m)? (?:tired|sick|unwell|ill|late|busy|hungry|in a hurry|not well)|if (?:he|she|they|we) (?:is|are|s|re)? ?(?:tired|sick|unwell|late|busy))\b/i;
/** A "usually" or "daily" said with words of now and then is "sometimes" (C1: Agastya's curd rice came every dinner). */
export const occasional = (share: MealTemplate["share"], quote: string | null | undefined): MealTemplate["share"] => {
  if (!((share === "usually" || share === "daily") && OCCASIONAL.test((quote ?? "").replace(/[’']/g, "")))) return share ?? null;
  ruleImpact({ stage: "setup", rule: "mealRead.occasional", quote: quote ?? "", before: share, after: "sometimes", effect: "changed" });
  return "sometimes";
};
/** How often a meal told only as one day's comes: now and then. */
export const ONE_DAY_SHARE: Frequency = "rarely";

// ── What the family's sentences say of a meal (owner, 29 Nov) ──
// A meal read is checked against the family's own sentences: structure only (which words sit in which sentence), never a
// dish's meaning. `sentences`: the family's, in plain words; `howOften`: does a sentence say how often (a day, a count, a
// frequency word).

/** The family's sentences, and whether one says how often. */
export type Said = { sentences: readonly string[]; howOften: (sentence: string) => boolean };
const has = (sentence: string, words: string) => { const w = plainWords(words); return !!w && ` ${sentence} `.includes(` ${w} `); };
/** Is a sentence one day's meal: it says when (yesterday, today) or what was had ("we had", "we made"), and no how often. */
export const oneDaySentence = (sentence: string, said: Said): boolean =>
  !said.howOften(sentence) && sentence.split(" ").some((w) => (ONE_DAY_WORDS as readonly string[]).includes(w));
/** The family's sentences that name a dish (its name as whole words). */
const naming = (name: string, said: Said) => said.sentences.filter((x) => has(x, name));
/** Is a dish told only as one day's meal: every sentence naming it is one day's. */
export const oneDayDish = (name: string, said: Said): boolean => { const xs = naming(name, said); return xs.length > 0 && xs.every((x) => oneDaySentence(x, said)); };
/** The sentences a meal's quote is in (a quote may run over two). */
const quoted = (quote: string, said: Said) => { const q = plainWords(quote); return q ? said.sentences.filter((x) => q.includes(x) || ` ${q} `.includes(` ${x} `) || ` ${x} `.includes(` ${q} `)) : []; };

/** A meal read as the family's sentences hold it: a dish told only as one day's is no part of a meal said with how often ("most
 *  days roti and some sabzi" keeps its shape, never "yesterday's" mixed veg as every day's sabzi); a meal said with no how
 *  often whose words are all one day's is `oneDay`. */
export function asSaid(m: ReadMeal, said: Said): ReadMeal {
  if (m.frequency || m.days?.length) {
    const parts = m.parts.map((p) => {
      const keep = p.dishes.filter((d) => !oneDayDish(d, said));
      if (keep.length === p.dishes.length) return p;
      // Its words named the dish: the category is what the plate keeps.
      const named = p.dishes.some((d) => has(plainWords(p.words), d));
      return { ...p, dishes: keep, words: named && !keep.length ? p.kind.toLowerCase() : p.words };
    });
    return { ...m, parts };
  }
  const xs = quoted(m.quote, said);
  return xs.length && xs.every((x) => oneDaySentence(x, said)) ? { ...m, oneDay: true } : m;
}

/** The words a part is named by in a sentence: its kind, its words, its dishes. */
const namesOf = (p: MealPart) => [p.kind, p.words, ...p.dishes].filter(Boolean);
/** A meal by itself (pasta, dosa, poha) keeps only what the family said with it: a main of another sentence is no part of it
 *  ("for dinner we had pasta" beside "dal almost every day" is never pasta with dal). A meal with no such dish, as read. */
export function withOwnParts(m: ReadMeal, said: Said): ReadMeal {
  const wholes = m.parts.filter(isWhole);
  if (!wholes.length) return m;
  const names = (p: MealPart, x: string) => namesOf(p).some((n) => has(x, n));
  // A main the family's sentences never name is kept as read: only one said elsewhere and never with the dish leaves.
  const elsewhere = (p: MealPart) => said.sentences.some((x) => names(p, x)) && !wholes.some((w) => said.sentences.some((x) => names(w, x) && names(p, x)));
  const parts = m.parts.filter((p) => isWhole(p) || roleOf(p) !== "main" || !elsewhere(p));
  return parts.length === m.parts.length ? m : { ...m, parts };
}

/** A side said of one dish ("bread, garlic bread mostly with pasta"), read as a meal of its own at a meal its kind is not had
 *  at: that dish's side (`sideOf`, the dish's category), laid on its plates when saved (sideOn), never a meal of its own. Its
 *  part is the family's own dish it names, the most particular one ("garlic bread", never "bread" beside it). `meal`: the slot's
 *  meal as the catalog says meals; `dishes`: the family's dish names at the slot. Any other meal as read. */
export function asSide(m: ReadMeal, meal: string, dishes: readonly string[], said: Said): ReadMeal {
  const atMeal = (p: Pick<MealPart, "kind" | "dishes" | "words">) => { const k = partKind(p); return !!k && k.meals.includes(meal); };
  if (m.sideOf || m.parts.some(atMeal)) return m;
  const named = dishes.filter((d) => m.parts.some((p) => has(plainWords(p.words), d) || p.dishes.some((x) => plainWords(x) === plainWords(d))));
  const side = named.filter((d) => !named.some((o) => o !== d && has(plainWords(o), d)));
  // The dish it is said with: a meal by itself here, named after "with" in a sentence naming the side.
  const after = said.sentences.filter((x) => named.some((d) => has(x, d))).flatMap((x) => { const at = ` ${x} `.indexOf(" with "); return at < 0 ? [] : [` ${x} `.slice(at + 6).trim()]; });
  const dish = after.flatMap((x) => { const ws = x.split(" "); return ws.flatMap((w, i) => [w, ...(i + 1 < ws.length ? [`${w} ${ws[i + 1]}`] : [])]); })
    .map((w) => partKind({ kind: w, dishes: [], words: w })).find((k) => !!k && k.part === "complete" && k.meals.includes(meal));
  if (!dish || !side.length) return m;
  return { ...m, parts: side.map((d) => ({ kind: d, sub: null, dishes: [d], words: d.toLowerCase() })), sideOf: dish.name };
}

/** A side's parts laid on the plates of the dish it is said with (`side.sideOf`): each plate with that category that lacks them,
 *  its how often said now standing where theirs was never said; with no such plate, the dish with its side is one. */
export function sideOn(templates: readonly MealTemplate[], side: MealTemplate, of: string): MealTemplate[] {
  const holds = (t: MealTemplate) => t.parts.some((p) => isKindPart(p) && norm(p.kind) === norm(of));
  const lacks = (t: MealTemplate) => side.parts.some((p) => !t.parts.some((q) => tplPartKey(q) === tplPartKey(p)));
  if (!templates.some(holds)) return [...templates, { ...side, parts: [{ kind: of, words: of.toLowerCase() }, ...side.parts] }];
  return templates.map((t) => (!holds(t) ? t : { ...t, parts: lacks(t) ? [...t.parts, ...side.parts.filter((p) => !t.parts.some((q) => tplPartKey(q) === tplPartKey(p)))] : t.parts,
    ...(side.said && side.share && !t.said ? { share: side.share, said: side.said } : {}) }));
}

const tplPartKey = (p: TemplatePart): string => (isKindPart(p) ? `k:${norm(p.kind)}|${norm(p.sub ?? "")}|${p.dish ? dishKey(p.dish) : ""}` : "items" in p ? `i:${p.items.map(dishKey).sort().join("|")}` : `l:${norm(p.from)}|${norm(p.kind ?? "")}`);
const tplKey = (t: MealTemplate): string => t.parts.map(tplPartKey).sort().join("+");

/** Is every part of `a` on `b` (its category, and its sub-kind and dish when it names them; a family's word by its dishes): `b`
 *  is a plate of `a`'s with more ("pasta" is on pasta with garlic bread; an egg roll is never on a plain paratha's plate). */
const on = (p: TemplatePart, q: TemplatePart): boolean => (isKindPart(p) && isKindPart(q)
  ? norm(p.kind) === norm(q.kind) && (!p.sub || norm(p.sub) === norm(q.sub ?? "")) && (!p.dish || (!!q.dish && dishKey(p.dish) === dishKey(q.dish)))
  : tplPartKey(p) === tplPartKey(q));
const within = (a: MealTemplate, b: MealTemplate): boolean => a.parts.length > 0 && a.parts.every((p) => b.parts.some((q) => on(p, q)));

/** A part's words with a new reply's joined: each option once ("uttapam or dosa" said again stays "uttapam or dosa"). */
const orWords = (had: string | undefined, more: string): string =>
  [...new Set([had ?? "", more].flatMap((w) => w.split(" or ")).map((w) => w.trim()).filter(Boolean))].join(" or ");

/** The saved meals with the new ones added (new words only add): a meal already saved (the same categories, sub-kinds and named dishes)
 *  keeps its parts, the new words joining its parts' and a how-often said now standing; any other is added after them. */
export function addTemplates(saved: readonly MealTemplate[], added: readonly MealTemplate[]): MealTemplate[] {
  const out = saved.map((t) => ({ ...t, parts: [...t.parts] }));
  for (const t of added) {
    const had = out.find((x) => tplKey(x) === tplKey(t));
    // How often said of a dish now is every plate of it whose how often they never said (owner, 29 Nov: "pasta once in two
    // weeks" is pasta with its garlic bread too, never a plate left to take the rest of the week); one of them it is.
    const of = t.said && t.share ? out.filter((x) => x !== had && !x.said && within(t, x)) : [];
    for (const x of of) Object.assign(x, { share: t.share, said: t.said, ...(t.days?.length ? { days: t.days } : {}) });
    if (!had && of.length) continue;
    if (!had) { out.push(t); continue; }
    had.parts = had.parts.map((p) => {
      const q = t.parts.find((x) => tplPartKey(x) === tplPartKey(p));
      return q && isKindPart(p) && isKindPart(q) && q.words ? { ...p, words: orWords(p.words, q.words) } : p;
    });
    if (t.share || t.days?.length) Object.assign(had, { share: t.share ?? null, said: t.said ?? null, ...(t.days?.length ? { days: t.days } : {}) });
  }
  return out;
}

/** Words that make a reply a change to what was said ("we don't make sambar, rasam and kootu every day; either one of them"). */
const CHANGE_CUE = /\b(?:dont|do not|doesnt|does not|not|never|only|just|either|one of them|instead|actually|no longer|rather|isnt|arent|wrong|no more)\b/;
const plainOf = (s: string): string => s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** A template's words for its parts, each option on its own ("sambar", "rasam"), and the dishes it names. */
const partWordsOf = (t: MealTemplate): string[] => t.parts.flatMap((p) => (isKindPart(p) ? [...(p.words ?? "").split(/ or |,/), p.dish ?? ""] : "items" in p ? p.items : []))
  .map(plainOf).filter((w) => w.length > 2);
const stapleKinds = (t: MealTemplate): string[] => t.parts.filter((p) => isKindPart(p) && !!catalogKind(p.kind)?.staple).map((p) => norm((p as { kind: string }).kind)).sort();
/** A template's mains by kind; the wet ones (WET: dal, a rice curry, a gravy) as one, the curry of the plate. */
const mainKinds = (t: MealTemplate): string[] => t.parts.filter((p) => isKindPart(p) && !catalogKind(p.kind)?.staple)
  .map((p) => { const k = (p as { kind: string }).kind; return WET.some((w) => norm(w) === norm(k)) ? "wet" : norm(k); });

/** A correction's meals in place of the saved ones they correct (spec 2026-11-29 B1: "we make only one of them plus one dry
 *  sabzi" left the six-curry lunch saved, as new words only added). The saved meals of a slot are corrected when a new reply
 *  says a change ("don't", "only", "either one of them", "instead") and names a part of one of them; then each saved meal the
 *  new ones are another version of (the same rice or bread, a main of the same kind) goes. Words that only add (no change
 *  said, or nothing saved named) keep every saved meal. `fresh`: the new replies, in plain words. */
export function correctedAway(saved: readonly MealTemplate[], added: readonly MealTemplate[], fresh: readonly string[]): MealTemplate[] {
  if (!added.length || !saved.length) return [...saved];
  const changes = fresh.map(plainOf).filter((l) => CHANGE_CUE.test(l));
  const names = (t: MealTemplate) => partWordsOf(t).some((w) => changes.some((l) => ` ${l} `.includes(` ${w} `)));
  if (!saved.some(names)) return [...saved];
  const versionOf = (t: MealTemplate, n: MealTemplate) => tplKey(t) !== tplKey(n) && stapleKinds(t).join() === stapleKinds(n).join()
    && mainKinds(t).some((k) => mainKinds(n).includes(k));
  return saved.filter((t) => !added.some((n) => versionOf(t, n)));
}

// ── One common menu (owner 27 Nov): a person's own dishes only where their needs differ ──

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A profile whose needs keep the person off some of the common food: a diet other than the house's, a health need, an allergy. */
const differs = (p: DietProfile, house: DietProfile | null): boolean =>
  (!!p.diet && p.diet !== house?.diet) || !!p.health?.length || !!p.allergies?.length;

/** The people whose needs differ from the house's and for whom the family has not said how it is handled: no own meal or
 *  add-on of theirs, no swap for them, not cooked for apart. Each is one question: a different dish for them, or the common
 *  food adjusted. Everyone else eats the one common menu. */
export function undecidedPeople(db: Db): string[] {
  const profiles = listProfiles(db), house = profiles.find((p) => same(p.who, HOUSE)) ?? null;
  const ownMeal = (who: string) => listSlots(db).some((s) => s.kind !== "main" && s.usual_people.some((x) => same(x, who)));
  const swapFor = (who: string) => listRules(db).some((r) => r.what === "swap" && !!r.who && same(r.who, who));
  return profiles.filter((p) => !same(p.who, HOUSE) && differs(p, house) && !p.separate_plate && !ownMeal(p.who) && !swapFor(p.who)).map((p) => p.who);
}

// ── A meal's shape from the plan's feedback (Shiva's family, 29 Nov: A1, A6) ──

/** Words that make a plate said of a planned day the meal's way, not that day's ("keep it simple like the rest of the week"). */
export const MEAL_WAY = /\b(?:always|usually|generally|normally|every|in general|from now on|keep it (?:simple|consistent|like)|like the rest|rest of the week|consistent|like we (?:said|do)|the way we)\b/;
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** Words that keep a plate to its weekdays for good: "on Fridays", "every Friday", "each Sunday", "weekends". */
const RECURRING = new RegExp(`\\b(?:(?:every|each)\\s+(?:${WEEKDAYS.join("|")})|(?:${WEEKDAYS.join("|")})s|weekends?)\\b`, "i");
/** A plate said of one planned day ("Friday dinner still looks off ... just do one dal with chapati and a sabji, keep it simple
 *  like the rest of the week") is the meal's plate, never Friday's alone: its days go unless the words keep it to those days for
 *  good ("every Friday", "on Sundays"). For the replies after a plan is out, where a weekday names a day of that plan. */
export function planDayOnly(t: MealTemplate): MealTemplate {
  // Only words that say the meal's way: "Friday dinner is light for her, add some paneer" is that Friday's (round 10).
  if (!t.days?.length || RECURRING.test(t.said ?? "") || !MEAL_WAY.test(plainWords(t.said ?? ""))) return t;
  const { days: _d, ...rest } = t;
  return rest;
}

/** A whole dish's kind on a plate by itself ("Lemon rice"), the template's one part. */
const loneWhole = (t: MealTemplate): string | null => {
  const ks = t.parts.filter(isKindPart);
  return ks.length === 1 && t.parts.length === 1 && catalogKind(ks[0].kind)?.part === "complete" ? norm(ks[0].kind) : null;
};
/** A whole dish said once with what goes with it ("lemon rice ... there's always a sabji and some curd with it") has it each
 *  time at that meal (A6: capsicum rice and mango rice came alone): a template of that dish's kind alone takes the parts the
 *  meal's other plates of that kind are said with (the fullest, of no days). A dish never said with anything stays by itself
 *  (pasta alone is pasta). */
export function withCompanions(templates: readonly MealTemplate[]): MealTemplate[] {
  return templates.map((t) => {
    const kind = loneWhole(t);
    if (!kind) return t;
    const fuller = templates.filter((o) => o !== t && !o.days?.length && o.parts.length > 1 && o.parts.some((p) => isKindPart(p) && norm(p.kind) === kind))
      .sort((a, b) => b.parts.length - a.parts.length)[0];
    if (!fuller) return t;
    const others = fuller.parts.filter((p) => !(isKindPart(p) && norm(p.kind) === kind));
    return { ...t, parts: [...t.parts, ...others] };
  });
}

/** Several whole dishes on one plate are the meal's choices, never one plate (Shiva's family, 29 Nov: "idli with sambar, or dosa
 *  with a sabji, sometimes upma, poha also works" saved as one tiffin of poha, idli, sambar, dosa, upma and sabzi, planned as six
 *  dishes a day): one plate for each whole dish, with the plate's sides; its curries go with no whole dish (a whole dish is a meal
 *  by itself). A plate with one whole dish, or none, is kept as said; one whole dish named twice is one. */
export function wholePlates(templates: readonly MealTemplate[]): MealTemplate[] {
  return templates.flatMap((t) => {
    const wholes = t.parts.filter((p) => isKindPart(p) && catalogKind(p.kind)?.part === "complete")
      .filter((p, i, all) => all.findIndex((q) => isKindPart(q) && isKindPart(p) && norm(q.kind) === norm(p.kind)) === i);
    if (wholes.length < 2) return [t];
    const sides = t.parts.filter((p) => isKindPart(p) && catalogKind(p.kind)?.part === "side");
    return wholes.map((w) => ({ ...t, parts: [w, ...sides] }));
  }).filter((t, i, all) => all.findIndex((o) => tplKey(o) === tplKey(t) && (o.days ?? []).join() === (t.days ?? []).join()) === i);
}
