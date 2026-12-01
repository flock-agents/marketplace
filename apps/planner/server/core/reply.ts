// The reply's words: one call writes the short words for the family and, only when something still fails that the family must
// settle (or two of their wishes conflict), one plain question. It works from what the read understood and from what was actually
// changed and saved; the whole plan is shown to them above its words. Its own call, so scoring stays only scoring.
import type { Ask, Asked } from "./ask";

export type ReplyWords = { message: string; question: string | null };

export const REPLY_SYSTEM = `You write a short WhatsApp reply to a family about their meal plan. The whole plan for the coming days is
shown to them above your words, so never list the meals again. Work only from what was understood of their words and from what was
actually changed and saved. Return JSON:
- message: one or two short, warm, plain sentences. For a change: what changed, only as listed under "Changed and saved"; never
  say something changed, was added or is back when it is not listed there. When something they asked for is not there, say
  plainly it is not done yet. For a question about the plan: answer it from the plan they are shown (every planned meal is in
  it). For a new plan: that this is a plan to swap from. Empty when nothing needs saying.
- question: only when something below still does not work and only the family can settle it (two of their wishes conflict, or
  something they said is unclear): one short plain question. Never ask what the plan or what was understood already answers.
  Otherwise empty.
Never mention scores, checks, rules, requirements, ids, the planner or internal reasons. No dashes as pauses. Simple words.`;

export const REPLY_SCHEMA = { type: "object", properties: { message: { type: "string" }, question: { type: "string" } }, required: ["message", "question"] };

/** `changed`: the changed meals as saved ("" for none); `plan`: the whole plan they are shown. */
export type ReplyInput = { asked: string[]; understood: string[]; planQuestion: string | null; changed: string; plan: string; unresolved: string[]; readQuestion: string | null };

export function replyPrompt(i: ReplyInput): { system: string; user: string; schema: object } {
  const user = [
    "What the family said:", i.asked.length ? i.asked.join("\n") : "(nothing: this is a new plan)", "",
    ...(i.understood.length ? ["What was understood of it:", ...i.understood.map((u) => `- ${u}`), ""] : []),
    ...(i.planQuestion ? ["Their question about the plan (answer it from the plan):", i.planQuestion, ""] : []),
    "Changed and saved:", i.changed || "(nothing)", "",
    "The whole plan they will see:", i.plan, "",
    "Still not working (for you only):", i.unresolved.length ? i.unresolved.map((u) => `- ${u}`).join("\n") : "(nothing)", "",
    ...(i.readQuestion ? ["A question already waiting for them (ask it as your question unless something above matters more):", i.readQuestion] : []),
  ].join("\n");
  return { system: REPLY_SYSTEM, user, schema: REPLY_SCHEMA };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export async function replyStep(ask: Ask, i: ReplyInput): Promise<Asked<ReplyWords>> {
  const r = await ask<Partial<ReplyWords>>("reply", replyPrompt(i));
  if (!r.ok) return r;
  return { ok: true, json: { message: str(r.json.message), question: str(r.json.question) || null } };
}
