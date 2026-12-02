// Replay real eval conversations (server/core/fixtures) through the 5.0 planner, in-process, on a real model. No WhatsApp and
// no Butler: each family line goes to tell, the first plan is made as soon as
// the setup status says it is ready, and everything the planner answered is written to a report. The model is a Flock tier's
// upstream reached through OpenRouter with Flock's app-model contract (evals/lib/model.ts; the key is read from
// ~/Developer/flock/flock-web-services/.env and never printed).
//
//   bun scripts/replay-v5.ts --balanced <openrouter model id> [--fast <id>] [--conv shiva-exp25,owner-exp25] [--today 2026-12-01T10:00:00] [--out <dir>]
//     [--best <id>] [--prod-tiers] [--tiers revise=fast,score=fast] [--max-tokens 32768]
//     [--scorer llm|decide] [--decide typesafe/jev-1.14]
//
// --scorer decide scores with a decision model (core/decide.ts) reached straight on OpenRouter's decisions API (test only: in
// Flock it is the SDK's platform.model.decide), same key.
// --prod-tiers: each tier reasons as Flock's own routes run it (balanced low, fast off); without it the model thinks as it likes.
// --tiers: a purpose's tier for this replay only, over core/tiers.ts (the app's one table stays as it is).
// --max-tokens: each call's reply budget (thinking counts inside it) for this replay only; Flock caps an app's call at 16384.
//
// The report checks what code can see without judging meaning: every saved dish against the catalog's category names (a
// category reaching a plan is a failure), every message for internal words, and the calls each step made.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import type { Decide, DecisionAnswer, ModelCall, ModelRequest } from "../server/model";
import type { ScorerKind } from "../server/core/tiers";
import { appModel, openRouterKey, type CallRow } from "../evals/lib/model";
import { conversation } from "../server/core/fakeModel.fixture";
import { mealText, notesFor } from "../server/core/render";
import { varietyFindings } from "../server/core/findings";
import { MAX_REVISE_ROUNDS } from "../server/core/loop";
import { tierOf } from "../server/core/tiers";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

/** The household facts Flock held in each run (who is home, the cook), as the setup status reads them. */
const FACTS: Record<string, unknown> = {
  owner: { "household.people": [{ name: "Yogesh", relation: "self" }, { name: "Kritika" }, { name: "Evani", group: "child" }], "household.help": [{ role: "cook" }] },
  shiva: { "household.people": [{ name: "Shiva", relation: "self" }, { name: "Ankita" }, { name: "Agastya", age: 6 }, { name: "Appa", group: "elder" }],
    "household.help": [{ role: "cook", name: "Lakshmi" }] },
};

/** The report's judge: which saved dish names are a category of food rather than one dish a cook can make from its name.
 *  One model call over the plan's distinct names; report only, never part of the planner. */
const CATEGORY_JUDGE = `You check a home meal plan's dish names. A dish name is fine when a cook knows what to make from it ("Moong dal",
"Bhindi sabzi", "Sambar", "Poha", "Papad", "Curd rice"). It is a category when it names a kind of food and leaves the dish
open ("Dal": which dal?, "Sabzi", "Usual sabji", "Curry", "Rice dish", "Salad", "Gravy"). List only the names that are
categories, each with a few words on why.`;
const CATEGORY_SCHEMA = { type: "object", properties: { categories: { type: "array", items: { type: "object",
  properties: { name: { type: "string" }, why: { type: "string" } }, required: ["name", "why"] } } }, required: ["categories"] };

