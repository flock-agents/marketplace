// A standing note in the plan ("Appa: less salt"): its words as the family's, without the words that say nothing, and the
// needs it says, so one person's need is said once whether a profile or the family's own words hold it.
import { NOTE_FILLER_TAILS, NOTE_FILLER_WORDS, NOTE_NEEDS, NOTE_WORDS_MAX, PLATE_HINTS } from "./db/constants";
import { foodWordsIn } from "./targets";
import type { Rule } from "./slotStore";

/** A note's words with the family's filler left out ("less spicy obviously": "less spicy"; "more ghee and all that": "more ghee"). */
export function noteText(words: string): string {
  const kept = words.trim().split(/\s+/).filter((w) => !NOTE_FILLER_WORDS.includes(w.toLowerCase().replace(/[^a-z]/g, "")));
  let text = kept.join(" ").replace(/[\s,;.]+$/, "");
  for (const tail of NOTE_FILLER_TAILS) if (text.toLowerCase().endsWith(` ${tail}`)) text = text.slice(0, -tail.length - 1).replace(/[\s,;.]+$/, "");
  return text;
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z]+/).filter(Boolean);

/** The needs a note's words say (NOTE_NEEDS): "less spicy" says spice. */
export function noteNeeds(words: string): string[] {
  const ws = wordsOf(words);
  return [...new Set(NOTE_NEEDS.filter((n) => n.words.some((w) => ws.includes(w))).map((n) => n.need))];
}

/** The foods a note names besides the words of a need ("extra protein like paneer or dal": paneer, dal; "less chilli": none). */
export function noteFoods(words: string): string[] {
  const needWords = NOTE_NEEDS.flatMap((n) => n.words);
  return foodWordsIn(words).filter((w) => !needWords.includes(w));
}

// ── The plan's "All week" ──

/** One thing a standing note says: its words, the need it is (null: none known), whether the family said it in their own words. */
type NotePart = { text: string; need: string | null; own: boolean };
const HINTS = Object.entries(PLATE_HINTS).flatMap(([need, h]) => [h.hint, h.noDairy].filter((x): x is string => !!x).map((text) => ({ need, text })))
  .sort((a, b) => b.text.length - a.text.length);
const norm = (s: string) => wordsOf(s).join(" ");
/** The words of a note after the name it starts with ("Yogesh: low oil" is "low oil"). */
const unnamed = (r: Rule) => (r.who && r.quote.toLowerCase().startsWith(`${r.who.toLowerCase()}:`) ? r.quote.slice(r.who.length + 1) : /^everyone:/i.test(r.quote) ? r.quote.slice(9) : r.quote).trim();
/** The need a part of the family's says: its own words', else the plate hint's whose foods it names ("more ghee" is more calories). */
const needOf = (text: string): string | null => noteNeeds(text)[0] ?? HINTS.find((h) => noteFoods(text).some((f) => noteFoods(h.text).includes(f)))?.need ?? null;
/** A note's parts: a profile's note by its plate hints, the family's by its commas; a family sentence too long for a note is none. */
function partsOf(r: Rule): NotePart[] {
  let text = unnamed(r);
  if (!r.source) return text.split(/\s+/).length > NOTE_WORDS_MAX ? [] : text.split(/\s*[,;]\s*/).map(noteText).filter(Boolean).map((t) => ({ text: t, need: needOf(t), own: true }));
  const out: NotePart[] = [];
  for (const h of HINTS) if (` ${text.toLowerCase()} `.includes(` ${h.text.toLowerCase()}`)) { out.push({ text: h.text, need: h.need, own: false }); text = text.replace(h.text, ""); }
  return [...out, ...text.split(/\s*,\s*/).map(noteText).filter(Boolean).map((t) => ({ text: t, need: noteNeeds(t)[0] ?? null, own: false }))];
}
/** One part per need: the family's own words when they name a food (more to go on than the hint), else the profile's; a part
 *  without a need once by its words, and never one whose words another part says whole. */
