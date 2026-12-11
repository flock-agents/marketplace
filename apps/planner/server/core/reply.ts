// The reply's words: one call writes the short words for the family and, only when their own rules clash so no plan can keep them
// all, one can-do question about that clash, asked as a lasting preference (owner, 2 Dec: the planner plans; which dish and when is
// the family's feedback on the plan, never a question). It works from what the read understood and from what was actually changed
// and saved; the meals they are shown (the whole plan, or only the meals a change or their question is about: owner, 8 Dec) are
// above its words and are all it is given. Its own call, so scoring stays only scoring.
import type { Ask, Asked } from "./ask";

export type ReplyWords = { message: string; question: string | null };

export const REPLY_SYSTEM = `You write a short WhatsApp reply to a family about their meal plan. The meals they will see are shown to
them above your words (the whole plan for the coming days, or only the meals a change or their question is about), so never list
the meals again. Your words are about those meals only: never name a dish that is not in them. Work only from what was understood
of their words and from what was actually changed and saved. Return JSON:
- message: one or two short, warm, plain sentences, can-do. For a change: what changed, only as listed under "Changed and
  saved"; never say something changed, was added or is back when it is not listed there. For a question about the plan: answer it from
  the meals they will see. For a new plan: empty, the plan speaks for itself. Empty when nothing
  needs saying. Never say something did not fit, could not be done, is not done yet or is not possible.
- question: almost always empty. You plan; which dish goes where and when is for them to change after they see the plan, so
  never ask them to pick a dish, a day or a meal ("moong dal khichdi or soup for Monday?", "dosa on Wednesday or Thursday?").
  Ask only when something under "Still not working" comes from two of their own rules or needs pulling against each other, so
  no plan can keep both. Then one short can-do question about that clash, as a lasting preference you will follow from now on,
  never about one meal ("When the cook only has time for one dish but Nani needs something light, should her light dish come
  first?"). Their answer is kept as a need. Never ask again about anything listed under "Questions already asked", whether
  or not they answered, and never about something they already answered, said is fine for now or said they will sort out
  later (accepted for now), or that a saved need already covers. Never ask what the plan or what was understood already
  answers. A question that was asked and left alone is not asked again in other words either.
When their question asks why something is in the plan or who asked for it ("why separate food for the child?"), answer from
"Where the plan's rules came from": what the plan follows and who said it, in plain words ("Sameer said the child takes a separate
school lunchbox, so I planned one"), and offer to change it if it is not right. Never answer such a question with the plan alone.
When they asked for a dish today that needs work the night before (rajma, chole or chana to soak, idli or dosa batter to
ferment, bhatura dough, meat to marinate, sprouts) and the meals they will see do not have it today, say why in one short line
and offer the next day as your question, in place of the usual can-do words: they asked "Can we have rajma chawal for dinner
tonight instead?" and tonight's dinner has no rajma: message "Rajma needs soaking overnight, so not tonight.", question "Put it
on tomorrow's dinner instead?". When the plan has it today as asked (they said it is soaked already, or canned), say nothing about soaking.
Never mention scores, checks, requirements, ids, the planner or internal reasons. No dashes as pauses. Simple words.`;

export const REPLY_SCHEMA = { type: "object", properties: { message: { type: "string" }, question: { type: "string" } }, required: ["message", "question"] };

/** `changed`: the changed meals as saved ("" for none); `plan`: the meals they are shown; `partial`: those are only some of the
 *  planned meals (a change or a question about a few); `retry`: why the last words were not taken, when asked again. */
/** `earlier`: the family's earlier lines (their answers so far); `needs`: the needs saved from them. */
export type ReplyInput = { asked: string[]; understood: string[]; planQuestion: string | null; changed: string; plan: string; partial?: boolean; retry?: string; unresolved: string[]; readQuestion: string | null;
  earlier: string[]; needs: string;
  /** Who said each rule the plan follows (context.ts sourcesText), for a "why is this in the plan?". */
  sources?: string;
  /** Every question put to the family so far (open or closed, the read's and the reply's), the latest last. */
  questionsAsked: string[] };

export function replyPrompt(i: ReplyInput): { system: string; user: string; schema: object } {
  const user = [
    "What the family said:", i.asked.length ? i.asked.join("\n") : "(nothing: this is a new plan)", "",
    ...(i.understood.length ? ["What was understood of it:", ...i.understood.map((u) => `- ${u}`), ""] : []),
    ...(i.planQuestion ? ["Their question about the plan (answer it from the meals they will see):", i.planQuestion, ""] : []),
    "Changed and saved:", i.changed || "(nothing)", "",
    i.partial ? "The meals they will see (only these; your words are about these meals and no others):" : "The whole plan they will see:", i.plan, "",
    "What the family already answered (earlier lines):", i.earlier.length ? i.earlier.join("\n") : "(nothing)", "",
    "Questions already asked:", i.questionsAsked.length ? i.questionsAsked.map((q) => `- ${q}`).join("\n") : "(nothing)", "",
    "Their saved needs:", i.needs, "",
    ...(i.sources ? ["Where the plan's rules came from (who said what):", i.sources, ""] : []),
    "Still not working (for you only):", i.unresolved.length ? i.unresolved.map((u) => `- ${u}`).join("\n") : "(nothing)", "",
    ...(i.readQuestion ? ["A question already waiting for them (ask it as your question unless something above matters more):", i.readQuestion, ""] : []),
    ...(i.retry ? ["Your last words were not used:", i.retry] : []),
  ].join("\n").trimEnd();
  return { system: REPLY_SYSTEM, user, schema: REPLY_SCHEMA };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export async function replyStep(ask: Ask, i: ReplyInput): Promise<Asked<ReplyWords>> {
  const r = await ask<Partial<ReplyWords>>("reply", replyPrompt(i));
  if (!r.ok) return r;
  return { ok: true, json: { message: str(r.json.message), question: str(r.json.question) || null } };
}
