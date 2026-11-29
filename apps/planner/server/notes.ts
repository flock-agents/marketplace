// A standing note in the plan ("Appa: less salt"): its words as the family's, without the words that say nothing, and the
// needs it says, so one person's need is said once whether a profile or the family's own words hold it.
import { NOTE_FILLER_TAILS, NOTE_FILLER_WORDS, NOTE_LEAD, NOTE_NEEDS, NOTE_SHORTER, NOTE_WORDS_MAX, PLATE_HINTS } from "./db/constants";
import { foodWordsIn, targetText } from "./targets";
import { CATALOG, matchDish } from "./kinds";
import type { Rule } from "./slotStore";
import { ruleImpact } from "./ruleImpact";

/** A note's words with the family's filler left out ("less spicy obviously": "less spicy"; "more ghee and all that": "more ghee"),
 *  and the way their sentence begins ("we generally put a little bit of extra ghee on her chapati": "a little extra ghee on her
 *  chapati"). */
export function noteText(words: string): string {
  const bare = (w: string) => w.toLowerCase().replace(/[^a-z]/g, "");
  const kept = words.trim().split(/\s+/).filter((w) => !NOTE_FILLER_WORDS.includes(bare(w)));
  let lead = 0;
  if (NOTE_LEAD.who.includes(bare(kept[0] ?? ""))) {
    let j = 1;
    while (j < kept.length && NOTE_LEAD.often.includes(bare(kept[j]))) j++;
    // Only when what is left names a food: "we make a little bit at home" says nothing without its start.
    if (j < kept.length - 1 && NOTE_LEAD.does.includes(bare(kept[j])) && foodWordsIn(kept.slice(j + 1).join(" ")).length) lead = j + 1;
  }
  let text = kept.slice(lead).join(" ").replace(/^[\s,;.]+|[\s,;.]+$/g, "");
  for (const [long, short] of NOTE_SHORTER) text = text.replace(new RegExp(`\\b${long}\\b`, "gi"), short);
  for (const tail of NOTE_FILLER_TAILS) if (text.toLowerCase().endsWith(` ${tail}`)) text = text.slice(0, -tail.length - 1).replace(/[\s,;.]+$/, "");
  return text;
}

/** A food word the family's speech (or a voice transcript) misspelt, as the catalog spells it ("phukkas": phulkas, D2): a word no
 *  food of the catalog's nor a need's, five letters or more, the first two the same and one letter from just one of the
 *  catalog's dish words. Any other word as it was. */
let dishWords: string[] | null = null;
function spelt(word: string): string {
  const w = word.toLowerCase();
  if (w.length < 5 || !/^[a-z]+$/.test(w) || foodWordsIn(w).length) return word;
  if (!dishWords) dishWords = [...new Set(CATALOG.kinds.flatMap((k) => [k.name, ...(k.aka ?? []), ...k.items.flatMap((it) => [it.name, ...(it.aka ?? [])])])
    .flatMap((n) => n.toLowerCase().split(/[^a-z]+/)).filter((x) => x.length >= 5))];
  const plural = w.endsWith("s") ? "s" : "";
  const stem = plural ? w.slice(0, -1) : w;
  if (dishWords.includes(w) || dishWords.includes(stem) || NOTE_NEEDS.some((n) => n.words.includes(w))) return word;
  const near = dishWords.filter((d) => d.slice(0, 2) === stem.slice(0, 2) && editDistance(d, stem) === 1);
  return near.length === 1 ? `${near[0]}${plural}` : word;
}
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** A note's words with each misspelt food word as the catalog spells it: a word said with an amount ("two phukkas"), the
 *  place a food is in a note. */
export const speltRight = (text: string): string => {
  let prev = "";
  return text.replace(/[A-Za-z0-9]+/g, (w) => { const out = isAmount(prev.toLowerCase()) ? spelt(w) : w; prev = w; return out; });
};

/** Words a family's sentence about someone starts with ("she gets", "take", "he has like"): no part of the note. */
const PERSON_LEAD = /^(?:(?:she|he|they|we|i)\s+(?:gets?|has|have|takes?|eats?|likes?|needs?|wants?)|takes?|gets?|has|have|eats?)\b/i;
/** A family's sentence about someone's plate in a few words (D1): "take less of the sabzi and more dal or paneer" is "less sabzi,
 *  more dal or paneer"; "she gets more ghee or butter in her portion" is "more ghee or butter"; "millets are good for him" is
 *  "some millets". Only a sentence that starts with the person (PERSON_LEAD) or says what is good for them; any other as it is
 *  ("a little extra ghee on her chapati"). */
