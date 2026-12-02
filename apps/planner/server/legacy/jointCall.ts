// Several narrow questions asked in one model call (owner: "merge multiple llm calls into one", and "small models break when
// asked to think too much with too much information"). Each question keeps its own instructions, input and answer shape, as a
// section with its own id; the call says to answer each section on its own, from its own input only. Code splits the answer
// back into one answer per question, so every caller reads exactly what it read when it asked alone. A call that fails gives
// each question that failure.
import { READ_MAX_TOKENS, type ModelRequest, type ModelResult } from "./model";

/** One question of a joint call: its section id and its request as it would be asked alone. */
export type JointPart = { id: string; req: ModelRequest };

const TIER_RANK: Record<ModelRequest["tier"], number> = { fast: 0, balanced: 1, best: 2 };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The joint call's own instructions, before its sections. */
export const JOINT_NOTE = [
  "This request holds several separate questions, each in its own section with its own id, instructions and input.",
  "Answer each section on its own, only from its own input and by its own instructions; never carry a judgement from one section into another.",
  "Answer JSON only: {sections: {<section id>: <that section's answer, in the shape its instructions give>}}, every section once.",
].join("\n");

/** The one request for several questions: each question's instructions under its section id, its input under the same id, its
 *  answer shape the section's own. The tier is the highest asked; the room, the questions' together (within Flock's cap). */
export function jointRequest(parts: JointPart[], purpose: string): ModelRequest {
  const first = parts[0].req;
  return {
    tier: parts.reduce((t, p) => (TIER_RANK[p.req.tier] > TIER_RANK[t] ? p.req.tier : t), first.tier),
    task: first.task,
    purpose,
    maxTokens: Math.min(READ_MAX_TOKENS, parts.reduce((n, p) => n + (p.req.maxTokens ?? 2000), 0)),
    system: [JOINT_NOTE, ...parts.map((p) => `\n## Section ${p.id}\n${p.req.system}`)].join("\n"),
    schema: { type: "object", required: ["sections"], properties: { sections: { type: "object", required: parts.map((p) => p.id),
      properties: Object.fromEntries(parts.map((p) => [p.id, p.req.schema ?? { type: "object" }])) } } },
    user: JSON.stringify({ sections: Object.fromEntries(parts.map((p) => [p.id, parseOr(p.req.user)])) }),
  };
}
const parseOr = (s: string): unknown => { try { return JSON.parse(s); } catch { return s; } };

/** A joint call's answer split back: each question its own section's answer (a section not answered: that question's
 *  invalid_output, as a bad answer alone would be). */
export function splitAnswer(parts: JointPart[], r: ModelResult): ModelResult[] {
  if (!r.ok) return parts.map(() => r);
  const sections = isObj(r.json) && isObj(r.json.sections) ? r.json.sections : {};
  return parts.map((p) => (p.id in sections ? { ok: true, json: sections[p.id], model: r.model }
    : { ok: false, code: "invalid_output", message: `section ${p.id} not answered` }));
}

/** Is a request a joint call: its parts, read back from its own request (a test's fake answers each part as it would alone). */
export function partsOf(req: ModelRequest): JointPart[] | null {
  if (!req.system.startsWith(JOINT_NOTE)) return null;
  const user = parseOr(req.user), sections = isObj(user) && isObj(user.sections) ? user.sections : null;
  const schemas = (req.schema as { properties?: { sections?: { properties?: Record<string, object> } } } | undefined)?.properties?.sections?.properties ?? {};
  if (!sections) return null;
  const systems = req.system.slice(JOINT_NOTE.length).split(/\n\n## Section /).slice(1);
  return systems.map((s) => {
    const nl = s.indexOf("\n"), id = s.slice(0, nl);
    return { id, req: { tier: req.tier, task: req.task, purpose: purposeOfPart(id), system: s.slice(nl + 1), schema: schemas[id], user: JSON.stringify(sections[id]) } };
  });
}
/** A part's purpose from its section id: the question's own purpose (a second question of one purpose numbered after it). */
const purposeOfPart = (id: string) => id.replace(/ \(\d+\)$/, "");

/** Ask several questions in one call: each `ask` is queued (its section id: its own purpose), and `send` asks them together
 *  (one question alone is asked as it is). A question asked after `send` goes alone. */
export function jointAsk(ask: (req: ModelRequest) => Promise<ModelResult>, purpose: string) {
  let queue: { part: JointPart; done: (r: ModelResult) => void }[] = [];
  let sent = false;
  const idOf = (req: ModelRequest) => {
    const base = req.purpose ?? "question";
    let id = base, n = 2;
    while (queue.some((q) => q.part.id === id)) id = `${base} (${n++})`;
    return id;
  };
  return {
    ask: (req: ModelRequest): Promise<ModelResult> => {
      if (sent) return ask(req);
      return new Promise((done) => { queue.push({ part: { id: idOf(req), req }, done }); });
    },
    send: async (): Promise<void> => {
      sent = true;
      const q = queue;
      queue = [];
      if (!q.length) return;
      if (q.length === 1) { q[0].done(await ask(q[0].part.req)); return; }
      const parts = q.map((x) => x.part);
      const answers = splitAnswer(parts, await ask(jointRequest(parts, purpose)));
      for (const [i, x] of q.entries()) x.done(answers[i]);
    },
  };
}

/** Questions queued for one call (jointAsk). */
export type Joint = ReturnType<typeof jointAsk>;

/** A model that answers a joint call part by part with `model` (each part asked as it would be alone) and joins the answers:
 *  for tests, whose fakes answer one question by its purpose. */
export const byParts = (model: (req: ModelRequest) => Promise<ModelResult>) => async (req: ModelRequest): Promise<ModelResult> => {
  const parts = partsOf(req);
  if (!parts) return model(req);
  const answers = await Promise.all(parts.map((p) => model(p.req)));
  const failed = answers.find((a) => !a.ok);
  if (failed && answers.every((a) => !a.ok)) return failed;
  return { ok: true, model: "parts", json: { sections: Object.fromEntries(parts.flatMap((p, i) => { const a = answers[i]; return a.ok ? [[p.id, a.json]] : []; })) } };
};
