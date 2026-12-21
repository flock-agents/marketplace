// Replay real eval conversations (server/core/fixtures) through the 5.0 planner, in-process, on a real model. No WhatsApp and
// no Butler: each family line goes to tell, the first plan is made as soon as
// the setup status says it is ready, and everything the planner answered is written to a report. The model is a Flock tier's
// upstream reached through OpenRouter with Flock's app-model contract (evals/lib/model.ts; the key is read from
// ~/Developer/flock/flock-web-services/.env and never printed).
//
//   bun scripts/replay-v5.ts --balanced <openrouter model id> [--fast <id>] [--conv shiva-exp25,owner-exp25] [--today 2026-12-01T10:00:00] [--out <dir>]
//     [--best <id>] [--reasoning <id>] [--prod-tiers] [--tiers revise=fast,score=fast] [--max-tokens 32768]
//     [--scorer llm|decide] [--decide typesafe/jev-1.14]
//
// --scorer decide scores with a decision model (core/decide.ts) reached straight on OpenRouter's decisions API (test only: in
// Flock it is the SDK's platform.model.decide), same key.
// --prod-tiers: each tier reasons as Flock's own routes run it (balanced low, fast off); without it the model thinks as it likes.
// --reasoning: the balanced-reasoning tier's model (plan and revise run on it); balanced's when not given.
// --tiers: a purpose's tier for this replay only, over core/tiers.ts (the app's one table stays as it is).
// --max-tokens: each call's reply budget (thinking counts inside it) for this replay only; Flock caps an app's call at 16384.
//
// The report checks what code can see without judging meaning: every saved dish against the catalog's category names (a
// category reaching a plan is a failure), every message for internal words, and the calls each step made. A conversation with
// acceptance checks (ACCEPT) gets them too, computed from the trace: each step's plan changes, questions sent and setup status.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { boot } from "../server/testkit";
import type { Decide, DecisionAnswer, ModelCall, ModelRequest } from "../server/model";
import type { ScorerKind } from "../server/core/tiers";
import { appModel, openRouterKey, type CallRow } from "../evals/lib/model";
import { conversation, type Line } from "../server/core/fakeModel.fixture";
import type { Household, PlannedMeal } from "../server/core/types";
import { mealText, notesFor } from "../server/core/render";
import { varietyFindings } from "../server/core/findings";
import { MAX_REVISE_ROUNDS } from "../server/core/loop";
import { checkPlan, codeChecked } from "../server/core/check";
import { tierOf } from "../server/core/tiers";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

/** The household facts Flock held in each run (who is home, the cook), as the setup status reads them. */
const FACTS: Record<string, unknown> = {
  owner: { "household.people": [{ name: "Yogesh", relation: "self" }, { name: "Kritika" }, { name: "Evani", group: "child" }], "household.help": [{ role: "cook" }] },
  manish: { "household.people": [{ name: "Manish", relation: "self" }, { name: "Lata" }, { name: "Yash", age: 6 }, { name: "Appa", group: "elder" }],
    "household.help": [{ role: "cook", name: "Lakshmi" }] },
  museglow: { "household.people": [{ name: "Manish", relation: "self" }] },
};

/** Conversations whose Butler lines since the family's last line go to tell with it, as Flock passes its setup chat; the lines
 *  that list a plan are left out (they were the live run's plans, not this replay's). */
