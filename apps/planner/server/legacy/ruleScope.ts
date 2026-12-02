// A rule's meaning by its structure (planner 4.5.0-exp.2: which meal, person or visit a rule is about is the read's judgement,
// readPrompt.ts; nothing here reads the family's words). Pure: no db, no model.
import type { RuleInput } from "./slotStore";

/** Does a rule say nothing: an avoid or a require of no food. */
export const saysNoFood = (r: Pick<RuleInput, "what" | "items"> & { targets?: unknown[] | null }): boolean =>
  (r.what === "avoid" || r.what === "require") && !r.items?.length && !r.targets?.length;
/** A rule's meaning, its words aside: two with one meaning are one rule. */
export const meaningOf = (r: Pick<RuleInput, "what" | "hard" | "who" | "items" | "slots" | "days"> & { targets?: unknown[] | null; when_present?: string[] | null;
  from_date?: string | null; to_date?: string | null; to?: string | null; frequency?: string | null; per_meal?: number | null; strength?: string | null;
  occasion?: string | null; words?: string | null; fast?: string | null; fasting_food?: string[] | null }): string => JSON.stringify([r.what, !!r.hard, (r.who ?? "").toLowerCase(),
  (r.targets?.length ? r.targets.map((t) => JSON.stringify(t)) : (r.items ?? []).map((i) => i.toLowerCase().replace(/s$/, ""))).sort(),
  [...(r.when_present ?? [])].map((w) => w.toLowerCase()).sort(), [...(r.slots ?? [])].sort(), [...(r.days ?? [])].sort(), r.from_date ?? null, r.to_date ?? null, r.to ?? null,
  // Exact meaning only (round 15 audit): two notes or caps of different words, counts or strength are two rules.
  r.frequency ?? null, r.per_meal ?? null, r.strength ?? null, (r.occasion ?? "").toLowerCase(), r.what === "note" ? (r.words ?? "").toLowerCase() : null, r.fast ?? null, [...(r.fasting_food ?? [])].sort()]);
