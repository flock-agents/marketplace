// A standing note in the plan ("Appa: less salt"): its words as the family's, without the words that say nothing, and the
// needs it says, so one person's need is said once whether a profile or the family's own words hold it.
import { NOTE_FILLER_WORDS, NOTE_NEEDS } from "./db/constants";
import { foodWordsIn } from "./targets";

/** A note's words with the family's filler left out ("less spicy obviously": "less spicy"). */
export function noteText(words: string): string {
  const kept = words.trim().split(/\s+/).filter((w) => !NOTE_FILLER_WORDS.includes(w.toLowerCase().replace(/[^a-z]/g, "")));
  return kept.join(" ").replace(/[\s,;.]+$/, "");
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