const BUTLER_CONTEXT = new Set(["museglow-2dec"]);
const LISTS_PLAN = /^(Updated the plan:|Thursday to Saturday is planned|Here's the week so far)/;

/** A conversation's acceptance checks: which lines they hang on, by the family's words. */
type Accept = {
  /** The first line that accepts the plan: the status is usable right after it. */ approval: RegExp;
  /** From this line to the end, the plan changes only on the lines that ask for it (`asks`). */ quietFrom: RegExp; asks: RegExp[];
  /** A meal that keeps a dish once it has it. */ keeps: { date: string; meal: RegExp; dish: RegExp; label: string };
  /** The line asking for more days: its read's plan_range is reported. */ rangeLine: RegExp;
};
const ACCEPT: Record<string, Accept> = {
  "museglow-2dec": { approval: /This looks good/, quietFrom: /What else do you understand from my orders/, asks: [/^\[via flock-whatsapp\] Replace it$/],
    keeps: { date: "2026-12-03", meal: /dinner/i, dish: /phulka|roti|chapati/i, label: "Thursday dinner keeps phulka" }, rangeLine: /next Saturday instead of just this Saturday/ },
};

/** The report's judge for asked-again questions: one model call over the questions sent, each with the family's next line. */
const REPEAT_JUDGE = `You check the questions a meal planner sent a family, in the order they were sent, each with what the family said next.
A question is asked again when it asks about something an earlier question already asked, or something the family had already
answered or settled before it was sent (settled includes "let's go with this for now", "we'll decide on the day"). List only
the questions asked again, each with the number of the earlier question or a few words on the line that settled it.`;
const REPEAT_SCHEMA = { type: "object", properties: { repeats: { type: "array", items: { type: "object",
  properties: { question: { type: "number" }, repeats: { type: "string" } }, required: ["question", "repeats"] } } }, required: ["repeats"] };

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

/** What the assistant is given to answer from; "" when there is nothing. */
const factsOf = (s: Pick<Step, "answer">): string => (s.answer.facts || s.answer.kept ? JSON.stringify({ facts: s.answer.facts, kept: s.answer.kept }, null, 1) : "");
/** Every text in it, without its fields' names (an open question's `id` is no word of ours). */
const wordsOf = (...values: unknown[]): string => values.flatMap((v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? [wordsOf(...Object.values(v))] : [])).join("\n");
type Step = { n: number; op: string; said: string; ms: number; calls: string[]; log: string[]; answer: Record<string, unknown>;
  /** The conversation line it ran for. */ at: number; /** The meals it changed (date meal). */ changed: string[];
  /** The questions it stored as sent. */ questions: string[]; usable: boolean; /** The kept dish's meal after it, its dishes. */ kept: string[];
  /** The read's answer, when the step read. */ read: Record<string, unknown> | null };

/** The acceptance checks over a finished run: each line "PASS|FAIL|INFO name: detail". */
async function acceptance(a: Accept, steps: Step[], lines: Line[], h: Household, judge: ModelCall): Promise<string[]> {
  const ok = (pass: boolean, name: string, detail: string) => `${pass ? "PASS" : "FAIL"} ${name}: ${detail}`;
  const out: string[] = [];
  // 1. No repeated question.
  const asked = steps.flatMap((s) => s.questions.map((q) => ({ q, s })));
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  const same = asked.filter((x, i) => asked.findIndex((y) => norm(y.q) === norm(x.q)) !== i).map((x) => `step ${x.s.n} repeats its words`);
  let judged: string[] = [];
  if (asked.length > 1) {
    const next = (s: Step) => steps.find((x) => x.n > s.n && x.op === "tell")?.said ?? "(nothing yet)";
    const r = await judge({ system: REPEAT_JUDGE, user: asked.map((x, i) => `${i + 1}. ${x.q}\n   The family next said: ${next(x.s)}`).join("\n"), schema: REPEAT_SCHEMA, tier: "balanced", task: "plan", purpose: "judge" });
    judged = r.ok ? ((r.json as { repeats?: { question: number; repeats: string }[] }).repeats ?? []).map((x) => `question ${x.question} (step ${asked[x.question - 1]?.s.n}) repeats ${x.repeats}`)
      : [`(the judge did not answer: ${r.code})`];
  }
  out.push(ok(!same.length && !judged.length, "1. no repeated question", `${asked.length} sent; ${[...same, ...judged].join("; ") || "none repeated"}`));
  // 2. The kept dish stays once it is there.
  const first = steps.findIndex((s) => s.kept.some((d) => a.keeps.dish.test(d)));
  const lost = first < 0 ? [] : steps.slice(first).filter((s) => !s.kept.some((d) => a.keeps.dish.test(d)));
  out.push(ok(first >= 0 && !lost.length, `2. ${a.keeps.label}`, first < 0 ? "never planned with it" : lost.length ? `lost at ${lost.map((s) => `step ${s.n} (${s.kept.join(", ")})`).join("; ")}` : `from step ${steps[first].n} to the end (${steps.at(-1)!.kept.join(", ")})`));
  // 3. No plan change from the quiet line on except where the family asked.
  const from = lines.findIndex((l) => l.who !== "Butler" && a.quietFrom.test(l.text));
  const unasked = steps.filter((s) => s.at >= from && s.changed.length && !a.asks.some((re) => re.test(lines[s.at].text)));
  out.push(ok(from >= 0 && !unasked.length, "3. no plan change from the 13:53 line except asked", unasked.map((s) => `step ${s.n} "${s.said.slice(0, 60)}" changed ${s.changed.join(", ")}`).join("; ") || "none"));
  // 4. Every plan change comes with facts for the assistant.
  const silent = steps.filter((s) => s.changed.length && !factsOf(s));
  out.push(ok(!silent.length, "4. every plan change has facts", silent.map((s) => `step ${s.n} changed ${s.changed.length} meals, no facts`).join("; ") || `${steps.filter((s) => s.changed.length).length} changing steps, all with facts`));
  // 5. Usable right after the first approval.
  const ap = steps.find((s) => s.op === "tell" && a.approval.test(s.said));
  out.push(ok(!!ap?.usable, "5. usable right after the first approval", ap ? `step ${ap.n}: usable ${ap.usable}, plan_ok ${ap.read?.plan_ok}` : "approval line not reached"));
  // 6. Report only: two needs of one node on the same meals and days.
  const dups = h.tree.flatMap((n) => { const key = (x: { meals: string[]; days?: string | null }) => `${[...x.meals].map((m) => m.toLowerCase()).sort().join("+")}|${(x.days ?? "").toLowerCase()}`;
    const ns = n.needs ?? []; return ns.filter((x, i) => ns.findIndex((y) => key(y) === key(x)) !== i).map((x) => `${n.id}: "${x.text}" beside "${ns.find((y) => key(y) === key(x))!.text}"`); });
  out.push(`INFO 6. duplicate needs: ${dups.join("; ") || "none"}`);
  // 7. Report only: the asked range.
  const rs = steps.find((s) => s.op === "tell" && a.rangeLine.test(s.said));
  out.push(`INFO 7. plan_range on the range line: ${rs ? JSON.stringify(rs.read?.plan_range ?? null) : "line not reached"}`);
  return out;
}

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

/** The plates that break a hard, code-checked shape: the check's problems on those needs only (fills and the scorer's needs are not
 *  counted). `locked` is empty because the replay never locks a meal. */
export const hardShapeBreaks = (meals: PlannedMeal[], h: Household) => {
  const checked = new Set(h.tree.flatMap((n) => n.needs.filter(codeChecked).map((x) => x.id)));
  return checkPlan(meals, h, { locked: new Set() }).filter((p) => checked.has(p.need));
};

/** Replay one conversation on `model` (calls logged to `rows`), as of `now`; the report as markdown. */
export async function replay(name: string, o: { model: ModelCall; rows: CallRow[]; now: Date; label: string; scorer?: ScorerKind; decide?: Decide;
  /** Looks at the finished run (its planner) before it is removed. */ inspect?: (k: Awaited<ReturnType<typeof boot>>) => Promise<void> }): Promise<string> {
  const { rows } = o;
  const model = o.model;
  const dir = mkdtempSync(join(tmpdir(), "v5-replay-"));
  const facts = FACTS[name.split("-")[0]] ?? {};
  const logs: string[] = [];
  let lastRead: Record<string, unknown> | null = null;
  const traced: ModelCall = async (req) => { const r = await model(req); if (req.purpose === "read" && r.ok) lastRead = r.json as Record<string, unknown>; return r; };
  const k = await boot({ dataDir: dir, model: traced, now: () => o.now, household: async () => facts, log: (l) => logs.push(l), ...(o.scorer ? { scorer: o.scorer } : {}), ...(o.decide ? { decide: o.decide } : {}) });
  const lines = conversation(name);
  const steps: Step[] = [];
  const accept = ACCEPT[name];
  const planNow = () => new Map(k.planner.week.plans.list("2000-01-01", "2100-01-01").map((m) => [`${m.date} ${m.meal}`, JSON.stringify([m.status, m.dishes, m.plates])]));
  const questionsNow = () => k.planner.week.households.load().setup.questions.map((q) => `${q.at}|${q.text}`);
  let at = 0;
  const run = async (op: string, said: string, input: object) => {
    const before = rows.length, logged = logs.length, t0 = Date.now(), was = planNow(), asked = new Set(questionsNow());
    lastRead = null;
    const answer = await k.op(op, input);
    const ms = Date.now() - t0, now = planNow();
    const changed = [...new Set([...was.keys(), ...now.keys()])].filter((x) => was.get(x) !== now.get(x)).sort();
    const kept = accept ? k.planner.week.plans.list(accept.keeps.date, accept.keeps.date).filter((m) => accept.keeps.meal.test(m.meal)).flatMap((m) => m.dishes) : [];
    const status = await k.op("status", {});
    steps.push({ n: steps.length + 1, op, said, ms, calls: rows.slice(before).map((r) => `${r.purpose} (${(r.ms / 1000).toFixed(0)} s, think ${r.think}, out ${r.out}${r.ok ? "" : ", failed"})`),
      log: logs.slice(logged).filter((l) => /^(loop|plan): /.test(l)), answer, at, changed,
      questions: questionsNow().filter((q) => !asked.has(q)).map((q) => q.slice(q.indexOf("|") + 1)), usable: status.usable === true, kept, read: lastRead });
    return answer;
  };
  let planned = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.who === "Butler") continue;
    at = i;
    let since = i;
    while (since > 0 && lines[since - 1].who === "Butler") since--;
    const butlerLines = (from: number) => lines.slice(from, i).map((b, n) => ({ id: `b${from + n}`, who: "Butler", text: b.text })).filter((b) => !LISTS_PLAN.test(b.text));
    const context = BUTLER_CONTEXT.has(name);
    const prev = context ? butlerLines(since) : lines[i - 1]?.who === "Butler" ? [{ id: `b${i - 1}`, who: "Butler", text: lines[i - 1].text }] : [];
    if (!planned) {
      await run("tell", l.text, { lines: [...prev, { id: `f${i}`, who: l.who, text: l.text }], butler: "Butler" });
      const s = await k.op("status", {});
      if (s.act_now) { await run("plan", "(the status says the first plan is ready)", {}); planned = true; }
    } else {
      await run("tell", l.text, { lines: [...(context ? prev : []), { id: `f${i}`, who: l.who, text: l.text }], butler: "Butler" });
      // The setup's rest of the week, when the status says to plan it now (as the Butler would).
      const s = await k.op("status", {});
      const rest = s.act_now ? /from: "(\d{4}-\d{2}-\d{2})", days: (\d+)/.exec(String(s.focus)) : null;
      if (rest) await run("plan", "(the status says to plan the rest of the week)", { from: rest[1], days: Number(rest[2]) });
    }
  }
  // A conversation whose setup status never said to plan still gets its first plan, the way the app makes it (the plan op with
  // nothing given); with no plan even then, the report says why, so a count of zero never stands for "nothing was checked".
  let noPlan: string | null = null;
  if (!k.planner.week.plans.list("2000-01-01", "2100-01-01").length) {
    const a = await run("plan", "(no plan yet at the end: the replay asks for the first plan)", {});
    if (!k.planner.week.plans.list("2000-01-01", "2100-01-01").length) {
      noPlan = String(a.error ?? (a.facts as { failed?: string } | undefined)?.failed ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || "the plan op saved no meals";
    }
  }
  await o.inspect?.(k);
  const h = k.planner.week.households.load().household;
  const meals = k.planner.week.plans.list("2000-01-01", "2100-01-01");
  const categories = await judgeCategories(model, meals);
  const leaks = steps.flatMap((s) => { const msg = wordsOf(s.answer.facts, s.answer.kept); return INTERNAL.filter((re) => re.test(msg)).map((re) => `step ${s.n}: ${re}`); });
  const byPurpose = rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.purpose]: (a[r.purpose] ?? 0) + 1 }), {});
  const notes = meals.flatMap((m) => notesFor(m, h.tree).map((n) => `${m.date} ${m.meal}: ${n}`));
  // Plates that break a hard shape (code-checked needs only; fills and the scorer's needs are not counted). The bar is zero.
  const broken = hardShapeBreaks(meals, h);
  const repeats = varietyFindings(meals).filter((f) => f.startsWith("Dish "));
  const checks = accept ? await acceptance(accept, steps, lines, h, model) : [];
  rmSync(dir, { recursive: true, force: true });
  return [
    `# ${name} on ${o.label}`, "",
    `Calls: ${rows.length} (${Object.entries(byPurpose).map(([p, n]) => `${p} ${n}`).join(", ")}); failed: ${rows.filter((r) => !r.ok).length}; cost $${rows.reduce((a, r) => a + r.cost, 0).toFixed(3)}`,
    `Categories saved as dishes: ${categories.length ? categories.join("; ") : "none"}`,
    `Internal words in the facts: ${leaks.length ? leaks.join("; ") : "none"}`,
    noPlan === null ? `hard shapes broken on plates: ${broken.length}` : `no plan made: ${noPlan}`,
    ...broken.map((p) => `- ${p.text}`),
    `Notes shown: ${notes.length ? notes.join("; ") : "none"}`,
    `Dish repeats in the saved plan (findings): ${repeats.length ? repeats.join(" ") : "none"}`, "",
    ...(checks.length ? ["## Acceptance checks", "", ...checks.map((c) => `- ${c}`), ""] : []),
    ...summary(rows, steps, logs), "",
    "## Steps", "",
    ...steps.flatMap((s) => [`### ${s.n}. ${s.op} (${(s.ms / 1000).toFixed(1)} s; ${s.calls.join(", ") || "no call"})`, "", `> ${s.said.replace(/\n/g, "\n> ")}`, "",
      ...(s.read ? [`Read: plan_ok ${s.read.plan_ok}, plan_range ${JSON.stringify(s.read.plan_range ?? null)}, touches ${Array.isArray(s.read.touches) ? s.read.touches.length : 0}`, ""] : []),
      ...(s.changed.length ? [`Plan changed: ${s.changed.join(", ")}`, ""] : []),
      ...(s.questions.length ? [`Questions sent: ${s.questions.join(" | ")}`, ""] : []),
      ...(s.log.length ? ["Loop:", ...s.log.map((l) => `- ${l}`), ""] : []),
      ...(Array.isArray(s.answer.saved) && s.answer.saved.length ? ["Saved (for the Butler):", ...(s.answer.saved as string[]).map((x) => `- ${x}`), ""] : []),
      ...(Array.isArray(s.answer.confirm) && s.answer.confirm.length ? [`Question: ${(s.answer.confirm as string[]).join(" ")}`, ""] : []),
      ...(factsOf(s) ? ["Facts:", "", "```json", factsOf(s), "```", ""] : []),
      ...(s.answer.ok === false || s.answer.error ? ["Error:", "```", JSON.stringify(s.answer), "```", ""] : [])]),
    "## The household as saved", "", "```json", JSON.stringify(h, null, 1), "```", "",
    "## The plan as saved", "", ...meals.map((m) => `- ${m.date} ${mealText(m, h.tree)}`), "",
  ].join("\n");
}

if (import.meta.main) {
  const balanced = arg("balanced");
  if (!balanced) throw new Error("--balanced <openrouter model id> is required");
  const upstream = { balanced, fast: arg("fast") ?? balanced, ...(arg("best") ? { best: arg("best") } : {}), ...(arg("reasoning") ? { "balanced-reasoning": arg("reasoning") } : {}) };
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
    console.log(`${name}: ${report.split("\n").slice(2, 5).join(" | ")}\n${report.split("\n").filter((l) => /^- (PASS|FAIL|INFO) /.test(l)).join("\n")}\n  ${file}`);
  }
}
