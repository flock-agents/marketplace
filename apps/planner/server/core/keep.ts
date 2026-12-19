// This time, from now on, or ask (spec part 6): what a request about a planned meal keeps. The read says which kind each touch
// is; code holds the guarantees: a standing need is saved only for "from now on", an unclear one is held back and asked about
// with two options, and the family is told in one line, worded here from what was saved, never by the model.
import type { LibraryDish } from "../dishBook";
import { findPerson, ownerRelation, quoteWords, relationWord, type Changes } from "./edits";
import { ASSISTANT, type ChatLine } from "./householdStore";
import type { ReadResult, Touch } from "./read";
import { allNeeds, holdsFor, type Household, type Need, type Routine, type RoutineMeal, type TreeNode } from "./types";
import { sayFill, sayShape, shapeBody } from "./shapes";
import { capital, chatName, sayPeople } from "./names";

export type Keep = "this_time" | "from_now" | "option" | "unclear";
export const KEEPS: readonly Keep[] = ["this_time", "from_now", "option", "unclear"];
export type NeedUpsert = NonNullable<NonNullable<Changes["needs"]>["upsert"]>[number];
/** A request that did not say whether it holds this time only or every week: the question and its two options, and the standing
 *  need held back until they answer. `asked`: when it was asked (ISO). */
export type PendingChoice = { question: string; options: [string, string]; need: NeedUpsert; asked: string;
  /** Set for what goes with a dish (its dish's name): asked as "every time <dish> is made", with no weekday of its own. */
  dish?: string;
  /** Set when the meal asked about was not planned yet (its date): "Just this <weekday>" keeps the need on that day only. */
  date?: string };
/** Is a need upsert the same pairing as another: on the same node (the household when none), and either's `when` words hold for
 *  the other's (a re-read "Egg Satti Soru" and the held "satti soru" are one). */
export function samePairing(a: NeedUpsert, b: NeedUpsert): boolean {
  const node = (n: NeedUpsert) => String(n.node ?? "").trim().toLowerCase() || "household";
  const when = (n: NeedUpsert) => (Array.isArray(n.when) ? n.when.map(String).filter((w) => w.trim()) : []);
  const wa = when(a), wb = when(b);
  return node(a) === node(b) && !!wa.length && !!wb.length && (wa.some((w) => holdsFor({ when: wb }, [w])) || wb.some((w) => holdsFor({ when: wa }, [w])));
}

/** The one plain line that says what was kept ("" for unclear: the question is asked instead). */
export function keepLine(k: { keep: Keep | undefined; weekday: string; meal: string; /** Saved, not yet planned (owed.ts): update_plan changes the meal. */ saved?: boolean }): string {
  if (k.keep === "from_now") return `Saved: every ${k.weekday} from now on.`;
  // An option for any day of the week names its meal only ("Added to your dinner options.").
  if (k.keep === "option") return `Added to your ${[k.weekday, k.meal.toLowerCase()].filter(Boolean).join(" ")} options.`;
  if (k.keep === "unclear") return "";
  return k.saved ? `Saved for this ${k.weekday} only.` : `Changed this ${k.weekday} only.`;
}

export function choiceFor(_t: Pick<Touch, "date" | "meal">, weekday: string): PendingChoice["options"] {
  return [`Just this ${weekday}`, `Every ${weekday}`];
}
export const choiceQuestion = (weekday: string) => `Just this ${weekday}, or every ${weekday}?`;
/** The question and its two options for what goes with a dish: "Just this Saturday, or every time Egg Satti Soru is made?". */
export const pairingChoice = (weekday: string, dish: string): { question: string; options: [string, string] } =>
  ({ question: `Just this ${weekday}, or every time ${dish} is made?`, options: [`Just this ${weekday}`, "Every time"] });

/** Their reply to a pending choice: "always" only when a family line starts with the "Every …" option (a button, or the words
 *  typed); any other reply leaves the change as this time only. */
export function settleChoice(c: PendingChoice, fresh: readonly ChatLine[], _read: ReadResult): "always" | "once" {
  const every = c.options[1].trim().toLowerCase();
  return fresh.some((l) => l.who !== ASSISTANT && l.text.trim().toLowerCase().startsWith(every)) ? "always" : "once";
}

export const DAY_WORDS: Record<string, RegExp> = {
  Monday: /\bmon(day)?s?\b/i, Tuesday: /\btue(s|sday)?s?\b/i, Wednesday: /\bwed(nesday)?s?\b/i, Thursday: /\bthu(rs|rsday)?s?\b/i,
  Friday: /\bfri(day)?s?\b/i, Saturday: /\bsat(urday)?s?\b/i, Sunday: /\bsun(day)?s?\b/i,
};
/** Is a need upsert about this meal on this weekday: its meals name the meal (a need for every meal is never one meal's), and its days (or, with no days,
 *  its words) name the weekday. */
export function needAt(n: NeedUpsert, weekday: string, meal: string): boolean {
  const meals = Array.isArray(n.meals) ? n.meals : [];
  if (!meals.length || !meals.some((m) => String(m).trim().toLowerCase() === meal.trim().toLowerCase())) return false;
  const re = DAY_WORDS[weekday];
  return !!re && re.test(typeof n.days === "string" && n.days.trim() ? n.days : String(n.text ?? ""));
}

/** Is a need upsert what goes with a dish on this touched meal (a pairing): it holds only when a dish is there (`when`), one of
 *  the meal's dishes is it, and its meals, when it names any, hold this meal. */