export function compactNote(text: string): string {
  const good = /^(.+?)\s+(?:is|are)\s+good\s+for\s+(?:him|her|them)$/i.exec(text.trim());
  if (good && foodWordsIn(good[1]).length) return `some ${good[1].trim()}`;
  if (!PERSON_LEAD.test(text.trim())) return text;
  const foods = new Set([...foodWordsIn(text), ...NOTE_NEEDS.flatMap((n) => n.words)]);
  const ws = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), out: string[] = [];
  for (let i = 0; i < ws.length; i++) {
    if (!isAmount(ws[i])) continue;
    const amount: string[] = [];
    let j = i;
    while (j < ws.length && isAmount(ws[j])) amount.push(ws[j++]);
    while (j < ws.length && ["of", "the", "a", "bit", "some"].includes(ws[j])) j++;
    const food: string[] = [];
    while (j < ws.length && (foods.has(ws[j]) || (["or", "and"].includes(ws[j]) && foods.has(ws[j + 1] ?? "")))) food.push(ws[j++]);
    if (food.length) out.push([...amount, ...food].join(" "));
    i = j - 1;
  }
  return out.length ? out.join(", ") : text;
}

/** The dish a serving tweak is made on ("a little extra ghee on her chapati": chapati; owner, 29 Nov): said on the meals where
 *  that dish is on the person's plate, never on every meal or under "All week". A dish the catalog knows, never an ingredient. */
export function servedOn(quote: string): string[] {
  const m = /\b(?:on|in|with|over)\s+(?:her|his|their|the|my)\s+([a-z]+)/i.exec(quote);
  const word = m ? m[1].toLowerCase().replace(/(?<=..)s$/, "") : "";
  return word && matchDish(word)?.item ? [word] : [];
}

/** A family's note part made short and spelt right, each change recorded (ruleImpact). */
function measured(text: string): string {
  const short = compactNote(text);
  if (short !== text) ruleImpact({ stage: "notes", rule: "notes.compactNote", quote: text, before: text, after: short, effect: "changed" });
  const right = speltRight(short);
  if (right !== short) ruleImpact({ stage: "notes", rule: "notes.speltRight", quote: short, before: short, after: right, effect: "changed" });
  return right;
}

/** Is a note one person's portion on their plate, an amount of a food said with it ("a little extra ghee on her chapati",
 *  "two phulkas"): no dish to plan, never a question. */
export const portionNote = (words: string): boolean => needsOf({ what: "note", hard: false, who: null, slots: null, items: null, targets: null, quote: words } as Rule).some((n) => n.foods.length > 0);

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
  if (!r.source) return text.split(/\s+/).length > NOTE_WORDS_MAX ? [] : text.split(/\s*[,;]\s*/).map((t) => measured(noteText(t))).filter(Boolean)
    .map((t) => ({ text: t, need: needOf(t), own: true }));
  // The longest hint first (one may hold another), said in the order the note has them.
  const out: (NotePart & { at: number })[] = [];
  for (const h of HINTS) { const at = ` ${text.toLowerCase()} `.indexOf(` ${h.text.toLowerCase()}`); if (at >= 0) { out.push({ text: h.text, need: h.need, own: false, at }); text = text.replace(h.text, " ".repeat(h.text.length)); } }
  return [...out.sort((a, b) => a.at - b.at).map(({ at: _at, ...p }) => p), ...text.split(/\s*,\s*/).map(noteText).filter(Boolean).map((t) => ({ text: t, need: noteNeeds(t)[0] ?? null, own: false }))];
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
 *  (keptToMeals) that hold there, each person's needs in a few words in one note ("Appa: two phulkas, no rice"), never the
 *  family's sentence. `nameOf`: how a person is named. None: null. */
export function mealAside(rules: Rule[], nameOf: (who: string) => string): string | null {
  const byWho = new Map<string, { who: string; needs: MealNeed[] }>();
  for (const r of rules) {
    const who = r.who?.trim() ?? "", k = who.toLowerCase();
    byWho.set(k, { who, needs: [...(byWho.get(k)?.needs ?? []), ...needsOf(r)] });
  }
  const lines = [...byWho.values()].flatMap(({ who, needs }) => {
    const text = eachFoodOnce(needs).map((n) => n.text).join(", ");
    return !text ? [] : [who ? `${nameOf(who)}: ${text}` : text];
  });
  return lines.length ? lines.join("; ") : null;
}

/** One need at a meal in a few words, the foods it is about ("no rice": rice), and whether it is a hard avoid. */
type MealNeed = { text: string; foods: string[]; hard: boolean };
/** Words that say how much of what follows them ("less rice", "two phulkas", "not too spicy", "a light dinner"). */
const AMOUNT_WORDS = ["no", "not", "too", "very", "less", "more", "extra", "little", "light", "low", "small", "half", "double", "only",
  "one", "two", "three", "four", "five", "six"];
/** A serving tweak this short is said as it is. */
const SERVED_WORDS_MAX = 8;
/** A note this short with no amount said is a need as it is ("soft food"). */
const NEED_WORDS_MAX = 4;
const isAmount = (w: string) => AMOUNT_WORDS.includes(w) || /^\d+$/.test(w);
const single = (w: string) => (w.endsWith("s") && w.length > 3 ? w.slice(0, -1) : w);

