// Who runs an option, for its card's left column: plain functions with no imports, so the page and the server share them.

/** A word that is a time ("22:15"), a date ("11/06", "2026-06-11") or a day ("11Jun"): never a service number. */
const NOT_A_NUMBER = /^(?:\d{1,2}[:.]\d{2}|\d{1,4}[-/]\d{1,2}(?:[-/]\d{1,4})?|\d{1,2}(?:st|nd|rd|th)?[A-Za-z]{3,})$/;

/**
 * An option's operator and service number: the agent's `trip.carrier` / `trip.number` when sent, else read off its name (the words
 * before the first word that is a service number; a two-letter airline code just before the number goes with the number). `sure`
 * says the operator is a name and not a phrase: the agent named the carrier, or the name carries a service number.
 */
export function operatorOf(name: string | null | undefined, trip: { carrier?: string | null; number?: string | null } | null | undefined): { operator: string; number: string; sure: boolean } {
  const carrier = trip?.carrier?.trim() ?? "", given = trip?.number?.trim() ?? "";
  const words = (name ?? "").replace(/\([^()]*\)/g, " ").replace(/\s+/g, " ").trim().split(" ").filter((w) => w && !NOT_A_NUMBER.test(w));
  const i = words.findIndex((w) => /\d/.test(w));
  const head = i > 0 ? words.slice(0, i) : [];
  let fromName = i > 0 ? words[i] : "";
  if (head.length > 1 && /^[A-Z0-9]{2}$/.test(head[head.length - 1]) && /^\d+(?:\/\d+)?$/.test(fromName)) fromName = `${head.pop()} ${fromName}`;
  const operator = carrier || head.join(" ");
  return { operator, number: given || fromName, sure: !!carrier || (!!operator && !!fromName) };
}
