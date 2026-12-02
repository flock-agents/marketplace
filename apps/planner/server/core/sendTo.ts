// Who gets the plan's message: the people Flock knows in the household and its cook, never someone the family tree holds as a
// visitor.
import type { Household } from "./types";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** How a plan's or a reminder's message goes out. */
export const SEND_TO_LINE = "Send it only to the people in `send_to`; never to visitors or guests.";

export function sendTo(facts: unknown, h: Household): string[] {
  const fact = (k: string) => (isObject(facts) ? facts[`household.${k}`] ?? facts[k] : undefined);
  const visitors = new Set(h.tree.filter((n) => !n.presence.usuallyHome).map((n) => n.name.toLowerCase()));
  const people = arr(fact("people")).filter(isObject).map((p) => str(p.name));
  const cooks = arr(fact("help")).filter(isObject).filter((x) => str(x.role).toLowerCase() === "cook").map((c) => str(c.name));
  return [...new Set([...people, ...cooks].filter((n) => n && !visitors.has(n.toLowerCase())))];
}