/** A rule's needs at its meals: a hard avoid is "no" and its items in the family's words; a note (or an avoid with no items)
 *  is each amount it says with the food, the need ("salt", "spicy") or the meal it is about ("lunch and dinner he needs less
 *  rice": less rice; "then just a light dinner": light dinner), else a short note's own words. */
function needsOf(r: Rule): MealNeed[] {
  const items = r.items?.length ? r.items : (r.targets ?? []).map(targetText);
  if (r.what === "avoid" && items.length) return [{ text: `no ${items.join(", ")}`, foods: items.flatMap(wordsOf).map(single), hard: true }];
  const plainNote = noteText(unnamed(r)), words = speltRight(plainNote);
  if (words !== plainNote) ruleImpact({ stage: "notes", rule: "notes.speltRight", quote: plainNote, before: plainNote, after: words, effect: "changed" });
  // A serving tweak on one dish is said whole, in a few words ("a little extra ghee on her chapati").
  if (servedOn(words).length && words.split(/\s+/).length <= SERVED_WORDS_MAX) return [{ text: words, foods: foodWordsIn(words).map(single), hard: false }];
  const about = new Set([...foodWordsIn(words), ...NOTE_NEEDS.flatMap((n) => n.words), ...(r.slots ?? []).flatMap(wordsOf)]);
  const ws = words.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), out: MealNeed[] = [];
  for (let i = 0; i < ws.length; i++) {
    if (!isAmount(ws[i])) continue;
    let j = i;
    while (j < ws.length && isAmount(ws[j])) j++;
    const from = j;
    while (j < ws.length && about.has(ws[j])) j++;
    if (j > from) out.push({ text: ws.slice(i, j).join(" "), foods: ws.slice(from, j).map(single), hard: r.hard });
    i = j - 1;
  }
  if (out.length || ws.length > NEED_WORDS_MAX || !words) return out;
  return [{ text: words, foods: [], hard: r.hard }];
}
/** Each need once and one per food: of two that say the same or are of the same food, the hard one ("no rice" over "less
 *  rice"), else the first; what the person has said before what they never have. */
function eachFoodOnce(needs: MealNeed[]): MealNeed[] {
  const same = (a: MealNeed, b: MealNeed) => a.text === b.text || a.foods.some((f) => b.foods.includes(f));
  const beats = (b: MealNeed, a: MealNeed) => (b.hard && !a.hard) || (b.hard === a.hard && needs.indexOf(b) < needs.indexOf(a));
  const kept = needs.filter((a) => !needs.some((b) => b !== a && same(a, b) && beats(b, a)));
  return [...kept.filter((n) => !n.hard), ...kept.filter((n) => n.hard)];
}

/** The plan's standing notes (its "All week"), each thing said once: one line for the house and one per person or group of
 *  people who need the same, each need once in the family's words where they said more than the profile ("Yogesh and Kritika:
 *  extra protein like paneer or dal on the side"), a need the house holds never again for one person, filler and chat
 *  sentences left out, names as names ("appa" is Appa); a note kept to some meals is said on their lines (mealAside). */
export function standingLines(rules: Rule[], people: readonly string[] = [], elsewhere: readonly Rule[] = []): string[] {
  const notes = rules.filter((r) => r.what === "note" && !r.hard && !keptToMeals(r));
  /** The needs a person's notes said on their meals' lines keep (a serving tweak): never said again here. */
  const saidThere = (who: string) => new Set(elsewhere.filter((r) => !!r.who && r.who.trim().toLowerCase() === who.toLowerCase()).flatMap((r) => partsOf({ ...r, source: null } as Rule)).flatMap((p) => (p.need ? [p.need] : [])));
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
    const there = who ? saidThere(who) : new Set<string>();
    const mine = who ? onePerNeed(parts.get(who.toLowerCase())!).filter((p) => !p.need || (!held.has(p.need) && !there.has(p.need))) : house;
    if (!mine.length) continue;
    const text = mine.map((p) => p.text).join(", ");
    const k = who ? text.toLowerCase() : "";
    const line = lines.get(k) ?? { names: [], text };
    if (who) line.names.push(capital(who));
    lines.set(k, line);
  }
  // Each person's or group's line first, the house's last (owner, 29 Nov: "Yogesh and Kritika: less oil, extra protein. Evaani: a
  // little extra ghee on her chapati. Medium spice.").
  // The people's lines in the order the family's people are saved (`people`), else as said.
  const rank = (l: { names: string[] }) => Math.min(...l.names.map((n) => { const i = people.findIndex((p) => p.toLowerCase() === n.toLowerCase()); return i < 0 ? people.length : i; }));
  const all = [...lines.values()];
  return [...all.filter((l) => l.names.length).sort((a, b) => rank(a) - rank(b)), ...all.filter((l) => !l.names.length)].map((l) => (l.names.length ? `${andNames(l.names)}: ${l.text}` : capital(l.text)));
}