export function pairsAt(n: NeedUpsert, t: { meal: string; dishes?: readonly string[] }): string | null {
  const when = Array.isArray(n.when) ? n.when.map(String).filter((w) => w.trim()) : [];
  if (!when.length || !t.dishes?.length) return null;
  const meals = Array.isArray(n.meals) ? n.meals : [];
  if (meals.length && !meals.some((m) => String(m).trim().toLowerCase() === t.meal.trim().toLowerCase())) return null;
  return t.dishes.find((d) => holdsFor({ when }, [d])) ?? null;
}

/** The needs a touch that is not "from now on" must not save: each need upsert at that touch's meal and weekday comes off the
 *  changes. `held`: the first one taken off for an unclear touch, with that touch and its weekday (asked about, saved on "Every").
 *  What goes with a dish on that meal (pairsAt; `dishes`: the planned meal's) is a standing need of the dish, not of the day: at a
 *  this-time or unclear touch it is never saved unasked, and is held and asked about ("every time <dish> is made"), `dish` named. */
export function holdBack(changes: Changes, touches: readonly (Touch & { weekday: string; dishes?: readonly string[] })[]): { changes: Changes; dropped: NeedUpsert[]; held: { need: NeedUpsert; touch: Touch; weekday: string; dish?: string } | null } {
  const upsert = changes.needs?.upsert ?? [];
  const dropped: NeedUpsert[] = [];
  let held: { need: NeedUpsert; touch: Touch; weekday: string; dish?: string } | null = null;
  const kept = upsert.filter((n) => {
    // A hard need (a fast, an allergy, a diet) is never held back: it is said for its own sake, not as this meal's wish.
    if (n.hard === true) return true;
    const kind = (x: Touch) => x.keep ?? "this_time";
    const p = touches.map((x) => ({ x, dish: kind(x) === "this_time" || kind(x) === "unclear" ? pairsAt(n, x) : null })).find((y) => y.dish);
    const t = p?.x ?? touches.find((x) => kind(x) !== "from_now" && needAt(n, x.weekday, x.meal));
    if (!t) return true;
    dropped.push(n);
    if ((p || t.keep === "unclear") && !held) held = { need: n, touch: t, weekday: t.weekday, ...(p?.dish ? { dish: p.dish } : {}) };
    return false;
  });
  if (!dropped.length) return { changes, dropped, held: null };
  return { changes: { ...changes, needs: { ...changes.needs, upsert: kept } }, dropped, held };
}

/** The one weekday a need's days name ("Fridays": Friday), or null when they name none or several. */
export function weekdayOfNeed(n: Pick<NeedUpsert, "days">): string | null {
  const days = typeof n.days === "string" ? n.days : "";
  const named = Object.keys(DAY_WORDS).filter((w) => DAY_WORDS[w].test(days));
  return named.length === 1 ? named[0] : null;
}

/** A dish the family put on their options (the read's `options`), as code saves it. */
export type OptionAsked = { dish: string; meal: string; weekdays: string[]; every_days: number | null; quote: string };

/** An option is never a household need (owner, 8 Dec: "Add this rice for Saturday lunch option" was saved as the household need
 *  "Egg Satti Soru as an option for Saturday lunch"): a need upsert on the household (or on no node) that names an option's dish,
 *  at the option's meal or in words that read as an option ("option", "sometimes", "now and then"), comes off the changes. A need
 *  on a person or a group stays ("dad doesn't have Satti Soru"), as does a hard one and one that holds only when the dish is on
 *  the plate (its `when` names it: what goes with the dish). Used on the read's changes and on its check's corrections alike. */
export function dropOptionNeeds(changes: Changes, options: readonly OptionAsked[]): { changes: Changes; dropped: NeedUpsert[] } {
  const upsert = changes.needs?.upsert ?? [];
  if (!options.length || !upsert.length) return { changes, dropped: [] };
  const low = (t: unknown) => String(t ?? "").trim().toLowerCase();
  const names = (n: NeedUpsert, dish: string) => low(n.text).includes(low(dish));
  const pairs = (n: NeedUpsert, dish: string) => (Array.isArray(n.when) ? n.when : []).some((w) => low(w).includes(low(dish)) || low(dish).includes(low(w)));
  const household = (n: NeedUpsert) => !low(n.node) || low(n.node) === "household";
  const atMeal = (n: NeedUpsert, meal: string) => (Array.isArray(n.meals) ? n.meals : []).some((m) => low(m) === low(meal));
  const asOption = (n: NeedUpsert) => OPTION_WORDS.test(String(n.text ?? ""));
  const dropped: NeedUpsert[] = [];
  const kept = upsert.filter((n) => {
    const hit = n.hard !== true && household(n) && options.some((o) => low(o.dish) && names(n, o.dish) && !pairs(n, o.dish) && (atMeal(n, o.meal) || asOption(n)));
    if (hit) dropped.push(n);
    return !hit;
  });
  return dropped.length ? { changes: { ...changes, needs: { ...changes.needs, upsert: kept } }, dropped } : { changes, dropped };
}

/** Words that make a need read as an option. */
const OPTION_WORDS = /\b(options?|sometimes|now and then|occasionally|once in a while)\b/i;
/** Words that ask for a dish as one of a meal's choices: an option word, or adding it to the list ("add", "put", "include"). */
const ASKED_AS_OPTION = /\b(options?|choices?|sometimes|now and then|occasionally|once in a while|every (?:few|other|couple)|add|put|include|rotate)\b/i;
/** Do the family's words for an option ask for it as one (fix round 1: the pairing line and a voice note were saved as options
 *  of Egg Satti Soru, the reel's dish, and said "Added to your Saturday lunch options."). Plumbing on their words. */
