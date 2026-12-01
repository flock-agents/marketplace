// Replay real eval conversations (server/core/fixtures) through the 5.0 planner, in-process, on a real model. No WhatsApp and
// no Butler: each family line goes to tell, the first plan is made as soon as
// the setup status says it is ready, and everything the planner answered is written to a report. The model is a Flock tier's
// upstream reached through OpenRouter with Flock's app-model contract (evals/lib/model.ts; the key is read from
// ~/Developer/flock/flock-web-services/.env and never printed).
//
//   bun scripts/replay-v5.ts --balanced <openrouter model id> [--fast <id>] [--conv shiva-exp25,owner-exp25] [--today 2026-12-01T10:00:00] [--out <dir>]
//     [--scorer llm|decide] [--decide typesafe/jev-1.14]
//
// --scorer decide scores with a decision model (core/decide.ts) reached straight on OpenRouter's decisions API (test only: in
// Flock it is the SDK's platform.model.decide), same key.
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
import { mealText } from "../server/core/render";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

/** The household facts Flock held in each run (who is home, the cook), as the setup status reads them. */
const FACTS: Record<string, unknown> = {
  owner: { "household.people": [{ name: "Yogesh", relation: "self" }, { name: "Kritika" }, { name: "Evani", group: "child" }], "household.help": [{ role: "cook" }] },
  shiva: { "household.people": [{ name: "Shiva", relation: "self" }, { name: "Ankita" }, { name: "Agastya", age: 6 }, { name: "Appa", group: "elder" }],
    "household.help": [{ role: "cook", name: "Lakshmi" }] },
};

/** The catalog's category names (kinds and sub-kinds): a saved dish named exactly one of these is a category, not a dish. Report only. */
const KINDS = (JSON.parse(readFileSync(join(import.meta.dir, "../server/kinds.json"), "utf8")) as { kinds: { name: string; subs?: { name: string }[]; items: { name: string }[] }[] }).kinds;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ITEM_NAMES = new Set(KINDS.flatMap((k) => k.items.map((i) => norm(i.name))));
const CATEGORY_NAMES = new Set(KINDS.flatMap((k) => [k.name, ...(k.subs ?? []).flatMap((s) => [s.name, ...s.name.split("/")])]).map(norm).filter((n) => !ITEM_NAMES.has(n)));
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

type Step = { n: number; op: string; said: string; ms: number; calls: string[]; answer: Record<string, unknown> };

/** Replay one conversation on `model` (calls logged to `rows`), as of `now`; the report as markdown. */
export async function replay(name: string, o: { model: ModelCall; rows: CallRow[]; now: Date; label: string; scorer?: ScorerKind; decide?: Decide;
  /** Looks at the finished run (its planner) before it is removed. */ inspect?: (k: Awaited<ReturnType<typeof boot>>) => Promise<void> }): Promise<string> {
  const { rows } = o;
  const model = o.model;
  const dir = mkdtempSync(join(tmpdir(), "v5-replay-"));
  const facts = FACTS[name.split("-")[0]] ?? {};
  const k = await boot({ dataDir: dir, model, now: () => o.now, household: async () => facts, ...(o.scorer ? { scorer: o.scorer } : {}), ...(o.decide ? { decide: o.decide } : {}) });
  const lines = conversation(name);
  const steps: Step[] = [];
  const run = async (op: string, said: string, input: object) => {
    const before = rows.length, t0 = Date.now();
    const answer = await k.op(op, input);
    steps.push({ n: steps.length + 1, op, said, ms: Date.now() - t0, calls: rows.slice(before).map((r) => `${r.purpose}${r.ok ? "" : " (failed)"}`), answer });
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
  const categories = meals.flatMap((m) => m.dishes.filter((d) => CATEGORY_NAMES.has(norm(d))).map((d) => `${m.date} ${m.meal}: ${d}`));
  const leaks = steps.flatMap((s) => { const msg = String(s.answer.message ?? ""); return INTERNAL.filter((re) => re.test(msg)).map((re) => `step ${s.n}: ${re}`); });
  const byPurpose = rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.purpose]: (a[r.purpose] ?? 0) + 1 }), {});
  const failedPlates = k.rows("slot_days").flatMap((r) => (JSON.parse(r.scores ?? "null")?.plates ?? []).filter((p: { ok: boolean }) => !p.ok)
    .map((p: { who: string; score: number; why: string }) => `${r.date} ${r.slot} ${p.who} ${p.score}: ${p.why}`));
  await o.inspect?.(k);
  rmSync(dir, { recursive: true, force: true });
  return [
    `# ${name} on ${o.label}`, "",
    `Calls: ${rows.length} (${Object.entries(byPurpose).map(([p, n]) => `${p} ${n}`).join(", ")}); failed: ${rows.filter((r) => !r.ok).length}; cost $${rows.reduce((a, r) => a + r.cost, 0).toFixed(3)}`,
    `Categories saved as dishes: ${categories.length ? categories.join("; ") : "none"}`,
    `Internal words in messages: ${leaks.length ? leaks.join("; ") : "none"}`,
    `Plates failing in the kept scores: ${failedPlates.length ? `\n${failedPlates.map((x: string) => `- ${x}`).join("\n")}` : "none"}`, "",
    "## Steps", "",
    ...steps.flatMap((s) => [`### ${s.n}. ${s.op} (${(s.ms / 1000).toFixed(1)} s; ${s.calls.join(", ") || "no call"})`, "", `> ${s.said.replace(/\n/g, "\n> ")}`, "",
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
  const upstream = { balanced, fast: arg("fast") ?? balanced };
  const out = arg("out") ?? join(tmpdir(), `v5-replay-${Date.now()}`);
  mkdirSync(out, { recursive: true });
  for (const name of (arg("conv") ?? "shiva-exp25,owner-exp25,shiva-exp23,owner-exp23").split(",").filter(Boolean)) {
    const rows: CallRow[] = [];
    const model = (req: ModelRequest) => appModel({ upstream, sink: { push: (r: CallRow) => rows.push(r) } })(req);
    const scorer = (arg("scorer") ?? "llm") as ScorerKind;
    const decide = scorer === "decide" ? openRouterDecide(arg("decide") ?? "typesafe/jev-1.14", rows) : undefined;
    const report = await replay(name, { model, rows, now: new Date(arg("today") ?? "2026-12-01T10:00:00"), label: `${balanced}, scorer ${scorer}`, scorer, ...(decide ? { decide } : {}) });
    const file = join(out, `${name}.md`);
    writeFileSync(file, report);
    console.log(`${name}: ${report.split("\n").slice(2, 5).join(" | ")}\n  ${file}`);
  }
}
