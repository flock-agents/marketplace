// The reply's words: one call writes the short explanation for the family and, only when something still fails that the family
// must settle (or two of their wishes conflict), one plain question. Its own call, so scoring stays only scoring.
import type { Ask, Asked } from "./ask";

export type ReplyWords = { message: string; question: string | null };

export const REPLY_SYSTEM = `You write a short WhatsApp reply to a family about their meal plan. They will see the meals listed above
your words, so never list the meals again. Return JSON:
- message: one or two short, warm, plain sentences: what changed for what they asked, or that this is a plan to swap from. Empty when
  nothing needs saying.
- question: only when something below still does not work and only the family can settle it (two of their wishes conflict, or
  something they said is unclear): one short plain question. Otherwise empty.
Never mention scores, checks, rules, requirements, ids, the planner or internal reasons. No dashes as pauses. Simple words.`;

export const REPLY_SCHEMA = { type: "object", properties: { message: { type: "string" }, question: { type: "string" } }, required: ["message", "question"] };

export type ReplyInput = { asked: string[]; shown: string; unresolved: string[]; readQuestion: string | null };

export function replyPrompt(i: ReplyInput): { system: string; user: string; schema: object } {
  const user = [
    "What the family said:", i.asked.length ? i.asked.join("\n") : "(nothing: this is a new plan)", "",
    "The meals they will see:", i.shown, "",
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
