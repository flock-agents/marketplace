// Who runs an option, for its card's left column: plain functions with no imports, so the page and the server share them.

/** An option's operator and service number: the agent's `trip.carrier` / `trip.number` when sent, else read off its name (the
 *  words before the first word with a digit; a two-letter airline code just before the number goes with the number). */
export function operatorOf(name: string | null | undefined, trip: { carrier?: string | null; number?: string | null } | null | undefined): { operator: string; number: string } {
  const carrier = trip?.carrier?.trim() ?? "", given = trip?.number?.trim() ?? "";
  const words = (name ?? "").replace(/\([^()]*\)/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const i = words.findIndex((w) => /\d/.test(w));
  const head = i > 0 ? words.slice(0, i) : [];
  let fromName = i >= 0 ? words[i] : "";
  if (head.length > 1 && /^[A-Z0-9]{2}$/.test(head[head.length - 1]) && /^\d+(?:\/\d+)?$/.test(fromName)) fromName = `${head.pop()} ${fromName}`;
  return { operator: carrier || head.join(" "), number: given || fromName };
}