/** The saved dishes the judge calls categories, as "date meal: dish (why)"; a judge that did not answer says so. */
export async function judgeCategories(model: ModelCall, meals: { date: string; meal: string; dishes: string[] }[]): Promise<string[]> {
  const names = [...new Set(meals.flatMap((m) => m.dishes))];
  if (!names.length) return [];
  const r = await model({ system: CATEGORY_JUDGE, user: names.map((n) => `- ${n}`).join("\n"), schema: CATEGORY_SCHEMA, tier: "balanced", task: "plan", purpose: "judge" });
  if (!r.ok) return [`(the judge did not answer: ${r.code})`];
  const found = new Map(((r.json as { categories?: { name: string; why: string }[] })?.categories ?? []).map((c) => [c.name, c.why]));
  return meals.flatMap((m) => m.dishes.filter((d) => found.has(d)).map((d) => `${m.date} ${m.meal}: ${d} (${found.get(d)})`));
}
const INTERNAL = [/\bscore/i, /requirement/i, /failed because/i, /automatic observation/i, /\bplate\b/i, /\bid\b/i, /—/];

/** A decision model on OpenRouter's decisions API (test only), each call logged to `rows` as "score (decide)". */
export function openRouterDecide(model: string, rows: CallRow[]): Decide {
  return async ({ state, questions, purpose }) => {
    const t0 = Date.now();
    const row = (ok: boolean, cost = 0) => rows.push({ purpose: `${purpose ?? "decide"} (decide)`, tier: "decide", ms: Date.now() - t0, ok, attempts: 1, out: 0, think: 0, cost });
    try {
      const r = await fetch("https://openrouter.ai/api/alpha/decisions", { method: "POST", headers: { authorization: `Bearer ${openRouterKey()}`, "content-type": "application/json" },
        body: JSON.stringify({ model, state, questions }), signal: AbortSignal.timeout(60_000) });
      const j = (await r.json()) as { model?: string; answers?: Record<string, DecisionAnswer>; usage?: { cost?: number }; error?: unknown };
      if (!r.ok || !j.answers) { row(false); return { ok: false, code: "unavailable", message: JSON.stringify(j.error ?? j).slice(0, 300) }; }
      row(true, j.usage?.cost ?? 0);
      return { ok: true, answers: j.answers, model: j.model ?? model };
    } catch (e) { row(false); return { ok: false, code: "unavailable", message: String(e) }; }
  };
}

type Step = { n: number; op: string; said: string; ms: number; calls: string[]; log: string[]; answer: Record<string, unknown> };

/** The run in numbers: time per step and per purpose, calls, loop rounds and revise outcomes, the biggest reply, what still fails. */
function summary(rows: CallRow[], steps: Step[], logs: string[]): string[] {
  const purposes = [...new Set(rows.map((r) => r.purpose))];
  const s = (ms: number) => `${(ms / 1000).toFixed(0)} s`;
  const perPurpose = purposes.map((p) => { const ms = rows.filter((r) => r.purpose === p).map((r) => r.ms);
    return `${p} ${ms.length} (avg ${s(ms.reduce((a, b) => a + b, 0) / ms.length)}, max ${s(Math.max(...ms))})`; });
  const loops = steps.filter((x) => x.calls.some((c) => c.startsWith("score")));
  const rounds = loops.map((x) => x.log.filter((l) => /^loop: (round|revise failed)/.test(l)).length);
  const count = (re: RegExp) => logs.filter((l) => re.test(l)).length;
  const lastScores = [...logs].reverse().find((l) => l.startsWith("scores ("));
  const biggest = rows.reduce((a, r) => (r.out > a.out ? r : a), rows[0]);
  return [
    `Total time: ${s(steps.reduce((a, x) => a + x.ms, 0))}; slowest step: ${s(Math.max(...steps.map((x) => x.ms)))}`,
    `Per purpose (count, avg, max): ${perPurpose.join("; ")}`,
    `Loops: ${loops.length}; revise rounds per loop: ${rounds.join(", ") || "none"}; at the cap of ${MAX_REVISE_ROUNDS}: ${rounds.filter((n) => n >= MAX_REVISE_ROUNDS).length}`,
    `Revise: kept ${count(/^loop: round \d+ kept/)}, answered but not better ${count(/not better, dropped/)}, no answer or cut off ${count(/^loop: revise failed/)}; score failed in a loop ${count(/^loop: score failed/)}`,
    `Biggest reply (thinking included): ${biggest ? `${biggest.out} tokens (${biggest.purpose}, think ${biggest.think})` : "none"}`,
    "", "Still failing at the last scoring:", ...(lastScores ? lastScores.split("\n").filter((l) => /FAIL|NOT MET/.test(l)).map((l) => `- ${l}`) : ["(no scoring)"]),
  ];
}