export const askedAsOption = (quote: string): boolean => ASKED_AS_OPTION.test(quote);

/** "Sat", "saturday" or "Saturdays" as the weekday's full name ("Saturday"); "" for anything else. */
export const longDay = (w: string): string => Object.keys(DAY_WORDS).find((d) => d.slice(0, 3).toLowerCase() === w.trim().slice(0, 3).toLowerCase()) ?? "";

/** Words for a parent, as whoever speaks says them ("Appa" from Manish is Manish's father), and the word the reply uses for them. */
const PARENT_WORDS: { re: RegExp; rel: "father" | "mother"; say: string }[] = [
  { re: /\b(appa|pappa|papa|dad|daddy|father|baba|abba|pitaji|bapu)\b(?![-\s]in[-\s]law)/gi, rel: "father", say: "dad" },
  { re: /\b(amma|mummy|mum|mom|mommy|mother|maa|ammi|mataji)\b(?![-\s]in[-\s]law)/gi, rel: "mother", say: "mum" },
];
/** The relation to the planner's owner of whoever said a line: their Flock relation, or the tree node of that name; "" for the
 *  owner or someone not known. */
export function speakerRelation(tree: readonly TreeNode[], who: { name?: string | null; relation?: string | null }): string {
  const rel = relationWord(who.relation);
  if (rel) return rel;
  const n = who.name ? tree.find((x) => x.kind === "person" && x.name.trim().toLowerCase() === who.name!.trim().toLowerCase()) : undefined;
  return n ? relationWord(n.id) : "";
}
/** The person the family's lines of one message are from (owner, 15 Dec: a read-back to that person says "you"): one speaker
 *  only, their node by name (or, when no name matches, the one person whose first name is the speaker's first word), else by
 *  the relation Flock gave ("self"/"owner" the owner's node). A speaker it cannot place is nobody: never "you" by a guess,
 *  never the owner by default. Null when the lines have several speakers or the speaker is no person in the tree. */
export function speakerId(tree: readonly TreeNode[], lines: readonly { who: string; relation?: string | null }[]): string | null {
  const whos = [...new Set(lines.map((l) => l.who.trim().toLowerCase()).filter(Boolean))];
  if (whos.length !== 1) return null;
  const line = lines.find((l) => l.who.trim())!;
  const people = tree.filter((n) => n.kind === "person");
  const low = (s: string) => s.trim().toLowerCase();
  const byName = people.find((n) => low(n.name) === whos[0]);
  if (byName) return byName.id;
  const first = whos[0].split(/\s+/)[0];
  const byFirst = people.filter((n) => low(n.name).split(/\s+/)[0] === first);
  if (byFirst.length === 1) return byFirst[0].id;
  const said = low(line.relation ?? "");
  if (["self", "owner", "me"].includes(said)) return people.find((n) => ["self", "owner", "me"].includes(low(n.id)))?.id ?? null;
  const rel = relationWord(line.relation);
  return rel ? people.find((n) => n.id === rel)?.id ?? null : null;
}
/** The people a need's words name by a parent word ("Appa"), each with the tree's person it is (resolved from whoever said it:
 *  Manish's "Appa" is the owner's father-in-law) and the word the family is told ("dad"). Code's words, never the model's. */
export function namedParents(text: string, tree: readonly TreeNode[], speaker: string): { word: string; node: TreeNode | null; say: string }[] {
  const out: { word: string; node: TreeNode | null; say: string }[] = [];
  for (const p of PARENT_WORDS) for (const m of text.matchAll(p.re)) {
    const own = speaker && speaker !== "self" ? ownerRelation(speaker, p.rel) : p.rel;
    const node = own ? findPerson(tree, { name: "", relation: own }) : null;
    if (!out.some((x) => x.word.toLowerCase() === m[0].toLowerCase())) out.push({ word: m[0], node, say: p.say });
  }
  return out;
}
/** One person, one entry, for one message (fix round 1, cg-my-dad-legacy: a tree kept from before Task 4 holds `father` named
 *  "my dad", with his home lunch, and `father-in-law`; Manish's "my dad" is both, one by the node's name and one by his relation,
 *  and a second home lunch was written on `father-in-law`). For each parent word in a family line, the node named by that word
 *  (findPerson) and the node the speaker's relation resolves it to (namedParents) when they are two nodes: one person. Not when
 *  the lines also name either by a word of its own that is no parent word ("my dad and my father-in-law"). */
export function oneEntryFor(tree: readonly TreeNode[], lines: readonly ChatLine[]): [string, string][] {
  const out: [string, string][] = [];
  const said = lines.filter((l) => l.who !== ASSISTANT);
  const text = ` ${quoteWords(said.map((l) => l.text).join(" "))} `;
  for (const l of said) {
    const speaker = speakerRelation(tree, { name: l.who, relation: l.relation });
    for (const p of namedParents(l.text, tree, speaker)) {
      const byName = findPerson(tree, { name: p.word, relation: "" });
      const byRel = p.node;
      if (!byName || !byRel || byName.id === byRel.id || out.some(([a, b]) => [a, b].includes(byName.id) || [a, b].includes(byRel.id))) continue;
      const own = [byName, byRel].flatMap((n) => [n.name.replace(/^(my|our)\s+/i, ""), n.id]).map(quoteWords)
        .filter((w) => w && !PARENT_WORDS.some((x) => new RegExp(`^(?:${x.re.source})$`, "i").test(w)));
      if (own.some((w) => text.includes(` ${w} `))) continue;
      out.push([byName.id, byRel.id]);
    }
  }
  return out;
}

