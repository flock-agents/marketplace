// Who is reached in the planner's own chat (grocery.ts spouseReached): the people Flock knows in the household and its cook,
// never someone the family tree holds as a visitor. Where a message goes is Flock's to decide: no answer or prompt names it.
import type { Household } from "./types";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function sendTo(facts: unknown, h: Household): string[] {
  const fact = (k: string) => (isObject(facts) ? facts[`household.${k}`] ?? facts[k] : undefined);
  const visitors = new Set(h.tree.filter((n) => !n.presence.usuallyHome).map((n) => n.name.toLowerCase()));
  const people = arr(fact("people")).filter(isObject).map((p) => str(p.name));
  const cooks = arr(fact("help")).filter(isObject).filter((x) => str(x.role).toLowerCase() === "cook").map((c) => str(c.name));
  return [...new Set([...people, ...cooks].filter((n) => n && !visitors.has(n.toLowerCase())))];
}