function onePerNeed(parts: NotePart[]): NotePart[] {
  const rank = (p: NotePart) => (p.own && noteFoods(p.text).length ? 0 : !p.own ? 1 : 2);
  const byNeed = new Map<string, NotePart>();
  const free: NotePart[] = [];
  for (const p of parts) {
    if (!p.need) { if (!free.some((x) => norm(x.text) === norm(p.text))) free.push(p); continue; }
    const had = byNeed.get(p.need);
    if (!had || rank(p) < rank(had)) byNeed.set(p.need, p);
  }
  const kept = [...byNeed.values(), ...free];
  const within = (a: NotePart, b: NotePart) => a !== b && ` ${norm(b.text)} `.includes(` ${norm(a.text)} `);
  return parts.filter((p) => kept.includes(p) && !kept.some((b) => within(p, b)));
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const andNames = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Is a rule kept to some meals, so said on those meals' lines and never under "All week": a soft note of some meals, or one
 *  person's hard avoid there ("at night he just has two phulkas", "no rice" at Dinner). */
export const keptToMeals = (r: Rule): boolean => !!r.slots?.length && (r.what === "note" ? !r.hard : r.what === "avoid" && r.hard && !!r.who);

/** What a meal's line says of the people whose food differs there, beside its dishes: the rules kept to that meal
 *  (keptToMeals) that hold there, each person once and each of their words once ("Gowri Shankar: at night he just has two
 *  phulkas, no rice"), a chat sentence too long for a note left out. `nameOf`: how a person is named. None: null. */
export function mealAside(rules: Rule[], nameOf: (who: string) => string): string | null {
  const byWho = new Map<string, { who: string; parts: string[] }>();
  for (const r of rules) {
    const who = r.who?.trim() ?? "", k = who.toLowerCase(), words = unnamed(r);
    const parts = words.split(/\s+/).length > NOTE_WORDS_MAX ? [] : words.split(/\s*[,;]\s*/).map(noteText).filter(Boolean);
    byWho.set(k, { who, parts: [...(byWho.get(k)?.parts ?? []), ...parts] });
  }
  const lines = [...byWho.values()].flatMap(({ who, parts }) => {
    const text = wholeOnce(parts).join(", ");
    return !text ? [] : [who ? `${nameOf(who)}: ${text}` : text];
  });
  return lines.length ? lines.join("; ") : null;
}
/** Each part once, and never one whose words another part says whole. */
function wholeOnce(parts: string[]): string[] {
  const kept = parts.filter((p, i) => parts.findIndex((x) => norm(x) === norm(p)) === i);
  return kept.filter((p) => !kept.some((b) => b !== p && ` ${norm(b)} `.includes(` ${norm(p)} `)));
}

/** The plan's standing notes (its "All week"), each thing said once: one line for the house and one per person or group of
 *  people who need the same, each need once in the family's words where they said more than the profile ("Yogesh and Kritika:
 *  extra protein like paneer or dal on the side"), a need the house holds never again for one person, filler and chat
 *  sentences left out, names as names ("appa" is Appa); a note kept to some meals is said on their lines (mealAside). */
export function standingLines(rules: Rule[]): string[] {
  const notes = rules.filter((r) => r.what === "note" && !r.hard && !keptToMeals(r));
  const whos: string[] = [];
  const parts = new Map<string, NotePart[]>();
  for (const r of notes) {
    const k = (r.who ?? "").trim().toLowerCase();
    if (!parts.has(k)) { parts.set(k, []); whos.push(r.who?.trim() ?? ""); }
    parts.get(k)!.push(...partsOf(r));
  }
  const house = onePerNeed(parts.get("") ?? []);
  const held = new Set(house.flatMap((p) => (p.need ? [p.need] : [])));
  const lines = new Map<string, { names: string[]; text: string }>();
  for (const who of whos) {
    const mine = who ? onePerNeed(parts.get(who.toLowerCase())!).filter((p) => !p.need || !held.has(p.need)) : house;
    if (!mine.length) continue;
    const text = mine.map((p) => p.text).join(", ");
    const k = who ? text.toLowerCase() : "";
    const line = lines.get(k) ?? { names: [], text };
    if (who) line.names.push(capital(who));
    lines.set(k, line);
  }
  return [...lines.values()].map((l) => (l.names.length ? `${andNames(l.names)}: ${l.text}` : l.text));
}
