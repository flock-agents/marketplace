// The model plumbing every offline eval shares: Flock's app-model contract over OpenRouter (schema in the system prompt, one
// retry on an answer that does not fit it), plus a plain chat call for the persona and the judge. Moved here from
// scripts/setup-eval.ts, which imports it. The key is read from ~/Developer/flock/flock-web-services/.env and never printed.
import { readFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import type { ModelRequest, ModelResult } from "../../server/model";

let key: string | null = null;
/** The OpenRouter key, read once. */
export const openRouterKey = (): string => KEY();
function KEY(): string {
  if (key) return key;
  if (process.env.OPENROUTER_API_KEY) return (key = process.env.OPENROUTER_API_KEY);
  const env = readFileSync(join(homedir(), "Developer/flock/flock-web-services/.env"), "utf8");
  const m = /^OPENROUTER_API_KEY=(.*)$/m.exec(env);
  if (!m) throw new Error("no OPENROUTER_API_KEY in flock-web-services/.env");
  return (key = m[1].trim().replace(/^["']|["']$/g, ""));
}

/** The live gateway's flock-balanced and flock-fast upstream (sim fws.log, 23 Nov). */
export const DEFAULT_UPSTREAM = "deepseek/deepseek-v4-flash";

/** flock-app/server/src/app-model.ts jsonIn. */
export function jsonIn(text: string): unknown {
  const t = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = /```(?:json)?[ \t]*\n?([\s\S]*?)```/i.exec(t);
  for (const x of [t, ...(fence ? [fence[1].trim()] : [])]) {
    try { return JSON.parse(x); } catch { /* look inside */ }
  }
  for (const body of fence ? [fence[1], t] : [t]) {
    for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
      const b = body.lastIndexOf(close);
      for (let a = body.indexOf(open), n = 0; a >= 0 && a < b && n < 20; a = body.indexOf(open, a + 1), n++) {
        try { return JSON.parse(body.slice(a, b + 1)); } catch { /* the next opening */ }
      }
    }
  }
  throw new Error(`no JSON in the output (len=${text.length} end=${JSON.stringify(text.slice(-80))})`);
}
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v);
/** flock-app/server/src/app-model.ts schemaProblems, the subset the planner's schemas use. */
export function schemaProblems(s: any, v: unknown, path = "$", out: string[] = []): string[] {
  if (out.length >= 8 || !isObj(s)) return out;
  const at = (m: string) => out.push(`${path}: ${m}`);
  if (Array.isArray(s.anyOf) && !s.anyOf.some((x: any) => schemaProblems(x, v, path).length === 0)) at("matches none of the allowed shapes");
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some((t: string) => t === typeOf(v) || (t === "number" && typeOf(v) === "integer"))) { at(`must be ${types.join(" or ")}, got ${typeOf(v)}`); return out; }
  }
  if (Array.isArray(s.enum) && !s.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(v))) at(`must be one of ${JSON.stringify(s.enum)}`);
  if (Array.isArray(v) && isObj(s.items)) v.forEach((x, n) => schemaProblems(s.items, x, `${path}[${n}]`, out));
  if (isObj(v)) {
    for (const k of s.required ?? []) if (!(k in v)) at(`"${k}" is required`);
    for (const [k, x] of Object.entries(v)) if (isObj(s.properties) && k in s.properties) schemaProblems(s.properties[k], x, `${path}.${k}`, out);
  }
  return out;
}

export type Usage = { out: number; think: number; cost: number; finish?: string };
/** Every call's spend, for the run's summary. */
export const spend = { calls: 0, in: 0, out: 0, cost: 0 };

/** One chat completion. `noThink`: reasoning { enabled: false } (a gateway route set to reasoning "off"); otherwise the
 *  model thinks as it likes. Tried 4 times on a transport error or an empty answer. */
