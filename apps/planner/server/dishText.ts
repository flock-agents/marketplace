// A dish in one line, as the messages and the pages write it. No imports: the pages read this file too.

/** "Boiled eggs (4 for me, 1 for wife)": the portions when they are noted, else who it is for ("Parathas (for Dad)"), else
 *  the name alone (a dish for everyone: no one named, or `["everyone"]`). `not_for`: the people a rule keeps it from, said
 *  after the note ("Fish curry (not for Gita)"). */
export function dishText(d: { name: string; for_people?: string[] | null; portion_note?: string | null; not_for?: string[] | null }): string {
  const note = d.portion_note?.trim();
  const not = d.not_for?.length ? `not for ${d.not_for.length <= 1 ? d.not_for.join("") : `${d.not_for.slice(0, -1).join(", ")} and ${d.not_for[d.not_for.length - 1]}`}` : "";
  if (note || not) return `${d.name} (${[note, not].filter(Boolean).join("; ")})`;
  return d.for_people?.length && !forAll(d.for_people) ? `${d.name} (for ${d.for_people.join(", ")})` : d.name;
}

/** Does a dish's `for` say "everyone" (everyone who eats that meal)? */
export const forAll = (who: readonly string[] | null | undefined): boolean => !!who?.some((w) => w.trim().toLowerCase() === "everyone");

/** A dish's name as it is matched across meals and weeks: lowercase, trimmed, single spaces. */
export const dishKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, " ");

/** Is a dish a close variant of one of these: it holds every word of one of them and more ("Rava uttapam" of "Uttapam",
 *  "Masala dosa" of "Plain dosa"; a "plain" in theirs is no word of it). */
export function variantOf(name: string, of: readonly string[]): boolean {
  const words = (x: string) => dishKey(x).split(/[^\p{L}\p{N}]+/u).filter((w) => w && w !== "plain");
  const mine = words(name);
  return of.some((o) => { const ws = words(o); return ws.length > 0 && ws.length < mine.length && ws.every((w) => mine.includes(w)); });
}

/** How a dish went the last time it was eaten, as a planned dish carries it. */
export type LastTime = { rating: string; note: string | null; date: string; by: string | null };

/** What is said about a dish planned again: its note from last time ("too oily"), or "didn't work" when it had none and did
 *  not work; null when there is nothing to say (no rating, or a good or okay one without a note). */
export function lastTimeText(r: LastTime | null | undefined): string | null {
  if (!r) return null;
  const note = r.note?.trim();
  if (note) return note;
  return r.rating === "didnt_work" ? "didn't work" : null;
}

/** Lower case, letters and digits only, one space between words ("Leo's" is "leos"): how the family's words are compared. */
export const plainWords = (s: string): string => s.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A dish book row's origin when the planner made the row for a dish it put on a plan (a contents, numbers or prep read): not the
 *  family's dish until they keep it (dishBook.ts libraryNames). */
export const PLANNER_MADE = "planner_made";