/** The message's writes on one person of a pair (oneEntryFor) go where that person's entry already is: a where rule for a meal
 *  and place the other node already holds is written on that node (by its id), and so is a need whose words the other node
 *  already holds; two writes of the same where rule on both, with none saved, are one, on the first written. Plumbing. */
export function ontoSaved(c: Changes, h: Pick<Household, "tree" | "routine">, pairs: readonly [string, string][]): Changes {
  if (!pairs.length) return c;
  const other = (id: string) => { const p = pairs.find(([a, b]) => a === id || b === id); return p ? (p[0] === id ? p[1] : p[0]) : null; };
  const low = (v: unknown) => String(v ?? "").trim().toLowerCase();
  const whereKey = (w: { meal?: unknown; where?: unknown }) => `${low(w.meal)}|${low(w.where)}`;
  const where = c.routine?.where?.upsert;
  let changed = false;
  const firstOn = new Map<string, string>();
  const nextWhere = where?.map((u) => {
    const o = other(String(u.who ?? ""));
    if (!o) return u;
    const saved = (h.routine.where ?? []).find((w) => w.who === o && whereKey(w) === whereKey(u));
    const mine = (h.routine.where ?? []).some((w) => w.who === u.who && whereKey(w) === whereKey(u));
    if (saved && !mine) { changed = true; return { ...u, who: o, id: saved.id }; }
    const pairKey = `${[u.who, o].sort().join("+")}|${whereKey(u)}`;
    const first = firstOn.get(pairKey);
    if (first === undefined) { firstOn.set(pairKey, String(u.who)); return u; }
    if (first !== u.who) { changed = true; return { ...u, who: first }; }
    return u;
  });
  const needs = c.needs?.upsert;
  const nextNeeds = needs?.map((u) => {
    const o = other(String(u.node ?? ""));
    if (!o) return u;
    const theirs = h.tree.find((n) => n.id === o)?.needs.find((x) => low(x.text) === low(u.text));
    const mine = h.tree.find((n) => n.id === u.node)?.needs.some((x) => low(x.text) === low(u.text));
    if (!theirs || mine) return u;
    changed = true;
    return { ...u, node: o, id: theirs.id };
  });
  if (!changed) return c;
  return { ...c, ...(nextWhere ? { routine: { ...c.routine, where: { ...c.routine!.where, upsert: nextWhere } } } : {}), ...(nextNeeds ? { needs: { ...c.needs, upsert: nextNeeds } } : {}) };
}