export async function chat(o: { model: string; system: string; user: string; maxTokens: number; temperature: number; noThink?: boolean; reasoning?: object; usage?: Usage }): Promise<string> {
  let last = "";
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", headers: { authorization: `Bearer ${KEY()}`, "content-type": "application/json" },
        body: JSON.stringify({ model: o.model, max_tokens: o.maxTokens, temperature: o.temperature, messages: [{ role: "system", content: o.system }, { role: "user", content: o.user }],
          usage: { include: true }, ...(o.reasoning ? { reasoning: o.reasoning } : o.noThink ? { reasoning: { enabled: false } } : {}) }),
        signal: AbortSignal.timeout(390_000),
      });
      const j: any = await r.json();
      const content = j?.choices?.[0]?.message?.content;
      spend.calls++; spend.in += j?.usage?.prompt_tokens ?? 0; spend.out += j?.usage?.completion_tokens ?? 0; spend.cost += j?.usage?.cost ?? 0;
      if (o.usage) { o.usage.out += j?.usage?.completion_tokens ?? 0; o.usage.think += j?.usage?.completion_tokens_details?.reasoning_tokens ?? 0; o.usage.cost += j?.usage?.cost ?? 0; o.usage.finish = j?.choices?.[0]?.finish_reason ?? o.usage.finish; }
      if (r.ok && typeof content === "string" && content.trim()) return content;
      last = j?.error ? JSON.stringify(j.error).slice(0, 300)
        : `no answer: finish ${j?.choices?.[0]?.finish_reason ?? "?"}, provider ${j?.provider ?? "?"}, out ${j?.usage?.completion_tokens ?? "?"} (think ${j?.usage?.completion_tokens_details?.reasoning_tokens ?? "?"})`;
    } catch (e) { last = String(e); }
    await Bun.sleep(2000 * (i + 1));
  }
  throw new Error(last);
}

export type CallRow = { purpose: string; tier: string; ms: number; ok: boolean; attempts: number; out: number; think: number; cost: number; finish?: string; effort?: string; model?: string };

/** An eval's per-purpose reasoning override (eval only, never the app's tiers): EVAL_REASONING_FOR="revise:high" asks every call of
 *  that purpose with reasoning { effort: "high" } on its own tier's model, with EVAL_REASONING_TOKENS (default 64000) answer room so
 *  the reasoning cannot use it all up. Several: "revise:high,plan:medium". Unset: prod's efforts. */
export function reasoningOverride(env: string | undefined = process.env.EVAL_REASONING_FOR, tokens = Number(process.env.EVAL_REASONING_TOKENS) || 64_000):
  ((req: ModelRequest) => { reasoning: { effort: string }; maxTokens: number } | undefined) | undefined {
  const map = purposeMap(env, ":");
  return map.size ? (req) => { const effort = map.get(purposeOf(req)); return effort ? { reasoning: { effort }, maxTokens: tokens } : undefined; } : undefined;
}

const purposeOf = (req: ModelRequest) => (req.purpose ?? "").replace(/\s+\d+\/\d+$/, "");
const purposeMap = (env: string | undefined, sep: string) => new Map((env ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
  const i = x.indexOf(sep); return i > 0 ? [x.slice(0, i).trim(), x.slice(i + 1).trim()] as [string, string] : null; }).filter((x): x is [string, string] => !!x && !!x[1]));

/** An eval's per-purpose model override (eval only, never the app's tiers): EVAL_MODEL_FOR="plan:openai/gpt-6.2-sol,revise:..."
 *  sends every call of that purpose to that OpenRouter model instead of its tier's. Unset: the tier's model. */
export function modelOverride(env: string | undefined = process.env.EVAL_MODEL_FOR): ((req: ModelRequest) => string | undefined) | undefined {
  const map = purposeMap(env, ":");
  return map.size ? (req) => map.get(purposeOf(req)) : undefined;
}

/** An eval's "nothing checks the plan" switch (eval only): EVAL_PASS_FOR="score" answers every plan-scorer call (core/decide.ts
 *  scorerPrompt) itself, with no model call: each id the prompt asks for passes (fail false, no change, quality 3), so no find and
 *  no revise run. Code's own numbers and notes still run. A score request that does not name its ids is an error, never a guess. */
export function passAnswer(req: ModelRequest): ModelResult | undefined {
  const pass = new Set((process.env.EVAL_PASS_FOR ?? "").split(",").map((x) => x.trim()).filter(Boolean));
  if (!pass.has(purposeOf(req))) return undefined;
  const m = /(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^\n]+?)\.(?: Answer each of them now, with its exact id\.)?\s*$/.exec(req.user ?? "");
  const ids = (m?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!ids.length) return { ok: false, code: "invalid_output", message: `EVAL_PASS_FOR: the ${purposeOf(req)} request names no ids to pass` };
  return { ok: true, json: { items: ids.map((id) => ({ id, why: "eval: passed without asking (EVAL_PASS_FOR)", fail: false, change: "", meals: [], quality: 3 })) }, model: "eval-pass" };
}

/** The app's ModelCall as Flock gives it, over OpenRouter: `upstream` per tier, temperature 0.4, the schema in the system
 *  prompt, one retry on an answer that is not JSON or does not fit. Every call is logged to `sink`. `tokenCap`: the most reply
 *  tokens a call may ask for (16000 unless a replay tries more). `temperature`: every call's (0.4, Flock's, unless given);
 *  `temperatureFor`: one call's, by its request (undefined: `temperature`), e.g. the read and its verify at 0 (eval only). */
