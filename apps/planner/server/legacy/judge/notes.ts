// Whether a person's note belongs on the plan (owner, round 17: "show a person's note only if the model judges it plan-relevant
// from the family's words"). A note the family said in passing, with "nothing to plan" around it, is kept as they said it and
// never shown on a meal. Judged once per note by the model, from the note and the whole line it was said in; the verdict is kept
// on the note's `said` (its `plan`), so the chat and the Week page read the same. A note not judged yet is shown, as before.
import { tierOf } from "../modelTiers";
import type { Db, Emit } from "../family";
import { commit, listRules, updateRule, type Rule } from "../slotStore";
import type { ModelRequest, ModelResult } from "../model";
import { ruleImpact } from "../ruleImpact";

export type NotePlan = { show: boolean; why: string };
type SaidWithPlan = { quote?: string; line?: string; plan?: NotePlan };
const saidOf = (r: Rule): SaidWithPlan | null => ((r as { said?: unknown }).said && typeof (r as { said?: unknown }).said === "object" ? (r as { said: SaidWithPlan }).said : null);

/** A person's own soft note (the notes a meal's line can show). */
const personNote = (r: Rule): boolean => r.what === "note" && !r.hard && !!r.who;
/** Is a note kept off the plan: the model judged it no part of planning. */
export const offPlan = (r: Rule): boolean => personNote(r) && saidOf(r)?.plan?.show === false;
/** The rules a plan's notes are read from: every rule but a note judged off the plan. */
export const shownRules = (rules: Rule[]): Rule[] => rules.filter((r) => !offPlan(r));

export const NOTES_SCHEMA = { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["id", "show"],
  properties: { id: { type: "string" }, show: { type: "boolean" }, why: { type: "string" } } } } } };
export const NOTES_SYSTEM = [
  "A family told their meal planner things about the people at home. For each note given (who it is about, the note, and the family's whole line it came from), say whether the plan should show it on that person's meals.",
  "show: true when it is something the cook or the plan has to do for them; false when the family's own words say it needs no planning or is only in passing.",
  "Judge only from the family's words given. Answer {items:[{id, show, why: a few plain words}]} with every id once.",
].join("\n");

/** The notes never judged, judged in one request; each verdict kept on its note. A failed call leaves them shown (judged next run). */
export async function judgeNotes(db: Db, emit: Emit, ask: (req: ModelRequest) => Promise<ModelResult>): Promise<{ calls: number; judged: number }> {
  const todo = listRules(db).filter((r) => personNote(r) && !saidOf(r)?.plan);
  if (!todo.length) return { calls: 0, judged: 0 };
  const items = todo.map((r, i) => ({ id: String(i), who: r.who, note: r.words ?? r.quote, line: saidOf(r)?.line ?? saidOf(r)?.quote ?? r.quote }));
  const r = await ask({ tier: tierOf("meal plan: notes to show"), task: "plan", purpose: "meal plan: notes to show", system: NOTES_SYSTEM, schema: NOTES_SCHEMA, maxTokens: 1000, user: JSON.stringify({ items }) });
  const rows = r.ok && r.json && typeof r.json === "object" && Array.isArray((r.json as { items?: unknown }).items) ? (r.json as { items: unknown[] }).items : [];
  const verdicts = new Map<string, NotePlan>();
  for (const x of rows) {
    const { id, show, why } = (x ?? {}) as { id?: unknown; show?: unknown; why?: unknown };
    const rule = typeof id === "string" ? todo[Number(id)] : undefined;
    if (rule && typeof show === "boolean") verdicts.set(rule.id, { show, why: typeof why === "string" ? why.slice(0, 200) : "" });
  }
  if (verdicts.size) commit(db, emit, (tx, ch) => { for (const rule of todo) { const v = verdicts.get(rule.id);
    if (!v) continue;
    updateRule(tx, rule.id, { said: { ...(saidOf(rule) ?? {}), plan: v } } as never, "app", ch);
    ruleImpact({ stage: "plan", rule: "notes.judged", quote: rule.quote, before: null, after: v, effect: v.show ? "added" : "dropped" }); } });
  return { calls: 1, judged: verdicts.size };
}