/** A pairing's dish, by the name it is planned or kept under (`names`); else its first `when` word, capitalised. */
export function pairingDish(n: Pick<Need, "when">, names: readonly string[]): string {
  const hit = names.find((d) => holdsFor(n, [d]));
  const w = (n.when ?? [])[0]?.trim() ?? "";
  return hit ?? w.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
/** Relations a speaker may have to someone in the tree, as the tree keeps them (the owner's). */
const VIEWS = ["father", "mother", "son", "daughter", "husband", "wife", "father-in-law", "mother-in-law", "self"];
/** How whoever speaks (`speaker`: their relation to the owner; "" or "self" for the owner) calls a person of the tree, from the
 *  person's relation in it: the owner's father-in-law is the husband's "dad"; "" when the tree keeps no relation for them. */
export function wordFor(node: TreeNode, speaker: string): string {
  const own = node.id === "self" ? "self" : relationWord(node.id);
  if (!own) return "";
  const view = !speaker || speaker === "self" ? own : VIEWS.find((x) => ownerRelation(speaker, x) === own) ?? "";
  if (!view || view === "self" || own === speaker) return "";
  return view === "father" ? "dad" : view === "mother" ? "mum" : `your ${view}`;
}
const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The one line that says a pairing was saved, worded here: "Saved: whenever Egg Satti Soru is made, no egg curry or boiled eggs,
 *  and steamed rice for dad." The words after the need's own "When …," are what goes with it; a person in them is said by code's
 *  word for them, from their relation in the tree as the speaker sees it (wordFor): a parent word ("Appa"), the tree's own
 *  relation word or name for them ("father-in-law"), and "him" / "her" in a need on that person. */
export function pairingLine(n: Pick<Need, "text" | "when"> & { node?: string; shape?: Need["shape"]; meals?: string[] }, dish: string, tree: readonly TreeNode[], speaker: string): string {
  // A need stored as a `when` shape is said from the shape, never from its text.
  if (n.shape && "when" in n.shape && n.node) return sayShape({ ...n, meals: n.meals ?? [], node: n.node } as Need & { node: string }, tree);
  const text = n.text.trim();
  let rest = /^when\b[^,]*,\s*(.+)$/i.exec(text)?.[1] ?? text;
  // One pass over the words, so a word put in is never matched again; a parent word, resolved from whoever speaks, comes first.
  const says = new Map<string, string>();
  for (const p of namedParents(rest, tree, speaker)) says.set(p.word.toLowerCase(), p.node ? wordFor(p.node, speaker) || p.say : p.say);
  const isParentWord = (w: string) => PARENT_WORDS.some((p) => new RegExp(`^(?:${p.re.source})$`, "i").test(w));
  for (const node of tree.filter((x) => x.kind === "person")) {
    const say = wordFor(node, speaker);
    if (!say) continue;
    for (const w of [node.name, node.name.replace(/^(my|our)\s+/i, ""), node.id]) {
      const k = w.trim().toLowerCase();
      if (k && (relationWord(k) || k === node.id) && !isParentWord(k) && !says.has(k)) says.set(k, say);
    }
    if (n.node === node.id) { says.set("him", say); says.set("her", say); }
  }
  if (says.size) {
    const words = [...says.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
    rest = rest.replace(new RegExp(`\\b(?:(?:my|our|your|the)\\s+)?(${words})\\b(?![-\\s]in[-\\s]law)`, "gi"), (m, w: string) => says.get(w.toLowerCase()) ?? m);
  }
  rest = rest.replace(/[.\s]+$/, "");
  return `Saved: whenever ${dish} is made, ${rest.charAt(0).toLowerCase()}${rest.slice(1)}.`;
}

/** The plain line for any other need a message saved or changed (since owner 18 Dec logged only, never said: cycle.ts
 *  SAVED_LINE), worded from the need as saved (fix round 1: "Aarav doesn't like
 *  the bottle gourd" was saved and never said): "Saved: no bottle gourd for Aarav."; a need on a person or group whose words do
 *  not name them says whose it is ("Saved for Aarav: no bottle gourd."). */
export function savedLine(n: Pick<Need, "text"> & { node?: string; shape?: Need["shape"]; meals?: string[] }, tree: readonly TreeNode[]): string {
  if (n.shape && n.node) return sayShape({ ...n, meals: n.meals ?? [], node: n.node } as Need & { node: string }, tree);
  // A person with no name of their own is said as the owner says them, in the line and its "for" (names.ts).
  const text = sayPeople(n.text.trim().replace(/[.\s]+$/, ""), tree);
  if (!text) return "";
  const node = tree.find((x) => x.id === n.node);
  const bare = node ? quoteWords(node.name.replace(/^(my|our)\s+/i, "")) : "";
  const whose = node && node.kind !== "household" && bare && !` ${quoteWords(text)} `.includes(` ${bare} `) ? chatName(tree, node.id) : "";
  // The first word is lowered unless it is a person's name.
  const first = text.split(/\s+/)[0].toLowerCase();
  const named = tree.some((x) => x.kind !== "household" && x.name.trim().split(/\s+/)[0].toLowerCase() === first);
  const said = named ? text : `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  return whose ? `Saved for ${whose}: ${said}.` : `Saved: ${said}.`;
}
/** The plain line for a need a message removed, worded from the need as it was saved. */
export const removedNeedLine = (text: string): string => `Removed: ${text.trim().replace(/[.\s]+$/, "")}.`;

/** A rule or option the family can see and remove, as listed (savedRules): a need by its id, an option by its dish key and meal. */
export type RuleItem = ({ kind: "need"; id: string } | { kind: "option"; key: string; meal: string; name: string; days: string[] } | { kind: "one_meal" }) & { label: string };
/** A list of saved rules sent to the family: their next line may pick one to remove ("remove 2"). `asked`: when it was sent. */
export type PendingRules = { items: RuleItem[]; asked: string };
export type RulesAsked = { weekday: string | null; meal: string | null };

/** Do a need's days name this weekday (in words: "Saturdays", "weekends", "weekdays"). */
const daysName = (days: string, weekday: string): boolean => {
  const re = DAY_WORDS[weekday];
  if (!re) return false;
  if (re.test(days)) return true;
  const weekend = weekday === "Saturday" || weekday === "Sunday";
  return weekend ? /\bweekends?\b/i.test(days) : /\b(weekdays?|school days)\b/i.test(days);
};
const LONG_DAY: Record<string, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };

/** What is saved for a day and meal (`q`; null for any), in the order listed: the options on the dish list for it (any-day ones only
 *  when no day is asked), then each standing need whose days name the day (any need when no day is asked) and holds at the
 *  meal, and each pairing that goes with a listed option. */
export function savedRules(h: Household, options: readonly LibraryDish[], q: RulesAsked): RuleItem[] {
  const day = q.weekday ? longDay(q.weekday) : "";
  const meal = q.meal?.trim().toLowerCase() ?? "";
  const quoted = (label: string, quote: string | null | undefined) => (quote?.trim() ? `${label}: "${quote.trim()}"` : label);
  const opts = options.filter((o) => {
    const days: string[] = (() => { try { const v = JSON.parse(o.days ?? "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })();
    return (!meal || o.slot.trim().toLowerCase() === meal) && (!day ? true : days.some((d) => LONG_DAY[d] === day));
  });
  const items: RuleItem[] = opts.map((o) => {
    const days: string[] = (() => { try { const v = JSON.parse(o.days ?? "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })();
    const when = [days.map((d) => LONG_DAY[d] ?? d).join(" and "), o.slot.toLowerCase()].filter(Boolean).join(" ");
    return { kind: "option", key: o.key, meal: o.slot, name: o.name, days, label: quoted(`${o.name}, an option for ${when}`, o.said) };
  });
  // One meal for everyone holds at every meal of every day: listed first, when no day is asked.
  if (h.routine.oneMeal && !day) items.unshift({ kind: "one_meal", label: quoted(ONE_MEAL_LABEL, h.routine.oneMeal.said?.quote) });
  const names = opts.map((o) => o.name);
  for (const n of allNeeds(h)) {
    const atMeal = !meal || !n.meals.length || n.meals.some((m) => m.trim().toLowerCase() === meal);
    const onDay = !day || (!!n.days && daysName(n.days, day)) || (!!n.when?.length && names.some((d) => holdsFor(n, [d])));
    if (!atMeal || !onDay) continue;
    const whose = n.node === "household" ? "" : ` (${chatName(h.tree, n.node)})`;
    items.push({ kind: "need", id: n.id, label: quoted(`${sayPeople(n.text, h.tree)}${whose}`, n.said?.quote) });
  }
  return items;
}

/** The saved rules and options for a day and meal, numbered, each with the family's own words (the answer's view; its ask
 *  RULES_REMOVE_ASK is beside it, round 4); one plain line when nothing is saved. Worded here from what is saved, never by the
 *  model. */
export function savedRulesText(h: Household, options: readonly LibraryDish[], q: RulesAsked): string {
  return rulesText(savedRules(h, options, q), q);
}
export function rulesText(items: readonly RuleItem[], q: RulesAsked): string {
  const day = q.weekday ? longDay(q.weekday) : "";
  const meal = q.meal?.trim().toLowerCase() ?? "";
  const what = day && meal ? `${day} ${meal}` : day ? `${day}s` : meal;
  if (!items.length) return what ? `Nothing is saved for ${what}.` : "Nothing is saved yet.";
  return [what ? `Your rules for ${what}:` : "Your rules and options:", ...items.map((x, n) => `${n + 1}. ${x.label}`)].join("\n");
}
/** The ask beside a listed set of saved rules: their next line can pick one to remove. */
export const RULES_REMOVE_ASK = "Say which to remove.";

/** A line that is only a pick from a listed set of rules (fix round 1: "drop 2 rotis from dinner" deleted rule 2, and "cancel
 *  saturday lunch, we're eating out" was asked "which one?", neither read): the whole line is a number ("2", "no. 2", "number 2",
 *  "remove 2"), an ordinal ("the second one", "remove the last one"), or "remove the X one" / "remove X" whose words X name a
 *  listed item and nothing else. */
const VERB = String.raw`(?:please\s+)?(?:remove|delete|drop|undo|cancel|take\s+(?:off|out))`;
const PICK_NUMBER = new RegExp(String.raw`^\s*(?:${VERB}\s+)?(?:(?:no\.?|number|#|item)\s*)?(\d{1,2})\s*[.!]?\s*$`, "i");
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const PICK_ORDINAL = new RegExp(String.raw`^\s*(?:${VERB}\s+)?(?:the\s+)?(${ORDINALS.join("|")}|last)(?:\s+one)?\s*[.!]?\s*$`, "i");
const PICK_WORDS = new RegExp(String.raw`^\s*${VERB}\s+(?:the\s+)?([a-z][a-z' -]*?)(?:\s+(?:one|rule|option))?\s*[.!]?\s*$`, "i");
/** Words of "remove the X one" that say nothing of which item. */
const PICK_FILLER = new Set(["the", "one", "rule", "option", "please", "that", "this", "about", "for", "a", "an", "of", "with"]);
/** Which listed rule a family line picks, in code, when the line is only a pick (above): by its number or ordinal, else by its
 *  words, every one found in exactly one item. `ambiguous` when a number or ordinal is out of the list or the words fit several;
 *  null for any other line, which is then read as usual. */
export function pickRule(p: PendingRules, lines: readonly ChatLine[]): { item: RuleItem } | { ambiguous: true } | null {
  const said = lines.filter((l) => l.who !== ASSISTANT);
  if (said.length !== 1) return null;
  const text = said[0].text;
  const at = (n: number) => { const item = p.items[n]; return item ? { item } : { ambiguous: true as const }; };
  const num = PICK_NUMBER.exec(text);
  if (num) return at(Number(num[1]) - 1);
  const ord = PICK_ORDINAL.exec(text);
  if (ord) return at(ord[1].toLowerCase() === "last" ? p.items.length - 1 : ORDINALS.indexOf(ord[1].toLowerCase()));
  const words = PICK_WORDS.exec(text);
  if (!words) return null;
  const want = quoteWords(words[1]).split(" ").filter((w) => w && !PICK_FILLER.has(w));
  if (!want.length) return null;
  const hits = p.items.filter((x) => { const have = ` ${quoteWords(x.label)} `; return want.every((w) => have.includes(` ${w} `)); });
  return hits.length === 1 ? { item: hits[0] } : hits.length > 1 ? { ambiguous: true } : null;
}
/** The line that says what was removed, worded from the item removed. */
export function removedLine(x: RuleItem, needText: string): string {
  if (x.kind === "one_meal") return ONE_MEAL_REMOVED_LINE;
  if (x.kind === "option") return `Removed ${x.name} from your ${[x.days.map((d) => LONG_DAY[d] ?? d).join(" and "), x.meal.toLowerCase()].filter(Boolean).join(" ")} options.`;
  return `Removed: ${needText.trim().replace(/[.\s]+$/, "")}.`;
}

/** One meal for everyone (owner, 9 Dec): a household preference on the routine, said and listed in code's words. Nothing saved is
 *  the default, someone who can't eat the meal's dish gets one more easy dish on their plate. */
export const ONE_MEAL_ON_LINE = "Saved: one meal for everyone, no separate dishes.";
export const ONE_MEAL_OFF_LINE = "Saved: a separate easy dish for whoever can't eat the meal.";
export const ONE_MEAL_LABEL = "One meal for everyone, no separate dishes";
export const ONE_MEAL_REMOVED_LINE = "Removed: one meal for everyone, no separate dishes.";

/** The one line that says what a message did to the one-meal preference (`before`, `after`: saved or not): "" when it did not
 *  change. */
export const oneMealLine = (before: boolean, after: boolean): string => (before === after ? "" : after ? ONE_MEAL_ON_LINE : ONE_MEAL_OFF_LINE);

/** One meal for everyone is kept on the routine, never also as a need or a routine word: a household need (or one on no node)
 *  that is not hard, and a routine word, whose words are the one-meal quote's (either holds the other) come off the changes.
 *  Plumbing by text, on the read's changes and its check's alike. */
export function dropOneMealNeeds(changes: Changes, quote: string): { changes: Changes; dropped: string[] } {
  const q = quoteWords(quote);
  if (!q) return { changes, dropped: [] };
  const same = (t: unknown) => { const w = quoteWords(String(t ?? "")); return !!w && (w.includes(q) || q.includes(w)); };
  const household = (n: NeedUpsert) => { const node = String(n.node ?? "").trim().toLowerCase(); return !node || node === "household"; };
  const dropped: string[] = [];
  const upsert = changes.needs?.upsert;
  const kept = upsert?.filter((n) => { const hit = n.hard !== true && household(n) && same(n.said?.quote); if (hit) dropped.push(String(n.text ?? "")); return !hit; });
  const add = changes.routine?.words?.add;
  const keptWords = add?.filter((w) => { const hit = same(w); if (hit) dropped.push(w); return !hit; });
  if (!dropped.length) return { changes, dropped };
  return { changes: { ...changes,
    ...(kept && kept.length !== upsert!.length ? { needs: { ...changes.needs, upsert: kept } } : {}),
    ...(keptWords && keptWords.length !== add!.length ? { routine: { ...changes.routine, words: { ...changes.routine!.words, add: keptWords } } } : {}) }, dropped };
}

/** What the family said a dish has in it, or not (dishBook.ts setFamilyContents), in code's words from what was kept (logged
 *  only since owner 18 Dec, never said: cycle.ts SAVED_LINE):
 *  "Saved: Satti Soru has egg in it.", "Saved: Pongal has no egg in it.", "Saved: Pongal has ghee and no egg or cashew in it." */
export function contentsLine(dish: string, has: readonly string[], not: readonly string[]): string {
  const join = (xs: readonly string[], last: string) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${last} ${xs[xs.length - 1]}`);
  const parts = [has.length ? join(has, "and") : "", not.length ? `no ${join(not, "or")}` : ""].filter(Boolean);
  return parts.length ? `Saved: ${dish.trim()} has ${parts.join(" and ")} in it.` : "";
}

/** A correction that fits several of the family's dishes (owner, 15 Dec): nothing is kept, and they are asked which, never told
 *  it was noted. "Which dal do you mean: Moong dal or Toor dal? Nothing is changed until you say." */
export function whichDishLine(said: string, dishes: readonly string[]): string {
  const list = dishes.length <= 2 ? dishes.join(" or ") : `${dishes.slice(0, -1).join(", ")} or ${dishes[dishes.length - 1]}`;
  return `Which ${plainSaid(said)} do you mean: ${list}? Nothing is changed until you say.`;
}
/** A correction that fits none of the family's dishes: nothing is kept, said plainly. */
/** A correction about a dish the planner could not read anything from ("our dal is too watery"): nothing is kept, said so. */
export const notReadLine = (dish: string): string => `I couldn't tell what's in ${dish} from that, so nothing is changed.`;
export const noDishLine = (said: string): string => `I couldn't find ${plainSaid(said)} in your plan or your dishes, so nothing is changed.`;
/** The dish as they said it, without "our" or "the": "our dal" is "dal". */
const plainSaid = (said: string): string => said.trim().replace(/^(?:our|the|my|your|this|that)\s+/i, "").toLowerCase();

/** The line for a slot saved or changed with a fill or as not planned; "" for a slot with neither. */
export function slotLine(slot: RoutineMeal, tree: readonly TreeNode[]): string {
  if (slot.planned === false) return `Saved: ${slot.name} is not planned, it isn't made at home.`;
  return slot.fill ? sayFill(slot, tree) : "";
}

/** The lines for slots whose fill or planned flag is new or changed from `before` to `after` (nothing else about a slot counts;
 *  a fill is compared by the words it is said in, so key order never matters). */
export function changedSlotLines(before: readonly RoutineMeal[], after: readonly RoutineMeal[], tree: readonly TreeNode[]): string[] {
  const lines: string[] = [];
  for (const m of after) {
    const line = slotLine(m, tree);
    if (!line) continue;
    const old = before.find((x) => x.name === m.name);
    if (old && slotLine(old, tree) === line) continue;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

/** The lines for what the routine saved now in the family's own words (owner, 10 Dec: "we also make dinner a little fancy like
 *  pasta, burger…" was saved and never said): a routine word added, and a slot's usual words new or changed. Code's words around
 *  theirs, as savedLine. */
export function routineLines(before: Pick<Routine, "meals" | "words">, after: Pick<Routine, "meals" | "words">, tree: readonly TreeNode[]): string[] {
  const lines: string[] = [];
  const push = (l: string) => { if (l && !lines.includes(l)) lines.push(l); };
  for (const m of after.meals) {
    const usual = m.usual?.trim();
    const old = before.meals.find((x) => x.name.trim().toLowerCase() === m.name.trim().toLowerCase());
    if (usual && (old?.usual ?? "").trim() !== usual) push(`Saved for ${m.name.trim().toLowerCase()}: ${usual.replace(/[.\s]+$/, "")}.`);
  }
  const had = new Set(before.words.map((w) => w.trim().toLowerCase()));
  for (const w of after.words) if (w.trim() && !had.has(w.trim().toLowerCase())) push(savedLine({ text: w }, tree));
  return lines;
}


/** The one short line the setup's first plan closes with (owner, 10 Dec): does it look right, and the rest of the week follows. */
export const FIRST_PLAN_CLOSE = "Does this look right? Tell me what to change, or say OK, and I'll plan the rest of the week.";
/** The first plan's message (owner, 10 Dec): the plan only, no saved lines before it (the plan is what the family checks),
 *  closed by FIRST_PLAN_CLOSE; only while the first plan is not yet set. Any other plan is as it is. */
export function firstPlanMessage(plan: string, first: boolean, firstPlanSet: boolean): string {
  if (!first || firstPlanSet) return plan;
  // The close goes above the Week page link, so the link stays the message's last line.
  const at = plan.lastIndexOf("\n\n[Week page](");
  return at < 0 ? `${plan}\n\n${FIRST_PLAN_CLOSE}` : `${plan.slice(0, at)}\n\n${FIRST_PLAN_CLOSE}${plan.slice(at)}`;
}

/** A line that only says something was kept, as plain facts for the Butler (cycle.ts Kept; owner 18 Dec: the Butler answers
 *  in its own words): "Saved: you buy batter ready." is "you buy batter ready", "Saved for Rohan: no onion." "Rohan: no onion",
 *  "Saved for this Friday only." "for this Friday only". Never a line to send: no "Saved", no closing full stop. */
export function keptFacts(line: string): string[] {
  const body = line.replace(/^Saved(?: for ([^:\n]*))?:\s*/, (_m, who?: string) => (who ? `${who}: ` : "")).replace(/^Saved\s+/, "");
  return body.split("\n").map((l) => l.trim().replace(/[.\s]+$/, "")).filter(Boolean);
}

/** More than 3 saved lines in one message: one "Saved:" and a line per person. `who`: the node id a line is about ("" none). */
export function groupSaved(items: readonly { who: string; line: string }[], tree: readonly TreeNode[]): string[] {
  if (items.length <= 3) return items.map((i) => i.line);
  const by = new Map<string, string[]>();
  for (const i of items) {
    const name = i.who && tree.some((x) => x.id === i.who) ? capital(chatName(tree, i.who)) : "";
    const body = i.line.replace(/^Saved(?: for [^:]*)?:\s*/, "").replace(/\.$/, "");
    const mine = name && body.toLowerCase().startsWith(`${name.toLowerCase()}, `) ? body.slice(name.length + 2) : body;
    by.set(name, [...(by.get(name) ?? []), mine]);
  }
  return ["Saved:", ...[...by].map(([name, parts]) => `${name ? `${name}: ` : ""}${parts.join("; ")}.`)];
}

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const daysSaid = (d: readonly string[]): string => {
  if (!d.length || d.length === 7) return "";
  const k = WEEK.filter((x) => d.includes(x));
  const run = k.length > 2 && k.every((x, i) => WEEK.indexOf(x) === WEEK.indexOf(k[0]) + i);
  return run ? `${k[0]}-${k[k.length - 1]}` : k.join(", ");
};
const RECAP_END = "Tell me if anything's wrong.";
/** What was saved before the first plan, said back from what is stored (spec 5.2b): the slots first, then each person's firm rules,
 *  at most 10 lines, ending with one line. Soft needs never appear. */
export function recapText(h: Household): string {
  const slots: string[] = [];
  const names = h.routine.meals.filter((m) => m.planned !== false).map((m) => m.name);
  if (names.length) slots.push(`Meals: ${names.join(", ")}.`);
  for (const m of h.routine.meals) {
    if (m.planned === false) { slots.push(`${m.name} is not planned, it isn't made at home.`); continue; }
    const who = (m.for ?? []).map((id) => chatName(h.tree, id)).join(" and ");
    const days = daysSaid(m.weekdays ?? []);
    const lead = [m.name, days ? `on ${days}` : "", who ? `for ${who}` : ""].filter(Boolean).join(" ");
    if (m.fill) slots.push(`${lead}${sayFill(m, h.tree).replace(/^Saved: [^,]*/, "").replace(/\.$/, "")}.`);
    else if (days || who) slots.push(`${lead}.`);
  }
  const rules: string[] = [];
  for (const node of h.tree) {
    const parts = (node.needs ?? []).filter((n) => n.hard).map((n) => {
      const body = n.shape ? shapeBody(n) : sayPeople(n.text.trim().replace(/[.\s]+$/, ""), h.tree);
      return n.shape && !("exclude" in n.shape) && !("when" in n.shape) && n.meals.length ? `${n.meals.join(" or ")} ${body}` : body;
    });
    if (parts.length) rules.push(`${node.kind === "household" ? node.name : capital(chatName(h.tree, node.id))}: ${parts.join("; ")}.`);
  }
  const room = 9 - slots.length;
  return [...slots.slice(0, 9), ...rules.slice(0, Math.max(0, room)), RECAP_END].join("\n");
}
