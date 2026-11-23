// Pure scoring for the search eval: no kit, no SDK, no network.
import { dedupeKey } from "../server/search/dedupe";

export type Label = { would_book: string[]; labelled_by: string; at: string };
export type Score = { hit: boolean; found: number };
export const TOP = 5;

const key = (name: string) => dedupeKey({ kind: "stay", name });

/** Hit when at least one would-book name is among the first five shown (names match by dedupe key). */
export function scoreBrief(shown: string[], wouldBook: string[]): Score {
  const top = new Set(shown.slice(0, TOP).map(key));
  const found = new Set(wouldBook.map(key).filter((k) => top.has(k))).size;
  return { hit: found > 0, found };
}

/** A brief counts only when someone has labelled it (a would-book list that is not empty, not left as TODO-owner). */
export const isLabelled = (l: Label | undefined): l is Label => !!l && l.would_book.length > 0 && l.labelled_by !== "TODO-owner";

export type BriefOutcome = { id: string; label?: Label; shown?: string[] | null; hasCandidates?: boolean };

/** One line per brief and the total. Unlabelled briefs are listed, never scored; a labelled brief with no candidates is skipped too. */
export function summarize(outcomes: BriefOutcome[]): { lines: string[]; hits: number; labelled: number } {
  const lines: string[] = [];
  let hits = 0, labelled = 0;
  for (const o of outcomes) {
    if (!isLabelled(o.label)) { lines.push(`${o.id}  ${o.hasCandidates === false || (o.hasCandidates === undefined && !o.shown) ? "no candidates recorded; " : ""}awaiting owner labels`); continue; }
    if (!o.shown) { lines.push(`${o.id}  no candidates recorded`); continue; }
    const s = scoreBrief(o.shown, o.label.would_book);
    labelled++;
    if (s.hit) hits++;
    lines.push(`${o.id}  ${s.hit ? "hit" : "miss"}  ${s.found}/${o.label.would_book.length} in top 5`);
  }
  lines.push(`hits ${hits}/${labelled} labelled`);
  return { lines, hits, labelled };
}