export function appModel(o: { temperature?: number; temperatureFor?: (req: ModelRequest) => number | undefined; upstream: { balanced: string; fast: string; best?: string; "balanced-reasoning"?: string }; noThink?: boolean; prodTiers?: boolean; tokenCap?: number; retier?: (req: ModelRequest) => ModelRequest; sink?: { push: (row: CallRow) => unknown }; onFail?: (req: ModelRequest, r: Extract<ModelResult, { ok: false }>) => void;
  /** One call's reasoning and answer room, by its request (undefined: the tier's); default: reasoningOverride() from the env. */
  reasoningFor?: (req: ModelRequest) => { reasoning: object; maxTokens?: number } | undefined }) {
  const reasoningFor = o.reasoningFor ?? reasoningOverride(), modelFor = modelOverride();
  return async (req0: ModelRequest): Promise<ModelResult> => {
    const req = o.retier ? o.retier(req0) : req0;
    const faked = passAnswer(req);
    if (faked) { o.sink?.push({ purpose: req.purpose ?? "", tier: req.tier, ms: 0, ok: faked.ok, attempts: 0, out: 0, think: 0, cost: 0, finish: "eval-pass", model: "eval-pass" }); if (!faked.ok) o.onFail?.(req, faked as Extract<ModelResult, { ok: false }>); return faked; }
    const t0 = Date.now(), upstream = modelFor?.(req) ?? (req.tier === "best" ? o.upstream.best : o.upstream[req.tier]) ?? o.upstream.balanced;
    // As Flock's own routes run them: balanced and balanced-reasoning think a little (reasoning low), best medium, fast does not think.
    const over = reasoningFor?.(req);
    const reasoning = over ? over.reasoning : o.prodTiers ? (req.tier === "fast" ? { enabled: false } : { effort: req.tier === "best" ? "medium" : "low" }) : undefined;
    const system = req.schema ? `${req.system}\n\nOutput ONLY one JSON value matching this JSON Schema: no prose, no code fence.\n${JSON.stringify(req.schema)}` : req.system;
    let problem = "", attempts = 0;
    const usage: Usage = { out: 0, think: 0, cost: 0 };
    const done = (r: ModelResult) => {
      o.sink?.push({ purpose: req.purpose ?? "", tier: req.tier, ms: Date.now() - t0, ok: r.ok, attempts, ...usage, model: upstream, ...(over ? { effort: String((over.reasoning as { effort?: unknown }).effort ?? "set") } : {}) });
      if (!r.ok) o.onFail?.(req, r);
      return r;
    };
    for (let attempt = 0; attempt < (req.schema ? 2 : 1); attempt++) {
      attempts++;
      let text: string;
      try {
        text = await chat({ model: upstream, system, user: attempt === 0 ? req.user : `${req.user}\n\nYour last output could not be used (${problem}). Output only the JSON.`,
          maxTokens: over?.maxTokens ?? Math.min(req.maxTokens ?? 4000, o.tokenCap ?? 16000), temperature: o.temperatureFor?.(req) ?? o.temperature ?? 0.4, noThink: o.noThink, reasoning, usage });
      } catch (e) { return done({ ok: false, code: "unavailable", message: String(e) }); }
      if (!req.schema) return done({ ok: true, text, model: upstream });
      let json: unknown;
      try { json = jsonIn(text); } catch (e) { problem = String(e); continue; }
      const ps = schemaProblems(req.schema, json);
      if (!ps.length) return done({ ok: true, json, model: upstream });
      problem = `it does not match the schema: ${ps.join("; ")}`;
      // A replay may keep each unusable answer to see why (MODEL_DUMP_DIR, never committed).
      if (process.env.MODEL_DUMP_DIR) await Bun.write(`${process.env.MODEL_DUMP_DIR}/${req.purpose ?? "call"}-${Date.now()}.txt`, text);
    }
    return done({ ok: false, code: "invalid_output", message: problem });
  };
}

/** A JSON answer from a plain chat call (persona, judge): parsed leniently, asked again once when unreadable. */
export async function chatJson(o: Parameters<typeof chat>[0]): Promise<any> {
  let text = await chat(o);
  try { return jsonIn(text); } catch { /* once more */ }
  text = await chat({ ...o, user: `${o.user}\n\nAnswer with the JSON object only.` });
  return jsonIn(text);
}

/** Run `fn` over `xs`, at most `n` at a time, results in order. */
export async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); }
  }));
  return out;
}

export const arg = (n: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
export const flag = (n: string): boolean => process.argv.includes(`--${n}`);
