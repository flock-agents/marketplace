// The plan's standing notes ("All week") and a meal's aside ("Nana: two phulkas, no rice"), from the family's rules and the
// profiles' notes (planner 4.5.0-exp.2: a note is said in the read's few plain words, `words`; no word of the family's is cut,
// spelt or matched here). Pure.
import { NOTE_WORDS_MAX, PLATE_HINTS } from "./db/constants";
import { targetText } from "./targets";
import { withParents } from "./planChecks";
import type { Rule } from "./slotStore";

/** The words of a note after the name it starts with ("Arun: low oil" is "low oil"). */
const unnamed = (r: Rule) => (r.who && r.quote.toLowerCase().startsWith(`${r.who.toLowerCase()}:`) ? r.quote.slice(r.who.length + 1) : /^everyone:/i.test(r.quote) ? r.quote.slice(9) : r.quote).trim();
/** A rule's own few words: the read's, else its quote (less a name it starts with). */
const wordsOf = (r: Rule): string => (r.words ?? unnamed(r)).trim();
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const andNames = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** The needs a plate hint says, by its words ("less oil" is low_oil's). */
const HINTS = Object.entries(PLATE_HINTS).flatMap(([need, h]) => [h.hint, h.noDairy].filter((x): x is string => !!x).map((text) => ({ need, text })));

/** One thing a standing note says, and the need it is when a profile's hint says it (null: the family's own words). */
type NotePart = { text: string; need: string | null; own: boolean };
/** A note's parts by its commas: a profile's each with the need its hint is; the family's in the read's few words, each with the
 *  goals the read said it keeps (`keeps`). A family sentence with no few words of the read's, too long for a note, is none. */
function partsOf(r: Rule): NotePart[] {
  if (!r.source) {
    if (!r.words && unnamed(r).split(/\s+/).length > NOTE_WORDS_MAX) return [];
    return wordsOf(r).split(/\s*[,;]\s*/).filter(Boolean).map((t, i) => ({ text: t, need: i === 0 && r.keeps?.length ? r.keeps[0] : null, own: true }));
  }
  return unnamed(r).split(/\s*,\s*/).filter(Boolean).map((t) => ({ text: t, need: HINTS.find((h) => plain(h.text) === plain(t))?.need ?? null, own: false }));
}
/** Each part once: by its words; a need once, the family's own words before the profile's hint; never one whose words another
 *  part says whole. */
function onceEach(parts: NotePart[]): NotePart[] {
  const byNeed = (p: NotePart) => parts.find((x) => !!p.need && x.need === p.need && x.own) ?? parts.find((x) => !!p.need && x.need === p.need);
  const kept = parts.filter((p, i) => parts.findIndex((x) => plain(x.text) === plain(p.text)) === i && (!p.need || byNeed(p) === p));
  const within = (a: NotePart, b: NotePart) => a !== b && ` ${plain(b.text)} `.includes(` ${plain(a.text)} `);
  return kept.filter((p) => !kept.some((b) => within(p, b)));
}

/** Is a rule kept to some meals, so said on those meals' lines and never under "All week": a soft note of some meals, or one
 *  person's hard avoid there ("at night he just has two phulkas", "no rice" at Dinner). */
export const keptToMeals = (r: Rule): boolean => !!r.slots?.length && (r.what === "note" ? !r.hard : r.what === "avoid" && r.hard && !!r.who);

/** What a meal's line says of the people whose food differs there, beside its dishes: the rules kept to that meal that hold
 *  there, each person's in one note ("Nana: two phulkas, no rice"), a hard avoid as "no" and its foods, a note in its words.
 *  `nameOf`: how a person is named. None: null. */
export function mealAside(rules: Rule[], nameOf: (who: string) => string): string | null {
  const byWho = new Map<string, { who: string; texts: string[] }>();
  // A note of a food the same person's hard avoid keeps off there says less than it ("less rice" beside "no rice"): it goes.
  const avoided = (r: Rule) => r.what === "note" && !!r.items?.length && rules.some((x) => x !== r && x.hard && x.what === "avoid" && (x.who ?? "").toLowerCase() === (r.who ?? "").toLowerCase()
    && r.items!.every((i) => (x.items ?? []).some((y) => plain(y) === plain(i))));
  for (const r of rules.filter((x) => !avoided(x))) {
    const who = r.who?.trim() ?? "", k = who.toLowerCase();
    const items = r.items?.length ? r.items : (r.targets ?? []).map(targetText);
    // An item another of the same rule already covers (peanut under nuts) is said once, by the wider word ("no nuts").
    const said = items.filter((i) => !items.some((o) => plain(o) !== plain(i) && [...withParents([plain(i)])].some((pa) => pa !== plain(i) && plain(pa) === plain(o))));
    const text = r.what === "avoid" && said.length ? `no ${said.join(", ")}` : wordsOf(r);
    const had = byWho.get(k) ?? { who, texts: [] };
    if (text && !had.texts.some((t) => plain(t) === plain(text))) had.texts.push(text);
    byWho.set(k, had);
  }
  // A person's notes before what they never have.
  const lines = [...byWho.values()].flatMap(({ who, texts }) => {
    const ordered = [...texts.filter((t) => !t.startsWith("no ")), ...texts.filter((t) => t.startsWith("no "))].join(", ");
    return !ordered ? [] : [who ? `${nameOf(who)}: ${ordered}` : ordered];
  });
  return lines.length ? lines.join("; ") : null;
}

/** Does a note fall on some day of the planned range: a note with no dates holds every day; one of an occasion or of dates holds
 *  only when its dates meet the range, and an occasion whose dates are not known holds on none (a festival they keep is
 *  never printed under a week it is not in). */
export function datedInRange(r: Pick<Rule, "from_date" | "to_date" | "occasion">, from: string, to: string): boolean {
  if (!r.from_date && !r.to_date) return !r.occasion;
  return (!r.from_date || r.from_date <= to) && (!r.to_date || r.to_date >= from);
}

/** The plan's standing notes (its "All week"), each thing said once: one line for the house and one per person or group of
 *  people who need the same, the family's few words beside the profile's hints, a need the house holds never again for one
 *  person, names as names; a note kept to some meals or said on the plates of its dish is on those lines (`elsewhere`). */
export function standingLines(rules: Rule[], people: readonly string[] = [], elsewhere: readonly Rule[] = []): string[] {
  const notes = rules.filter((r) => r.what === "note" && !r.hard && !keptToMeals(r));
  /** What a person's notes said on their meals' lines say (their words, the goals they keep): never said again here. */
  const saidThere = (who: string) => { const rs = elsewhere.filter((r) => !!r.who && r.who.trim().toLowerCase() === who.toLowerCase());
    return new Set([...rs.map((r) => plain(wordsOf(r))), ...rs.flatMap((r) => r.keeps ?? [])]); };
  const whos: string[] = [];
  const parts = new Map<string, NotePart[]>();
  for (const r of notes) {
    const k = (r.who ?? "").trim().toLowerCase();
    if (!parts.has(k)) { parts.set(k, []); whos.push(r.who?.trim() ?? ""); }
    parts.get(k)!.push(...partsOf(r));
  }
  const house = onceEach(parts.get("") ?? []);
  const held = new Set(house.flatMap((p) => (p.need ? [p.need] : [])));
  const lines = new Map<string, { names: string[]; text: string }>();
  for (const who of whos) {
    const there = who ? saidThere(who) : new Set<string>();
    const mine = who ? onceEach(parts.get(who.toLowerCase())!).filter((p) => (!p.need || (!held.has(p.need) && !there.has(p.need))) && !there.has(plain(p.text))) : house;
    if (!mine.length) continue;
    const text = mine.map((p) => p.text).join(", ");
    const k = who ? text.toLowerCase() : "";
    const line = lines.get(k) ?? { names: [], text };
    if (who) line.names.push(capital(who));
    lines.set(k, line);
  }
  // Each person's or group's line first, in the order the family's people are saved, the house's last.
  const rank = (l: { names: string[] }) => Math.min(...l.names.map((n) => { const i = people.findIndex((p) => p.toLowerCase() === n.toLowerCase()); return i < 0 ? people.length : i; }));
  const all = [...lines.values()];
  return [...all.filter((l) => l.names.length).sort((a, b) => rank(a) - rank(b)), ...all.filter((l) => !l.names.length)].map((l) => (l.names.length ? `${andNames(l.names)}: ${l.text}` : capital(l.text)));
}