/** Replay one conversation on `model` (calls logged to `rows`), as of `now`; the report as markdown. */
export async function replay(name: string, o: { model: ModelCall; rows: CallRow[]; now: Date; label: string; scorer?: ScorerKind; decide?: Decide;
  /** Looks at the finished run (its planner) before it is removed. */ inspect?: (k: Awaited<ReturnType<typeof boot>>) => Promise<void> }): Promise<string> {
  const { rows } = o;
  const model = o.model;
  const dir = mkdtempSync(join(tmpdir(), "v5-replay-"));
  const facts = FACTS[name.split("-")[0]] ?? {};
  const logs: string[] = [];
  const k = await boot({ dataDir: dir, model, now: () => o.now, household: async () => facts, log: (l) => logs.push(l), ...(o.scorer ? { scorer: o.scorer } : {}), ...(o.decide ? { decide: o.decide } : {}) });
  const lines = conversation(name);
  const steps: Step[] = [];
  const run = async (op: string, said: string, input: object) => {
    const before = rows.length, logged = logs.length, t0 = Date.now();
    const answer = await k.op(op, input);
    steps.push({ n: steps.length + 1, op, said, ms: Date.now() - t0, calls: rows.slice(before).map((r) => `${r.purpose} (${(r.ms / 1000).toFixed(0)} s, think ${r.think}, out ${r.out}${r.ok ? "" : ", failed"})`),
      log: logs.slice(logged).filter((l) => /^(loop|plan): /.test(l)), answer });
    return answer;
  };
  let planned = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.who === "Butler") continue;
    const prev = lines[i - 1]?.who === "Butler" ? [{ id: `b${i - 1}`, who: "Butler", text: lines[i - 1].text }] : [];
    if (!planned) {
      await run("tell", l.text, { lines: [...prev, { id: `f${i}`, who: l.who, text: l.text }], butler: "Butler" });
      const s = await k.op("status", {});
      if (s.act_now) { await run("plan", "(the status says the first plan is ready)", {}); planned = true; }
    } else {
      await run("tell", l.text, { lines: [{ id: `f${i}`, who: l.who, text: l.text }] });
      // The setup's rest of the week, when the status says to plan it now (as the Butler would).
      const s = await k.op("status", {});
      const rest = s.act_now ? /from: "(\d{4}-\d{2}-\d{2})", days: (\d+)/.exec(String(s.focus)) : null;
      if (rest) await run("plan", "(the status says to plan the rest of the week)", { from: rest[1], days: Number(rest[2]) });
    }
  }
  const h = k.planner.week.households.load().household;
  const meals = k.planner.week.plans.list("2000-01-01", "2100-01-01");
  const categories = await judgeCategories(model, meals);
  const leaks = steps.flatMap((s) => { const msg = String(s.answer.message ?? ""); return INTERNAL.filter((re) => re.test(msg)).map((re) => `step ${s.n}: ${re}`); });
  const byPurpose = rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.purpose]: (a[r.purpose] ?? 0) + 1 }), {});
  await o.inspect?.(k);
  const notes = meals.flatMap((m) => notesFor(m, h.tree).map((n) => `${m.date} ${m.meal}: ${n}`));
  const repeats = varietyFindings(meals).filter((f) => f.startsWith("Dish "));
  rmSync(dir, { recursive: true, force: true });
  return [
    `# ${name} on ${o.label}`, "",
    `Calls: ${rows.length} (${Object.entries(byPurpose).map(([p, n]) => `${p} ${n}`).join(", ")}); failed: ${rows.filter((r) => !r.ok).length}; cost $${rows.reduce((a, r) => a + r.cost, 0).toFixed(3)}`,
    `Categories saved as dishes: ${categories.length ? categories.join("; ") : "none"}`,
    `Internal words in messages: ${leaks.length ? leaks.join("; ") : "none"}`,
    `Notes shown: ${notes.length ? notes.join("; ") : "none"}`,
    `Dish repeats in the saved plan (findings): ${repeats.length ? repeats.join(" ") : "none"}`, "",
    ...summary(rows, steps, logs), "",
    "## Steps", "",
    ...steps.flatMap((s) => [`### ${s.n}. ${s.op} (${(s.ms / 1000).toFixed(1)} s; ${s.calls.join(", ") || "no call"})`, "", `> ${s.said.replace(/\n/g, "\n> ")}`, "",
      ...(s.log.length ? ["Loop:", ...s.log.map((l) => `- ${l}`), ""] : []),
      ...(Array.isArray(s.answer.saved) && s.answer.saved.length ? ["Saved (for the Butler):", ...(s.answer.saved as string[]).map((x) => `- ${x}`), ""] : []),
      ...(Array.isArray(s.answer.confirm) && s.answer.confirm.length ? [`Question: ${(s.answer.confirm as string[]).join(" ")}`, ""] : []),
      ...(s.answer.message ? ["Message:", "", "```", String(s.answer.message), "```", ""] : []),
      ...(s.answer.ok === false || s.answer.error ? ["Error:", "```", JSON.stringify(s.answer), "```", ""] : [])]),
    "## The household as saved", "", "```json", JSON.stringify(h, null, 1), "```", "",
    "## The plan as saved", "", ...meals.map((m) => `- ${m.date} ${mealText(m, h.tree)}`), "",
  ].join("\n");
}

if (import.meta.main) {
  const balanced = arg("balanced");
  if (!balanced) throw new Error("--balanced <openrouter model id> is required");
  const upstream = { balanced, fast: arg("fast") ?? balanced, ...(arg("best") ? { best: arg("best") } : {}) };
  const out = arg("out") ?? join(tmpdir(), `v5-replay-${Date.now()}`);
  mkdirSync(out, { recursive: true });
  for (const name of (arg("conv") ?? "shiva-exp25,owner-exp25,shiva-exp23,owner-exp23").split(",").filter(Boolean)) {
    const rows: CallRow[] = [];
    const tiers = Object.fromEntries((arg("tiers") ?? "").split(",").filter(Boolean).map((x) => x.split("=")));
    const maxTokens = arg("max-tokens") ? Number(arg("max-tokens")) : undefined;
    const retier = (req: ModelRequest): ModelRequest => ({ ...req, tier: tiers[req.purpose ?? ""] ?? tierOf(req.purpose ?? "", () => {}), ...(maxTokens ? { maxTokens } : {}) });
    const model = (req: ModelRequest) => appModel({ upstream, prodTiers: process.argv.includes("--prod-tiers"), tokenCap: maxTokens, retier, sink: { push: (r: CallRow) => rows.push(r) },
      onFail: (q, r) => console.log(`${name}: ${q.purpose} failed: ${r.code} ${r.message.slice(0, 300)}`) })(req);
    const scorer = (arg("scorer") ?? "llm") as ScorerKind;
    const decide = scorer === "decide" ? openRouterDecide(arg("decide") ?? "typesafe/jev-1.14", rows) : undefined;
    const report = await replay(name, { model, rows, now: new Date(arg("today") ?? "2026-12-01T10:00:00"), label: `${balanced}, scorer ${scorer}`, scorer, ...(decide ? { decide } : {}) });
    const file = join(out, `${name}.md`);
    writeFileSync(file, report);
    console.log(`${name}: ${report.split("\n").slice(2, 5).join(" | ")}\n  ${file}`);
  }
}
